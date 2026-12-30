import {
  CONNECT_DEFAULT_INVITE_GROUP_SETTINGS,
  CONNECT_STAFF_NOTICE_EVENT,
  eventReminderLabel,
  normalizeInviteGroupSettings,
  normalizeInviteVia,
  type ColleagueRequestView,
  type StaffColleagueRequestView,
} from '@enterprise-platform/contracts-connect';
import { parseConnectNotice } from '../push.js';
import { dueReminderOffsets, eventCardText, eventStartsAt, EventInputError, nextOccurrence, normalizeEventInput, parseTimeLabel, reminderText, sameDayInYear } from './connect-group-events-logic.js';
import { sweepConnectGroupEventReminders } from './connect-group-events-sweep.js';
import { eventViews, GroupEventStore, type GroupEventRow } from './connect-group-events.js';
import { customerRequestView, ConnectInviteGroups } from './connect-invite-groups.service.js';
import { branchOf, buildMemberTree, groupExtraSettings, inviterChain, memberKey, permissionSubset, type TraceMember } from './connect-invite-trace.js';
import { invitationOwner } from './connect-store.js';
import { MemoryRateStore } from './connect-rate-limiter.js';

const member = (type: 'staff' | 'customer', id: string, invitedBy: TraceMember['invitedBy'] = null, role: TraceMember['role'] = 'member', name = id): TraceMember => ({
  type, id, displayName: name, role, joinedAt: '2026-12-02T01:00:00.000Z', invitedBy, via: invitedBy ? 'link' : null,
});
const by = (kind: 'staff' | 'customer', id: string) => ({ kind, id });

describe('W3 · quyền người được mời là tập con quyền người mời', () => {
  it('chỉ cấp được quyền mình có; luôn có chat; duyệt chứng từ kéo theo xem đơn', () => {
    expect(permissionSubset(['chat'], ['chat'])).toEqual({ ok: true, granted: ['chat'], extra: [] });
    expect(permissionSubset(['orders.view'], ['chat'])).toMatchObject({ ok: false, extra: ['orders.view'] });
    expect(permissionSubset(['documents.approve'], ['chat', 'orders.view'])).toMatchObject({ ok: false, extra: ['documents.approve'] });
    expect(permissionSubset(['documents.approve'], ['documents.approve'])).toEqual({ ok: true, granted: ['chat', 'orders.view', 'documents.approve'], extra: [] });
    expect(permissionSubset(['lạ', 'orders.view'], ['orders.view'])).toEqual({ ok: true, granted: ['chat', 'orders.view'], extra: [] });
    expect(permissionSubset(undefined, [])).toEqual({ ok: true, granted: ['chat'], extra: [] });
  });
});

describe('W3 · cây người mời, gỡ cả nhánh, truy ngược người mời', () => {
  // Hùng (sáng lập) mời Lan (QR) và Tuấn (link); Tuấn mời Mai; Mai mời Nam; nhân viên Dũng thêm khách Vy.
  const members: TraceMember[] = [
    member('customer', 'hung', null, 'owner', 'Nguyễn Hùng'),
    member('customer', 'lan', by('customer', 'hung'), 'member', 'Trần Lan'),
    member('customer', 'tuan', by('customer', 'hung'), 'deputy', 'Phạm Tuấn'),
    member('customer', 'mai', by('customer', 'tuan'), 'member', 'Vũ Mai'),
    member('customer', 'nam', by('customer', 'mai'), 'member', 'Hoàng Nam'),
    member('staff', 'dung', null, 'member', 'KS. Dũng'),
    member('customer', 'vy', by('staff', 'dung'), 'member', 'Vy'),
  ];
  const names = (kind: string, id: string | null) => members.find((m) => m.type === kind && m.id === id)?.displayName ?? (kind === 'company_link' ? 'QR công ty' : '?');

  it('nhánh của Tuấn gồm Mai và Nam (đệ quy), không gồm chính Tuấn; người không mời ai thì nhánh rỗng', () => {
    expect(branchOf(memberKey('customer', 'tuan'), members).sort()).toEqual([memberKey('customer', 'mai'), memberKey('customer', 'nam')].sort());
    expect(branchOf(memberKey('customer', 'lan'), members)).toEqual([]);
    expect(branchOf(memberKey('customer', 'hung'), members)).toHaveLength(4);
  });

  it('dữ liệu vết lỗi có vòng lặp không làm treo', () => {
    const loop = [member('customer', 'a', by('customer', 'b')), member('customer', 'b', by('customer', 'a'))];
    expect(branchOf(memberKey('customer', 'a'), loop)).toEqual([memberKey('customer', 'b')]);
    expect(inviterChain(memberKey('customer', 'a'), loop, names)).toHaveLength(2);
  });

  it('truy ngược người mời: Nam ← Mai ← Tuấn ← Hùng', () => {
    expect(inviterChain(memberKey('customer', 'nam'), members, names).map((c) => c.name)).toEqual(['Vũ Mai', 'Phạm Tuấn', 'Nguyễn Hùng']);
    expect(inviterChain(memberKey('customer', 'hung'), members, names)).toEqual([]);
  });

  it('cây: người sáng lập ở đầu, nhóm "Do X mời (n)" theo thứ tự vào nhóm, đếm "mời thêm n người", chờ duyệt chỉ quản trị thấy', () => {
    const pending = [{ customerId: 'x', displayName: 'Chờ', requestedAt: '2026-12-03T00:00:00.000Z', invitedBy: by('customer', 'tuan'), via: 'link' as const }];
    const tree = buildMemberTree({ members, founder: { type: 'customer', id: 'hung' }, pending, names, canManage: true });
    expect(tree.total).toBe(7);
    expect(tree.founder).toMatchObject({ id: 'hung', founder: true, invitedCount: 2, role: 'owner' });
    expect(tree.groups.map((g) => `${g.inviter.name}(${g.members.length})`)).toEqual(['Nguyễn Hùng(2)', 'Phạm Tuấn(1)', 'Vũ Mai(1)', 'KS. Dũng(1)']);
    expect(tree.groups[0].members.find((m) => m.id === 'tuan')?.invitedCount).toBe(1);
    expect(tree.others.map((m) => m.id)).toEqual(['dung']);
    expect(tree.pending[0]).toMatchObject({ customerId: 'x', invitedBy: { name: 'Phạm Tuấn' } });
    expect(buildMemberTree({ members, founder: { type: 'customer', id: 'hung' }, pending, names, canManage: false }).pending).toEqual([]);
  });

  it('thiết lập thêm của nhóm đọc từ group_settings; thiếu = tắt', () => {
    expect(groupExtraSettings({ hideHistoryForNew: true, membersInvite: 1 })).toEqual({ hideHistoryForNew: true, archiveOnOrderClose: false, membersInvite: false });
    expect(groupExtraSettings(null)).toEqual({ hideHistoryForNew: false, archiveOnOrderClose: false, membersInvite: false });
  });
});

describe('W3 · người phụ trách của người vào bằng lời mời do KHÁCH tạo', () => {
  it('lời mời của khách không lấy mã khách làm người phụ trách', () => {
    expect(invitationOwner({ shared: false, assigned_user_id: null, created_by: 'customer-1', created_by_type: 'customer' })).toBeNull();
    expect(invitationOwner({ shared: false, assigned_user_id: 'staff-9', created_by: 'customer-1', created_by_type: 'customer' })).toBe('staff-9');
    expect(invitationOwner({ shared: false, assigned_user_id: null, created_by: 'staff-1', created_by_type: 'staff' })).toBe('staff-1');
    expect(invitationOwner({ shared: false, assigned_user_id: null, created_by: 'staff-1' })).toBe('staff-1');
    expect(invitationOwner({ shared: true, assigned_user_id: 'x', created_by: 'y', created_by_type: 'staff' })).toBeNull();
  });
  it('lối vào từ client: chỉ qr/code, còn lại là link', () => {
    expect(normalizeInviteVia('qr')).toBe('qr');
    expect(normalizeInviteVia('code')).toBe('code');
    expect(normalizeInviteVia('<script>')).toBe('link');
    expect(normalizeInviteVia(undefined)).toBe('link');
  });
});

describe('W3 · cấu hình theo công ty (không cứng trong code)', () => {
  it('mặc định như mẫu: 24 giờ, duyệt bật, cho khách mời và tạo nhóm', () => {
    expect(normalizeInviteGroupSettings({})).toEqual(CONNECT_DEFAULT_INVITE_GROUP_SETTINGS);
    expect(CONNECT_DEFAULT_INVITE_GROUP_SETTINGS).toMatchObject({ colleagueInviteDefaultHours: 24, colleagueApprovalDefault: true, customerColleagueInvite: true, customerCreateGroups: true, groupLinkDefaultHours: 168, groupLinkDefaultUses: 50 });
  });
  it('kẹp số vào khoảng hợp lệ, hạn mặc định không vượt hạn tối đa, bỏ khoá lạ, giữ phần không đổi', () => {
    const next = normalizeInviteGroupSettings({ colleagueInviteMaxHours: 48, colleagueInviteDefaultHours: 999, groupLinkMaxUses: 10, groupLinkDefaultUses: 50, customerGroupMaxMembers: -5, lạ: true, customerCreateGroups: 'có' });
    expect(next).toMatchObject({ colleagueInviteMaxHours: 48, colleagueInviteDefaultHours: 48, groupLinkMaxUses: 10, groupLinkDefaultUses: 10, customerGroupMaxMembers: 2, customerCreateGroups: true });
    expect('lạ' in next).toBe(false);
    expect(normalizeInviteGroupSettings({ customerColleagueInvite: false }, next).colleagueInviteMaxHours).toBe(48);
  });

  it('đợt 3: mặc định hiện người phụ trách, danh bạ rỗng; danh bạ chỉ nhận mã hợp lệ, bỏ trùng, giữ khi vá phần khác', () => {
    expect(CONNECT_DEFAULT_INVITE_GROUP_SETTINGS).toMatchObject({ customerSeesOwner: true, customerDirectory: { unitIds: [], userIds: [] } });
    const id = '11111111-1111-4111-8111-111111111111';
    const next = normalizeInviteGroupSettings({ customerSeesOwner: false, customerDirectory: { unitIds: [id, id.toUpperCase(), 'xấu', 5], userIds: 'không phải mảng' } });
    expect(next.customerSeesOwner).toBe(false);
    expect(next.customerDirectory).toEqual({ unitIds: [id], userIds: [] });
    const patched = normalizeInviteGroupSettings({ customerCreateGroups: false }, next);
    expect(patched.customerDirectory.unitIds).toEqual([id]);
    expect(patched.customerSeesOwner).toBe(false);
    // Cấu hình lưu trước đợt 3 (thiếu khoá) vẫn ra mặc định.
    expect(normalizeInviteGroupSettings({ customerCreateGroups: true }, { ...CONNECT_DEFAULT_INVITE_GROUP_SETTINGS, customerSeesOwner: undefined, customerDirectory: undefined } as never)).toMatchObject({ customerSeesOwner: true, customerDirectory: { unitIds: [], userIds: [] } });
  });
});

describe('W3 · sự kiện: giờ, lặp hàng năm, nhắc', () => {
  it('đọc nhãn giờ', () => {
    expect(parseTimeLabel('Buổi sáng – 08:30')).toEqual({ hour: 8, minute: 30 });
    expect(parseTimeLabel('Buổi sáng (8:30)')).toEqual({ hour: 8, minute: 30 });
    expect(parseTimeLabel('19h')).toEqual({ hour: 19, minute: 0 });
    expect(parseTimeLabel('7 giờ tối')).toEqual({ hour: 19, minute: 0 });
    expect(parseTimeLabel('Buổi chiều')).toEqual({ hour: 15, minute: 0 });
    expect(parseTimeLabel('')).toEqual({ hour: 9, minute: 0 });
    expect(parseTimeLabel('99:99')).toEqual({ hour: 9, minute: 0 });
  });
  it('giờ bắt đầu theo giờ Việt Nam (UTC+7)', () => {
    expect(eventStartsAt('2027-02-24', 'Buổi sáng – 08:30').toISOString()).toBe('2027-02-24T01:30:00.000Z');
    expect(() => eventStartsAt('2027-02-30', null)).toThrow(EventInputError);
  });
  it('lần kế tiếp: chưa tới thì giữ; đã qua và lặp thì sang năm; 29/02 thành 28/02 ở năm không nhuận', () => {
    const start = eventStartsAt('2026-03-15', '09:00');
    expect(nextOccurrence(start, false, new Date('2026-03-01T00:00:00Z'))).toEqual(start);
    expect(nextOccurrence(start, false, new Date('2026-04-01T00:00:00Z'))).toBeNull();
    expect(nextOccurrence(start, true, new Date('2026-04-01T00:00:00Z'))?.toISOString()).toBe('2027-03-15T02:00:00.000Z');
    expect(sameDayInYear(eventStartsAt('2028-02-29', '10:00'), 2029).toISOString()).toBe('2029-02-28T03:00:00.000Z');
  });
  it('nhắc đến hạn: đúng mốc, chưa gửi, không gửi nhắc đã lỡ trước lúc tạo, không gửi sau giờ diễn ra', () => {
    const at = new Date('2027-02-24T01:30:00.000Z');
    const created = new Date('2027-02-01T00:00:00.000Z');
    const oneDayBefore = new Date(at.getTime() - 1440 * 60_000 + 5_000);
    expect(dueReminderOffsets({ occurrenceAt: at, offsets: [1440, 60], now: oneDayBefore, notBefore: created, sent: new Set() })).toEqual([1440]);
    expect(dueReminderOffsets({ occurrenceAt: at, offsets: [1440, 60], now: oneDayBefore, notBefore: created, sent: new Set([1440]) })).toEqual([]);
    const lateCreate = new Date(at.getTime() - 120 * 60_000);
    expect(dueReminderOffsets({ occurrenceAt: at, offsets: [1440, 60], now: new Date(at.getTime() - 59 * 60_000), notBefore: lateCreate, sent: new Set() })).toEqual([60]);
    expect(dueReminderOffsets({ occurrenceAt: at, offsets: [1440, 60], now: new Date(at.getTime() + 1000), notBefore: created, sent: new Set() })).toEqual([]);
  });
  it('chữ nhắc, chữ thẻ, nhãn nhắc như mẫu', () => {
    expect(eventReminderLabel([60, 1440])).toBe('trước 1 ngày & 1 giờ');
    expect(eventReminderLabel([4320])).toBe('trước 3 ngày');
    expect(eventReminderLabel([])).toBeNull();
    const at = eventStartsAt('2027-02-24', 'Buổi sáng (8:30)');
    expect(eventCardText({ type: 'meetup', title: 'Gặp mặt lớp 12A', startsAt: at, timeLabel: 'Buổi sáng (8:30)' })).toBe('Gặp mặt lớp 12A · 24/02 · Buổi sáng (8:30)');
    expect(reminderText({ type: 'birthday', title: 'Sinh nhật Lan', timeLabel: null, place: 'Q.1' }, at, 4320)).toBe('Sinh nhật Lan · 24/02 · Q.1 (còn 3 ngày)');
  });
  it('chuẩn hoá dữ liệu tạo/sửa', () => {
    const now = new Date('2027-01-01T00:00:00Z');
    const input = normalizeEventInput({ type: 'meetup', title: '  Gặp mặt lớp 12A ', date: '2027-02-24', timeLabel: 'Buổi sáng – 08:30', place: 'Nhà hàng Hương Sen, Q.1', repeatYearly: true, rsvpEnabled: true, reminderMinutes: [60, 1440, 1440, 1, 999999], contributionEnabled: true }, undefined, now);
    expect(input).toMatchObject({ title: 'Gặp mặt lớp 12A', reminderMinutes: [1440, 60], repeatYearly: true, contributionEnabled: true });
    expect(() => normalizeEventInput({ type: 'lạ' as never, title: 'x', date: '2027-02-24' }, undefined, now)).toThrow('Loại sự kiện không hợp lệ.');
    expect(() => normalizeEventInput({ title: '', date: '2027-02-24' }, undefined, now)).toThrow('Tên sự kiện');
    expect(() => normalizeEventInput({ title: 'x', date: '2026-01-01' }, undefined, now)).toThrow('Ngày sự kiện đã qua.');
    expect(() => normalizeEventInput({ title: 'x', date: '2027-03-01', reminderMinutes: [10, 20, 30, 40, 50] }, undefined, now)).toThrow('Tối đa 4 lần nhắc.');
    // Sửa: ghép lên bản cũ, chỉ đổi trường gửi lên.
    const edited = normalizeEventInput({ place: null }, { ...input }, now);
    expect(edited).toMatchObject({ title: 'Gặp mặt lớp 12A', place: null, reminderMinutes: [1440, 60] });
  });
});

describe('W3 · DTO sự kiện', () => {
  const row: GroupEventRow = {
    id: 'e1', conversation_id: 'g1', type: 'birthday', title: 'Sinh nhật Lan', event_date: '2027-03-15', time_label: null, starts_at: new Date('2027-03-15T02:00:00Z'), next_at: new Date('2027-03-15T02:00:00Z'),
    place: null, repeat_yearly: true, rsvp_enabled: true, reminder_minutes: [4320], contribution_enabled: true, contribution_note: null, message_id: 'm1', created_by_type: 'customer', created_by: 'hung',
    created_at: new Date('2027-01-01T00:00:00Z'), updated_at: new Date('2027-01-01T00:00:00Z'), cancelled_at: null,
  };
  it('đếm RSVP và đã góp chỉ trong thành viên còn ở nhóm; "Gom quà: n/tổng"; quyền sửa', () => {
    const tallies = {
      rsvps: [
        { event_id: 'e1', participant_type: 'customer', participant_id: 'lan', response: 'yes' as const },
        { event_id: 'e1', participant_type: 'customer', participant_id: 'hung', response: 'maybe' as const },
        { event_id: 'e1', participant_type: 'customer', participant_id: 'da-roi', response: 'yes' as const },
      ],
      contributions: [{ event_id: 'e1', participant_type: 'customer', participant_id: 'lan' }],
    };
    const memberKeys = new Set(['customer:hung', 'customer:lan', 'staff:dung']);
    const [view] = eventViews([row], { viewer: { type: 'customer', id: 'lan' }, memberKeys, tallies, creatorName: () => 'Nguyễn Hùng', canManage: false });
    expect(view.rsvp).toEqual({ yes: 1, maybe: 1, no: 0, mine: 'yes' });
    expect(view.contribution).toEqual({ count: 1, total: 3, mine: true });
    expect(view).toMatchObject({ icon: 'cake', reminderLabel: 'trước 3 ngày', canEdit: false, createdBy: { kind: 'customer', name: 'Nguyễn Hùng' } });
    expect(eventViews([row], { viewer: { type: 'customer', id: 'hung' }, memberKeys, tallies, creatorName: () => 'x', canManage: false })[0].canEdit).toBe(true);
  });
  it('kho sự kiện từ chối tên schema lạ (chống chèn SQL khi W7 truyền kho khác)', () => {
    expect(() => new GroupEventStore('connect_schema; DROP')).toThrow();
    expect(new GroupEventStore('connect_platform_schema').schema).toBe('connect_platform_schema');
  });
});

describe('W3 · DTO phía khách không lộ thông tin nội bộ', () => {
  it('yêu cầu đồng nghiệp: bỏ người phụ trách và mã khách mời', () => {
    const staffView: StaffColleagueRequestView = {
      id: 'r1', accountId: 'a1', displayName: 'Hoàng Nam', invitedBy: { kind: 'customer', id: 'tuan', name: 'Phạm Tuấn' }, via: 'qr', permissions: ['chat'], status: 'pending',
      createdAt: '2026-12-02T00:00:00.000Z', decidedAt: null, inviterCustomerId: 'tuan', ownerUserId: 'staff-1', ownerName: 'Lan (Sales)',
    };
    const view: ColleagueRequestView = customerRequestView(staffView);
    const json = JSON.stringify(view);
    for (const key of ['ownerUserId', 'ownerName', 'inviterCustomerId', 'staff-1', 'Lan (Sales)']) expect(json).not.toContain(key);
    expect(Object.keys(view).sort()).toEqual(['accountId', 'createdAt', 'decidedAt', 'displayName', 'id', 'invitedBy', 'permissions', 'status', 'via']);
  });
  it('thông báo đẩy cho khách giữ loại event/invite (lạ → added)', () => {
    expect(parseConnectNotice({ conversationId: 'c', text: 'x', kind: 'event', customerRecipientIds: ['a'] })?.kind).toBe('event');
    expect(parseConnectNotice({ conversationId: 'c', text: 'x', kind: 'invite' })?.kind).toBe('invite');
    expect(parseConnectNotice({ conversationId: 'c', text: 'x', kind: 'lạ' })?.kind).toBe('added');
  });
});

describe('W3 · giới hạn tốc độ thao tác của khách', () => {
  it('vượt giới hạn thì 429; nhân viên không bị giới hạn ở đây', async () => {
    const groups = new ConnectInviteGroups({} as never, {} as never, new MemoryRateStore(), { 'colleague-invite': { limit: 2, windowSeconds: 60 } } as never);
    await groups.limit('colleague-invite', 't', { type: 'customer', id: 'a' });
    await groups.limit('colleague-invite', 't', { type: 'customer', id: 'a' });
    await expect(groups.limit('colleague-invite', 't', { type: 'customer', id: 'a' })).rejects.toMatchObject({ status: 429 });
    await groups.limit('colleague-invite', 't', { type: 'staff', id: 'a' });
    await groups.limit('colleague-invite', 't', { type: 'customer', id: 'b' });
  });
});

/** Pool giả cho bộ quét: trả dòng sự kiện theo câu truy vấn, ghi lại mọi câu đã chạy. */
function fakePool(events: Array<Record<string, unknown>>, options: { sent?: number[]; members?: Array<{ participant_type: string; participant_id: string }> } = {}) {
  const queries: Array<{ text: string; values: unknown[] }> = [];
  const client = {
    async query(text: string, values: unknown[] = []) {
      queries.push({ text, values });
      if (/FROM connect_schema\.group_events e JOIN/.test(text)) return { rows: events, rowCount: events.length };
      if (/SELECT offset_minutes FROM connect_schema\.group_event_reminders_sent/.test(text)) return { rows: (options.sent ?? []).map((o) => ({ offset_minutes: o })), rowCount: 0 };
      if (/FROM connect_schema\.participants p/.test(text)) return { rows: options.members ?? [], rowCount: 0 };
      return { rows: [], rowCount: 1 };
    },
    release() {
      /* không có kết nối thật để trả */
    },
  };
  return { pool: { connect: async () => client, query: client.query } as never, queries };
}

describe('W3 · bộ quét nhắc sự kiện (worker)', () => {
  const at = new Date('2027-02-24T01:30:00.000Z');
  const base = { id: 'e1', conversation_id: 'g1', type: 'meetup', title: 'Gặp mặt lớp 12A', time_label: 'Buổi sáng – 08:30', place: null, starts_at: at, next_at: at, repeat_yearly: false, reminder_minutes: [1440, 60], updated_at: new Date('2027-02-01T00:00:00Z'), group_title: 'Lớp 12A' };

  it('đến mốc 1 ngày: ghi đã gửi + connect.notice cho khách + connect.staff.notice cho nhân viên; người trả lời Không bị loại ở truy vấn', async () => {
    const { pool, queries } = fakePool([base], { members: [{ participant_type: 'customer', participant_id: 'lan' }, { participant_type: 'staff', participant_id: 'dung' }] });
    const result = await sweepConnectGroupEventReminders(pool, 'tenant-1', new Date(at.getTime() - 1440 * 60_000 + 10_000));
    expect(result).toEqual({ reminders: 1, rolled: 0 });
    expect(queries.some((q) => /INSERT INTO connect_schema\.group_event_reminders_sent/.test(q.text) && q.values[2] === 1440)).toBe(true);
    const outbox = queries.filter((q) => /INSERT INTO integration_schema\.outbox_events/.test(q.text)).map((q) => q.values[2]);
    expect(outbox).toEqual(['connect.notice', CONNECT_STAFF_NOTICE_EVENT]);
    const notice = JSON.parse(String(queries.find((q) => q.values[2] === 'connect.notice')?.values[3])) as { payload: { text: string; customerRecipientIds: string[]; kind: string } };
    expect(notice.payload).toMatchObject({ kind: 'event', customerRecipientIds: ['lan'] });
    expect(notice.payload.text).toContain('còn 1 ngày');
    expect(queries.some((q) => /response = 'no'/.test(q.text))).toBe(true);
    expect(queries[queries.length - 1].text).toBe('COMMIT');
  });

  it('mốc đã gửi thì không gửi lại; chưa tới mốc thì không gửi', async () => {
    const sentAlready = fakePool([base], { sent: [1440] });
    expect((await sweepConnectGroupEventReminders(sentAlready.pool, 't', new Date(at.getTime() - 1440 * 60_000 + 10_000))).reminders).toBe(0);
    const early = fakePool([base]);
    expect((await sweepConnectGroupEventReminders(early.pool, 't', new Date(at.getTime() - 2 * 1440 * 60_000))).reminders).toBe(0);
    expect(early.queries.some((q) => /outbox_events/.test(q.text))).toBe(false);
  });

  it('lần diễn ra đã qua: lặp hàng năm dời sang năm sau, không lặp thì kết thúc', async () => {
    const yearly = fakePool([{ ...base, repeat_yearly: true }]);
    expect((await sweepConnectGroupEventReminders(yearly.pool, 't', new Date(at.getTime() + 60_000))).rolled).toBe(1);
    const update = yearly.queries.find((q) => /UPDATE connect_schema\.group_events SET next_at/.test(q.text));
    expect((update?.values[1] as Date).toISOString()).toBe('2028-02-24T01:30:00.000Z');
    const once = fakePool([base]);
    await sweepConnectGroupEventReminders(once.pool, 't', new Date(at.getTime() + 60_000));
    expect(once.queries.find((q) => /UPDATE connect_schema\.group_events SET next_at/.test(q.text))?.values[1]).toBeNull();
  });

  it('worker ngừng lâu, lỡ cả hai mốc: chỉ gửi mốc gần nhất, đánh dấu cả hai', async () => {
    const { pool, queries } = fakePool([base], { members: [{ participant_type: 'customer', participant_id: 'lan' }] });
    const result = await sweepConnectGroupEventReminders(pool, 't', new Date(at.getTime() - 30 * 60_000));
    expect(result.reminders).toBe(1);
    expect(queries.filter((q) => /INSERT INTO connect_schema\.group_event_reminders_sent/.test(q.text)).map((q) => q.values[2])).toEqual([1440, 60]);
    const notice = JSON.parse(String(queries.find((q) => q.values[2] === 'connect.notice')?.values[3])) as { payload: { text: string } };
    expect(notice.payload.text).toContain('còn 1 giờ');
  });
});
