/** @jest-environment jsdom */
import { CONNECT_PARTNER_ERRORS, type PartnerMergePreview } from '@enterprise-platform/contracts-connect';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { resetPartnerCacheForTest } from './partner-api';
import { mergeBlockedText, PartnerMergeDialog } from './partner-merge';

type Route = (url: string, method: string, body: unknown) => { status?: number; body?: unknown } | unknown;
function mockFetch(route: Route) {
  const calls: Array<{ url: string; method: string; body: unknown; headers: Headers }> = [];
  globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ url, method, body, headers: new Headers(init?.headers) });
    const value = route(url, method, body) as { status?: number; body?: unknown } | undefined;
    // Chỉ `{ status: <số>, body }` là phản hồi lỗi dựng sẵn (bản xem trước cũng có trường `status` dạng chữ).
    const wrapped = Boolean(value && typeof value === 'object' && typeof value.status === 'number');
    const status = wrapped ? (value?.status as number) : value === undefined ? 204 : 200;
    const payload = wrapped ? value?.body : value;
    const response = { ok: status < 400, status, json: async () => payload, clone: () => response } as unknown as Response;
    return response;
  }) as unknown as typeof fetch;
  return calls;
}

const READY: PartnerMergePreview = {
  status: 'ready', phoneMasked: '090***4567', displayName: 'Thọ SĐT', conflicts: [],
  companies: [{ tenantCode: 'cty-a', tenantName: 'Công ty A', ownCompany: true }, { tenantCode: 'cty-c', tenantName: 'Công ty C', ownCompany: false }],
};

beforeEach(() => {
  resetPartnerCacheForTest();
  document.cookie = 'ep_csrf=csrf-erp; path=/';
});

const fill = () => {
  fireEvent.change(screen.getByLabelText('Số điện thoại'), { target: { value: ' 0901234567 ' } });
  fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'mat-khau-1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục' }));
};

describe('Gộp tài khoản khách (tab Khách hàng ⋯)', () => {
  it('số + mật khẩu → xem trước (doanh nghiệp, công ty mình) → Gộp → Đã gộp; gửi bằng phiên ERP (x-csrf-token), đúng hai route', async () => {
    const calls = mockFetch((url) => (url.endsWith('/merge-preview') ? READY : url.endsWith('/merge') ? { already: false, movedTenants: 1, companies: READY.companies } : undefined));
    const onMerged = jest.fn();
    render(<PartnerMergeDialog onClose={jest.fn()} onMerged={onMerged} />);
    expect((screen.getByRole('button', { name: 'Tiếp tục' }) as HTMLButtonElement).disabled).toBe(true);
    fill();
    await screen.findByText('Thọ SĐT');
    expect(screen.getByText(/090\*\*\*4567/)).toBeTruthy();
    expect(screen.getByText('Công ty C')).toBeTruthy();
    expect(screen.getByText('(công ty mình)')).toBeTruthy();
    expect(calls[0]).toMatchObject({ url: '/api/platform/v1/connect/partner/merge-preview', method: 'POST', body: { phone: '0901234567', password: 'mat-khau-1' } });
    expect(calls[0].headers.get('x-csrf-token')).toBe('csrf-erp');
    fireEvent.click(screen.getByRole('button', { name: 'Gộp' }));
    await screen.findByText('Đã gộp.');
    expect(calls[1]).toMatchObject({ url: '/api/platform/v1/connect/partner/merge', method: 'POST', body: { phone: '0901234567', password: 'mat-khau-1' } });
    expect(onMerged).toHaveBeenCalledTimes(1);
  });

  it('sai mật khẩu: báo lỗi của máy chủ, ở lại ô nhập', async () => {
    mockFetch(() => ({ status: 400, body: { code: CONNECT_PARTNER_ERRORS.mergeLoginFailed, message: 'Số điện thoại hoặc mật khẩu không đúng.' } }));
    render(<PartnerMergeDialog onClose={jest.fn()} onMerged={jest.fn()} />);
    fill();
    expect((await screen.findByRole('alert')).textContent).toBe('Số điện thoại hoặc mật khẩu không đúng.');
    expect(screen.getByLabelText('Mật khẩu')).toBeTruthy();
  });

  it('trùng doanh nghiệp: không có nút Gộp, hiện tên doanh nghiệp trùng', async () => {
    mockFetch(() => ({ ...READY, status: 'conflict', conflicts: [{ tenantCode: 'cty-b', tenantName: 'Công ty B', ownCompany: false }] }));
    render(<PartnerMergeDialog onClose={jest.fn()} onMerged={jest.fn()} />);
    fill();
    expect((await screen.findByRole('alert')).textContent).toBe('Cả hai đều là khách của Công ty B.');
    expect(screen.queryByRole('button', { name: 'Gộp' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Quay lại' }));
    expect(screen.getByLabelText('Số điện thoại')).toBeTruthy();
  });

  it('đã gộp từ trước: Đã gộp ngay, không gọi merge', async () => {
    const calls = mockFetch(() => ({ ...READY, status: 'already' }));
    render(<PartnerMergeDialog onClose={jest.fn()} onMerged={jest.fn()} />);
    fill();
    await screen.findByText('Đã gộp.');
    expect(calls.map((c) => c.url)).toEqual(['/api/platform/v1/connect/partner/merge-preview']);
  });

  it('máy chủ từ chối lúc gộp (409 merge_conflict): hiện lỗi, còn nút Gộp để thử lại', async () => {
    mockFetch((url) => (url.endsWith('/merge-preview') ? READY : { status: 409, body: { code: CONNECT_PARTNER_ERRORS.mergeConflict, message: 'Cả hai tài khoản đều đã là khách của Công ty C. Không gộp được.' } }));
    render(<PartnerMergeDialog onClose={jest.fn()} onMerged={jest.fn()} />);
    fill();
    fireEvent.click(await screen.findByRole('button', { name: 'Gộp' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Công ty C'));
    expect(screen.getByRole('button', { name: 'Gộp' })).toBeTruthy();
  });

  it('chữ trạng thái không gộp được', () => {
    expect(mergeBlockedText({ status: 'linked', conflicts: [] })).toBe('Tài khoản đã gắn với tài khoản ERP khác.');
    expect(mergeBlockedText({ status: 'unsupported', conflicts: [] })).toBe('Không gộp được.');
    expect(mergeBlockedText({ status: 'ready', conflicts: [] })).toBeNull();
  });
});
