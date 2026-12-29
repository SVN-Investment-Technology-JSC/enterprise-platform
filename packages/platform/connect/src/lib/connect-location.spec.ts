import { CONNECT_CONVERSATION_CHANGED_EVENT } from '@enterprise-platform/contracts-connect';
import { BadRequestException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { Access, Viewer } from './connect-chat.service.js';
import type { ConnectDatabases } from './connect-deps.js';
import { connectLocationView, ConnectLocations, isMissingPointsTable, prepareConnectLocation, type LocationChatPort } from './connect-location.js';

const CONV = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_CONV = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MSG = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const customer: Viewer = { type: 'customer', id: '11111111-1111-4111-8111-111111111111', name: 'Anh Nam' };
const otherCustomer: Viewer = { type: 'customer', id: '33333333-3333-4333-8333-333333333333', name: 'Chị Hoa' };
const staff: Viewer = { type: 'staff', id: '22222222-2222-4222-8222-222222222222', name: 'Lan' };
const T0 = new Date('2026-12-29T08:00:00.000Z');

interface Message {
  conversation_id: string;
  sender_type: 'staff' | 'customer';
  sender_id: string;
  deleted_at: Date | null;
  location_meta: Record<string, unknown> | null;
  created_at: Date;
}

/** DB giả: đủ các câu SQL của `connect-location.ts` (khoá tin, lưu vị trí, điểm hành trình, thành viên, outbox). */
function fakeDb(message: Message, options: { pointsTable?: boolean } = {}) {
  const points: Array<{ seq: number; lat: number; lng: number; accuracy: number | null; recorded_at: Date }> = [];
  const outbox: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const pointsTable = options.pointsTable ?? true;
  const missing = () => Object.assign(new Error('relation "connect_schema.location_points" does not exist'), { code: '42P01' });
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('FROM connect_schema.messages WHERE id = $1 FOR UPDATE')) return { rows: params[0] === MSG ? [message] : [] };
    if (sql.startsWith('UPDATE connect_schema.messages SET location_meta')) {
      message.location_meta = JSON.parse(params[1] as string);
      return { rows: [] };
    }
    if (sql.includes("to_regclass('connect_schema.location_points')")) return { rows: [{ ready: pointsTable }] };
    if (sql.includes('connect_schema.location_points')) {
      if (!pointsTable) throw missing();
      if (sql.startsWith('SELECT seq')) {
        const last = points[points.length - 1];
        return { rows: last ? [last] : [] };
      }
      if (sql.startsWith('SELECT lat')) return { rows: points };
      if (sql.startsWith('INSERT')) {
        const seq = sql.includes('VALUES ($1, 0,') ? 0 : (params[1] as number);
        const offset = sql.includes('VALUES ($1, 0,') ? 0 : 1;
        points.push({ seq, lat: params[1 + offset] as number, lng: params[2 + offset] as number, accuracy: params[3 + offset] as number | null, recorded_at: new Date(params[4 + offset] as string) });
        return { rows: [] };
      }
    }
    if (sql.includes('FROM connect_schema.conversation_members') || sql.includes('participant_type')) {
      return { rows: [{ participant_type: 'customer', participant_id: customer.id, role: 'member', display_name: 'Anh Nam' }, { participant_type: 'staff', participant_id: staff.id, role: 'member', display_name: null }] };
    }
    if (sql.includes('integration_schema.outbox_events')) {
      const event = JSON.parse(params[3] as string) as { type: string; payload: Record<string, unknown> };
      outbox.push({ type: event.type, payload: event.payload });
      return { rows: [] };
    }
    if (sql.includes('FROM connect_schema.messages WHERE id = $1')) return { rows: [{ id: MSG, ...message }] };
    throw new Error(`SQL chưa giả lập: ${sql}`);
  });
  return { query, points, outbox };
}

function setup(message: Partial<Message> = {}, options: { pointsTable?: boolean; dissolved?: boolean; canAccess?: (viewer: Viewer) => boolean; expired?: boolean } = {}) {
  const row: Message = { conversation_id: CONV, sender_type: 'customer', sender_id: customer.id, deleted_at: null, location_meta: null, created_at: T0, ...message };
  const db = fakeDb(row, options);
  const databases = { pool: async () => db, transaction: async (_t: string, work: (client: unknown) => Promise<unknown>) => work(db) } as unknown as ConnectDatabases;
  const chat: LocationChatPort = {
    access: async (_tenant, viewer, conversationId) => {
      if (options.canAccess && !options.canAccess(viewer)) throw new NotFoundException('Không tìm thấy hội thoại.');
      return { conversation: { id: conversationId as string, kind: 'group', dissolved_at: options.dissolved ? T0 : null }, role: null, admin: false, member: true } as unknown as Access;
    },
    assertActive: (access) => {
      if (access.conversation.dissolved_at) throw new ForbiddenException('Nhóm đã giải tán');
    },
    messageViews: async (_tenant, _viewer, rows) => rows.map((r) => ({ id: (r as { id: string }).id, location: connectLocationView(row.location_meta as never, row.created_at, clock.now) })) as never,
    privacy: { expired: async () => options.expired ?? false },
  };
  const clock = { now: new Date(T0) };
  const service = new ConnectLocations(databases, chat, () => clock.now);
  return { service, db, row, clock };
}

const liveMeta = (minutes = 15) => prepareConnectLocation({ lat: 21.0285, lng: 105.8542, accuracy: 12, label: 'Kho Gia Lâm', liveMinutes: minutes }, '', T0).stored;

describe('dựng vị trí gửi kèm tin (luật như chat nội bộ)', () => {
  it('vị trí tĩnh: không hạn, chữ dự phòng có link bản đồ, giữ chữ đã gõ ở dòng đầu', () => {
    const prepared = prepareConnectLocation({ lat: 21.0285, lng: 105.8542, label: 'Cổng chính' }, 'Em đứng đây', T0);
    expect(prepared.live).toBe(false);
    expect(prepared.stored.liveUntil).toBeNull();
    expect(prepared.body.split('\n')[0]).toBe('Em đứng đây');
    expect(prepared.body).toContain('Vị trí: Cổng chính');
    expect(prepared.body).toContain('https://www.google.com/maps?q=21.028500,105.854200');
  });
  it('trực tiếp chỉ 15 / 60 / 480 phút; hạn tính từ lúc gửi', () => {
    for (const minutes of [15, 60, 480]) {
      const prepared = prepareConnectLocation({ lat: 10, lng: 106, liveMinutes: minutes }, '', T0);
      expect(prepared.live).toBe(true);
      expect(Date.parse(prepared.stored.liveUntil as string) - T0.getTime()).toBe(minutes * 60_000);
      expect(prepared.body.startsWith('Vị trí trực tiếp')).toBe(true);
    }
    expect(() => prepareConnectLocation({ lat: 10, lng: 106, liveMinutes: 30 }, '', T0)).toThrow(BadRequestException);
    expect(() => prepareConnectLocation({ lat: 10, lng: 106, liveMinutes: 100_000 }, '', T0)).toThrow(BadRequestException);
  });
  it('toạ độ sai, nhãn quá dài: 400', () => {
    expect(() => prepareConnectLocation({ lat: 91, lng: 0 }, '', T0)).toThrow(BadRequestException);
    expect(() => prepareConnectLocation({ lat: Number.NaN, lng: 0 }, '', T0)).toThrow(BadRequestException);
    expect(() => prepareConnectLocation({ lat: 0, lng: 0, label: 'x'.repeat(121) }, '', T0)).toThrow(BadRequestException);
  });
});

describe('dạng gửi cho giao diện', () => {
  it('tin tĩnh cũ (trước 0088, chỉ toạ độ + nhãn): lấy giờ tạo tin, không trực tiếp', () => {
    expect(connectLocationView({ lat: 1, lng: 2, accuracy: null, label: 'A' }, T0, T0)).toEqual({
      lat: 1, lng: 2, accuracy: null, label: 'A', startedAt: T0.toISOString(), updatedAt: T0.toISOString(), liveUntil: null, endedAt: null, live: false, distanceMeters: 0,
    });
  });
  it('trực tiếp: còn hạn thì live; quá hạn tự hết (không cần job quét); đã dừng thì hết', () => {
    const meta = liveMeta(15);
    expect(connectLocationView(meta, T0, new Date(T0.getTime() + 14 * 60_000)).live).toBe(true);
    expect(connectLocationView(meta, T0, new Date(T0.getTime() + 15 * 60_000)).live).toBe(false);
    expect(connectLocationView({ ...meta, endedAt: T0.toISOString() }, T0, T0).live).toBe(false);
  });
});

describe('cập nhật vị trí trực tiếp', () => {
  it('người gửi cập nhật khi còn hạn: lưu toạ độ, cộng quãng đường, ghi điểm hành trình, báo các bên tải lại (khách nhận qua phòng riêng)', async () => {
    const { service, db, row, clock } = setup({ location_meta: liveMeta() as never });
    clock.now = new Date(T0.getTime() + 30_000);
    await expect(service.update('t1', customer, CONV, MSG, { lat: 21.0295, lng: 105.8542, accuracy: 8 })).resolves.toEqual({ live: true });
    expect(row.location_meta).toMatchObject({ lat: 21.0295, accuracy: 8, updatedAt: clock.now.toISOString() });
    expect((row.location_meta as { distanceMeters: number }).distanceMeters).toBeGreaterThan(100);
    expect(db.points).toHaveLength(1);
    expect(db.outbox).toEqual([{ type: CONNECT_CONVERSATION_CHANGED_EVENT, payload: expect.objectContaining({ conversationId: CONV, change: 'message', actorType: 'customer', customerRecipientIds: [customer.id] }) }]);
  });
  it('đến quá dày (< 5 giây): bỏ qua êm, không ghi, không báo', async () => {
    const { service, db } = setup({ location_meta: liveMeta() as never });
    await expect(service.update('t1', customer, CONV, MSG, { lat: 21.03, lng: 105.85 })).resolves.toEqual({ live: true });
    expect(db.outbox).toHaveLength(0);
    expect(db.points).toHaveLength(0);
  });
  it('hết hạn / đã dừng / tin tĩnh: live=false, không đổi gì (máy khách tự dừng)', async () => {
    const expired = setup({ location_meta: liveMeta(15) as never });
    expired.clock.now = new Date(T0.getTime() + 16 * 60_000);
    await expect(expired.service.update('t1', customer, CONV, MSG, { lat: 21, lng: 105 })).resolves.toEqual({ live: false });
    const stopped = setup({ location_meta: { ...liveMeta(), endedAt: T0.toISOString() } as never });
    stopped.clock.now = new Date(T0.getTime() + 60_000);
    await expect(stopped.service.update('t1', customer, CONV, MSG, { lat: 21, lng: 105 })).resolves.toEqual({ live: false });
    const still = setup({ location_meta: { lat: 1, lng: 2, accuracy: null, label: null } });
    await expect(still.service.update('t1', customer, CONV, MSG, { lat: 21, lng: 105 })).resolves.toEqual({ live: false });
    expect([...expired.db.outbox, ...stopped.db.outbox, ...still.db.outbox]).toHaveLength(0);
  });
  it('chỉ người gửi: khách khác hay nhân viên trong cùng hội thoại 403', async () => {
    const { service, clock } = setup({ location_meta: liveMeta() as never });
    clock.now = new Date(T0.getTime() + 30_000);
    await expect(service.update('t1', otherCustomer, CONV, MSG, { lat: 21, lng: 105 })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.update('t1', staff, CONV, MSG, { lat: 21, lng: 105 })).rejects.toBeInstanceOf(ForbiddenException);
    // Cùng mã nhưng khác loại (khách / nhân viên là hai không gian) cũng không được.
    await expect(service.update('t1', { ...staff, id: customer.id }, CONV, MSG, { lat: 21, lng: 105 })).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('không vào được hội thoại (không là thành viên / ngoài phạm vi / đã rời nhóm): 404 trước khi chạm tin', async () => {
    const { service, db } = setup({ location_meta: liveMeta() as never }, { canAccess: (viewer) => viewer.id !== otherCustomer.id });
    await expect(service.trail('t1', otherCustomer, CONV, MSG)).rejects.toBeInstanceOf(NotFoundException);
    expect(db.query).not.toHaveBeenCalled();
  });
  it('tin của hội thoại khác, đã thu hồi, đã tự xoá, không phải tin vị trí: 404', async () => {
    await expect(setup({ location_meta: liveMeta() as never }).service.trail('t1', customer, OTHER_CONV, MSG)).rejects.toBeInstanceOf(NotFoundException);
    await expect(setup({ location_meta: liveMeta() as never, deleted_at: T0 }).service.trail('t1', customer, CONV, MSG)).rejects.toBeInstanceOf(NotFoundException);
    await expect(setup({ location_meta: liveMeta() as never }, { expired: true }).service.trail('t1', customer, CONV, MSG)).rejects.toBeInstanceOf(NotFoundException);
    await expect(setup({ location_meta: null }).service.trail('t1', customer, CONV, MSG)).rejects.toBeInstanceOf(NotFoundException);
    await expect(setup().service.update('t1', customer, CONV, 'khong-phai-uuid', { lat: 1, lng: 1 })).rejects.toBeInstanceOf(BadRequestException);
  });
  it('nhóm đã giải tán: không cập nhật được nữa (403), vẫn dừng được', async () => {
    const { service, clock, row } = setup({ location_meta: liveMeta() as never }, { dissolved: true });
    clock.now = new Date(T0.getTime() + 30_000);
    await expect(service.update('t1', customer, CONV, MSG, { lat: 21, lng: 105 })).rejects.toBeInstanceOf(ForbiddenException);
    await service.stop('t1', customer, CONV, MSG);
    expect((row.location_meta as { endedAt: string }).endedAt).toBe(clock.now.toISOString());
  });
  it('toạ độ cập nhật sai: 400', async () => {
    const { service } = setup({ location_meta: liveMeta() as never });
    await expect(service.update('t1', customer, CONV, MSG, { lat: 200, lng: 0 })).rejects.toBeInstanceOf(BadRequestException);
  });
  it('DB chưa chạy 0088 (thiếu bảng hành trình): 503', async () => {
    const { service, clock } = setup({ location_meta: liveMeta() as never }, { pointsTable: false });
    clock.now = new Date(T0.getTime() + 30_000);
    await expect(service.update('t1', customer, CONV, MSG, { lat: 21.04, lng: 105.85 })).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(isMissingPointsTable({ code: '42P01' })).toBe(true);
    expect(isMissingPointsTable(new Error('x'))).toBe(false);
  });
});

describe('dừng chia sẻ và hành trình', () => {
  it('người gửi (nhân viên) dừng: ghi endedAt, báo các bên, trả tin đã dừng; gọi lại không báo thêm', async () => {
    const { service, db, row, clock } = setup({ sender_type: 'staff', sender_id: staff.id, location_meta: liveMeta() as never });
    clock.now = new Date(T0.getTime() + 120_000);
    const result = await service.stop('t1', staff, CONV, MSG);
    expect(result.message.location).toMatchObject({ live: false, endedAt: clock.now.toISOString() });
    expect((row.location_meta as { endedAt: string }).endedAt).toBe(clock.now.toISOString());
    expect(db.outbox).toHaveLength(1);
    expect(db.outbox[0].payload).toMatchObject({ actorType: 'staff', change: 'message' });
    await service.stop('t1', staff, CONV, MSG);
    expect(db.outbox).toHaveLength(1);
  });
  it('người khác không dừng được', async () => {
    const { service } = setup({ location_meta: liveMeta() as never });
    await expect(service.stop('t1', staff, CONV, MSG)).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('mọi người vào được hội thoại xem hành trình; tin tĩnh không có điểm', async () => {
    const live = setup({ location_meta: liveMeta() as never });
    live.clock.now = new Date(T0.getTime() + 70_000);
    await live.service.update('t1', customer, CONV, MSG, { lat: 21.04, lng: 105.86 });
    const trail = await live.service.trail('t1', staff, CONV, MSG);
    expect(trail.points).toEqual([{ lat: 21.04, lng: 105.86, at: live.clock.now.toISOString() }]);
    expect(trail.location).toMatchObject({ lat: 21.04, lng: 105.86, live: true });
    const still = setup({ location_meta: { lat: 1, lng: 2, accuracy: null, label: null } });
    await expect(still.service.trail('t1', staff, CONV, MSG)).resolves.toMatchObject({ points: [], location: { live: false, liveUntil: null } });
  });
});
