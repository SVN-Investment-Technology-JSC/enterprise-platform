import {
  applyPrefs,
  comparePinned,
  conversationMenuItems,
  isMutedNow,
  muteNote,
  muteUntil,
  showsUnread,
  unreadWeight,
  type ConversationMenuInput,
} from './conversation-prefs';

const NOW = new Date(2026, 11, 2, 14, 30, 0);

describe('muteUntil', () => {
  it('1 giờ và 4 giờ cộng từ bây giờ', () => {
    expect(Date.parse(muteUntil('1h', NOW) as string) - NOW.getTime()).toBe(3_600_000);
    expect(Date.parse(muteUntil('4h', NOW) as string) - NOW.getTime()).toBe(4 * 3_600_000);
  });
  it('"đến 8:00 sáng mai" là 8:00 ngày hôm sau theo giờ máy, kể cả khi đang sau nửa đêm', () => {
    const until = new Date(muteUntil('tomorrow', NOW) as string);
    expect([until.getDate(), until.getHours(), until.getMinutes()]).toEqual([3, 8, 0]);
    const lateNight = new Date(2026, 11, 2, 0, 20, 0);
    expect(new Date(muteUntil('tomorrow', lateNight) as string).getDate()).toBe(3);
  });
  it('"cho đến khi mở lại" là vô thời hạn (null)', () => {
    expect(muteUntil('forever', NOW)).toBeNull();
  });
});

describe('isMutedNow và muteNote', () => {
  it('chưa tắt thì không; tắt vô thời hạn thì luôn; có hạn thì tới hạn là tự bật lại', () => {
    expect(isMutedNow({ muted: false }, NOW)).toBe(false);
    expect(isMutedNow({ muted: true, mutedUntil: null }, NOW)).toBe(true);
    expect(isMutedNow({ muted: true, mutedUntil: new Date(NOW.getTime() + 1000).toISOString() }, NOW)).toBe(true);
    expect(isMutedNow({ muted: true, mutedUntil: new Date(NOW.getTime() - 1000).toISOString() }, NOW)).toBe(false);
  });
  it('chú thích: cùng ngày chỉ giờ, khác ngày kèm ngày/tháng, vô thời hạn', () => {
    expect(muteNote({ muted: true, mutedUntil: new Date(2026, 11, 2, 16, 5).toISOString() }, NOW)).toBe('đến 16:05');
    expect(muteNote({ muted: true, mutedUntil: new Date(2026, 11, 3, 8, 0).toISOString() }, NOW)).toBe('đến 03/12 08:00');
    expect(muteNote({ muted: true, mutedUntil: null }, NOW)).toBe('vô thời hạn');
  });
});

describe('comparePinned', () => {
  it('ghim lên trước, ghim sau đứng trên ghim trước, không ghim thì 0', () => {
    expect(comparePinned({ pinnedAt: '2026-12-02T01:00:00Z' }, {})).toBeLessThan(0);
    expect(comparePinned({}, { pinnedAt: '2026-12-02T01:00:00Z' })).toBeGreaterThan(0);
    expect(comparePinned({ pinnedAt: '2026-12-02T02:00:00Z' }, { pinnedAt: '2026-12-02T01:00:00Z' })).toBeLessThan(0);
    expect(comparePinned({ pinnedAt: null }, {})).toBe(0);
  });
});

describe('unreadWeight và showsUnread', () => {
  it('cuộc tắt thông báo không tính; chưa đọc tính theo số tin; đánh dấu chưa đọc tính 1', () => {
    expect(unreadWeight({ unread: 5, muted: true })).toBe(0);
    // Cuộc đang tắt chỉ tính tin nhắc đích danh (@tên, @all vượt qua việc tắt), không vượt số tin chưa đọc.
    expect(unreadWeight({ unread: 5, muted: true, mentions: 2 })).toBe(2);
    expect(unreadWeight({ unread: 1, muted: true, mentions: 3 })).toBe(1);
    expect(unreadWeight({ unread: 5, muted: false, mentions: 2 })).toBe(5);
    expect(unreadWeight({ unread: 5, muted: false })).toBe(5);
    expect(unreadWeight({ unread: 0, markedUnread: true, muted: false })).toBe(1);
    expect(unreadWeight({ unread: 0, markedUnread: true, muted: true })).toBe(0);
    expect(unreadWeight({ unread: 0, muted: false })).toBe(0);
  });
  it('dòng in đậm khi có tin chưa đọc hoặc đã đánh dấu', () => {
    expect(showsUnread({ unread: 0 })).toBe(false);
    expect(showsUnread({ unread: 0, markedUnread: true })).toBe(true);
    expect(showsUnread({ unread: 2 })).toBe(true);
  });
});

describe('applyPrefs', () => {
  const base = { muted: false, mutedUntil: null, pinnedAt: null, markedUnread: false };
  it('ghim và bỏ ghim', () => {
    expect(applyPrefs(base, { pinned: true }, NOW).pinnedAt).toBe(NOW.toISOString());
    expect(applyPrefs({ ...base, pinnedAt: 'x' }, { pinned: false }).pinnedAt).toBeNull();
  });
  it('tắt thông báo có hạn, bật lại xoá hạn; không đụng các trường khác', () => {
    const muted = applyPrefs(base, { muted: true, mutedUntil: 'T' });
    expect(muted).toMatchObject({ muted: true, mutedUntil: 'T', pinnedAt: null });
    expect(applyPrefs(muted, { muted: false })).toMatchObject({ muted: false, mutedUntil: null });
    expect(applyPrefs(base, { markedUnread: true }).markedUnread).toBe(true);
  });
});

describe('conversationMenuItems', () => {
  const input = (over: Partial<ConversationMenuInput> = {}): ConversationMenuInput => ({
    pinned: false,
    unread: false,
    muted: false,
    canAddToGroup: true,
    canDelete: true,
    now: NOW,
    onPin: jest.fn(),
    onMarkUnread: jest.fn(),
    onAddToGroup: jest.fn(),
    onMute: jest.fn(),
    onUnmute: jest.fn(),
    onHide: jest.fn(),
    onDelete: jest.fn(),
    ...over,
  });
  const labels = (over: Partial<ConversationMenuInput> = {}) => conversationMenuItems(input(over)).map((item) => item.label);

  it('mọi mục có biểu tượng bên trái như menu tin nhắn; mục riêng tự đặt biểu tượng thì giữ', () => {
    const own = { id: 'assign', label: 'Chuyển phụ trách', icon: 'X' };
    const items = conversationMenuItems(input({ pinned: true, unread: true, onRename: jest.fn(), onLeave: jest.fn(), onDissolve: jest.fn(), onClearHistory: jest.fn(), extraItems: [own] }));
    for (const item of items) expect(item.icon).toBeTruthy();
    expect(items.find((item) => item.id === 'assign')?.icon).toBe('X');
  });
  it('chat 1-1: đủ 6 mục theo thứ tự của Zalo (không Phân loại, Báo xấu)', () => {
    expect(labels()).toEqual(['Ghim hội thoại', 'Đánh dấu chưa đọc', 'Thêm vào nhóm', 'Tắt thông báo', 'Ẩn trò chuyện', 'Xoá hội thoại']);
  });
  it('nhóm: có mục Đổi tên nhóm ngay sau Đánh dấu chưa đọc; chọn gọi onRenameGroup', () => {
    const onRenameGroup = jest.fn();
    const items = conversationMenuItems(input({ canAddToGroup: false, onRenameGroup }));
    expect(items.map((item) => item.label)).toEqual(['Ghim hội thoại', 'Đánh dấu chưa đọc', 'Đổi tên nhóm', 'Tắt thông báo', 'Ẩn trò chuyện', 'Xoá hội thoại']);
    items.find((item) => item.id === 'rename-group')?.onSelect?.();
    expect(onRenameGroup).toHaveBeenCalled();
  });
  it('chuẩn mục 4: đủ mục theo đúng thứ tự (1-1 / nhóm / chủ nhóm), mục riêng sau Ẩn trò chuyện, nhóm đỏ sau một vạch', () => {
    const direct = conversationMenuItems(input({ onRename: jest.fn(), onClearHistory: jest.fn(), extraItems: [{ id: 'assign', label: 'Chuyển phụ trách' }] }));
    expect(direct.map((item) => item.label)).toEqual([
      'Ghim hội thoại',
      'Đánh dấu chưa đọc',
      'Đổi tên gợi nhớ',
      'Thêm vào nhóm',
      'Tắt thông báo',
      'Ẩn trò chuyện',
      'Chuyển phụ trách',
      'Xoá lịch sử trò chuyện',
      'Xoá hội thoại',
    ]);
    expect(direct.filter((item) => item.separatorBefore).map((item) => item.label)).toEqual(['Xoá lịch sử trò chuyện']);
    expect(direct.filter((item) => item.danger).map((item) => item.label)).toEqual(['Xoá lịch sử trò chuyện', 'Xoá hội thoại']);
    const owner = conversationMenuItems(input({ canAddToGroup: false, onRenameGroup: jest.fn(), onClearHistory: jest.fn(), onLeave: jest.fn(), onDissolve: jest.fn() }));
    expect(owner.map((item) => item.label)).toEqual([
      'Ghim hội thoại',
      'Đánh dấu chưa đọc',
      'Đổi tên nhóm',
      'Tắt thông báo',
      'Ẩn trò chuyện',
      'Xoá lịch sử trò chuyện',
      'Rời nhóm',
      'Giải tán nhóm',
      'Xoá hội thoại',
    ]);
    // Thành viên thường: không có Giải tán nhóm.
    expect(labels({ canAddToGroup: false, onLeave: jest.fn() }).slice(-2)).toEqual(['Rời nhóm', 'Xoá hội thoại']);
  });
  it('trao đổi công việc: "Xem chi tiết" là mục riêng sau Ẩn trò chuyện', () => {
    expect(labels({ canAddToGroup: false, onOpenDetail: jest.fn(), detailLabel: 'Xem chi tiết công việc' })).toEqual([
      'Ghim hội thoại',
      'Đánh dấu chưa đọc',
      'Tắt thông báo',
      'Ẩn trò chuyện',
      'Xem chi tiết công việc',
      'Xoá hội thoại',
    ]);
  });
  it('nhãn đổi theo trạng thái: bỏ ghim, đã đọc, bật thông báo', () => {
    expect(labels({ pinned: true, unread: true, muted: true })).toEqual(['Bỏ ghim hội thoại', 'Đánh dấu đã đọc', 'Thêm vào nhóm', 'Bật thông báo', 'Ẩn trò chuyện', 'Xoá hội thoại']);
  });
  it('công việc: không có Thêm vào nhóm; cuộc chung: không ghim, không xoá', () => {
    expect(labels({ canAddToGroup: false })).not.toContain('Thêm vào nhóm');
    expect(labels({ canPin: false, canDelete: false })).toEqual(['Đánh dấu chưa đọc', 'Thêm vào nhóm', 'Tắt thông báo', 'Ẩn trò chuyện']);
  });
  it('tắt thông báo có 4 lựa chọn; chọn gọi onMute với hạn tương ứng', () => {
    const onMute = jest.fn();
    const mute = conversationMenuItems(input({ onMute })).find((item) => item.id === 'mute')!;
    expect(mute.children!.map((item) => item.label)).toEqual(['1 giờ', '4 giờ', 'Đến 8 giờ sáng', 'Cho đến khi bật lại']);
    mute.children![0]!.onSelect!();
    mute.children![3]!.onSelect!();
    expect(onMute).toHaveBeenNthCalledWith(1, new Date(NOW.getTime() + 3_600_000).toISOString());
    expect(onMute).toHaveBeenNthCalledWith(2, null);
  });
  it('Xoá hội thoại là mục nguy hiểm, có đường kẻ phân cách', () => {
    const del = conversationMenuItems(input()).at(-1)!;
    expect(del).toMatchObject({ id: 'delete', danger: true, separatorBefore: true });
  });
  it('nơi dùng truyền thêm Xoá lịch sử / Rời nhóm / Giải tán nhóm (hội thoại khách): gom vào nhóm nguy hiểm cuối menu, một đường kẻ trước mục đầu', () => {
    const onClearHistory = jest.fn();
    const onLeave = jest.fn();
    const onDissolve = jest.fn();
    const items = conversationMenuItems(input({ canAddToGroup: false, onClearHistory, onLeave, onDissolve }));
    expect(items.map((item) => item.label)).toEqual(['Ghim hội thoại', 'Đánh dấu chưa đọc', 'Tắt thông báo', 'Ẩn trò chuyện', 'Xoá lịch sử trò chuyện', 'Rời nhóm', 'Giải tán nhóm', 'Xoá hội thoại']);
    const danger = items.slice(4);
    expect(danger.every((item) => item.danger)).toBe(true);
    expect(danger.map((item) => Boolean(item.separatorBefore))).toEqual([true, false, false, false]);
    danger[0].onSelect?.();
    danger[1].onSelect?.();
    danger[2].onSelect?.();
    expect(onClearHistory).toHaveBeenCalled();
    expect(onLeave).toHaveBeenCalled();
    expect(onDissolve).toHaveBeenCalled();
  });
});
