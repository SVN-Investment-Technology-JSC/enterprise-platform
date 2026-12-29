import { randomUUID } from 'node:crypto';
import { ADMIN_URL, buildHarness, CTX, type Harness } from '../test-support/connect-harness.js';
import type { CustomerPrincipal } from './connect-deps.js';
import { customerViewer } from './connect-customer.service.js';

const integration = ADMIN_URL ? describe : describe.skip;

async function rejects(promise: Promise<unknown>, status: number) {
  const error = await promise.then(() => null, (e: { getStatus?: () => number }) => e);
  expect(error).not.toBeNull();
  expect(error?.getStatus?.()).toBe(status);
}

integration('ERP Connect: chia sẻ vị trí trực tiếp (PostgreSQL tạm, migration core 0088)', () => {
  let h: Harness;
  let ipSeq = 0;
  const freshIp = () => `198.51.107.${(++ipSeq % 250) + 1}`;
  const A = () => h.tenants.a;

  beforeAll(async () => {
    h = await buildHarness();
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(async () => {
    for (const t of [h.tenants.a, h.tenants.b]) h.limits.features.set(`${t.id}:feature.connect`, true);
    await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_start_per_ip_hour = 1000`);
    (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();
  });

  async function pair(name = 'Khách Vị trí') {
    const staff = await A().newStaff(`NV ${name}`, [], ['connect.inbox.view', 'connect.invite.manage', 'connect.customer.view_all']);
    const made = await h.staff.createCustomer(staff, { displayName: name }, A().slug);
    const issued = await h.auth.startGuest({ tenantCode: A().slug, invitationCode: made.code }, CTX(freshIp()));
    const claims = h.tokens.verify(issued.accessToken);
    const principal: CustomerPrincipal = { kind: 'customer', tenantId: A().id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: name };
    const sv = await h.staff.chatFor(staff);
    return { staff, principal, viewer: customerViewer(principal), conv: made.conversationId, sv };
  }

  /** Lùi giờ cập nhật cuối của tin (thay cho chờ 5 giây giãn cách tối thiểu). */
  async function age(messageId: string, seconds: number) {
    await A().pool.query(
      `UPDATE connect_schema.messages SET location_meta = jsonb_set(location_meta, '{updatedAt}', to_jsonb((now() - make_interval(secs => $2))::text)) WHERE id = $1`,
      [messageId, seconds],
    );
  }

  it('khách bắt đầu chia sẻ 15 phút, cập nhật, nhân viên xem hành trình; chỉ người gửi cập nhật/dừng; dừng xong hết trực tiếp', async () => {
    const { viewer, conv, sv } = await pair();
    // Mã tin của máy khách là UUID (máy chủ kiểm), như app/web gửi thật.
    const clientId = randomUUID();
    const sent = await h.customers.chat.send(A().id, viewer, conv, { body: '', location: { lat: 21.0285, lng: 105.8542, accuracy: 10, liveMinutes: 15 }, clientId });
    const location = sent.message.location;
    expect(location).toMatchObject({ live: true, endedAt: null, distanceMeters: 0 });
    expect(Date.parse(location?.liveUntil as string) - Date.parse(location?.startedAt as string)).toBe(15 * 60_000);
    expect(sent.message.body.startsWith('Vị trí trực tiếp')).toBe(true);
    const mid = sent.message.id;
    expect((await A().pool.query(`SELECT count(*)::int AS n FROM connect_schema.location_points WHERE message_id = $1`, [mid])).rows[0].n).toBe(1);
    // Gửi lại trùng clientId: không thêm tin, không thêm điểm.
    await h.customers.chat.send(A().id, viewer, conv, { body: '', location: { lat: 21.0285, lng: 105.8542, liveMinutes: 15 }, clientId });
    expect((await A().pool.query(`SELECT count(*)::int AS n FROM connect_schema.location_points WHERE message_id = $1`, [mid])).rows[0].n).toBe(1);

    // Quá dày: bỏ qua êm.
    await expect(h.customers.chat.locations.update(A().id, viewer, conv, mid, { lat: 21.03, lng: 105.855 })).resolves.toEqual({ live: true });
    await age(mid, 30);
    await expect(h.customers.chat.locations.update(A().id, viewer, conv, mid, { lat: 21.0385, lng: 105.8542, accuracy: 6 })).resolves.toEqual({ live: true });
    // Nhân viên (cùng hội thoại) không cập nhật / dừng được vị trí của khách.
    await rejects(sv.chat.locations.update(sv.tenantId, sv.viewer, conv, mid, { lat: 1, lng: 1 }), 403);
    await rejects(sv.chat.locations.stop(sv.tenantId, sv.viewer, conv, mid), 403);
    // Hai phía xem hành trình; tin trong trang có vị trí mới.
    const trail = await sv.chat.locations.trail(sv.tenantId, sv.viewer, conv, mid);
    expect(trail.points.length).toBe(2);
    expect(trail.location).toMatchObject({ lat: 21.0385, live: true });
    expect(trail.location.distanceMeters).toBeGreaterThan(1000);
    const page = await h.customers.chat.page(A().id, viewer, conv, {});
    expect(page.messages.find((m) => m.id === mid)?.location).toMatchObject({ lat: 21.0385, live: true });
    // Tin vị trí không sửa được.
    await rejects(h.customers.chat.edit(A().id, viewer, mid, 'sửa', []), 409);

    const stopped = await h.customers.chat.locations.stop(A().id, viewer, conv, mid);
    expect(stopped.message.location).toMatchObject({ live: false });
    expect(stopped.message.location?.endedAt).not.toBeNull();
    await age(mid, 30);
    await expect(h.customers.chat.locations.update(A().id, viewer, conv, mid, { lat: 21.05, lng: 105.86 })).resolves.toEqual({ live: false });
  });

  it('hết hạn tự tính khi đọc; người ngoài hội thoại 404; thu hồi thì hết; thời lượng lạ 400', async () => {
    const { viewer, conv, sv } = await pair('Khách Hết hạn');
    const sent = await sv.chat.send(sv.tenantId, sv.viewer, conv, { body: 'Tôi đang tới', location: { lat: 10.77, lng: 106.7, liveMinutes: 60 } });
    const mid = sent.message.id;
    expect(sent.message.body.split('\n')[0]).toBe('Tôi đang tới');
    await A().pool.query(`UPDATE connect_schema.messages SET location_meta = jsonb_set(location_meta, '{liveUntil}', to_jsonb((now() - interval '1 minute')::text)) WHERE id = $1`, [mid]);
    expect((await h.customers.chat.page(A().id, viewer, conv, {})).messages.find((m) => m.id === mid)?.location?.live).toBe(false);
    await age(mid, 30);
    await expect(sv.chat.locations.update(sv.tenantId, sv.viewer, conv, mid, { lat: 10.78, lng: 106.7 })).resolves.toEqual({ live: false });

    const outsider = await pair('Khách Ngoài');
    await rejects(h.customers.chat.locations.trail(A().id, outsider.viewer, conv, mid), 404);
    // Mã tin đúng nhưng đặt dưới hội thoại của chính người ngoài: vẫn 404 (không lộ tin của hội thoại khác).
    await rejects(h.customers.chat.locations.trail(A().id, outsider.viewer, outsider.conv, mid), 404);

    await sv.chat.recall(sv.tenantId, sv.viewer, mid);
    await rejects(h.customers.chat.locations.trail(A().id, viewer, conv, mid), 404);
    await rejects(sv.chat.locations.update(sv.tenantId, sv.viewer, conv, mid, { lat: 1, lng: 1 }), 404);
    await rejects(h.customers.chat.send(A().id, viewer, conv, { body: '', location: { lat: 1, lng: 1, liveMinutes: 5 } }), 400);
  });
});
