import { CONNECT_DEFAULT_ACCOUNT_PRIVACY, CONNECT_DEFAULT_ACCOUNT_TERMS, type ConnectAccountPrivacy, type ConnectInviteTrace } from '@enterprise-platform/contracts-connect';
import type { Pool, PoolClient } from 'pg';
import type { IdentityRow } from './connect-platform-store.js';
import { sessionExpirySql } from './connect-store.js';

type Queryable = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;

const code = (error: unknown): string | undefined => (typeof error === 'object' && error !== null ? (error as { code?: string }).code : undefined);
export const isUniqueViolation = (error: unknown): boolean => code(error) === '23505';
const isMissing = (error: unknown): boolean => code(error) === '42P01' || code(error) === '42703';

/** Dòng tài khoản (connect_identities sau migration platform 0036). */
export interface AccountRow extends IdentityRow {
  readonly phone_e164: string;
  readonly password_hash: string | null;
  readonly password_set_at: Date | null;
  readonly failed_count: number;
  readonly locked_until: Date | null;
  readonly avatar_key: string | null;
  readonly avatar_version: number;
  readonly job_title: string | null;
  readonly language: string;
  readonly privacy: Record<string, unknown> | null;
  readonly terms_version: string | null;
  readonly terms_accepted_at: Date | null;
  readonly personal_enabled_at: Date | null;
  readonly deleted_at: Date | null;
  readonly created_at: Date;
}

/** Một doanh nghiệp đã nối với tài khoản (connect_identity_tenants + tên doanh nghiệp). */
export interface CompanyLinkRow {
  readonly tenant_id: string;
  readonly slug: string;
  readonly name: string;
  readonly customer_account_id: string;
  readonly joined_at: Date;
  readonly invited_by_kind: string | null;
  readonly invited_by_id: string | null;
  readonly invited_by_name: string | null;
  readonly invited_via: string | null;
  readonly invited_at: Date | null;
}

export interface AccountSessionRow {
  readonly id: string;
  readonly platform: string;
  readonly user_agent: string;
  readonly device_label: string | null;
  readonly source: string | null;
  readonly biometric_enabled_at: Date | null;
  readonly created_at: Date;
  readonly last_used_at: Date;
}

export const MAX_ACCOUNT_COMPANIES = 50;

/** Quyền riêng tư đã lưu (jsonb, có thể thiếu khoá) → đủ khoá, khoá thiếu lấy mặc định. */
export function privacyOf(stored: unknown): ConnectAccountPrivacy {
  const value = stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as Record<string, unknown>) : {};
  const base = CONNECT_DEFAULT_ACCOUNT_PRIVACY as unknown as Record<string, unknown>;
  const merged: Record<string, unknown> = { ...base };
  for (const key of Object.keys(base)) if (value[key] !== undefined && typeof value[key] === typeof base[key]) merged[key] = value[key];
  return merged as unknown as ConnectAccountPrivacy;
}

/**
 * DB NỀN TẢNG của tài khoản khách dùng chung (migration platform 0035, 0036): tài khoản (mở rộng `connect_identities`), doanh nghiệp đã nối kèm lưu vết người mời,
 * phiên tài khoản (nguồn, thiết bị, vân tay/Face ID), mã chuyển đăng nhập một lần, thoả thuận ứng dụng. KHÔNG chứa hội thoại hay hồ sơ của doanh nghiệp nào.
 */
export class ConnectAccountStore {
  private ready: { readonly value: boolean; readonly at: number } | null = null;

  constructor(private readonly pool: Pool) {}

  /** DB nền tảng đã chạy 0036 chưa (có thì nhớ mãi, chưa thì hỏi lại sau mỗi phút). Chưa thì mọi route tài khoản trả 503. */
  async isReady(): Promise<boolean> {
    if (this.ready && (this.ready.value || Date.now() - this.ready.at < 60_000)) return this.ready.value;
    const result = await this.pool.query<{ ready: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'connect_platform_schema' AND table_name = 'connect_identities' AND column_name = 'password_hash')
          AND EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'connect_platform_schema' AND table_name = 'account_login_handoffs') AS ready`,
    );
    const value = Boolean(result.rows[0]?.ready);
    this.ready = { value, at: Date.now() };
    return value;
  }

  /* ------------------------------------ Tài khoản ------------------------------------ */

  async byPhone(phone: string, db: Queryable = this.pool): Promise<AccountRow | null> {
    return (await db.query<AccountRow>(`SELECT * FROM connect_platform_schema.connect_identities WHERE phone_e164 = $1`, [phone])).rows[0] ?? null;
  }

  async byId(id: string, db: Queryable = this.pool): Promise<AccountRow | null> {
    return (await db.query<AccountRow>(`SELECT * FROM connect_platform_schema.connect_identities WHERE id = $1`, [id])).rows[0] ?? null;
  }

  /** Tài khoản mới, số CHƯA xác minh. Số đã có tài khoản: lỗi duy nhất (23505) để bên gọi trả 409 `phone_taken`. */
  async create(input: { phone: string; phoneHash: string; displayName: string; passwordHash: string; termsVersion: string }): Promise<AccountRow> {
    const result = await this.pool.query<AccountRow>(
      `INSERT INTO connect_platform_schema.connect_identities (phone_e164, phone_hash, phone_verified_at, display_name, password_hash, password_set_at, terms_version, terms_accepted_at)
       VALUES ($1, $2, NULL, $3, $4, now(), $5, now()) RETURNING *`,
      [input.phone, input.phoneHash, input.displayName, input.passwordHash, input.termsVersion],
    );
    return result.rows[0];
  }

  async setPassword(id: string, passwordHash: string): Promise<void> {
    await this.pool.query(
      `UPDATE connect_platform_schema.connect_identities SET password_hash = $2, password_set_at = now(), failed_count = 0, locked_until = NULL, updated_at = now() WHERE id = $1`,
      [id, passwordHash],
    );
  }

  /** Một lần đăng nhập sai: đủ `attempts` lần liên tiếp thì khoá `minutes` phút (bộ đếm về 0). Trả đã bị khoá chưa. */
  async recordFailure(id: string, attempts: number, minutes: number): Promise<boolean> {
    const result = await this.pool.query<{ locked: boolean }>(
      `UPDATE connect_platform_schema.connect_identities
          SET locked_until = CASE WHEN failed_count + 1 >= $2 THEN now() + ($3 || ' minutes')::interval ELSE locked_until END,
              failed_count = CASE WHEN failed_count + 1 >= $2 THEN 0 ELSE failed_count + 1 END
        WHERE id = $1 RETURNING (locked_until IS NOT NULL AND locked_until > now()) AS locked`,
      [id, attempts, String(minutes)],
    );
    return Boolean(result.rows[0]?.locked);
  }

  async clearFailures(id: string): Promise<void> {
    await this.pool.query(`UPDATE connect_platform_schema.connect_identities SET failed_count = 0, locked_until = NULL WHERE id = $1 AND (failed_count <> 0 OR locked_until IS NOT NULL)`, [id]);
  }

  async updateProfile(id: string, patch: { displayName?: string; jobTitle?: string | null; language?: 'vi' | 'en' }): Promise<void> {
    await this.pool.query(
      `UPDATE connect_platform_schema.connect_identities
          SET display_name = coalesce($2, display_name),
              job_title = CASE WHEN $3::boolean THEN $4 ELSE job_title END,
              language = coalesce($5, language), updated_at = now()
        WHERE id = $1`,
      [id, patch.displayName ?? null, patch.jobTitle !== undefined, patch.jobTitle ?? null, patch.language ?? null],
    );
  }

  /** Đặt ảnh mới, trả khoá ảnh cũ (để xoá khỏi kho) và phiên bản mới. */
  async setAvatar(id: string, key: string | null): Promise<{ previous: string | null; version: number }> {
    const result = await this.pool.query<{ previous: string | null; version: number }>(
      `UPDATE connect_platform_schema.connect_identities i SET avatar_key = $2, avatar_version = i.avatar_version + 1, updated_at = now()
         FROM (SELECT avatar_key FROM connect_platform_schema.connect_identities WHERE id = $1 FOR UPDATE) old
        WHERE i.id = $1 RETURNING old.avatar_key AS previous, i.avatar_version AS version`,
      [id, key],
    );
    return result.rows[0] ?? { previous: null, version: 0 };
  }

  /** Đổi số đăng nhập (số mới CHƯA xác minh). Số đã có tài khoản: lỗi duy nhất. */
  async changePhone(id: string, phone: string, phoneHash: string): Promise<void> {
    await this.pool.query(
      `UPDATE connect_platform_schema.connect_identities SET phone_e164 = $2, phone_hash = $3, phone_verified_at = NULL, updated_at = now() WHERE id = $1`,
      [id, phone, phoneHash],
    );
  }

  async setPrivacy(id: string, privacy: ConnectAccountPrivacy): Promise<void> {
    await this.pool.query(`UPDATE connect_platform_schema.connect_identities SET privacy = $2::jsonb, updated_at = now() WHERE id = $1`, [id, JSON.stringify(privacy)]);
  }

  async acceptTerms(id: string, version: string): Promise<void> {
    await this.pool.query(`UPDATE connect_platform_schema.connect_identities SET terms_version = $2, terms_accepted_at = now(), updated_at = now() WHERE id = $1`, [id, version]);
  }

  /** Xoá tài khoản: trạng thái 'left', giải phóng số (người khác đăng ký lại được), bỏ mật khẩu và ảnh; trả khoá ảnh cũ. */
  async markDeleted(id: string): Promise<{ avatarKey: string | null }> {
    const result = await this.pool.query<{ avatar_key: string | null }>(
      `UPDATE connect_platform_schema.connect_identities i
          SET status = 'left', deleted_at = now(), phone_e164 = NULL, phone_hash = NULL, password_hash = NULL, avatar_key = NULL, privacy = '{}'::jsonb, updated_at = now()
         FROM (SELECT avatar_key FROM connect_platform_schema.connect_identities WHERE id = $1 FOR UPDATE) old
        WHERE i.id = $1 RETURNING old.avatar_key`,
      [id],
    );
    await this.pool.query(`UPDATE connect_platform_schema.connect_identity_tenants SET status = 'left', left_at = now() WHERE identity_id = $1 AND status = 'active'`, [id]);
    return { avatarKey: result.rows[0]?.avatar_key ?? null };
  }

  /* ------------------------------- Doanh nghiệp đã nối ------------------------------- */

  async companies(identityId: string): Promise<CompanyLinkRow[]> {
    const result = await this.pool.query<CompanyLinkRow>(
      `SELECT it.tenant_id::text AS tenant_id, t.slug, t.name, it.customer_account_id::text AS customer_account_id, it.joined_at,
              it.invited_by_kind, it.invited_by_id::text AS invited_by_id, it.invited_by_name, it.invited_via, it.invited_at
         FROM connect_platform_schema.connect_identity_tenants it JOIN tenancy_schema.tenants t ON t.id = it.tenant_id AND t.status = 'active'
        WHERE it.identity_id = $1 AND it.status = 'active' ORDER BY it.joined_at DESC LIMIT ${MAX_ACCOUNT_COMPANIES}`,
      [identityId],
    );
    return result.rows;
  }

  async company(identityId: string, tenantId: string): Promise<CompanyLinkRow | null> {
    return (await this.companies(identityId)).find((row) => row.tenant_id === tenantId) ?? null;
  }

  /** Số doanh nghiệp đang nối (luật đặt lại mật khẩu: ≤ 1). */
  async companyCount(identityId: string): Promise<number> {
    const result = await this.pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM connect_platform_schema.connect_identity_tenants WHERE identity_id = $1 AND status = 'active'`, [identityId]);
    return result.rows[0]?.n ?? 0;
  }

  /** Nối (hoặc nối lại sau khi rời) một doanh nghiệp, ghi vết người mời. Tài khoản khách của doanh nghiệp đã thuộc tài khoản khác: lỗi duy nhất. */
  async linkCompany(identityId: string, tenantId: string, accountId: string, trace: ConnectInviteTrace): Promise<void> {
    await this.pool.query(
      `INSERT INTO connect_platform_schema.connect_identity_tenants (identity_id, tenant_id, customer_account_id, invited_by_kind, invited_by_id, invited_by_name, invited_via, invited_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (identity_id, tenant_id) DO UPDATE SET status = 'active', left_at = NULL, customer_account_id = EXCLUDED.customer_account_id,
         invited_by_kind = coalesce(EXCLUDED.invited_by_kind, connect_identity_tenants.invited_by_kind), invited_by_id = coalesce(EXCLUDED.invited_by_id, connect_identity_tenants.invited_by_id),
         invited_by_name = coalesce(EXCLUDED.invited_by_name, connect_identity_tenants.invited_by_name), invited_via = coalesce(EXCLUDED.invited_via, connect_identity_tenants.invited_via),
         invited_at = coalesce(EXCLUDED.invited_at, connect_identity_tenants.invited_at)`,
      [identityId, tenantId, accountId, trace.invitedByKind, trace.invitedById, trace.invitedByName, trace.via, trace.invitedAt],
    );
  }

  async leaveCompany(identityId: string, tenantId: string): Promise<boolean> {
    const result = await this.pool.query(`UPDATE connect_platform_schema.connect_identity_tenants SET status = 'left', left_at = now() WHERE identity_id = $1 AND tenant_id = $2 AND status = 'active'`, [identityId, tenantId]);
    return (result.rowCount ?? 0) === 1;
  }

  /* ----------------------------------- Phiên tài khoản ----------------------------------- */

  async insertSession(input: { identityId: string; refreshHash: string; userAgent: string; ipHash: string | null; ip: string | null; platform: string; ttlDays: number; source: string; deviceLabel: string }): Promise<string> {
    const result = await this.pool.query<{ id: string }>(
      `INSERT INTO connect_platform_schema.connect_identity_sessions (identity_id, refresh_hash, user_agent, ip_hash, platform, expires_at, ip, last_ip, source, device_label)
       VALUES ($1, $2, $3, $4, $5, ${sessionExpirySql('$5::varchar', '$6')}, $7, $7, $8, $9) RETURNING id`,
      [input.identityId, input.refreshHash, input.userAgent.slice(0, 300), input.ipHash, input.platform, String(input.ttlDays), input.ip, input.source, input.deviceLabel.slice(0, 120)],
    );
    return result.rows[0].id;
  }

  async sessions(identityId: string): Promise<AccountSessionRow[]> {
    const result = await this.pool.query<AccountSessionRow>(
      `SELECT id, platform, user_agent, device_label, source, biometric_enabled_at, created_at, last_used_at FROM connect_platform_schema.connect_identity_sessions
        WHERE identity_id = $1 AND revoked_at IS NULL AND expires_at > now() ORDER BY last_used_at DESC LIMIT 30`,
      [identityId],
    );
    return result.rows;
  }

  async setBiometric(identityId: string, sessionId: string, enabled: boolean, deviceLabel: string | null): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE connect_platform_schema.connect_identity_sessions SET biometric_enabled_at = CASE WHEN $3 THEN coalesce(biometric_enabled_at, now()) ELSE NULL END,
              device_label = coalesce($4, device_label)
        WHERE id = $2 AND identity_id = $1 AND revoked_at IS NULL`,
      [identityId, sessionId, enabled, deviceLabel],
    );
    return (result.rowCount ?? 0) === 1;
  }

  /** Thu hồi mọi phiên KHÁC của tài khoản (đổi mật khẩu, đổi số); trả id các phiên vừa thu hồi để thu hồi tiếp phiên doanh nghiệp con. */
  async revokeOtherSessions(identityId: string, keepSessionId: string | null): Promise<string[]> {
    const result = await this.pool.query<{ id: string }>(
      `UPDATE connect_platform_schema.connect_identity_sessions SET revoked_at = now() WHERE identity_id = $1 AND revoked_at IS NULL AND ($2::uuid IS NULL OR id <> $2::uuid) RETURNING id`,
      [identityId, keepSessionId],
    );
    return result.rows.map((row) => row.id);
  }

  async ownsSession(identityId: string, sessionId: string): Promise<boolean> {
    const result = await this.pool.query(`SELECT 1 FROM connect_platform_schema.connect_identity_sessions WHERE id = $1 AND identity_id = $2 AND revoked_at IS NULL`, [sessionId, identityId]);
    return (result.rowCount ?? 0) > 0;
  }

  /* -------------------------------- Mã chuyển đăng nhập -------------------------------- */

  async createHandoff(input: { codeHash: string; identityId: string; platform: string; ttlSeconds: number }): Promise<void> {
    await this.pool.query(
      `INSERT INTO connect_platform_schema.account_login_handoffs (code_hash, identity_id, platform, expires_at) VALUES ($1, $2, $3, now() + ($4 || ' seconds')::interval)`,
      [input.codeHash, input.identityId, input.platform, String(input.ttlSeconds)],
    );
  }

  /** Chỉ MỘT lời gọi thắng (đánh dấu đã dùng nguyên tử); hết hạn hay đã dùng thì null. */
  async consumeHandoff(codeHash: string): Promise<{ identity_id: string } | null> {
    const result = await this.pool.query<{ identity_id: string }>(
      `UPDATE connect_platform_schema.account_login_handoffs SET used_at = now() WHERE code_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING identity_id::text AS identity_id`,
      [codeHash],
    );
    return result.rows[0] ?? null;
  }

  /* ------------------------------------- Thoả thuận ------------------------------------- */

  async terms(): Promise<{ version: string; title: string; body: string; updatedAt: Date | null; isDefault: boolean }> {
    try {
      const row = (await this.pool.query<{ version: string; title: string; body: string; updated_at: Date }>(`SELECT version, title, body, updated_at FROM connect_platform_schema.account_terms WHERE id = true`)).rows[0];
      if (row) return { version: row.version, title: row.title, body: row.body, updatedAt: row.updated_at, isDefault: false };
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    return { ...CONNECT_DEFAULT_ACCOUNT_TERMS, updatedAt: null, isDefault: true };
  }

  async saveTerms(input: { version: string; title: string; body: string; adminId: string }): Promise<void> {
    await this.pool.query(
      `INSERT INTO connect_platform_schema.account_terms (id, version, title, body, updated_by, updated_at) VALUES (true, $1, $2, $3, $4, now())
       ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, title = EXCLUDED.title, body = EXCLUDED.body, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [input.version, input.title, input.body, input.adminId],
    );
  }
}
