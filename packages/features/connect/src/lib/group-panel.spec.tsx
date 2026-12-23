/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { GroupPanel } from './group-panel';

jest.mock('./staff-contact', () => ({ Hint: () => null }));

const ME = 'me-1';
const OTHER = 'cus-2';
const info = (over: Record<string, unknown> = {}) => ({
  settings: { membersEditInfo: true, membersPin: true, membersPost: true, joinApproval: false },
  members: [{ userId: ME, type: 'staff', role: 'owner', joinedAt: '' }, { userId: OTHER, type: 'customer', role: 'member', joinedAt: '' }],
  joinRequests: [{ userId: 'cus-9', name: 'Khách Xin Vào', requestedAt: '' }],
  canManage: true,
  isOwner: true,
  ...over,
});

function mockFetch(group: Record<string, unknown>) {
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body as string | undefined });
    const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as Response;
    if (url.endsWith('/group-info')) return json(group);
    if (url.endsWith('/group-notes') && method === 'GET') return json([{ id: 'n1', title: 'Quy định', body: '', pinned: true, createdBy: ME, createdAt: '', updatedBy: ME, updatedAt: '' }]);
    if (url.endsWith('/polls') && method === 'GET') return json([{ id: 'p1', question: 'Họp mấy giờ?', multiple: false, allowAddOptions: false, anonymous: false, endsAt: null, closed: false, createdBy: ME, createdAt: '', voterCount: 0, options: [{ id: 'o1', label: '8h', voteCount: 0, voterIds: [], voted: false }] }]);
    if (url.endsWith('/group-avatar') && method === 'GET') return json({ message: 'Nhóm chưa có ảnh.' }, 404);
    if (url.includes('/connect/customers') && method === 'GET') return json([
      { id: OTHER, displayName: 'Khách Hai', status: 'active' },
      { id: 'cus-3', displayName: 'Khách Ba', status: 'active' },
      { id: 'cus-4', displayName: 'Khách Bị Chặn', status: 'blocked' },
    ]);
    return json({});
  }) as unknown as typeof fetch;
  return calls;
}

const people = [{ id: ME, type: 'staff' as const, displayName: 'An' }, { id: OTHER, type: 'customer' as const, displayName: 'Khách Hai' }];
const backend = { upload: jest.fn() } as never;

describe('GroupPanel (nhóm nâng cao, dùng chung cho khách và nhân viên)', () => {
  it('trưởng nhóm thấy thiết lập, duyệt vào nhóm, bổ nhiệm phó nhóm; đổi thiết lập gọi đúng API', async () => {
    const calls = mockFetch(info());
    render(<GroupPanel kind="staff" conversationId="g1" meId={ME} people={people} backend={backend} />);
    expect(await screen.findByText('Chờ duyệt (1)')).toBeTruthy();
    expect(screen.getByText('Khách Hai')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Duyệt Khách Xin Vào'));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/join-requests/cus-9/approve'))).toBe(true));
    fireEvent.click(screen.getByText('Làm phó'));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT' && c.url.endsWith('/members/cus-2/role') && c.body === JSON.stringify({ role: 'deputy' }))).toBe(true));
    fireEvent.click(screen.getByLabelText(/Thành viên gửi tin/));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH' && c.url.endsWith('/group-settings') && c.body === JSON.stringify({ membersPost: false }))).toBe(true));
    expect(calls[0].url).toContain('/api/platform/v1/connect/chat/conversations/g1/');
  });

  it('thành viên thường (khách) dùng đường dẫn của khách; không thấy thiết lập/duyệt/bổ nhiệm; nhóm tắt ghi chú thì ẩn ô tạo', async () => {
    const calls = mockFetch(info({ canManage: false, isOwner: false, joinRequests: [], settings: { membersEditInfo: false, membersPin: false, membersPost: true, joinApproval: false } }));
    render(<GroupPanel kind="customer" conversationId="g1" meId={OTHER} people={people} backend={backend} />);
    expect(await screen.findByText('Họp mấy giờ?')).toBeTruthy();
    expect(screen.queryByText('Thiết lập')).toBeNull();
    expect(screen.queryByText(/Chờ duyệt/)).toBeNull();
    expect(screen.queryByText('Làm phó')).toBeNull();
    expect(screen.queryByLabelText('Ghi chú mới')).toBeNull();
    expect(screen.queryByLabelText('Câu hỏi bình chọn')).toBeNull();
    expect(screen.queryByLabelText('Đổi tên nhóm')).toBeNull();
    expect(calls[0].url).toContain('/api/connect/v1/chat/conversations/g1/');
    // Vẫn bình chọn được.
    fireEvent.click(screen.getByText('8h · 0'));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT' && c.url.endsWith('/polls/p1/votes') && c.body === JSON.stringify({ optionIds: ['o1'] }))).toBe(true));
  });
});

describe('GroupPanel: nhân viên quản lý thành viên nhóm khách (manageMembers)', () => {
  it('không bật thì không có nút thêm/mời ra', async () => {
    mockFetch(info());
    render(<GroupPanel kind="staff" conversationId="g1" meId={ME} people={people} backend={backend} />);
    expect(await screen.findByText('Khách Hai')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Thêm khách/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /ra khỏi nhóm/ })).toBeNull();
  });

  it('thêm khách: chỉ khách đang hoạt động chưa ở trong nhóm; xác nhận thì PATCH nhóm với addCustomerIds', async () => {
    const calls = mockFetch(info());
    const onChanged = jest.fn();
    render(<GroupPanel kind="staff" conversationId="g1" meId={ME} people={people} backend={backend} manageMembers onChanged={onChanged} />);
    fireEvent.click(await screen.findByRole('button', { name: /Thêm khách/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Thêm khách vào nhóm' });
    await within(dialog).findByText('Khách Ba');
    expect(within(dialog).queryByText('Khách Hai')).toBeNull();
    expect(within(dialog).queryByText('Khách Bị Chặn')).toBeNull();
    fireEvent.click(within(dialog).getByText('Khách Ba'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm (1)' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH' && c.url.endsWith('/connect/groups/g1') && c.body === JSON.stringify({ addCustomerIds: ['cus-3'] }))).toBe(true));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onChanged).toHaveBeenCalled();
  });

  it('mời ra khỏi nhóm: hỏi xác nhận rồi PATCH nhóm với removeMembers; không mời được chính mình và trưởng nhóm', async () => {
    const calls = mockFetch(info());
    render(<GroupPanel kind="staff" conversationId="g1" meId={ME} people={people} backend={backend} manageMembers />);
    await screen.findByText('Khách Hai');
    expect(screen.getAllByRole('button', { name: /ra khỏi nhóm/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Mời Khách Hai ra khỏi nhóm' }));
    const dialog = await screen.findByRole('dialog');
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mời ra' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH' && c.url.endsWith('/connect/groups/g1') && c.body === JSON.stringify({ removeMembers: [{ type: 'customer', id: OTHER }] }))).toBe(true));
  });
});
