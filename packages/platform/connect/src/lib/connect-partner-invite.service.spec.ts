import { PARTNER_GROUP_INVITE_HOURS, PARTNER_GROUP_INVITE_MAX } from '@enterprise-platform/contracts-connect';
import { ConnectPartnerGroupInvites } from './connect-partner-invite.service.js';
import type { PartnerStaff } from './connect-partner.service.js';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const ACCOUNT = '44444444-4444-4444-8444-444444444444';
const GROUP = '77777777-7777-4777-8777-777777777777';
const LAN = 'aaaaaaaa-0000-4000-8000-000000000001';
const MINH = 'aaaaaaaa-0000-4000-8000-000000000002';
const NGHI = 'aaaaaaaa-0000-4000-8000-000000000003';
const MINH_ACCOUNT = 'bbbbbbbb-0000-4000-8000-000000000002';
const STAFF: PartnerStaff = { tenantId: TENANT_A, tenantSlug: 'cty-a', userId: 'aaaaaaaa-0000-4000-8000-0000000000ff', displayName: 'Hồ Thọ' };
const CTX = { ip: '198.51.100.1', userAgent: 'jest' } as never;

/** DB giả trả lời theo câu SQL; ghi lại câu ghi (nhật ký, outbox). */
function fakeDb(inactive: readonly string[] = []) {
  const writes: Array<{ sql: string; params: unknown[] }> = [];
  const db = {
    writes,
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      if (/^\s*INSERT/i.test(sql)) {
        writes.push({ sql, params });
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('FROM core_schema.users WHERE id = ANY')) return { rows: (params[0] as string[]).filter((id) => !inactive.includes(id)).map((id) => ({ id })) };
      if (sql.includes('FROM connect_schema.conversations WHERE id')) return { rows: [{ title: 'Dự án kho' }] };
      if (sql.includes('FROM connect_schema.participants')) return { rows: (params[1] as string[]).includes(MINH_ACCOUNT) ? [{ participant_id: MINH_ACCOUNT }] : [] };
      return { rows: [] };
    }),
  };
  return db;
}

function setup(meta: { canInvite: boolean; canManage: boolean }, inactive: readonly string[] = []) {
  const ownDb = fakeDb(inactive);
  const hostDb = fakeDb();
  const createInviteLink = jest.fn(async () => ({
    link: { id: 'cccccccc-0000-4000-8000-000000000001', requireApproval: !meta.canManage, expiresAt: '2027-01-07T00:00:00.000Z' },
    code: 'Ab3_x-Yz9KqLmN0p',
    path: '/cty-b/nhom/Ab3_x-Yz9KqLmN0p',
    shareText: '',
  }));
  const service = new ConnectPartnerGroupInvites(
    { principalFor: jest.fn(async () => ({ kind: 'customer' as const, tenantId: TENANT_B, accountId: ACCOUNT, sessionId: 's', displayName: 'Hồ Thọ' })) },
    { groupMeta: jest.fn(async () => meta as never), createInviteLink: createInviteLink as never },
    { pool: jest.fn(async (tenantId: string) => (tenantId === TENANT_A ? ownDb : hostDb) as never) },
    { tenantById: jest.fn(async (id: string) => (id === TENANT_B ? { id, slug: 'cty-b', name: 'Công ty B' } : { id, slug: 'cty-a', name: 'Công ty A' })) },
    // Minh đã là khách của B (liên kết ERP) và đang ở trong nhóm.
    { query: jest.fn(async () => ({ rows: [{ user_id: MINH, account_id: MINH_ACCOUNT }] })) as never },
  );
  return { service, ownDb, hostDb, createInviteLink };
}

describe('ConnectPartnerGroupInvites (mời đồng nghiệp ERP vào nhóm của doanh nghiệp mình đang là khách)', () => {
  it('kiểm đầu vào: phải chọn người, tối đa 20, bỏ mã sai và chính mình; không được mời → 403', async () => {
    const { service } = setup({ canInvite: true, canManage: false });
    await expect(service.invite(STAFF, { tenantCode: 'cty-b', conversationId: GROUP, userIds: [] }, CTX)).rejects.toMatchObject({ status: 400 });
    await expect(service.invite(STAFF, { tenantCode: 'cty-b', conversationId: GROUP, userIds: ['khong-phai-uuid', STAFF.userId] }, CTX)).rejects.toMatchObject({ status: 400 });
    const many = Array.from({ length: PARTNER_GROUP_INVITE_MAX + 1 }, (_, i) => `aaaaaaaa-0000-4000-8000-${String(i + 100).padStart(12, '0')}`);
    await expect(service.invite(STAFF, { tenantCode: 'cty-b', conversationId: GROUP, userIds: many }, CTX)).rejects.toMatchObject({ status: 400 });
    await expect(service.invite(STAFF, { tenantCode: 'cty-b', conversationId: 'x', userIds: [LAN] }, CTX)).rejects.toMatchObject({ status: 400 });
    const closed = setup({ canInvite: false, canManage: false });
    await expect(closed.service.invite(STAFF, { tenantCode: 'cty-b', conversationId: GROUP, userIds: [LAN] }, CTX)).rejects.toMatchObject({ status: 403 });
    expect(closed.createInviteLink).not.toHaveBeenCalled();
  });

  it('thành viên thường mời: một link nhóm 7 ngày, số lượt = số người mời được; bỏ người đã trong nhóm / ngừng hoạt động; chuông ở ERP của mình mở trang nhận lời mời', async () => {
    const { service, ownDb, hostDb, createInviteLink } = setup({ canInvite: true, canManage: false }, [NGHI]);
    const result = await service.invite(STAFF, { tenantCode: 'cty-b', conversationId: GROUP, userIds: [LAN, MINH, NGHI, LAN.toUpperCase()] }, CTX);
    expect(result).toEqual({ invited: 1, skipped: 2, requireApproval: true, expiresAt: '2027-01-07T00:00:00.000Z' });
    expect(createInviteLink).toHaveBeenCalledWith(TENANT_B, 'cty-b', { type: 'customer', id: ACCOUNT, name: 'Hồ Thọ' }, GROUP, { expiresInHours: PARTNER_GROUP_INVITE_HOURS, maxUses: 1, requireApproval: false });
    // Nhật ký ở doanh nghiệp B.
    const audit = hostDb.writes.find((w) => w.sql.includes('connect_schema.audit_logs'));
    expect(audit?.params[2]).toBe('group.erp-invite');
    expect(JSON.parse(audit?.params[5] as string)).toMatchObject({ partnerTenantId: TENANT_A, userIds: [LAN] });
    // Chuông ở công ty A (DB của A), chỉ người được mời.
    const outbox = ownDb.writes.find((w) => w.sql.includes('integration_schema.outbox_events'));
    const event = JSON.parse(outbox?.params[3] as string) as { tenantId: string; type: string; payload: Record<string, unknown> };
    expect(event).toMatchObject({ tenantId: TENANT_A, type: 'connect.staff.notice' });
    expect(event.payload).toMatchObject({
      kind: 'partner_group_invite',
      recipientUserIds: [LAN],
      recipientPermissions: [],
      actorUserId: STAFF.userId,
      deepLink: '/connect/nhan-loi-moi#cty-b/nhom/Ab3_x-Yz9KqLmN0p',
      body: 'Hồ Thọ mời bạn vào nhóm “Dự án kho” của Công ty B.',
    });
  });

  it('không còn ai mời được (đều đã trong nhóm) → không tạo link, không gửi chuông', async () => {
    const { service, ownDb, createInviteLink } = setup({ canInvite: true, canManage: true });
    expect(await service.invite(STAFF, { tenantCode: 'cty-b', conversationId: GROUP, userIds: [MINH] }, CTX)).toEqual({ invited: 0, skipped: 1, requireApproval: false, expiresAt: null });
    expect(createInviteLink).not.toHaveBeenCalled();
    expect(ownDb.writes).toHaveLength(0);
  });

  it('danh bạ: không được mời thì rỗng; được mời thì không gồm chính mình, có trạng thái từng người', async () => {
    const closed = setup({ canInvite: false, canManage: false });
    expect(await closed.service.options(STAFF, 'cty-b', GROUP, CTX)).toMatchObject({ canInvite: false, requireApproval: true, groupTitle: 'Dự án kho', tenantName: 'Công ty B', companyName: 'Công ty A', colleagues: [] });
    const statuses = await setup({ canInvite: true, canManage: true }).service.statuses(TENANT_A, TENANT_B, GROUP, [LAN, MINH]);
    expect(statuses.get(MINH)).toBe('member');
    expect(statuses.has(LAN)).toBe(false);
  });
});
