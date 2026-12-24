/** @jest-environment jsdom */
import type { ConnectGroupEventView, ConnectMemberTree, ConnectTreeMember } from '@enterprise-platform/contracts-connect';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ColleaguesSection } from './colleagues-section';
import { GroupEventCardView, GroupEventForm, groupEventIdOf } from './group-events';
import { GroupMemberTreeSheet, memberLine } from './group-member-tree';
import { InviteColleaguesSheet } from './invite-colleagues';
import { NewCustomerGroupSheet } from './new-customer-group';

// SearchableSelect (shared-ui) không có role combobox/option gốc; thay bằng <select> thật để test đọc được lựa chọn.
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  SearchableSelect: ({ options, value, disabled, onChange }: { options: { value: string; label: string; disabled?: boolean }[]; value?: string; disabled?: boolean; onChange?: (v: string) => void }) => (
    <select value={value} disabled={disabled} onChange={(e) => onChange?.(e.target.value)}>
      {options.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
    </select>
  ),
}));
jest.mock('./ui-parts', () => {
  const actual = jest.requireActual('./ui-parts');
  return { ...actual, useQr: (value?: string) => (value ? `data:image/png;base64,${encodeURIComponent(value)}` : undefined), copyText: jest.fn(async () => true) };
});
jest.mock('./connect-realtime', () => ({ useConnectRealtime: () => undefined }));

// SearchableSelect không mang nhãn gốc; tìm ô chọn theo một lựa chọn có trong nó.
const comboWith = (optionText: string): HTMLSelectElement =>
  screen.getAllByRole('combobox').find((c) => Array.from(c.querySelectorAll('option')).some((o) => o.textContent === optionText)) as HTMLSelectElement;

type Route = (url: string, method: string, body: unknown) => unknown;
function mockFetch(route: Route) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ url, method, body });
    const value = route(url, method, body);
    return { ok: true, status: value === undefined ? 204 : 200, json: async () => value } as Response;
  }) as unknown as typeof fetch;
  return calls;
}

const member = (over: Partial<ConnectTreeMember>): ConnectTreeMember => ({ id: 'x', type: 'customer', displayName: 'X', role: 'member', founder: false, invitedBy: null, via: null, joinedAt: '2026-12-02T03:00:00.000Z', invitedCount: 0, ...over });

describe('W3 · màn 5 "Mời đồng nghiệp"', () => {
  it('như mẫu: QR + link, Sao chép link, Chia sẻ Zalo / Email, quyền chỉ cấp được quyền mình có, Hết hạn 24 giờ, Duyệt trước khi vào Bật; duyệt người chờ', async () => {
    const calls = mockFetch((url, method) => {
      if (url.endsWith('/colleague-invites/options')) return { allowed: true, reason: null, companyName: 'Minh Phát', tenantName: 'ABC Logistics', myPermissions: ['chat', 'orders.view'], expiryOptions: [{ hours: 24, label: '24 giờ' }, { hours: 168, label: '7 ngày' }], defaultHours: 24, approvalDefault: true, approvalRequired: false, maxUses: 50 };
      if (url.endsWith('/colleague-invites') && method === 'POST') return { invite: { id: 'inv-1', codeHint: 'abcd', shortCode: '9XQ-2LMA', permissions: ['chat'], requireApproval: true, expiresAt: '2026-12-24T03:00:00.000Z', maxUses: 10, usedCount: 0, state: 'active', createdAt: '2026-12-23T03:00:00.000Z' }, code: 'CODE', path: '/abc/moi/CODE', shareText: 'Hùng mời bạn' };
      if (url.endsWith('/colleague-requests')) return [{ id: 'r1', accountId: 'a9', displayName: 'Hoàng Nam', invitedBy: { kind: 'customer', id: 'me', name: 'Nguyễn Hùng' }, via: 'qr', permissions: ['chat'], status: 'pending', createdAt: '2026-12-02T03:00:00.000Z', decidedAt: null }];
      if (url.includes('/colleague-requests/r1/approve')) return { id: 'r1', status: 'approved' };
      return undefined;
    });
    render(<InviteColleaguesSheet onClose={() => undefined} />);
    expect(await screen.findByText('Minh Phát')).toBeTruthy();
    await waitFor(() => expect(screen.getByAltText('QR mời đồng nghiệp')).toBeTruthy());
    expect(screen.getByText('Sao chép link')).toBeTruthy();
    expect(screen.getByText('Chia sẻ Zalo / Email')).toBeTruthy();
    expect(screen.getByText(/\/abc\/moi\/CODE/)).toBeTruthy();
    expect((screen.getByAltText('QR mời đồng nghiệp') as HTMLImageElement).src).toContain(encodeURIComponent('v=qr'));
    expect(screen.getByText('Mã mời:').textContent).toContain('9XQ-2LMA');
    const approve = screen.getByText('Phê duyệt chứng từ').closest('label')?.querySelector('input') as HTMLInputElement;
    expect(approve.disabled).toBe(true);
    expect((screen.getByText('Chỉ xem & chat').closest('label')?.querySelector('input') as HTMLInputElement).checked).toBe(true);
    expect(comboWith('7 ngày').value).toBe('24');
    expect(screen.getByText('Bật')).toBeTruthy();
    expect(calls.find((c) => c.method === 'POST' && c.url.endsWith('/colleague-invites'))?.body).toEqual({ permissions: ['chat'], expiresInHours: 24, requireApproval: true });
    // Đổi quyền → "Tạo mã mới": thu hồi mã cũ, tạo mã mới với quyền đã chọn.
    fireEvent.click(screen.getByText('Xem đơn hàng / hóa đơn'));
    fireEvent.click(await screen.findByText('Tạo mã mới với tuỳ chọn này'));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/colleague-invites/inv-1'))).toBe(true));
    await waitFor(() => expect(calls.filter((c) => c.method === 'POST' && c.url.endsWith('/colleague-invites')).pop()?.body).toEqual({ permissions: ['chat', 'orders.view'], expiresInHours: 24, requireApproval: true }));
    expect(await screen.findByText('Chờ duyệt: Hoàng Nam')).toBeTruthy();
    fireEvent.click(screen.getByText('[Duyệt]'));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/colleague-requests/r1/approve'))).toBe(true));
    expect(calls.every((c) => c.url.startsWith('/api/connect/v1/'))).toBe(true);
  });

  it('công ty tắt mời đồng nghiệp: hiện lý do, không tạo link', async () => {
    const calls = mockFetch((url) => (url.endsWith('/options') ? { allowed: false, reason: 'Doanh nghiệp chưa bật mời đồng nghiệp.', myPermissions: ['chat'], expiryOptions: [], defaultHours: 24 } : []));
    render(<InviteColleaguesSheet onClose={() => undefined} />);
    expect(await screen.findByText('Doanh nghiệp chưa bật mời đồng nghiệp.')).toBeTruthy();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });
});

describe('W3 · màn 6 "Nhóm mới"', () => {
  it('như mẫu: tên nhóm, Gắn với (tuỳ chọn) qua ô của W4, thành viên hai phía (nhân viên chọn sẵn), Mời thêm qua QR / link; gửi đúng dữ liệu', async () => {
    const calls = mockFetch((url, method) => {
      if (url.endsWith('/groups/new-options')) return { allowed: true, reason: null, tenantName: 'ABC', companyName: 'Minh Phát', staff: [{ id: 's1', displayName: 'Chị Lan – Sales' }, { id: 's2', displayName: 'Anh Tuấn – Kế toán' }], colleagues: [{ id: 'c2', displayName: 'Anh Bình', relation: 'same_company', joinedAt: null }], maxMembers: 100, canInvite: true };
      if (url.endsWith('/groups') && method === 'POST') return { id: 'g-new' };
      return undefined;
    });
    const onCreated = jest.fn();
    const onInviteMore = jest.fn();
    render(<NewCustomerGroupSheet meName="Anh Hùng" onClose={() => undefined} onCreated={onCreated} onInviteMore={onInviteMore}
      renderOrderPicker={({ onChange }) => <button type="button" onClick={() => onChange('order-1', 'SO-1042')}>Đơn SO-1042 ▾</button>} />);
    expect(await screen.findByText('Thành viên phía ABC')).toBeTruthy();
    expect(screen.getByText('Phía Minh Phát')).toBeTruthy();
    expect(screen.getByText('Anh Hùng (bạn)')).toBeTruthy();
    expect(screen.getByPlaceholderText('Tên nhóm: VD. Dự án kho Bình Dương')).toBeTruthy();
    expect(screen.getByText('Nhóm có thể: ẩn lịch sử cũ với người mới · lưu trữ khi đóng đơn')).toBeTruthy();
    fireEvent.click(screen.getByText('Mời thêm qua QR / link'));
    expect(onInviteMore).toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Tên nhóm'), { target: { value: 'Dự án kho Bình Dương' } });
    fireEvent.click(screen.getByLabelText('Chọn Anh Tuấn – Kế toán'));
    fireEvent.click(screen.getByLabelText('Chọn Anh Bình'));
    fireEvent.click(screen.getByText('Đơn SO-1042 ▾'));
    fireEvent.click(screen.getByText('Lưu trữ khi đóng đơn'));
    fireEvent.click(screen.getByText('Tạo'));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith({ id: 'g-new' }));
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ title: 'Dự án kho Bình Dương', staffIds: ['s1'], colleagueIds: ['c2'], crmOrderId: 'order-1', hideHistoryForNew: false, archiveOnOrderClose: true });
  });
});

describe('W3 · màn 24 "Thành viên & cây người mời"', () => {
  const tree: ConnectMemberTree = {
    total: 4,
    founder: member({ id: 'hung', displayName: 'Nguyễn Hùng', role: 'owner', founder: true, invitedCount: 2 }),
    groups: [
      { inviter: { kind: 'customer', id: 'hung', name: 'Nguyễn Hùng' }, members: [member({ id: 'lan', displayName: 'Trần Lan', via: 'qr', invitedBy: { kind: 'customer', id: 'hung', name: 'Nguyễn Hùng' } }), member({ id: 'tuan', displayName: 'Phạm Tuấn', role: 'deputy', via: 'link', invitedBy: { kind: 'customer', id: 'hung', name: 'Nguyễn Hùng' }, invitedCount: 1 })] },
      { inviter: { kind: 'customer', id: 'tuan', name: 'Phạm Tuấn' }, members: [member({ id: 'mai', displayName: 'Vũ Mai', via: 'link', joinedAt: null, invitedBy: { kind: 'customer', id: 'tuan', name: 'Phạm Tuấn' } })] },
    ],
    others: [],
    pending: [{ customerId: 'nam', displayName: 'Hoàng Nam', invitedBy: { kind: 'customer', id: 'tuan', name: 'Phạm Tuấn' }, via: 'link', requestedAt: '' }],
    canManage: true,
  };

  it('dòng phụ như mẫu', () => {
    expect(memberLine(tree.groups[0].members[0], 'hung')).toBe('Qua QR · 02/12');
    expect(memberLine(tree.groups[0].members[1], 'hung')).toBe('Qua link · 02/12 · mời thêm 1 người');
    expect(memberLine(tree.groups[1].members[0], 'hung')).toBe('Qua link của Tuấn');
  });

  it('người sáng lập, nhóm "Do X mời (n)", chờ duyệt có [Duyệt] [Từ chối], gỡ kèm cả nhánh, báo cáo spam', async () => {
    const calls = mockFetch((url, method) => {
      if (url.endsWith('/member-tree')) return tree;
      if (url.endsWith('/members/remove')) return { removed: [{ type: 'customer', id: 'tuan' }, { type: 'customer', id: 'mai' }] };
      if (url.includes('/report')) return { reportId: 'rep', inviterChain: [{ kind: 'customer', id: 'hung', name: 'Nguyễn Hùng' }] };
      if (url.includes('/join-requests/') && method === 'POST') return undefined;
      return undefined;
    });
    render(<GroupMemberTreeSheet side="customer" conversationId="g1" meId="hung" onClose={() => undefined} />);
    expect(await screen.findByText('Thành viên (4)')).toBeTruthy();
    expect(screen.getByText('Admin · Người sáng lập')).toBeTruthy();
    expect(screen.getByText('Do Hùng mời (2)')).toBeTruthy();
    expect(screen.getByText('Do Tuấn mời (1)')).toBeTruthy();
    expect(screen.getByText('Quản trị')).toBeTruthy();
    expect(screen.getByText('Chờ duyệt: Hoàng Nam')).toBeTruthy();
    expect(screen.getByText('Mời bởi Tuấn')).toBeTruthy();
    fireEvent.click(screen.getByText('[Duyệt]'));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/chat/conversations/g1/join-requests/nam/approve'))).toBe(true));
    fireEvent.click(screen.getByLabelText('Tuỳ chọn cho Phạm Tuấn'));
    fireEvent.click(screen.getByText(/Gỡ cả nhánh người Tuấn mời/));
    fireEvent.click(screen.getByText('Gỡ khỏi nhóm'));
    await waitFor(() => expect(calls.find((c) => c.url.endsWith('/members/remove'))?.body).toEqual({ memberType: 'customer', memberId: 'tuan', includeBranch: true }));
    expect(await screen.findByText('Đã gỡ 2 người khỏi nhóm.')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Tuỳ chọn cho Trần Lan'));
    fireEvent.change(screen.getByLabelText('Lý do báo cáo'), { target: { value: 'Quảng cáo' } });
    fireEvent.click(screen.getByText('Báo cáo spam'));
    expect(await screen.findByText(/Người mời: Nguyễn Hùng/)).toBeTruthy();
    expect(calls.find((c) => c.url.endsWith('/members/lan/report'))?.body).toEqual({ memberType: 'customer', reason: 'Quảng cáo' });
  });
});

describe('W3 · màn 22–23 sự kiện', () => {
  const event: ConnectGroupEventView = {
    id: 'e1', conversationId: 'g1', type: 'meetup', icon: 'handshake', title: 'Gặp mặt lớp 12A', date: '2027-02-24', timeLabel: 'Buổi sáng (8:30)', startsAt: '2027-02-24T01:30:00.000Z', nextAt: '2027-02-24T01:30:00.000Z',
    place: 'Nhà hàng Hương Sen, Q.1', repeatYearly: false, rsvpEnabled: true, reminderMinutes: [1440], reminderLabel: 'trước 1 ngày', contributionEnabled: false, contributionNote: null,
    rsvp: { yes: 18, maybe: 5, no: 3, mine: null }, contribution: { count: 0, total: 32, mine: false }, createdBy: { kind: 'customer', id: 'hung', name: 'Nguyễn Hùng' }, createdAt: '', cancelledAt: null, canEdit: true,
  };
  it('thẻ trong chat như mẫu: ngày · giờ, địa điểm, Tạo bởi · Nhắc, số RSVP, [Tham gia] [Có thể] [Không]; sinh nhật: lặp hàng năm, gom quà', () => {
    const onRsvp = jest.fn();
    const { rerender } = render(<GroupEventCardView event={event} onRsvp={onRsvp} />);
    expect(screen.getByText('Gặp mặt lớp 12A')).toBeTruthy();
    expect(screen.getByText('24/02')).toBeTruthy();
    expect(screen.getByText('Nhà hàng Hương Sen, Q.1')).toBeTruthy();
    expect(screen.getByText('Tạo bởi Hùng · Nhắc trước 1 ngày')).toBeTruthy();
    expect(screen.getByText('Tham gia 18')).toBeTruthy();
    fireEvent.click(screen.getByText('[Có thể]'));
    expect(onRsvp).toHaveBeenCalledWith('maybe');
    const onContribute = jest.fn();
    rerender(<GroupEventCardView event={{ ...event, type: 'birthday', icon: 'cake', title: 'Sinh nhật Lan', date: '2027-03-15', nextAt: '2027-03-15T02:00:00.000Z', repeatYearly: true, reminderLabel: 'trước 3 ngày', rsvpEnabled: false, contributionEnabled: true, contribution: { count: 12, total: 32, mine: false } }} onContribute={onContribute} />);
    expect(screen.getByText('Lặp hàng năm · nhắc trước 3 ngày')).toBeTruthy();
    expect(screen.getByText(/Gom quà: 12\/32 đã góp/)).toBeTruthy();
    fireEvent.click(screen.getByText('[Tôi đã góp]'));
    expect(onContribute).toHaveBeenCalledWith(true);
    expect(screen.queryByText('[Tham gia]')).toBeNull();
  });

  it('nhận ra tin hệ thống thẻ sự kiện', () => {
    expect(groupEventIdOf({ kind: 'system', systemEvent: { type: 'group.event', eventId: 'e1' } })).toBe('e1');
    expect(groupEventIdOf({ kind: 'system', systemEvent: { type: 'group.created' } })).toBeNull();
    expect(groupEventIdOf({ kind: 'text', systemEvent: { type: 'group.event', eventId: 'e1' } })).toBeNull();
  });

  it('màn "Sự kiện mới": loại, tên, ngày, thời gian, địa điểm, Lặp hàng năm, Cho phép RSVP, Nhắc trước 1 ngày & 1 giờ, Gom quỹ; bấm Đăng gửi đúng dữ liệu', async () => {
    const calls = mockFetch((url, method) => (method === 'POST' ? { ...event, id: 'e2' } : undefined));
    const onSaved = jest.fn();
    render(<GroupEventForm side="customer" conversationId="g1" onSaved={onSaved} onClose={() => undefined} />);
    for (const label of ['Sinh nhật', 'Gặp mặt', 'Tiệc', 'Du lịch', 'Khác']) expect(screen.getByText(label)).toBeTruthy();
    fireEvent.click(screen.getByText('Gặp mặt'));
    fireEvent.change(screen.getByPlaceholderText('Gặp mặt lớp 12A'), { target: { value: 'Gặp mặt lớp 12A' } });
    fireEvent.change(screen.getByLabelText('Ngày'), { target: { value: '2027-02-24' } });
    fireEvent.change(screen.getByPlaceholderText('Buổi sáng – 08:30'), { target: { value: 'Buổi sáng – 08:30' } });
    fireEvent.change(screen.getByPlaceholderText('Nhà hàng Hương Sen, Q.1'), { target: { value: 'Nhà hàng Hương Sen, Q.1' } });
    fireEvent.click(screen.getByText('Gom quỹ / chia tiền'));
    expect(comboWith('trước 1 ngày & 1 giờ').value).toBe('1d1h');
    fireEvent.click(screen.getByText('Đăng'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(calls[0]).toMatchObject({ url: '/api/connect/v1/chat/conversations/g1/events', method: 'POST' });
    expect(calls[0].body).toEqual({ type: 'meetup', title: 'Gặp mặt lớp 12A', date: '2027-02-24', timeLabel: 'Buổi sáng – 08:30', place: 'Nhà hàng Hương Sen, Q.1', repeatYearly: true, rsvpEnabled: true, reminderMinutes: [1440, 60], contributionEnabled: true });
  });
});

describe('W3 · Danh bạ › Đồng nghiệp', () => {
  it('liệt kê người cùng công ty kèm quan hệ, nút Mời đồng nghiệp; không có số điện thoại', async () => {
    mockFetch(() => ({ companyName: 'Minh Phát', canInvite: true, items: [{ id: 'c1', displayName: 'Anh Bình', relation: 'same_company', joinedAt: null }, { id: 'c2', displayName: 'Chị Hoa', relation: 'invited_by_me', joinedAt: null }] }));
    const onInvite = jest.fn();
    render(<ColleaguesSection onInvite={onInvite} />);
    expect(await screen.findByText('Đồng nghiệp · Minh Phát')).toBeTruthy();
    expect(screen.getByText('Cùng công ty')).toBeTruthy();
    expect(screen.getByText('Bạn mời')).toBeTruthy();
    fireEvent.click(screen.getByText('＋ Mời đồng nghiệp'));
    expect(onInvite).toHaveBeenCalled();
  });
});
