import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { Access, Viewer } from './connect-chat.service.js';
import type { ConnectDatabases } from './connect-deps.js';
import { cleanReminderTitle, ConnectReminders, isMissingReminderTable, type ReminderChatPort } from './connect-reminders.js';
import { customerReminderText, reminderRecipients } from './connect-reminders-logic.js';
import { sweepConnectReminders } from './connect-reminders-sweep.js';

const CONV = '11111111-1111-4111-8111-111111111111';
const GROUP = '22222222-2222-4222-8222-222222222222';
const STAFF: Viewer = { type: 'staff', id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Nhân viên A' };
const OTHER_STAFF: Viewer = { type: 'staff', id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Nhân viên B' };
const CUSTOMER: Viewer = { type: 'customer', id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', name: 'Khách C' };
const NOW = new Date('2026-12-29T03:00:00.000Z');
const LATER = '2026-12-29T05:30:45.000Z';

interface Row {
  id: string; conversation_id: string; message_id: string | null; title: string; remind_at: Date; anchor_at: Date; repeat: string; audience: string;
  created_by_type: 'staff' | 'customer'; created_by: string; created_by_name: string; fired_at: Date | null; done_at: Date | null; created_at: Date;
}

/** DB giả chỉ hiểu các câu lệnh của `ConnectReminders` (đủ để kiểm luật, không kiểm SQL). */
function fakeDb() {
  const rows: Row[] = [];
  const messages = new Map<string, { conversation_id: string; deleted_at: Date | null; kind: string }>();
  const query = async (sql: string, params: unknown[] = []) => {
    if (sql.startsWith('SELECT id FROM connect_schema.conversations')) return { rows: [] };
    if (sql.includes('count(*) AS n')) return { rows: [{ n: String(rows.filter((r) => r.conversation_id === params[0] && !r.done_at).length) }] };
    if (sql.startsWith('INSERT INTO connect_schema.reminders')) {
      const [id, conversation_id, message_id, title, anchor_at, remind_at, repeat, audience, created_by_type, created_by, created_by_name] = params as [string, string, string | null, string, Date, Date, string, string, 'staff' | 'customer', string, string];
      rows.push({ id, conversation_id, message_id, title, anchor_at, remind_at, repeat, audience, created_by_type, created_by, created_by_name, fired_at: null, done_at: null, created_at: new Date() });
      return { rows: [] };
    }
    if (sql.includes('FROM connect_schema.reminders') && sql.includes('WHERE conversation_id = $1 AND (audience')) {
      return { rows: rows.filter((r) => r.conversation_id === params[0] && (r.audience === 'ALL' || (r.created_by_type === params[1] && r.created_by === params[2]))) };
    }
    if (sql.startsWith('UPDATE connect_schema.reminders')) {
      const row = rows.find((r) => r.id === params[0]);
      if (row && sql.includes('done_at = now()')) row.done_at = new Date();
      if (row && sql.includes('done_at = NULL')) row.done_at = null;
      const title = /title = \$(\d+)/.exec(sql);
      if (row && title) row.title = params[Number(title[1]) - 1] as string;
      const audience = /audience = \$(\d+)/.exec(sql);
      if (row && audience) row.audience = params[Number(audience[1]) - 1] as string;
      return { rows: [] };
    }
    if (sql.startsWith('DELETE FROM connect_schema.reminders')) {
      const index = rows.findIndex((r) => r.id === params[0]);
      if (index >= 0) rows.splice(index, 1);
      return { rows: [] };
    }
    if (sql.includes('FROM connect_schema.reminders WHERE id = $1')) return { rows: rows.filter((r) => r.id === params[0]) };
    if (sql.includes('FROM connect_schema.messages')) {
      const m = messages.get(params[1] as string);
      return { rows: m && m.conversation_id === params[0] ? [{ id: params[1], ...m }] : [] };
    }
    throw new Error(`SQL lạ: ${sql}`);
  };
  const db = { query } as never;
  const databases: ConnectDatabases = { pool: async () => db, transaction: async (_tenant, work) => work(db) };
  return { rows, messages, databases };
}

/** Quyền vào hội thoại giả: `CONV` là hội thoại 1-1 (mọi viewer vào được), `GROUP` là nhóm (`admins` quản lý được). */
function port(options: { dissolved?: boolean; admins?: readonly string[]; outsiders?: readonly string[] } = {}): ReminderChatPort {
  return {
    access: async (_tenant, viewer, conversationId) => {
      if (options.outsiders?.includes(viewer.id)) throw new NotFoundException('Không tìm thấy hội thoại.');
      const kind = conversationId === GROUP ? 'group' : 'direct';
      return { conversation: { id: conversationId as string, kind, dissolved_at: options.dissolved ? new Date() : null }, role: null, admin: kind === 'group' && Boolean(options.admins?.includes(viewer.id)), member: true } as unknown as Access;
    },
    assertActive: (access) => {
      if (access.conversation.dissolved_at) throw new ForbiddenException('Nhóm đã giải tán');
    },
    privacy: { expired: async () => false },
  };
}

let seq = 0;
const ids = () => `dddddddd-dddd-4ddd-8ddd-${String(++seq).padStart(12, '0')}`;
const service = (db: ReturnType<typeof fakeDb>, p: ReminderChatPort = port()) => new ConnectReminders(db.databases, p, () => NOW, ids);

async function status(promise: Promise<unknown>): Promise<number | null> {
  const error = await promise.then(() => null, (e: { getStatus?: () => number }) => e);
  return error?.getStatus?.() ?? null;
}

describe('ConnectReminders (nhắc hẹn chat với khách)', () => {
  it('nội dung: gọn khoảng trắng, rỗng/ký tự điều khiển/quá dài là 400', () => {
    expect(cleanReminderTitle('  Gọi \n lại  ')).toBe('Gọi lại');
    expect(() => cleanReminderTitle('   ')).toThrow(BadRequestException);
    expect(() => cleanReminderTitle('a\u0007b')).toThrow(BadRequestException);
    expect(() => cleanReminderTitle('x'.repeat(201))).toThrow(BadRequestException);
    expect(isMissingReminderTable({ code: '42P01' })).toBe(true);
  });

  it('khách chỉ tạo "Nhắc tôi" (Cả cuộc 400); nhân viên tạo được cả cuộc; giờ làm tròn phút; tên người tạo lưu sẵn', async () => {
    const db = fakeDb();
    const reminders = service(db);
    expect(await status(reminders.create('t', CUSTOMER, CONV, { title: 'x', remindAt: LATER, audience: 'ALL' }))).toBe(400);
    const self = await reminders.create('t', CUSTOMER, CONV, { title: 'Thanh toán', remindAt: LATER });
    expect(self).toMatchObject({ audience: 'SELF', createdBy: CUSTOMER.id, createdByName: 'Khách C', canManage: true, remindAt: '2026-12-29T05:30:00.000Z' });
    const all = await reminders.create('t', STAFF, CONV, { title: 'Giao hàng', remindAt: LATER, audience: 'ALL', repeat: 'DAILY' });
    expect(all).toMatchObject({ audience: 'ALL', repeat: 'DAILY', canManage: true });
    expect(db.rows.map((r) => [r.created_by_type, r.audience])).toEqual([['customer', 'SELF'], ['staff', 'ALL']]);
    expect(await status(reminders.create('t', STAFF, CONV, { title: 'x', remindAt: '2026-12-29T02:00:00.000Z' }))).toBe(400);
    // Nhắc lặp với giờ gốc đã qua: lấy lần kế tiếp.
    const daily = await reminders.create('t', STAFF, CONV, { title: 'Hằng ngày', remindAt: '2026-12-28T01:00:00.000Z', repeat: 'DAILY' });
    expect(daily.remindAt).toBe('2026-12-30T01:00:00.000Z');
  });

  it('danh sách: nhắc riêng của người khác không lộ; khách thấy nhắc cả cuộc nhưng không quản lý được', async () => {
    const db = fakeDb();
    const reminders = service(db);
    const staffSelf = await reminders.create('t', STAFF, CONV, { title: 'Riêng', remindAt: LATER });
    const staffAll = await reminders.create('t', STAFF, CONV, { title: 'Chung', remindAt: LATER, audience: 'ALL' });
    const customerSelf = await reminders.create('t', CUSTOMER, CONV, { title: 'Của khách', remindAt: LATER });
    const seen = (await reminders.list('t', CUSTOMER, CONV)).reminders;
    expect(seen.map((r) => r.id).sort()).toEqual([staffAll.id, customerSelf.id].sort());
    expect(seen.find((r) => r.id === staffAll.id)?.canManage).toBe(false);
    expect((await reminders.list('t', OTHER_STAFF, CONV)).reminders.map((r) => r.id)).toEqual([staffAll.id]);
    // Sửa/xoá: nhắc riêng của người khác 404; nhắc cả cuộc của người khác 403; người tạo được.
    expect(await status(reminders.update('t', CUSTOMER, staffSelf.id, { done: true }))).toBe(404);
    expect(await status(reminders.update('t', CUSTOMER, staffAll.id, { done: true }))).toBe(403);
    expect(await status(reminders.remove('t', OTHER_STAFF, staffAll.id))).toBe(403);
    expect(await reminders.update('t', STAFF, staffAll.id, { done: true })).toMatchObject({ done: true });
    // Khách không đổi nhắc của mình sang cả cuộc.
    expect(await status(reminders.update('t', CUSTOMER, customerSelf.id, { audience: 'ALL' }))).toBe(400);
    await reminders.remove('t', CUSTOMER, customerSelf.id);
    expect(db.rows.some((r) => r.id === customerSelf.id)).toBe(false);
  });

  it('nhóm: nhân viên quản lý nhóm sửa được nhắc cả cuộc của người khác (không phải nhắc riêng); người ngoài nhóm 404; nhóm giải tán không tạo/sửa được nhưng xoá được', async () => {
    const db = fakeDb();
    const reminders = service(db, port({ admins: [OTHER_STAFF.id], outsiders: ['eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'] }));
    const all = await reminders.create('t', STAFF, GROUP, { title: 'Nghiệm thu', remindAt: LATER, audience: 'ALL' });
    const self = await reminders.create('t', STAFF, GROUP, { title: 'Riêng', remindAt: LATER });
    expect((await reminders.list('t', OTHER_STAFF, GROUP)).reminders.find((r) => r.id === all.id)?.canManage).toBe(true);
    expect(await reminders.update('t', OTHER_STAFF, all.id, { title: 'Nghiệm thu đợt 2' })).toMatchObject({ title: 'Nghiệm thu đợt 2' });
    expect(await status(reminders.update('t', OTHER_STAFF, self.id, { done: true }))).toBe(404);
    const outsider: Viewer = { type: 'staff', id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', name: 'Ngoài' };
    expect(await status(reminders.list('t', outsider, GROUP))).toBe(404);
    expect(await status(reminders.remove('t', outsider, all.id))).toBe(404);

    const dissolved = service(db, port({ dissolved: true }));
    expect(await status(dissolved.create('t', STAFF, GROUP, { title: 'x', remindAt: LATER }))).toBe(403);
    expect(await status(dissolved.update('t', STAFF, self.id, { title: 'y' }))).toBe(403);
    await dissolved.remove('t', STAFF, self.id);
  });

  it('"Nhắc về tin này": tin phải thuộc đúng hội thoại, chưa thu hồi, không phải tin hệ thống', async () => {
    const db = fakeDb();
    const reminders = service(db);
    const ok = 'ffffffff-ffff-4fff-8fff-000000000001';
    db.messages.set(ok, { conversation_id: CONV, deleted_at: null, kind: 'text' });
    db.messages.set('ffffffff-ffff-4fff-8fff-000000000002', { conversation_id: GROUP, deleted_at: null, kind: 'text' });
    db.messages.set('ffffffff-ffff-4fff-8fff-000000000003', { conversation_id: CONV, deleted_at: new Date(), kind: 'text' });
    db.messages.set('ffffffff-ffff-4fff-8fff-000000000004', { conversation_id: CONV, deleted_at: null, kind: 'system' });
    expect(await reminders.create('t', CUSTOMER, CONV, { title: 'Báo giá', remindAt: LATER, messageId: ok })).toMatchObject({ messageId: ok });
    for (const bad of ['ffffffff-ffff-4fff-8fff-000000000002', 'ffffffff-ffff-4fff-8fff-000000000003', 'ffffffff-ffff-4fff-8fff-000000000004', 'ffffffff-ffff-4fff-8fff-000000000009']) {
      expect(await status(reminders.create('t', CUSTOMER, CONV, { title: 'x', remindAt: LATER, messageId: bad }))).toBe(400);
    }
    expect(await status(reminders.create('t', CUSTOMER, CONV, { title: 'x', remindAt: LATER, messageId: 'khong-phai-uuid' }))).toBe(400);
  });

  it('chưa chạy migration 0087: danh sách rỗng, ghi trả 503', async () => {
    const missing = Object.assign(new Error('relation does not exist'), { code: '42P01' });
    const db = { query: async () => Promise.reject(missing) } as never;
    const databases: ConnectDatabases = { pool: async () => db, transaction: async (_t, work) => work(db) };
    const reminders = new ConnectReminders(databases, port(), () => NOW, ids);
    expect(await reminders.list('t', STAFF, CONV)).toEqual({ reminders: [] });
    expect(await status(reminders.create('t', STAFF, CONV, { title: 'x', remindAt: LATER }))).toBe(503);
  });
});

describe('reminderRecipients / customerReminderText', () => {
  const staffP = { type: 'staff' as const, id: 's1' };
  const custP = { type: 'customer' as const, id: 'c1' };
  it('"Nhắc tôi": chỉ người tạo; khách đã rời hay nhân viên đã rời nhóm thì không ai', () => {
    expect(reminderRecipients({ audience: 'SELF', creator: custP, kind: 'direct', participants: [custP], assignedUserId: 's9', peerStaffId: null })).toEqual({ staff: [], customers: ['c1'] });
    expect(reminderRecipients({ audience: 'SELF', creator: custP, kind: 'group', participants: [], assignedUserId: null, peerStaffId: null })).toEqual({ staff: [], customers: [] });
    expect(reminderRecipients({ audience: 'SELF', creator: staffP, kind: 'direct', participants: [custP], assignedUserId: null, peerStaffId: null })).toEqual({ staff: ['s1'], customers: [] });
    expect(reminderRecipients({ audience: 'SELF', creator: staffP, kind: 'group', participants: [custP], assignedUserId: null, peerStaffId: null })).toEqual({ staff: [], customers: [] });
  });
  it('"Cả cuộc": thành viên + người phụ trách / nhân viên của hội thoại riêng + người tạo (1-1); nhóm chỉ thành viên', () => {
    const direct = reminderRecipients({ audience: 'ALL', creator: staffP, kind: 'direct', participants: [custP, { type: 'staff', id: 's2' }], assignedUserId: 's3', peerStaffId: null });
    expect(direct.customers).toEqual(['c1']);
    expect([...direct.staff].sort()).toEqual(['s1', 's2', 's3']);
    const group = reminderRecipients({ audience: 'ALL', creator: staffP, kind: 'group', participants: [custP, { type: 'staff', id: 's2' }], assignedUserId: 's3', peerStaffId: null });
    expect(group).toEqual({ staff: ['s2'], customers: ['c1'] });
  });
  it('chữ cho khách', () => {
    expect(customerReminderText('Thanh toán', 'Lan', true)).toBe('Nhắc hẹn: Thanh toán');
    expect(customerReminderText('Giao hàng', 'Lan', false)).toBe('Nhắc hẹn từ Lan: Giao hàng');
  });
});

describe('sweepConnectReminders', () => {
  function fakePool(due: Array<Record<string, unknown>>, participants: Array<{ participant_type: string; participant_id: string }>, activeStaff: string[]) {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const client = {
      query: async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        if (sql.includes('FROM connect_schema.reminders r')) return { rows: due };
        if (sql.includes('FROM connect_schema.participants')) return { rows: participants };
        if (sql.includes('FROM core_schema.users')) return { rows: (params[0] as string[]).filter((id) => activeStaff.includes(id)).map((id) => ({ id })) };
        return { rows: [] };
      },
      release: jest.fn(),
    };
    return { pool: { connect: async () => client, query: client.query } as never, calls, client };
  }
  const base = {
    id: 'r1', conversation_id: CONV, message_id: null, title: 'Giao hàng', anchor_at: new Date('2026-12-28T01:00:00Z'), remind_at: new Date('2026-12-29T01:00:00Z'),
    repeat: 'NONE', audience: 'ALL', created_by_type: 'staff', created_by: 's1', created_by_name: 'Lan', kind: 'direct', conversation_title: null, customer_name: 'Anh Nam',
    assigned_user_id: 's3', peer_staff_id: null,
  };
  const events = (calls: Array<{ sql: string; params: unknown[] }>) =>
    calls.filter((c) => c.sql.includes('outbox_events')).map((c) => JSON.parse(c.params[3] as string) as { type: string; payload: Record<string, unknown> });

  it('"Cả cuộc": khách nhận connect.notice, nhân viên đang hoạt động nhận connect.staff.notice; dấu fired_at cùng giao dịch; nhắc lặp dời lịch', async () => {
    const { pool, calls, client } = fakePool([{ ...base, repeat: 'DAILY' }], [{ participant_type: 'customer', participant_id: 'c1' }], ['s1']);
    expect(await sweepConnectReminders(pool, 'tenant-1', NOW)).toEqual({ reminders: 1 });
    const sent = events(calls);
    expect(sent.map((e) => e.type)).toEqual(['connect.notice', 'connect.staff.notice']);
    expect(sent[0].payload).toMatchObject({ kind: 'reminder', text: 'Nhắc hẹn từ Lan: Giao hàng', customerRecipientIds: ['c1'] });
    expect(sent[1].payload).toMatchObject({ kind: 'reminder', title: 'Nhắc hẹn · Anh Nam', body: 'Giao hàng', recipientUserIds: ['s1'], actorUserId: null, deepLink: `/connect/${CONV}`, sourceKey: 'r1:2026-12-29T01:00:00.000Z' });
    const update = calls.find((c) => c.sql.startsWith('UPDATE connect_schema.reminders'));
    expect((update?.params[1] as Date).toISOString()).toBe('2026-12-30T01:00:00.000Z');
    expect(calls.map((c) => c.sql).filter((s) => s === 'BEGIN' || s === 'COMMIT')).toEqual(['BEGIN', 'COMMIT']);
    expect(client.release).toHaveBeenCalled();
  });

  it('"Nhắc tôi" của khách: chỉ khách đó; không ai nhận thì vẫn đánh dấu đã gửi và không đếm', async () => {
    const mine = fakePool([{ ...base, audience: 'SELF', created_by_type: 'customer', created_by: 'c1' }], [{ participant_type: 'customer', participant_id: 'c1' }], []);
    expect(await sweepConnectReminders(mine.pool, 't', NOW)).toEqual({ reminders: 1 });
    expect(events(mine.calls).map((e) => [e.type, e.payload['text']])).toEqual([['connect.notice', 'Nhắc hẹn: Giao hàng']]);
    const left = fakePool([{ ...base, audience: 'SELF', created_by_type: 'customer', created_by: 'c1' }], [], []);
    expect(await sweepConnectReminders(left.pool, 't', NOW)).toEqual({ reminders: 0 });
    expect(events(left.calls)).toEqual([]);
    expect(left.calls.some((c) => c.sql.startsWith('UPDATE connect_schema.reminders'))).toBe(true);
  });

  it('lỗi giữa chừng thì ROLLBACK', async () => {
    const { pool, calls, client } = fakePool([base], [], []);
    const original = client.query;
    client.query = async (sql: string, params: unknown[] = []) => {
      if (sql.startsWith('UPDATE')) throw new Error('mất kết nối');
      return original(sql, params);
    };
    await expect(sweepConnectReminders(pool, 't', NOW)).rejects.toThrow('mất kết nối');
    expect(calls.map((c) => c.sql)).toContain('ROLLBACK');
  });
});
