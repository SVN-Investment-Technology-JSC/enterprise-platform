import {
  CONNECT_PARTNER_ERRORS,
  maskPhone,
  type PartnerMergeBody,
  type PartnerMergeCompany,
  type PartnerMergePreview,
  type PartnerMergeResponse,
  type PartnerMergeStatus,
} from '@enterprise-platform/contracts-connect';
import { HttpException, HttpStatus, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import type { AccountRow } from './connect-account-store.js';
import type { ConnectDatabases } from './connect-deps.js';
import { clientIp, type OtpRequestContext } from './connect-otp.service.js';
import type { PartnerStaff } from './connect-partner.service.js';
import * as store from './connect-store.js';

/**
 * GỘP TÀI KHOẢN KHÁCH BẰNG SĐT VÀO TÀI KHOẢN ERP (docs/connect-tai-khoan-erp.md mục 3.6).
 *
 * Người dùng ERP (công ty A) đã là khách của vài doanh nghiệp bằng tài khoản SĐT (`connect_identities` có số + mật khẩu, gọi là P) và có thể đã vào thêm vài doanh nghiệp
 * bằng tài khoản ERP (danh tính KHÔNG số của liên kết, gọi là E). Gộp = liên kết ERP trỏ sang P, các doanh nghiệp của E chuyển sang P, E ngừng hoạt động:
 *  - P GIỮ NGUYÊN: số, mật khẩu, phiên, vùng Cá nhân, các doanh nghiệp và hội thoại cũ (vẫn đăng nhập bằng SĐT như cũ).
 *  - Tài khoản khách của E ở từng doanh nghiệp B (`customer_accounts`, DB của B) chỉ đổi `identity_id` E → P; mọi thứ gắn với TÀI KHOẢN (hội thoại, thành viên nhóm, vết
 *    người mời, CRM, quyền, phiên cầu nối, thiết bị nhận đẩy) giữ nguyên vì mã tài khoản không đổi. KHÔNG chép số của P sang B (B chỉ biết người này qua ERP).
 *  - Vết người mời ở DB nền tảng (`connect_identity_tenants`) đi theo dòng.
 *  - Cả hai đều có tài khoản ở CÙNG một doanh nghiệp: TỪ CHỐI (409 `merge_conflict`, kèm danh sách) — gộp hai tài khoản khách của một doanh nghiệp (hội thoại 1-1, nhóm, CRM)
 *    chưa có đường an toàn; chỉ mục duy nhất `customer_accounts(identity_id)` ở DB của B cũng chặn lại nếu nền tảng lệch.
 *  - P đã gắn với tài khoản ERP khác: 409 `merge_linked`. E có số/mật khẩu/vùng Cá nhân (không do cầu nối tạo): 409 `merge_unsupported`.
 *
 * Thứ tự an toàn (không có giao dịch xuyên DB): một giao dịch nền tảng khoá liên kết (cùng khoá tư vấn của `ConnectErpLinks.ensure`) và hai danh tính; từng doanh nghiệp đổi
 * tài khoản trong giao dịch của DB đó; xong hết mới chuyển dòng nền tảng, đổi liên kết, cho E ngừng, ghi nhật ký rồi COMMIT. Lỗi giữa chừng: trả các doanh nghiệp đã đổi về E
 * (trừ khi nền tảng thật ra đã COMMIT). Gọi lại sau lỗi vẫn đúng: bước doanh nghiệp nhận "đã là P".
 */

export interface MergeMembership {
  readonly tenantId: string;
  readonly tenantCode: string;
  readonly tenantName: string;
  readonly accountId: string;
  readonly status: 'active' | 'left';
  /** Doanh nghiệp còn hoạt động (tenant bị tạm dừng vẫn tính khi xét trùng). */
  readonly tenantActive: boolean;
}

export interface MergeIdentityState {
  readonly id: string;
  readonly status: 'active' | 'left';
  readonly hasPhone: boolean;
  readonly hasPassword: boolean;
}

/** Dữ kiện để quyết định (đọc trong giao dịch nền tảng đã khoá). */
export interface MergeFacts {
  readonly staffTenantId: string;
  readonly staffUserId: string;
  /** Tài khoản SĐT (giữ lại). */
  readonly survivor: MergeIdentityState;
  /** Liên kết ERP đang hiệu lực của tài khoản SĐT (nếu có). */
  readonly survivorLink: { readonly tenantId: string; readonly userId: string } | null;
  /** Danh tính của liên kết ERP hiện tại của người gọi (bị gộp vào P), null khi chưa từng vào bằng ERP. */
  readonly absorbed: MergeIdentityState | null;
  readonly survivorMemberships: readonly MergeMembership[];
  readonly absorbedMemberships: readonly MergeMembership[];
  readonly absorbedHasPersonal: boolean;
}

export type MergePlan =
  | { readonly kind: 'already' }
  | { readonly kind: 'linked' }
  | { readonly kind: 'unsupported' }
  | { readonly kind: 'conflict'; readonly conflicts: readonly MergeMembership[] }
  | { readonly kind: 'merge'; readonly move: readonly MergeMembership[] };

/** Quyết định gộp (thuần, có kiểm thử riêng). Không có tài khoản ERP-khách (E) thì chỉ tạo liên kết tới P. */
export function planIdentityMerge(facts: MergeFacts): MergePlan {
  if (facts.absorbed?.id === facts.survivor.id) return { kind: 'already' };
  if (facts.survivorLink && (facts.survivorLink.tenantId !== facts.staffTenantId || facts.survivorLink.userId !== facts.staffUserId)) return { kind: 'linked' };
  // E chỉ có thể là danh tính không số do cầu nối tạo; có số/mật khẩu/vùng Cá nhân thì gộp sẽ làm mất cách đăng nhập của nó.
  if (facts.absorbed && (facts.absorbed.hasPhone || facts.absorbed.hasPassword || facts.absorbedHasPersonal)) return { kind: 'unsupported' };
  const survivorTenants = new Set(facts.survivorMemberships.map((m) => m.tenantId));
  const conflicts = facts.absorbedMemberships.filter((m) => survivorTenants.has(m.tenantId));
  if (conflicts.length > 0) return { kind: 'conflict', conflicts };
  return { kind: 'merge', move: facts.absorbed ? facts.absorbedMemberships : [] };
}

export function mergeStatusOf(plan: MergePlan): PartnerMergeStatus {
  return plan.kind === 'merge' ? 'ready' : plan.kind;
}

/** Doanh nghiệp đang hoạt động (cả hai phía), không trùng, theo tên. */
export function mergeCompanies(memberships: readonly MergeMembership[], staffTenantId: string, activeOnly = true): PartnerMergeCompany[] {
  const seen = new Set<string>();
  const out: PartnerMergeCompany[] = [];
  for (const m of memberships) {
    if (seen.has(m.tenantId) || (activeOnly && (m.status !== 'active' || !m.tenantActive))) continue;
    seen.add(m.tenantId);
    out.push({ tenantCode: m.tenantCode, tenantName: m.tenantName, ownCompany: m.tenantId === staffTenantId });
  }
  return out.sort((a, b) => a.tenantName.localeCompare(b.tenantName, 'vi'));
}

/** Sai số/mật khẩu (kể cả khoá tạm): 400 + mã chung thay cho 401 của đăng nhập khách — 401 ở route nhân viên nghĩa là phiên ERP hết hạn. */
export const loginFailed = () =>
  new HttpException({ statusCode: HttpStatus.BAD_REQUEST, code: CONNECT_PARTNER_ERRORS.mergeLoginFailed, message: 'Số điện thoại hoặc mật khẩu không đúng.' }, HttpStatus.BAD_REQUEST);

const mergeError = (code: string, message: string, extra: Record<string, unknown> = {}) => new HttpException({ statusCode: HttpStatus.CONFLICT, code, message, ...extra }, HttpStatus.CONFLICT);

export function mergeConflictError(conflicts: readonly MergeMembership[], staffTenantId: string): HttpException {
  const companies = mergeCompanies(conflicts, staffTenantId, false);
  const names = companies.map((c) => c.tenantName).join(', ');
  return mergeError(CONNECT_PARTNER_ERRORS.mergeConflict, `Cả hai tài khoản đều đã là khách của ${names}. Không gộp được.`, { conflicts: companies });
}

function refusal(plan: MergePlan, staffTenantId: string): HttpException | null {
  if (plan.kind === 'linked') return mergeError(CONNECT_PARTNER_ERRORS.mergeLinked, 'Tài khoản này đã gắn với một tài khoản ERP khác.');
  if (plan.kind === 'unsupported') return mergeError(CONNECT_PARTNER_ERRORS.mergeUnsupported, 'Không gộp tự động được hai tài khoản này.');
  if (plan.kind === 'conflict') return mergeConflictError(plan.conflicts, staffTenantId);
  return null;
}

/** Thao tác trong giao dịch nền tảng (đã khoá). */
export interface MergePlatformTx {
  /** Khoá tư vấn của liên kết (cùng khoá với `ConnectErpLinks.ensure`: không tạo được liên kết song song). */
  lockStaff(tenantId: string, userId: string): Promise<void>;
  activeLink(tenantId: string, userId: string): Promise<{ readonly id: string; readonly identityId: string } | null>;
  /** Khoá và đọc các danh tính (FOR UPDATE: chặn luôn việc nối doanh nghiệp mới vào chúng cho tới khi COMMIT). */
  identities(ids: readonly string[]): Promise<Map<string, MergeIdentityState>>;
  linkOfIdentity(identityId: string): Promise<{ readonly tenantId: string; readonly userId: string } | null>;
  /** Mọi dòng doanh nghiệp của danh tính, kể cả đã rời / doanh nghiệp tạm dừng. */
  memberships(identityId: string): Promise<MergeMembership[]>;
  hasPersonal(identityId: string): Promise<boolean>;
  moveMembership(tenantId: string, fromIdentityId: string, toIdentityId: string): Promise<void>;
  /** Thu hồi liên kết cũ (nếu có) và tạo liên kết mới tới danh tính giữ lại. */
  relink(oldLinkId: string | null, tenantId: string, userId: string, identityId: string): Promise<void>;
  /** Danh tính bị gộp ngừng hoạt động (giữ dòng để tra lại), thu hồi phiên danh tính nếu có. */
  retire(identityId: string): Promise<void>;
  audit(identityId: string, action: string, detail: Record<string, unknown>, ip: string | null): Promise<void>;
}

export type MoveOutcome = 'moved' | 'already' | 'missing' | 'conflict';

export interface MergeRepo {
  platform<T>(work: (tx: MergePlatformTx) => Promise<T>): Promise<T>;
  /** Đổi tài khoản khách ở DB của doanh nghiệp: `identity_id` from → to (giao dịch riêng của DB đó). */
  moveAccount(tenantId: string, accountId: string, fromIdentityId: string, toIdentityId: string, ip: string | null): Promise<MoveOutcome>;
  /** Hoàn tác `moveAccount` (chỉ khi vẫn đang là `to`). */
  revertAccount(tenantId: string, accountId: string, fromIdentityId: string, toIdentityId: string): Promise<void>;
}

/** Số lần một người dùng ERP được thử gộp (xem trước + gộp) trong 15 phút; còn có giới hạn theo IP và theo số của đăng nhập. */
export const MERGE_ATTEMPTS = { limit: 10, windowSeconds: 900 } as const;

export class ConnectIdentityMerge {
  constructor(
    private readonly accounts: { verifyOwnership(phone: unknown, password: unknown, context: OtpRequestContext): Promise<AccountRow> },
    private readonly repo: MergeRepo,
    private readonly otp: { throttle(key: string, limit: number, windowSeconds: number): Promise<void> },
    private readonly log: (message: string) => void = () => undefined,
  ) {}

  /** Đúng số + mật khẩu (401 chung khi sai); giới hạn theo người dùng ERP trước để không ai dùng trang ERP dò mật khẩu. */
  private async prove(staff: PartnerStaff, body: PartnerMergeBody | undefined, context: OtpRequestContext): Promise<AccountRow> {
    await this.otp.throttle(`partner:merge:${staff.tenantId}:${staff.userId}`, MERGE_ATTEMPTS.limit, MERGE_ATTEMPTS.windowSeconds);
    try {
      return await this.accounts.verifyOwnership(body?.phone, body?.password, context);
    } catch (error) {
      if (error instanceof UnauthorizedException) throw loginFailed();
      throw error;
    }
  }

  private async facts(tx: MergePlatformTx, staff: PartnerStaff, survivorId: string): Promise<{ facts: MergeFacts; linkId: string | null }> {
    const link = await tx.activeLink(staff.tenantId, staff.userId);
    const absorbedId = link && link.identityId !== survivorId ? link.identityId : null;
    const states = await tx.identities(absorbedId ? [survivorId, absorbedId] : [survivorId]);
    const survivor = states.get(survivorId);
    // Tài khoản SĐT vừa bị xoá/ngừng giữa lúc so mật khẩu và lúc khoá: coi như sai (401 chung).
    if (!survivor || survivor.status !== 'active') throw loginFailed();
    const absorbed = absorbedId ? (states.get(absorbedId) ?? null) : link ? survivor : null;
    const facts: MergeFacts = {
      staffTenantId: staff.tenantId,
      staffUserId: staff.userId,
      survivor,
      survivorLink: await tx.linkOfIdentity(survivorId),
      absorbed,
      survivorMemberships: await tx.memberships(survivorId),
      absorbedMemberships: absorbedId ? await tx.memberships(absorbedId) : [],
      absorbedHasPersonal: absorbedId ? await tx.hasPersonal(absorbedId) : false,
    };
    return { facts, linkId: link?.id ?? null };
  }

  /** POST `partner/merge-preview`: tài khoản SĐT có những doanh nghiệp nào, gộp được không (không đổi gì). */
  async preview(staff: PartnerStaff, body: PartnerMergeBody | undefined, context: OtpRequestContext): Promise<PartnerMergePreview> {
    const owner = await this.prove(staff, body, context);
    return this.repo.platform(async (tx) => {
      const { facts } = await this.facts(tx, staff, owner.id);
      const plan = planIdentityMerge(facts);
      return {
        status: mergeStatusOf(plan),
        phoneMasked: owner.phone_e164 ? maskPhone(owner.phone_e164) : '',
        displayName: owner.display_name,
        companies: mergeCompanies(facts.survivorMemberships, staff.tenantId),
        conflicts: plan.kind === 'conflict' ? mergeCompanies(plan.conflicts, staff.tenantId, false) : [],
      };
    });
  }

  /** POST `partner/merge`: gộp (xem đầu tệp). Gọi lại khi đã gộp: `already: true`, không đổi gì. */
  async merge(staff: PartnerStaff, body: PartnerMergeBody | undefined, context: OtpRequestContext): Promise<PartnerMergeResponse> {
    const owner = await this.prove(staff, body, context);
    const ip = clientIp(context.ip);
    const moved: MergeMembership[] = [];
    // Danh tính bị gộp (đặt trong giao dịch), để hoàn tác khi lỗi.
    const seen: { absorbedId: string | null } = { absorbedId: null };
    try {
      const result = await this.repo.platform(async (tx) => {
        await tx.lockStaff(staff.tenantId, staff.userId);
        const { facts, linkId } = await this.facts(tx, staff, owner.id);
        const plan = planIdentityMerge(facts);
        if (plan.kind === 'already') return { already: true, movedTenants: 0, companies: mergeCompanies(facts.survivorMemberships, staff.tenantId) };
        if (plan.kind !== 'merge') throw refusal(plan, staff.tenantId) ?? new ServiceUnavailableException();
        const absorbedId = facts.absorbed?.id ?? null;
        seen.absorbedId = absorbedId;
        const survivorId = facts.survivor.id;
        // Chỉ có doanh nghiệp để chuyển khi có danh tính ERP-khách (`planIdentityMerge`).
        for (const m of absorbedId ? plan.move : []) {
          const outcome = await this.repo.moveAccount(m.tenantId, m.accountId, absorbedId as string, survivorId, ip);
          if (outcome === 'conflict') throw mergeConflictError([m], staff.tenantId);
          if (outcome === 'moved') moved.push(m);
          await tx.moveMembership(m.tenantId, absorbedId as string, survivorId);
        }
        await tx.relink(linkId, staff.tenantId, staff.userId, survivorId);
        if (absorbedId) await tx.retire(absorbedId);
        await tx.audit(survivorId, 'identity.erp-merge', { erpTenantId: staff.tenantId, erpUserId: staff.userId, absorbed: absorbedId, tenants: plan.move.map((m) => m.tenantId) }, ip);
        if (absorbedId) await tx.audit(absorbedId, 'identity.merged-into', { into: survivorId, erpTenantId: staff.tenantId, erpUserId: staff.userId }, ip);
        return { already: false, movedTenants: plan.move.length, companies: mergeCompanies([...facts.survivorMemberships, ...plan.move], staff.tenantId) };
      });
      if (seen.absorbedId && !result.already) await this.sweepStragglers(staff, seen.absorbedId, owner.id, ip);
      return result;
    } catch (error) {
      if (moved.length > 0 && seen.absorbedId) await this.undo(staff, owner.id, seen.absorbedId, moved);
      throw error;
    }
  }

  /** Hoàn tác các doanh nghiệp đã đổi khi giao dịch nền tảng KHÔNG thành; nếu nền tảng thật ra đã COMMIT (lỗi mạng sau COMMIT) thì giữ nguyên. */
  private async undo(staff: PartnerStaff, survivorId: string, absorbedId: string, moved: readonly MergeMembership[]): Promise<void> {
    const committed = await this.repo.platform((tx) => tx.activeLink(staff.tenantId, staff.userId)).then((link) => link?.identityId === survivorId, () => null);
    if (committed !== false) {
      this.log(`connect.merge undo skipped committed=${String(committed)} tenants=${moved.length}`);
      return;
    }
    for (const m of moved) {
      await this.repo.revertAccount(m.tenantId, m.accountId, absorbedId, survivorId).catch(() => this.log(`connect.merge revert failed tenant=${m.tenantId}`));
    }
  }

  /**
   * Doanh nghiệp được nối vào E đúng lúc đang gộp (nhận lời mời song song, chờ khoá danh tính rồi mới ghi): chuyển nốt sang P. Lỗi/trùng thì để lại và ghi log
   * (danh tính E đã ngừng nên không ai vào được bằng nó; gọi gộp lại không xử lý được vì liên kết đã trỏ P — hiếm, xem docs).
   */
  private async sweepStragglers(staff: PartnerStaff, absorbedId: string, survivorId: string, ip: string | null): Promise<void> {
    try {
      await this.repo.platform(async (tx) => {
        const left = await tx.memberships(absorbedId);
        if (left.length === 0) return;
        const taken = new Set((await tx.memberships(survivorId)).map((m) => m.tenantId));
        for (const m of left) {
          if (taken.has(m.tenantId)) {
            this.log(`connect.merge straggler conflict tenant=${m.tenantId}`);
            continue;
          }
          const outcome = await this.repo.moveAccount(m.tenantId, m.accountId, absorbedId, survivorId, ip);
          if (outcome === 'conflict') continue;
          await tx.moveMembership(m.tenantId, absorbedId, survivorId);
        }
        await tx.audit(survivorId, 'identity.erp-merge-late', { erpTenantId: staff.tenantId, erpUserId: staff.userId, tenants: left.map((m) => m.tenantId) }, ip);
      });
    } catch {
      this.log('connect.merge straggler sweep failed');
    }
  }
}

/* ===================================== Hiện thực PostgreSQL ===================================== */

class PgMergePlatformTx implements MergePlatformTx {
  constructor(private readonly db: Pick<PoolClient, 'query'>) {}

  async lockStaff(tenantId: string, userId: string): Promise<void> {
    await this.db.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`connect-erp-link:${tenantId}:${userId}`]);
  }

  async activeLink(tenantId: string, userId: string) {
    const row = (await this.db.query<{ id: string; identity_id: string }>(
      `SELECT id, identity_id FROM connect_platform_schema.connect_identity_erp_links WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL FOR UPDATE`,
      [tenantId, userId],
    )).rows[0];
    return row ? { id: row.id, identityId: row.identity_id } : null;
  }

  async identities(ids: readonly string[]) {
    const rows = (await this.db.query<{ id: string; status: 'active' | 'left'; has_phone: boolean; has_password: boolean }>(
      `SELECT id, status, phone_e164 IS NOT NULL AS has_phone, password_hash IS NOT NULL AS has_password FROM connect_platform_schema.connect_identities
        WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
      [ids],
    )).rows;
    return new Map(rows.map((r) => [r.id, { id: r.id, status: r.status, hasPhone: r.has_phone, hasPassword: r.has_password }]));
  }

  async linkOfIdentity(identityId: string) {
    const row = (await this.db.query<{ tenant_id: string; user_id: string }>(
      `SELECT tenant_id, user_id FROM connect_platform_schema.connect_identity_erp_links WHERE identity_id = $1 AND revoked_at IS NULL`,
      [identityId],
    )).rows[0];
    return row ? { tenantId: row.tenant_id, userId: row.user_id } : null;
  }

  async memberships(identityId: string): Promise<MergeMembership[]> {
    const rows = (await this.db.query<{ tenant_id: string; slug: string; name: string; customer_account_id: string; status: 'active' | 'left'; tenant_active: boolean }>(
      `SELECT it.tenant_id, t.slug, t.name, it.customer_account_id, it.status, (t.status = 'active') AS tenant_active
         FROM connect_platform_schema.connect_identity_tenants it JOIN tenancy_schema.tenants t ON t.id = it.tenant_id
        WHERE it.identity_id = $1 ORDER BY t.name FOR UPDATE OF it`,
      [identityId],
    )).rows;
    return rows.map((r) => ({ tenantId: r.tenant_id, tenantCode: r.slug, tenantName: r.name, accountId: r.customer_account_id, status: r.status, tenantActive: r.tenant_active }));
  }

  async hasPersonal(identityId: string): Promise<boolean> {
    // Không để lỗi "chưa có bảng" làm hỏng giao dịch: hỏi bảng có chưa trước.
    const ready = (await this.db.query<{ ready: boolean }>(`SELECT to_regclass('connect_platform_schema.personal_accounts') IS NOT NULL AS ready`)).rows[0]?.ready;
    if (!ready) return false;
    return ((await this.db.query(`SELECT 1 FROM connect_platform_schema.personal_accounts WHERE identity_id = $1`, [identityId])).rowCount ?? 0) > 0;
  }

  async moveMembership(tenantId: string, fromIdentityId: string, toIdentityId: string): Promise<void> {
    await this.db.query(`UPDATE connect_platform_schema.connect_identity_tenants SET identity_id = $3 WHERE identity_id = $2 AND tenant_id = $1`, [tenantId, fromIdentityId, toIdentityId]);
  }

  async relink(oldLinkId: string | null, tenantId: string, userId: string, identityId: string): Promise<void> {
    if (oldLinkId) await this.db.query(`UPDATE connect_platform_schema.connect_identity_erp_links SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`, [oldLinkId]);
    await this.db.query(`INSERT INTO connect_platform_schema.connect_identity_erp_links (identity_id, tenant_id, user_id) VALUES ($1, $2, $3)`, [identityId, tenantId, userId]);
  }

  async retire(identityId: string): Promise<void> {
    await this.db.query(`UPDATE connect_platform_schema.connect_identity_tenants SET status = 'left' WHERE identity_id = $1 AND status = 'active'`, [identityId]);
    await this.db.query(`UPDATE connect_platform_schema.connect_identity_sessions SET revoked_at = now() WHERE identity_id = $1 AND revoked_at IS NULL`, [identityId]);
    await this.db.query(`UPDATE connect_platform_schema.connect_identities SET status = 'left', deleted_at = coalesce(deleted_at, now()), updated_at = now() WHERE id = $1`, [identityId]);
  }

  async audit(identityId: string, action: string, detail: Record<string, unknown>, ip: string | null): Promise<void> {
    await this.db.query(`INSERT INTO connect_platform_schema.identity_audit (identity_id, action, detail, ip) VALUES ($1, $2, $3::jsonb, $4)`, [identityId, action, JSON.stringify(detail), ip]);
  }
}

export class PgIdentityMergeRepo implements MergeRepo {
  constructor(private readonly pool: Pool, private readonly databases: ConnectDatabases) {}

  async platform<T>(work: (tx: MergePlatformTx) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Không giữ khoá lâu nếu một doanh nghiệp chậm: tối đa 30 giây cho cả lượt gộp.
      await client.query(`SET LOCAL lock_timeout = '5s'`);
      await client.query(`SET LOCAL idle_in_transaction_session_timeout = '30s'`);
      const result = await work(new PgMergePlatformTx(client));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async moveAccount(tenantId: string, accountId: string, fromIdentityId: string, toIdentityId: string, ip: string | null): Promise<MoveOutcome> {
    return this.databases.transaction(tenantId, async (db) => {
      const row = (await db.query<{ identity_id: string | null }>(`SELECT identity_id FROM connect_schema.customer_accounts WHERE id = $1 FOR UPDATE`, [accountId])).rows[0];
      if (!row) return 'missing';
      if (row.identity_id === toIdentityId) return 'already';
      if (row.identity_id !== fromIdentityId) return 'conflict';
      // Chỉ mục duy nhất theo danh tính: P đã có tài khoản (kể cả đã rời/bị khoá) ở doanh nghiệp này thì không gộp.
      const taken = await db.query(`SELECT 1 FROM connect_schema.customer_accounts WHERE identity_id = $1 AND id <> $2 LIMIT 1`, [toIdentityId, accountId]);
      if ((taken.rowCount ?? 0) > 0) return 'conflict';
      await db.query(`UPDATE connect_schema.customer_accounts SET identity_id = $2, updated_at = now() WHERE id = $1`, [accountId, toIdentityId]);
      await store.audit(db, { actorType: 'customer', actorId: accountId, action: 'customer.identity-merge', targetType: 'customer', targetId: accountId, detail: {}, ip });
      return 'moved';
    });
  }

  async revertAccount(tenantId: string, accountId: string, fromIdentityId: string, toIdentityId: string): Promise<void> {
    await this.databases.transaction(tenantId, async (db) => {
      await db.query(`UPDATE connect_schema.customer_accounts SET identity_id = $2, updated_at = now() WHERE id = $1 AND identity_id = $3`, [accountId, fromIdentityId, toIdentityId]);
    });
  }
}
