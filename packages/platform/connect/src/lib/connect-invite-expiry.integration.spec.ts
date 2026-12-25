import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { connectLinkNeverExpires } from '@enterprise-platform/contracts-connect';
import { ADMIN_URL, buildHarness, CTX, type Harness, type TestTenant } from '../test-support/connect-harness.js';
import { sha256 } from './connect-store.js';
import type { StaffPrincipal } from './connect-staff.service.js';

const integration = ADMIN_URL ? describe : describe.skip;
const HOUR = 3_600_000;
const YEAR = 365 * 24 * HOUR;

async function rejects(promise: Promise<unknown>, status: number) {
  const error = await promise.then(() => null, (e: { getStatus?: () => number }) => e);
  expect(error).not.toBeNull();
  expect(error?.getStatus?.()).toBe(status);
}

/**
 * "Link mời không hết hạn" (migration core 0083): link cá nhân (Mời khách, Gửi lại link) và link vào lại mặc định không hết hạn; cài đặt "Hạn link mời" của công ty
 * (48 giờ / 7 ngày / 30 ngày) áp cho link cấp sau đó; migration mở lại lời mời gắn tài khoản chưa dùng, chưa thu hồi (kể cả đã quá hạn), không đụng lời mời đã dùng/thu hồi.
 */
integration('ERP Connect: hạn link mời (PostgreSQL tạm)', () => {
  let h: Harness;
  let ipSeq = 0;
  let phoneSeq = 0;
  const freshIp = () => `198.51.104.${(++ipSeq % 250) + 1}`;
  const freshPhone = () => `09${String(41000000 + ++phoneSeq).padStart(8, '0')}`;

  beforeAll(async () => {
    h = await buildHarness();
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(async () => {
    for (const t of [h.tenants.a, h.tenants.b]) h.limits.features.set(`${t.id}:feature.connect`, true);
    await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET per_phone_hour = 50, per_ip_hour = 500, otp_resend_seconds = 10, guest_start_per_ip_hour = 1000`);
    (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();
    await A().pool.query(`UPDATE connect_schema.settings SET invite_link_hours = 0`);
  });

  const A = () => h.tenants.a;
  const inviter = (label: string) => A().newStaff(label, [], ['connect.invite.manage']);
  const admin = () => A().newStaff('Quản trị Hạn', [], ['tenant.manage']);
  const codeOf = (path: string | null | undefined) => (path ?? '').split('/').pop() as string;
  const left = (iso: string | null | undefined) => Date.parse(iso as string) - Date.now();
  const invitationOf = async (path: string | null | undefined) =>
    (await A().pool.query<{ id: string; expires_at: Date; revoked_at: Date | null; used_count: number }>(`SELECT id, expires_at, revoked_at, used_count FROM connect_schema.customer_invitations WHERE code_hash = $1`, [sha256(codeOf(path))])).rows[0];
  const setExpiry = (path: string | null | undefined, sql: string) => A().pool.query(`UPDATE connect_schema.customer_invitations SET expires_at = ${sql} WHERE code_hash = $1`, [sha256(codeOf(path))]);
  const guestStart = async (tenant: TestTenant, code: string) => {
    const issued = await h.auth.startGuest({ tenantCode: tenant.slug, invitationCode: code }, CTX(freshIp()));
    return h.tokens.verify(issued.accessToken)?.accountId as string;
  };
  async function rerunMigration(tenant: TestTenant): Promise<void> {
    const sql = await readFile(resolve(process.cwd(), '../../../migrations/tenant/core/0083-connect-link-moi-khong-het-han.sql'), 'utf8');
    const client = await tenant.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
  }

  it('mặc định KHÔNG hết hạn: Mời khách, Gửi lại link, Cấp lại link vào (vẫn dùng MỘT lần); cột cài đặt mặc định 0; expiresInHours vẫn bị chặn trần 90 ngày', async () => {
    expect((await A().pool.query<{ invite_link_hours: number }>(`SELECT invite_link_hours FROM connect_schema.settings WHERE id = 1`)).rows[0].invite_link_hours).toBe(0);
    expect((await h.staff.scopeSettings(await admin())).inviteExpiryHours).toBeNull();
    const sale = await inviter('Sale Không Hạn');
    const invited = await h.staff.quickInvite(sale, { phone: freshPhone() }, A().slug);
    expect(invited.outcome).toBe('created');
    expect(connectLinkNeverExpires(invited.expiresAt)).toBe(true);
    expect((await invitationOf(invited.path)).expires_at.getTime() - Date.now()).toBeGreaterThan(50 * YEAR);
    const accountId = invited.conversation.customer?.id as string;

    const resent = await h.staff.resendLink(sale, accountId, A().slug);
    expect(connectLinkNeverExpires(resent.expiresAt)).toBe(true);
    expect((await invitationOf(invited.path)).revoked_at).not.toBeNull();

    await guestStart(A(), codeOf(resent.path));
    const reentry = await h.staff.reentryLink(sale, accountId, A().slug);
    expect(connectLinkNeverExpires(reentry.expiresAt)).toBe(true);
    expect(await guestStart(A(), codeOf(reentry.path))).toBe(accountId);
    await rejects(guestStart(A(), codeOf(reentry.path)), 404);

    // Bên gọi tự truyền hạn: vẫn theo yêu cầu, chặn trong 1 giờ – 90 ngày.
    const capped = await h.staff.createCustomer(sale, { displayName: 'Khách Hạn Dài', expiresInHours: 24 * 365 }, A().slug);
    expect(left(capped.expiresAt)).toBeGreaterThan(89 * 24 * HOUR);
    expect(left(capped.expiresAt)).toBeLessThanOrEqual(90 * 24 * HOUR);
    // Lời mời cá nhân tạo bằng "Tạo lời mời" (không truyền hạn) cũng không hết hạn; link chung giữ mặc định 72 giờ.
    const manager = A().staff.manager as StaffPrincipal;
    const personal = await h.staff.createInvitation(manager, { kind: 'tenant', inviteeName: 'Khách Lời Mời' }, A().slug);
    expect(left(personal.invitation.expiresAt)).toBeGreaterThan(50 * YEAR);
    const shared = await h.staff.createInvitation(manager, { kind: 'tenant', shared: true }, A().slug);
    expect(left(shared.invitation.expiresAt)).toBeLessThanOrEqual(72 * HOUR);
  });

  it('cài đặt "Hạn link mời" 48 giờ / 7 ngày: áp cho link cấp sau đó (cả link vào lại); giá trị lạ 400; không phải quản trị 403; về "Không hết hạn" thì như mặc định', async () => {
    const boss = await admin();
    const sale = await inviter('Sale Có Hạn');
    await rejects(h.staff.updateScopeSettings(sale, { inviteExpiryHours: 48 }), 403);
    await rejects(h.staff.updateScopeSettings(boss, { inviteExpiryHours: 24 }), 400);
    expect((await h.staff.updateScopeSettings(boss, { inviteExpiryHours: 48 })).inviteExpiryHours).toBe(48);
    expect((await h.staff.scopeSettings(boss)).inviteExpiryHours).toBe(48);
    // Quản trị được "Đổi mã" QR công ty; người chỉ có quyền mời thì không (mobile/web hiện nút theo trường này).
    expect((await h.staff.capabilities(boss)).canRotateCompanyLink).toBe(true);
    expect((await h.staff.capabilities(sale)).canRotateCompanyLink).toBe(false);

    const invited = await h.staff.quickInvite(sale, { phone: freshPhone() }, A().slug);
    expect(connectLinkNeverExpires(invited.expiresAt)).toBe(false);
    expect(left(invited.expiresAt)).toBeGreaterThan(47.9 * HOUR);
    expect(left(invited.expiresAt)).toBeLessThanOrEqual(48 * HOUR);
    const accountId = await guestStart(A(), codeOf(invited.path));

    expect((await h.staff.updateScopeSettings(boss, { inviteExpiryHours: 168 })).inviteExpiryHours).toBe(168);
    const reentry = await h.staff.reentryLink(sale, accountId, A().slug);
    expect(left(reentry.expiresAt)).toBeGreaterThan(167.9 * HOUR);
    expect(left(reentry.expiresAt)).toBeLessThanOrEqual(168 * HOUR);
    // Link đã cấp giữ hạn cũ khi đổi cài đặt.
    expect((await invitationOf(invited.path)).expires_at.getTime() - Date.now()).toBeLessThanOrEqual(48 * HOUR);

    expect((await h.staff.updateScopeSettings(boss, { inviteExpiryHours: null })).inviteExpiryHours).toBeNull();
    expect((await A().pool.query<{ invite_link_hours: number }>(`SELECT invite_link_hours FROM connect_schema.settings WHERE id = 1`)).rows[0].invite_link_hours).toBe(0);
    const again = await h.staff.quickInvite(sale, { phone: freshPhone() }, A().slug);
    expect(connectLinkNeverExpires(again.expiresAt)).toBe(true);
  });

  it('migration 0083 mở lại lời mời gắn tài khoản CHƯA dùng, chưa thu hồi (kể cả đã quá hạn); không đụng lời mời đã dùng, đã thu hồi, link vào lại đã dùng, khách bị chặn, QR công ty; chạy lại không đổi gì', async () => {
    const sale = await inviter('Sale Mở Lại');
    const boss = await admin();
    const make = () => h.staff.quickInvite(sale, { phone: freshPhone() }, A().slug);

    const expiredPending = await make();
    await setExpiry(expiredPending.path, `now() - interval '3 days'`);
    const pending48 = await make();
    await setExpiry(pending48.path, `now() + interval '48 hours'`);
    const used = await make();
    await guestStart(A(), codeOf(used.path));
    await setExpiry(used.path, `now() - interval '1 day'`);
    const revoked = await make();
    await A().pool.query(`UPDATE connect_schema.customer_invitations SET revoked_at = now(), expires_at = now() - interval '1 day' WHERE code_hash = $1`, [sha256(codeOf(revoked.path))]);
    const blocked = await make();
    await h.staff.setCustomerStatus(boss, blocked.conversation.customer?.id as string, 'blocked', 'Vi phạm quy định');
    await setExpiry(blocked.path, `now() - interval '1 day'`);
    const joinedForReentry = await make();
    const reentryAccount = await guestStart(A(), codeOf(joinedForReentry.path));
    const reentryUnused = await h.staff.reentryLink(sale, reentryAccount, A().slug);
    await setExpiry(reentryUnused.path, `now() - interval '2 days'`);
    const joinedForUsedReentry = await make();
    const usedReentryAccount = await guestStart(A(), codeOf(joinedForUsedReentry.path));
    const reentryUsed = await h.staff.reentryLink(sale, usedReentryAccount, A().slug);
    await guestStart(A(), codeOf(reentryUsed.path));
    await setExpiry(reentryUsed.path, `now() - interval '1 day'`);
    const company = await h.staff.companyLink(boss, A().slug);
    await setExpiry(company.path, `now() + interval '1 day'`);
    // Mã ngắn của lời mời quá hạn cũng đã quá hạn ở chỉ mục nền tảng.
    await h.platformPool.query(`UPDATE connect_platform_schema.invite_short_codes SET expires_at = now() - interval '3 days' WHERE tenant_id = $1 AND invitation_id IN ($2, $3)`, [A().id, (await invitationOf(expiredPending.path)).id, (await invitationOf(used.path)).id]);

    await rerunMigration(A());
    const far = async (path: string | null | undefined) => (await invitationOf(path)).expires_at.getTime() - Date.now() > 50 * YEAR;
    expect(await far(expiredPending.path)).toBe(true);
    expect(await far(pending48.path)).toBe(true);
    expect(await far(reentryUnused.path)).toBe(true);
    expect(await far(used.path)).toBe(false);
    expect(await far(revoked.path)).toBe(false);
    expect((await invitationOf(revoked.path)).revoked_at).not.toBeNull();
    expect(await far(blocked.path)).toBe(false);
    expect(await far(reentryUsed.path)).toBe(false);
    expect((await invitationOf(company.path)).expires_at.getTime() - Date.now()).toBeLessThanOrEqual(24 * HOUR);

    // Chạy lại: không đổi hạn đã mở (an toàn khi chạy nhiều lần).
    const before = (await invitationOf(expiredPending.path)).expires_at.getTime();
    await rerunMigration(A());
    expect((await invitationOf(expiredPending.path)).expires_at.getTime()).toBe(before);
    expect(await far(used.path)).toBe(false);

    // Khách mở link cũ (đã từng quá hạn) vào được; link vào lại mở lại vẫn chỉ dùng MỘT lần.
    expect(await guestStart(A(), codeOf(expiredPending.path))).toBe(expiredPending.conversation.customer?.id);
    expect(await guestStart(A(), codeOf(reentryUnused.path))).toBe(reentryAccount);
    await rejects(guestStart(A(), codeOf(reentryUnused.path)), 404);
    await rejects(guestStart(A(), codeOf(reentryUsed.path)), 404);
    // Mã gõ tay: lời mời đã mở lại tra được dù chỉ mục nền tảng ghi quá hạn; lời mời đã dùng vẫn 404.
    expect(expiredPending.shortCode).toBeTruthy();
    const pending2 = await make();
    await setExpiry(pending2.path, `now() - interval '1 day'`);
    await h.platformPool.query(`UPDATE connect_platform_schema.invite_short_codes SET expires_at = now() - interval '1 day' WHERE tenant_id = $1 AND invitation_id = $2`, [A().id, (await invitationOf(pending2.path)).id]);
    await rejects(h.accounts.resolveInviteCode(pending2.shortCode, CTX(freshIp())), 404);
    await rerunMigration(A());
    expect(await h.accounts.resolveInviteCode(pending2.shortCode, CTX(freshIp()))).toMatchObject({ tenantCode: A().slug, kind: 'tenant' });
    await rejects(h.accounts.resolveInviteCode(used.shortCode, CTX(freshIp())), 404);
  });
});
