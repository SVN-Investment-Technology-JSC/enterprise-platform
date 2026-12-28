import { CONNECT_DEFAULT_PERSONAL_SPACE_SETTINGS, isPersonalSpaceCode, type ConnectPersonalFriend, type ConnectPersonalHome } from '@enterprise-platform/contracts-connect';
import {
  canSeePost,
  clampInt,
  diaryBodyOf,
  diaryCommentOf,
  DiaryInputError,
  diaryVisibilityOf,
  friendRequestDecision,
  isDiaryImageType,
  isPersonalDirect,
  pairOf,
  PERSONAL_DIRECT_GROUP_SETTINGS,
  personalFriendInvitePath,
  personalGroupInvitePath,
  relayPurgeDue,
} from './connect-personal-logic.js';
import {
  connectRoutePath,
  patchPersonalSettings,
  PersonalAwareLimits,
  PersonalDeniedLimits,
  personalRouteAllowed,
  personalSettingsOf,
  PersonalSpaceRegistry,
} from './connect-personal-space.js';
import { resolvedShortCode } from './connect-invite-codes.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

describe('vùng Cá nhân — luật thuần', () => {
  it('cặp bạn bè có thứ tự, không cho tự kết bạn', () => {
    expect(pairOf(B, A)).toEqual({ low: A, high: B });
    expect(pairOf(A.toUpperCase(), B)).toEqual({ low: A, high: B });
    expect(() => pairOf(A, A)).toThrow();
  });

  it('lời mời kết bạn tôn trọng quyền riêng tư và không lộ ai chặn ai', () => {
    const base = { selfId: A, targetId: B, found: true, byPhone: true, targetPrivacy: { discoverableByPhone: true, friendRequests: 'everyone' as const }, blockedByMe: false, blockedByThem: false, alreadyFriends: false, theyAskedMe: false };
    expect(friendRequestDecision(base)).toBe('ok');
    // Không có tài khoản, tắt "cho tìm bằng số", không nhận lời mời, đã chặn mình: CÙNG kết quả.
    expect(friendRequestDecision({ ...base, found: false, targetId: null })).toBe('not_found');
    expect(friendRequestDecision({ ...base, targetPrivacy: { discoverableByPhone: false, friendRequests: 'everyone' } })).toBe('not_found');
    expect(friendRequestDecision({ ...base, targetPrivacy: { discoverableByPhone: true, friendRequests: 'nobody' } })).toBe('not_found');
    expect(friendRequestDecision({ ...base, blockedByThem: true })).toBe('not_found');
    // "Cho tìm bằng số" chỉ áp khi tìm bằng số (link/QR do chính người đó đưa thì không).
    expect(friendRequestDecision({ ...base, byPhone: false, targetPrivacy: { discoverableByPhone: false, friendRequests: 'everyone' } })).toBe('ok');
    expect(friendRequestDecision({ ...base, blockedByMe: true })).toBe('blocked_by_me');
    expect(friendRequestDecision({ ...base, alreadyFriends: true })).toBe('already_friends');
    expect(friendRequestDecision({ ...base, theyAskedMe: true })).toBe('accept_theirs');
    expect(friendRequestDecision({ ...base, targetId: A })).toBe('self');
  });

  it('nhật ký: riêng tư chỉ mình; cộng đồng chỉ bạn bè không chặn nhau; bài đã xoá không ai xem', () => {
    const post = { viewerId: B, authorId: A, visibility: 'community' as const, deleted: false, friends: true, blocked: false };
    expect(canSeePost(post)).toBe(true);
    expect(canSeePost({ ...post, visibility: 'private' })).toBe(false);
    expect(canSeePost({ ...post, friends: false })).toBe(false);
    expect(canSeePost({ ...post, blocked: true })).toBe(false);
    expect(canSeePost({ ...post, viewerId: A, visibility: 'private', friends: false })).toBe(true);
    expect(canSeePost({ ...post, viewerId: A, deleted: true })).toBe(false);
  });

  it('chế độ hiển thị mặc định theo quyền riêng tư, nội dung và bình luận được kiểm', () => {
    expect(diaryVisibilityOf(undefined, 'community')).toBe('community');
    expect(diaryVisibilityOf('private', 'community')).toBe('private');
    expect(() => diaryVisibilityOf('public', 'private')).toThrow(DiaryInputError);
    expect(diaryBodyOf('  Xin chào \r\n', false)).toBe('Xin chào');
    expect(diaryBodyOf('', true)).toBe('');
    expect(() => diaryBodyOf('   ', false)).toThrow(DiaryInputError);
    expect(() => diaryBodyOf('x'.repeat(5001), false)).toThrow(DiaryInputError);
    expect(() => diaryCommentOf('')).toThrow(DiaryInputError);
    expect(diaryCommentOf(' hay ')).toBe('hay');
    expect(isDiaryImageType('image/png')).toBe(true);
    expect(isDiaryImageType('application/pdf')).toBe(false);
  });

  it('tệp "chỉ lưu điện thoại": xoá khi quá hạn, hoặc mọi người nhận đã tải và đã qua thời gian chờ', () => {
    const now = new Date('2026-12-23T10:00:00Z');
    const later = new Date('2026-12-30T10:00:00Z');
    const old = new Date('2026-12-23T09:00:00Z');
    const fresh = new Date('2026-12-23T09:59:00Z');
    const grace = 15 * 60_000;
    expect(relayPurgeDue({ now: later, expiresAt: later, recipients: [A, B], downloads: new Map(), graceMs: grace })).toBe(true);
    expect(relayPurgeDue({ now, expiresAt: later, recipients: [A, B], downloads: new Map([[A, old]]), graceMs: grace })).toBe(false);
    expect(relayPurgeDue({ now, expiresAt: later, recipients: [A, B], downloads: new Map([[A, old], [B, old]]), graceMs: grace })).toBe(true);
    // Lượt tải cuối còn mới: chưa xoá (URL ký sẵn có thể đang tải dở).
    expect(relayPurgeDue({ now, expiresAt: later, recipients: [A, B], downloads: new Map([[A, old], [B, fresh]]), graceMs: grace })).toBe(false);
    // Không còn người nhận nào (đều đã rời): xoá.
    expect(relayPurgeDue({ now, expiresAt: later, recipients: [], downloads: new Map(), graceMs: grace })).toBe(true);
  });

  it('đường dẫn, chat 1-1 bạn bè, số nguyên trong khoảng', () => {
    expect(personalFriendInvitePath('abc')).toBe('/ca-nhan/moi/abc');
    expect(personalGroupInvitePath('abc')).toBe('/ca-nhan/nhom/abc');
    expect(isPersonalDirect(PERSONAL_DIRECT_GROUP_SETTINGS)).toBe(true);
    expect(isPersonalDirect({ joinApproval: true })).toBe(false);
    expect(isPersonalSpaceCode(' Ca-Nhan ')).toBe(true);
    expect(isPersonalSpaceCode('cty-a')).toBe(false);
    expect(clampInt(undefined, 50, 1, 100)).toBe(50);
    expect(clampInt('500', 50, 1, 100)).toBe(100);
    expect(clampInt('abc', 50, 1, 100)).toBe(50);
  });
});

describe('vùng Cá nhân — cấu hình Super admin', () => {
  it('thiếu khoá/sai kiểu → mặc định; bản vá ngoài khoảng → lỗi rõ', () => {
    expect(personalSettingsOf(null)).toEqual(CONNECT_DEFAULT_PERSONAL_SPACE_SETTINGS);
    expect(personalSettingsOf({ relayTtlDays: 3, friendLimit: 'x', enabled: false })).toMatchObject({ relayTtlDays: 3, friendLimit: 2000, enabled: false });
    expect(personalSettingsOf({ relayTtlDays: 0 }).relayTtlDays).toBe(7);
    const ok = patchPersonalSettings(CONNECT_DEFAULT_PERSONAL_SPACE_SETTINGS, { relayTtlDays: 14, unknown: 1 });
    expect(ok.problem).toBeNull();
    expect(ok.settings.relayTtlDays).toBe(14);
    expect(ok.settings).not.toHaveProperty('unknown');
    expect(patchPersonalSettings(CONNECT_DEFAULT_PERSONAL_SPACE_SETTINGS, { relayTtlDays: 365 }).problem).toMatch(/relayTtlDays/);
    expect(patchPersonalSettings(CONNECT_DEFAULT_PERSONAL_SPACE_SETTINGS, { enabled: 'yes' }).problem).toMatch(/enabled/);
  });
});

describe('vùng Cá nhân — cách ly thẻ và hạn mức', () => {
  it('thẻ cá nhân chỉ dùng được lõi chat và route personal/*', () => {
    for (const path of ['chat/conversations', 'chat/conversations/x/messages', 'chat/attachments/x/url', 'chat/conversations/x/invite-links', 'chat/conversations/x/events', 'personal/home', 'me', 'devices', 'auth/refresh', 'push/config']) {
      expect(personalRouteAllowed(path)).toBe(true);
    }
    for (const path of ['colleague-invites', 'colleagues', 'groups', 'groups/new-options', 'portal-orders', 'upgrade/request', 'identity/tenants', 'chat/conversations/x/erp-card', 'chat/conversations/x/linked-order', 'orders/x', 'account/me']) {
      expect(personalRouteAllowed(path)).toBe(false);
    }
    expect(connectRoutePath('/api/connect/v1/chat/conversations?x=1')).toBe('chat/conversations');
    expect(connectRoutePath('/api/connect/v1/personal/home')).toBe('personal/home');
  });

  const registry = (tenantId: string | null, enabled = true) => {
    const pool = { query: jest.fn(async () => ({ rows: [{ tenant_id: tenantId, settings: { enabled }, updated_at: new Date(), active: true }] })) };
    return new PersonalSpaceRegistry(pool as never, 60_000);
  };

  it('phía khách: vùng cá nhân không có hạn mức doanh nghiệp, chỉ có kênh chat và chỉ khi đang bật', async () => {
    const inner = { assertFeature: jest.fn(async () => undefined), assertWithin: jest.fn(async () => undefined) };
    const space = registry(A);
    const limits = new PersonalAwareLimits(inner, () => space);
    await expect(limits.assertFeature(A, 'feature.connect')).resolves.toBeUndefined();
    await expect(limits.assertFeature(A, 'feature.video_call')).rejects.toThrow();
    await limits.assertWithin(A, 'connect.storage_mb', 10);
    expect(inner.assertFeature).not.toHaveBeenCalled();
    expect(inner.assertWithin).not.toHaveBeenCalled();
    await limits.assertFeature(B, 'feature.connect');
    expect(inner.assertFeature).toHaveBeenCalledWith(B, 'feature.connect');
    const off = new PersonalAwareLimits(inner, () => registry(A, false));
    await expect(off.assertFeature(A, 'feature.connect')).rejects.toThrow();
  });

  it('phía nhân viên: vùng cá nhân luôn bị từ chối, doanh nghiệp đi thẳng vào hạn mức thật', async () => {
    const inner = { assertFeature: jest.fn(async () => undefined), assertWithin: jest.fn(async () => undefined) };
    const space = registry(A);
    const limits = new PersonalDeniedLimits(inner, () => space);
    await expect(limits.assertFeature(A.toUpperCase(), 'feature.connect')).rejects.toThrow();
    await expect(limits.assertWithin(A, 'x')).rejects.toThrow();
    await expect(limits.assertFeature(B, 'feature.connect')).resolves.toBeUndefined();
    const none = new PersonalDeniedLimits(inner, () => registry(null));
    await expect(none.assertFeature(A, 'feature.connect')).resolves.toBeUndefined();
  });

  it('DB chưa chạy 0037 → coi như chưa có vùng cá nhân', async () => {
    const pool = { query: jest.fn(async () => Promise.reject(Object.assign(new Error('missing'), { code: '42P01' }))) };
    const space = new PersonalSpaceRegistry(pool as never);
    expect(await space.tenantId()).toBeNull();
    expect(await space.isPersonal(A)).toBe(false);
  });

  it('mã gõ tay của nhóm ở vùng cá nhân được báo là personal_group', () => {
    expect(resolvedShortCode('ca-nhan', { tenant_id: A, invitation_id: B, kind: 'group', path_kind: 'nhom' }, 'ABC-7K2Q')).toMatchObject({ kind: 'personal_group', path: expect.stringContaining('/ca-nhan/nhom/') });
    expect(resolvedShortCode('cty-a', { tenant_id: A, invitation_id: B, kind: 'group', path_kind: 'nhom' }, 'ABC-7K2Q').kind).toBe('group');
    expect(resolvedShortCode('ca-nhan', { tenant_id: A, invitation_id: B, kind: 'friend', path_kind: 'moi' }, 'ABC-7K2Q')).toMatchObject({ kind: 'friend', path: expect.stringContaining('/ca-nhan/moi/') });
  });
});

describe('vùng Cá nhân — DTO không lộ dữ liệu', () => {
  it('bạn bè / trang chính không có số điện thoại hay trường nội bộ', () => {
    const friend: ConnectPersonalFriend = { id: A, displayName: 'Lan', avatarUrl: null, since: '2026-12-23T00:00:00.000Z', conversationId: B };
    const home: ConnectPersonalHome = { me: { id: A, displayName: 'Hùng', avatarUrl: null }, chats: [], unreadTotal: 0, incomingRequests: 0, friendCount: 1, relayTtlDays: 7 };
    for (const dto of [friend, home, home.me]) {
      const keys = Object.keys(dto);
      for (const banned of ['phone', 'phoneE164', 'identityId', 'assignedUserId', 'shareLevel', 'labels', 'notes', 'tenantId']) expect(keys).not.toContain(banned);
    }
  });
});
