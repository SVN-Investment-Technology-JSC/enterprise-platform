import { ADMIN_URL, buildHarness, type Harness } from '../test-support/connect-harness.js';
import { ConnectStaffAudience } from './connect-staff-audience.js';

const integration = ADMIN_URL ? describe : describe.skip;

integration('ERP Connect: người thấy hội thoại để gửi tín hiệu realtime (PostgreSQL tạm)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await buildHarness();
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(() => {
    h.limits.features.set(`${h.tenants.a.id}:feature.connect`, true);
  });

  const A = () => h.tenants.a;
  /** Nhân viên có quyền thật trong DB (bảng cấp quyền riêng), như người dùng thật. */
  const staffWith = async (label: string, permissions: string[]) => {
    const p = await A().newStaff(label, [], permissions);
    for (const key of permissions) await A().pool.query(`INSERT INTO core_schema.user_permission_grants (user_id, action_key) VALUES ($1, $2)`, [p.userId, key]);
    return p;
  };

  it('khách riêng tư → người phụ trách + người xem tất cả; chưa phụ trách → Hộp thư chung; nhóm → chỉ thành viên; người khác không bao giờ', async () => {
    const owner = await staffWith('Sale chủ', ['connect.inbox.view', 'connect.invite.manage']);
    const colleague = await staffWith('Sale khác', ['connect.inbox.view', 'connect.invite.manage']);
    const boss = await staffWith('Sếp xem hết', ['connect.inbox.view', 'connect.customer.view_all']);
    const shared = await staffWith('Trực hộp thư', ['connect.inbox.view', 'connect.inbox.shared']);
    const outsider = await A().newStaff('Không quyền', [], []);
    const created = await h.staff.createCustomer(owner, { displayName: 'Khách Riêng' }, A().slug);
    const audience = new ConnectStaffAudience(async () => A().pool);

    const direct = await audience.forConversation(A().id, created.conversationId);
    expect(direct).toEqual(expect.arrayContaining([owner.userId, boss.userId]));
    for (const hidden of [colleague.userId, shared.userId, outsider.userId]) expect(direct).not.toContain(hidden);

    // Toàn công ty: mọi người dùng hộp thư; người không quyền vẫn không.
    await A().pool.query(`UPDATE connect_schema.customer_accounts SET share_level = 'company' WHERE id = $1`, [created.customer.id]);
    const wide = await audience.forConversation(A().id, created.conversationId);
    expect(wide).toEqual(expect.arrayContaining([owner.userId, colleague.userId, boss.userId, shared.userId]));
    expect(wide).not.toContain(outsider.userId);

    // Bỏ người phụ trách, về riêng tư: Hộp thư chung + người xem tất cả.
    await A().pool.query(`UPDATE connect_schema.customer_accounts SET share_level = 'private' WHERE id = $1`, [created.customer.id]);
    await A().pool.query(`UPDATE connect_schema.conversations SET assigned_user_id = NULL WHERE id = $1`, [created.conversationId]);
    const waiting = await audience.forConversation(A().id, created.conversationId);
    expect(new Set(waiting)).toEqual(new Set([shared.userId, boss.userId]));

    // Nhóm khách: chỉ thành viên đang trong nhóm (người xem tất cả không là thành viên thì không).
    const group = (await A().pool.query<{ id: string }>(`INSERT INTO connect_schema.conversations (kind, title) VALUES ('group', 'Nhóm kín') RETURNING id`)).rows[0].id;
    await A().pool.query(`INSERT INTO connect_schema.participants (conversation_id, participant_type, participant_id) VALUES ($1, 'staff', $2), ($1, 'staff', $3)`, [group, colleague.userId, outsider.userId]);
    await A().pool.query(`UPDATE connect_schema.participants SET left_at = now() WHERE conversation_id = $1 AND participant_id = $2`, [group, outsider.userId]);
    expect(await audience.forConversation(A().id, group)).toEqual([colleague.userId]);

    // Hội thoại không tồn tại: null (bên gọi dùng bản dự phòng không mã).
    expect(await audience.forConversation(A().id, '00000000-0000-4000-8000-000000000000')).toBeNull();
  });
});
