/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ErpLinksDialog, ErpLinksSection } from './erp-links-admin';

const U1 = 'a1000000-0000-4000-8000-000000000001';
const U2 = 'a2000000-0000-4000-8000-000000000002';

function mockFetch() {
  const calls: Array<{ url: string; method: string; csrf: string | null }> = [];
  let links = [
    { userId: U1, userName: 'Nguyễn An', userEmail: 'an@a.vn', userActive: true, linkedAt: '2026-12-29T01:00:00.000Z', companies: [{ tenantCode: 'cty-b', tenantName: 'Công ty B', joinedAt: '2026-12-29T02:00:00.000Z', lastUsedAt: null }] },
    { userId: U2, userName: 'Trần Bình', userEmail: null, userActive: false, linkedAt: '2026-12-28T01:00:00.000Z', companies: [] },
  ];
  globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, csrf: new Headers(init?.headers).get('x-csrf-token') });
    let body: unknown = { links };
    if (method === 'POST' && url.endsWith(`/erp-links/${U1}/revoke`)) {
      links = links.filter((link) => link.userId !== U1);
      body = { revokedSessions: 1 };
    }
    const response = { ok: true, status: 200, json: async () => body, clone: () => response } as unknown as Response;
    return response;
  }) as unknown as typeof fetch;
  return calls;
}

beforeEach(() => {
  document.cookie = 'ep_csrf=csrf-erp; path=/';
});

describe('Quản trị: tài khoản ERP làm khách nơi khác', () => {
  it('mục trong Cài đặt Khách hàng hiện số người; Xem mở danh sách', async () => {
    mockFetch();
    render(<ErpLinksSection />);
    expect(await screen.findByText('Tài khoản ERP làm khách nơi khác (2)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xem' }));
    expect(await screen.findByRole('dialog', { name: 'Tài khoản ERP làm khách nơi khác' })).toBeTruthy();
  });

  it('danh sách: tên, công ty, "Chưa dùng", nhãn "Đã khoá"; Thu hồi hỏi lại rồi gọi API (CSRF) và bỏ khỏi danh sách', async () => {
    const calls = mockFetch();
    render(<ErpLinksDialog onClose={jest.fn()} />);
    const list = await screen.findByRole('list', { name: 'Liên kết tài khoản ERP' });
    expect(within(list).getByText('Nguyễn An')).toBeTruthy();
    expect(within(list).getByText('Công ty B · Chưa dùng')).toBeTruthy();
    expect(within(list).getByText('Đã khoá')).toBeTruthy();
    expect(calls[0]).toMatchObject({ url: '/api/platform/v1/connect/erp-links', method: 'GET' });
    const row = list.querySelector(`[data-erp-link="${U1}"]`) as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Thu hồi' }));
    const confirm = await screen.findByRole('dialog', { name: 'Thu hồi liên kết?' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Thu hồi' }));
    await waitFor(() => expect(screen.queryByText('Nguyễn An')).toBeNull());
    const post = calls.find((call) => call.method === 'POST');
    expect(post).toMatchObject({ url: `/api/platform/v1/connect/erp-links/${U1}/revoke`, csrf: 'csrf-erp' });
    expect(screen.getByText('Trần Bình')).toBeTruthy();
  });
});
