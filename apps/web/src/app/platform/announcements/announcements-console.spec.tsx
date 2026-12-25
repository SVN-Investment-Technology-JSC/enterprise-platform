/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AnnouncementsConsole, audienceOf } from './announcements-console';

const mockAuthFetch = jest.fn();

jest.mock('@enterprise-platform/shared-ui', () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
  formatDateTime: (value: string) => `dt:${value}`,
  removeVietnameseTones: (value: string) => value.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd'),
  VnNumberInput: () => null,
}));

const reply = (body: unknown, ok = true) => ({ ok, json: async () => body });

const TENANTS = [
  { id: '11111111-1111-4111-8111-111111111111', slug: 'anphat', name: 'An Phát', activeUsers: 12 },
  { id: '22222222-2222-4222-8222-222222222222', slug: 'savina', name: 'Savina', activeUsers: 40 },
  { id: '33333333-3333-4333-8333-333333333333', slug: 'posotec', name: 'Posotec', activeUsers: null },
];

const SENT = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  kind: 'holiday',
  title: 'Nghỉ Tết',
  body: 'Nghỉ từ 28/1.',
  scope: 'tenants',
  tenants: [{ id: TENANTS[1].id, name: 'Savina' }],
  tenantCount: 1,
  recipientCount: 40,
  createdAt: '2026-12-25T02:00:00.000Z',
  createdByName: 'Quản trị SVN',
};

function serve(history: unknown[] = []) {
  mockAuthFetch.mockImplementation(async (url: string, init?: { method?: string }) => {
    if (url.endsWith('/targets')) return reply({ tenants: TENANTS });
    if (init?.method === 'POST') return reply(SENT);
    return reply({ items: history });
  });
}

describe('audienceOf', () => {
  it('tất cả: cộng người của mọi doanh nghiệp đếm được; chọn: chỉ doanh nghiệp đã chọn; không đếm được thì null', () => {
    expect(audienceOf(TENANTS, 'all', new Set())).toEqual({ tenants: 3, users: 52 });
    expect(audienceOf(TENANTS, 'tenants', new Set([TENANTS[0].id]))).toEqual({ tenants: 1, users: 12 });
    expect(audienceOf(TENANTS, 'tenants', new Set([TENANTS[2].id]))).toEqual({ tenants: 1, users: null });
    expect(audienceOf(TENANTS, 'tenants', new Set())).toEqual({ tenants: 0, users: null });
  });
});

describe('AnnouncementsConsole (Super admin)', () => {
  beforeEach(() => mockAuthFetch.mockReset());

  it('mặc định gửi tất cả doanh nghiệp, hiện số doanh nghiệp và số người dự kiến; lịch sử trống một dòng', async () => {
    serve();
    render(<AnnouncementsConsole />);
    expect(await screen.findByText('3 doanh nghiệp · 52 người')).toBeTruthy();
    expect(screen.getByText('Chưa gửi thông báo nào.')).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Tất cả doanh nghiệp' }).getAttribute('aria-checked')).toBe('true');
  });

  it('thiếu tiêu đề thì báo lỗi, không hỏi xác nhận', async () => {
    serve();
    render(<AnnouncementsConsole />);
    fireEvent.click(await screen.findByRole('button', { name: 'Gửi' }));
    expect(await screen.findByText('Nhập tiêu đề.')).toBeTruthy();
    expect(mockAuthFetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('chọn doanh nghiệp, xác nhận ngay trên trang rồi mới gửi; gửi xong thêm vào lịch sử và soạn mới có mã mới', async () => {
    serve();
    render(<AnnouncementsConsole />);
    fireEvent.click(await screen.findByRole('radio', { name: 'Nghỉ lễ' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Tiêu đề' }), { target: { value: 'Nghỉ Tết' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Nội dung' }), { target: { value: 'Nghỉ từ 28/1.' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Chọn doanh nghiệp' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Tìm doanh nghiệp' }), { target: { value: 'sav' } });
    expect(screen.queryByText('An Phát')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByText('1 doanh nghiệp · 40 người')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Gửi' }));
    expect(await screen.findByText('Gửi tới 1 doanh nghiệp · 40 người?')).toBeTruthy();
    expect(mockAuthFetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Gửi' }));
    expect(await screen.findByText('Đã gửi tới 1 doanh nghiệp.')).toBeTruthy();
    const post = mockAuthFetch.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(post?.[0]).toBe('/api/platform/v1/platform-settings/announcements');
    const body = JSON.parse(String(post?.[1]?.body));
    expect(body).toMatchObject({ kind: 'holiday', title: 'Nghỉ Tết', body: 'Nghỉ từ 28/1.', scope: 'tenants', tenantIds: [TENANTS[1].id] });
    expect(body.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(screen.getByRole('table', { name: 'Thông báo đã gửi' }).textContent).toContain('Savina');
    expect((screen.getByRole('textbox', { name: 'Tiêu đề' }) as HTMLInputElement).value).toBe('');
  });

  it('gửi lỗi thì giữ nguyên mã để bấm lại không phát trùng', async () => {
    serve();
    render(<AnnouncementsConsole />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Tiêu đề' }), { target: { value: 'Bảo trì' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Nội dung' }), { target: { value: '22:00' } });
    mockAuthFetch.mockImplementation(async () => reply({ message: 'Lỗi máy chủ' }, false));
    fireEvent.click(screen.getByRole('button', { name: 'Gửi' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Gửi' }));
    expect(await screen.findByText('Lỗi máy chủ')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Gửi' }));
    await waitFor(() => expect(mockAuthFetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(2));
    const ids = mockAuthFetch.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(String(init.body)).id);
    expect(ids[0]).toBe(ids[1]);
  });

  it('lịch sử hiện thời gian, loại, nội dung, phạm vi, số người nhận, người gửi', async () => {
    serve([SENT, { ...SENT, id: 'b', scope: 'all', kind: 'maintenance', title: 'Bảo trì', recipientCount: null, tenants: [], tenantCount: 3 }]);
    render(<AnnouncementsConsole />);
    const table = await screen.findByRole('table', { name: 'Thông báo đã gửi' });
    expect(table.textContent).toContain('Nghỉ lễ');
    expect(table.textContent).toContain('Tất cả doanh nghiệp');
    expect(table.textContent).toContain('Quản trị SVN');
    expect(table.textContent).toContain('dt:2026-12-25T02:00:00.000Z');
  });
});
