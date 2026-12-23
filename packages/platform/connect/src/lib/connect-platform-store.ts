import type { OtpSettings, TenantConnectOverrides } from '@enterprise-platform/contracts-connect';
import type { Pool, PoolClient } from 'pg';
import { sessionExpirySql } from './connect-store.js';

type Queryable = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;

/** DB nền tảng chưa chạy migration mới (bảng chưa có, 42P01). */
const missingTable = (error: unknown): boolean => typeof error === 'object' && error !== null && (error as { code?: string }).code === '42P01';

export interface OaRow {
  readonly app_id: string;
  readonly oa_id: string;
  readonly otp_template_id: string;
  readonly otp_param_name: string;
  readonly notify_template_id: string;
  readonly notify_param_name: string;
  readonly invite_template_id: string;
  readonly invite_name_param: string;
  readonly invite_link_param: string;
  readonly app_secret_cipher: string | null;
  readonly refresh_token_cipher: string | null;
  readonly access_token_cipher: string | null;
  readonly access_token_expires_at: Date | null;
  readonly refresh_token_obtained_at: Date | null;
  readonly last_refreshed_at: Date | null;
  readonly last_error: string | null;
  readonly last_error_at: Date | null;
  readonly consecutive_failures: number;
}

export interface TenantRef {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
}

export interface OtpLogEntry {
  readonly tenantId: string;
  readonly channel: string;
  readonly outcome: 'sent' | 'failed' | 'throttled' | 'suppressed' | 'test';
  readonly phoneHash: string | null;
  readonly phoneTail: string | null;
  readonly ipHash: string | null;
  /** IP gốc của client (lưu theo yêu cầu pháp lý); `ipHash` vẫn dùng cho giới hạn tần suất. */
  readonly ip?: string | null;
  readonly errorCode: string | null;
  readonly messageId: string | null;
}

export const DEFAULT_OTP_SETTINGS: OtpSettings = {
  guestSessionDays: 90,
  guestFileMaxMb: 5,
  guestStartPerIpHour: 10,
  zaloEnabled: false,
  otpTtlSeconds: 300,
  otpMaxAttempts: 5,
  otpResendSeconds: 60,
  lockSeconds: 900,
  perPhoneHour: 5,
  perIpHour: 20,
};

/** Truy cập DB NỀN TẢNG của SVN Connect (cấu hình OA, công tắc kênh, ghi đè theo tenant, nhật ký OTP) và tra tenant theo mã. */
export class ConnectPlatformStore {
  constructor(private readonly pool: Pool) {}

  /** Dọn dữ liệu hết hạn ở DB nền tảng: ghép thiết bị, yêu cầu OTP, nhật ký OTP, phiên danh tính (giữ thời gian đủ để điều tra). Trả số dòng đã xoá. */
  async purgeExpired(): Promise<{ pairings: number; otpRequests: number; otpLog: number; sessions: number; handoffs: number }> {
    const run = async (sql: string) => (await this.pool.query(sql)).rowCount ?? 0;
    return {
      pairings: await run(`DELETE FROM connect_platform_schema.device_pairings WHERE expires_at < now() - interval '7 days'`),
      otpRequests: await run(`DELETE FROM connect_platform_schema.connect_otp_requests WHERE expires_at < now() - interval '30 days'`),
      otpLog: await run(`DELETE FROM connect_platform_schema.otp_log WHERE created_at < now() - interval '180 days'`),
      sessions: await run(`DELETE FROM connect_platform_schema.connect_identity_sessions WHERE expires_at < now() - interval '30 days' OR revoked_at < now() - interval '30 days'`),
      // Mã chuyển đăng nhập (migration platform 0035) sống 60 giây: giữ một ngày để điều tra rồi xoá. DB chưa có bảng thì bỏ qua.
      handoffs: await run(`DELETE FROM connect_platform_schema.customer_login_handoffs WHERE expires_at < now() - interval '1 day'`).catch((error: unknown) => {
        if (missingTable(error)) return 0;
        throw error;
      }),
    };
  }

  async activeTenantIds(): Promise<string[]> {
    return (await this.pool.query<{ id: string }>(`SELECT id FROM tenancy_schema.tenants WHERE status = 'active'`)).rows.map((row) => row.id);
  }

  async tenantBySlug(slug: string): Promise<TenantRef | null> {
    const result = await this.pool.query<TenantRef>(
      `SELECT id, slug, name FROM tenancy_schema.tenants WHERE slug = $1 AND status = 'active'`,
      [slug],
    );
    return result.rows[0] ?? null;
  }

  async tenantById(id: string): Promise<TenantRef | null> {
    const result = await this.pool.query<TenantRef>(`SELECT id, slug, name FROM tenancy_schema.tenants WHERE id = $1 AND status = 'active'`, [id]);
    return result.rows[0] ?? null;
  }

  async oa(db: Queryable = this.pool): Promise<OaRow> {
    const result = await db.query<OaRow>(`SELECT * FROM connect_platform_schema.zalo_oa_config WHERE id = true`);
    return (
      result.rows[0] ?? {
        app_id: '', oa_id: '', otp_template_id: '', otp_param_name: 'otp', notify_template_id: '', notify_param_name: 'name', invite_template_id: '', invite_name_param: 'name', invite_link_param: 'link', app_secret_cipher: null, refresh_token_cipher: null, access_token_cipher: null,
        access_token_expires_at: null, refresh_token_obtained_at: null, last_refreshed_at: null, last_error: null, last_error_at: null, consecutive_failures: 0,
      }
    );
  }

  async saveOaPlain(fields: { appId?: string; oaId?: string; otpTemplateId?: string; otpParamName?: string; notifyTemplateId?: string; notifyParamName?: string; inviteTemplateId?: string; inviteNameParam?: string; inviteLinkParam?: string }, adminId: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO connect_platform_schema.zalo_oa_config (id) VALUES (true) ON CONFLICT DO NOTHING`,
    );
    await this.pool.query(
      `UPDATE connect_platform_schema.zalo_oa_config
          SET app_id = coalesce($1, app_id), oa_id = coalesce($2, oa_id), otp_template_id = coalesce($3, otp_template_id),
              otp_param_name = coalesce($4, otp_param_name), notify_template_id = coalesce($6, notify_template_id), notify_param_name = coalesce($7, notify_param_name),
              invite_template_id = coalesce($8, invite_template_id), invite_name_param = coalesce($9, invite_name_param), invite_link_param = coalesce($10, invite_link_param),
              updated_by = $5, updated_at = now()
        WHERE id = true`,
      [fields.appId ?? null, fields.oaId ?? null, fields.otpTemplateId ?? null, fields.otpParamName ?? null, adminId, fields.notifyTemplateId ?? null, fields.notifyParamName ?? null, fields.inviteTemplateId ?? null, fields.inviteNameParam ?? null, fields.inviteLinkParam ?? null],
    );
  }

  async saveAppSecret(cipher: string, adminId: string): Promise<void> {
    await this.pool.query(
      `UPDATE connect_platform_schema.zalo_oa_config SET app_secret_cipher = $1, updated_by = $2, updated_at = now() WHERE id = true`,
      [cipher, adminId],
    );
  }

  /** Token mới do super admin nhập: xoá access token cũ, đặt lại bộ đếm lỗi. */
  async saveRefreshToken(cipher: string, adminId: string): Promise<void> {
    await this.pool.query(
      `UPDATE connect_platform_schema.zalo_oa_config
          SET refresh_token_cipher = $1, refresh_token_obtained_at = now(), access_token_cipher = NULL, access_token_expires_at = NULL,
              last_error = NULL, last_error_at = NULL, consecutive_failures = 0, updated_by = $2, updated_at = now()
        WHERE id = true`,
      [cipher, adminId],
    );
  }

  /** Khoá dòng cấu hình (refresh token chỉ dùng MỘT lần nên không được hai replica làm mới cùng lúc). */
  async withOaLock<T>(work: (db: PoolClient, row: OaRow) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL lock_timeout = '15s'`);
      const result = await client.query<OaRow>(`SELECT * FROM connect_platform_schema.zalo_oa_config WHERE id = true FOR UPDATE`);
      const value = await work(client, result.rows[0] ?? (await this.oa(client)));
      await client.query('COMMIT');
      return value;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async storeTokens(db: Queryable, tokens: { accessCipher: string; refreshCipher: string; expiresAt: Date }): Promise<void> {
    await db.query(
      `UPDATE connect_platform_schema.zalo_oa_config
          SET access_token_cipher = $1, refresh_token_cipher = $2, access_token_expires_at = $3, last_refreshed_at = now(),
              refresh_token_obtained_at = now(), last_error = NULL, last_error_at = NULL, consecutive_failures = 0
        WHERE id = true`,
      [tokens.accessCipher, tokens.refreshCipher, tokens.expiresAt],
    );
  }

  async recordOaError(message: string): Promise<void> {
    await this.pool.query(
      `UPDATE connect_platform_schema.zalo_oa_config
          SET last_error = $1, last_error_at = now(), consecutive_failures = consecutive_failures + 1 WHERE id = true`,
      [message.slice(0, 300)],
    );
  }

  async settings(): Promise<OtpSettings> {
    const result = await this.pool.query<{
      zalo_enabled: boolean; otp_ttl_seconds: number; otp_max_attempts: number; otp_resend_seconds: number;
      lock_seconds: number; per_phone_hour: number; per_ip_hour: number; guest_session_days: number; guest_file_max_mb: number; guest_start_per_ip_hour: number;
    }>(`SELECT * FROM connect_platform_schema.otp_settings WHERE id = true`);
    const row = result.rows[0];
    if (!row) return DEFAULT_OTP_SETTINGS;
    return {
      zaloEnabled: row.zalo_enabled, otpTtlSeconds: row.otp_ttl_seconds, otpMaxAttempts: row.otp_max_attempts,
      otpResendSeconds: row.otp_resend_seconds, lockSeconds: row.lock_seconds, perPhoneHour: row.per_phone_hour, perIpHour: row.per_ip_hour,
      guestSessionDays: row.guest_session_days, guestFileMaxMb: row.guest_file_max_mb, guestStartPerIpHour: row.guest_start_per_ip_hour,
    };
  }

  async saveSettings(settings: OtpSettings, adminId: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO connect_platform_schema.otp_settings
         (id, zalo_enabled, otp_ttl_seconds, otp_max_attempts, otp_resend_seconds, lock_seconds, per_phone_hour, per_ip_hour, updated_by, guest_session_days, guest_file_max_mb, guest_start_per_ip_hour, updated_at)
       VALUES (true, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now())
       ON CONFLICT (id) DO UPDATE SET zalo_enabled = EXCLUDED.zalo_enabled, otp_ttl_seconds = EXCLUDED.otp_ttl_seconds,
         otp_max_attempts = EXCLUDED.otp_max_attempts, otp_resend_seconds = EXCLUDED.otp_resend_seconds, lock_seconds = EXCLUDED.lock_seconds,
         per_phone_hour = EXCLUDED.per_phone_hour, per_ip_hour = EXCLUDED.per_ip_hour, updated_by = EXCLUDED.updated_by,
         guest_session_days = EXCLUDED.guest_session_days, guest_file_max_mb = EXCLUDED.guest_file_max_mb, guest_start_per_ip_hour = EXCLUDED.guest_start_per_ip_hour, updated_at = now()`,
      [settings.zaloEnabled, settings.otpTtlSeconds, settings.otpMaxAttempts, settings.otpResendSeconds, settings.lockSeconds, settings.perPhoneHour, settings.perIpHour, adminId, settings.guestSessionDays, settings.guestFileMaxMb, settings.guestStartPerIpHour],
    );
  }

  async tenantOverrides(tenantId: string): Promise<TenantConnectOverrides> {
    const result = await this.pool.query<{ otp_ttl_seconds: number | null; otp_max_attempts: number | null; otp_resend_seconds: number | null; guest_enabled: boolean; verified_only_files: boolean }>(
      `SELECT otp_ttl_seconds, otp_max_attempts, otp_resend_seconds, guest_enabled, verified_only_files FROM connect_platform_schema.tenant_connect_overrides WHERE tenant_id = $1`,
      [tenantId],
    );
    const row = result.rows[0];
    return {
      tenantId, otpTtlSeconds: row?.otp_ttl_seconds ?? null, otpMaxAttempts: row?.otp_max_attempts ?? null, otpResendSeconds: row?.otp_resend_seconds ?? null,
      guestEnabled: row?.guest_enabled ?? true, verifiedOnlyFiles: row?.verified_only_files ?? false,
    };
  }

  async saveTenantOverrides(value: TenantConnectOverrides, adminId: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO connect_platform_schema.tenant_connect_overrides (tenant_id, otp_ttl_seconds, otp_max_attempts, otp_resend_seconds, guest_enabled, verified_only_files, updated_by, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now())
       ON CONFLICT (tenant_id) DO UPDATE SET otp_ttl_seconds = EXCLUDED.otp_ttl_seconds, otp_max_attempts = EXCLUDED.otp_max_attempts,
         otp_resend_seconds = EXCLUDED.otp_resend_seconds, guest_enabled = EXCLUDED.guest_enabled, verified_only_files = EXCLUDED.verified_only_files, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [value.tenantId, value.otpTtlSeconds, value.otpMaxAttempts, value.otpResendSeconds, value.guestEnabled, value.verifiedOnlyFiles, adminId],
    );
  }

  async logOtp(entry: OtpLogEntry): Promise<void> {
    await this.pool.query(
      `INSERT INTO connect_platform_schema.otp_log (tenant_id, channel, outcome, phone_hash, phone_tail, ip_hash, error_code, provider_message_id, ip)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [entry.tenantId, entry.channel, entry.outcome, entry.phoneHash, entry.phoneTail, entry.ipHash, entry.errorCode, entry.messageId, entry.ip ?? null],
    );
  }

  async otpCounts(): Promise<{ today: number; month: number }> {
    const result = await this.pool.query<{ today: string; month: string }>(
      `SELECT count(*) FILTER (WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh') AS today,
              count(*) AS month
         FROM connect_platform_schema.otp_log
        WHERE outcome IN ('sent', 'test') AND created_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh'`,
    );
    return { today: Number(result.rows[0]?.today ?? 0), month: Number(result.rows[0]?.month ?? 0) };
  }

  /* ------------------------------ Danh tính khách (xuyên tenant) ------------------------------ */

  async identityByPhone(phone: string, db: Queryable = this.pool): Promise<IdentityRow | null> {
    const result = await db.query<IdentityRow>(`SELECT * FROM connect_platform_schema.connect_identities WHERE phone_e164 = $1`, [phone]);
    return result.rows[0] ?? null;
  }

  async identityById(id: string, db: Queryable = this.pool): Promise<IdentityRow | null> {
    const result = await db.query<IdentityRow>(`SELECT * FROM connect_platform_schema.connect_identities WHERE id = $1`, [id]);
    return result.rows[0] ?? null;
  }

  async createIdentity(input: { phone: string; phoneHash: string; displayName: string }): Promise<IdentityRow> {
    const result = await this.pool.query<IdentityRow>(
      `INSERT INTO connect_platform_schema.connect_identities (phone_e164, phone_hash, phone_verified_at, display_name) VALUES ($1, $2, now(), $3) RETURNING *`,
      [input.phone, input.phoneHash, input.displayName],
    );
    return result.rows[0];
  }

  async markVerified(identityId: string): Promise<void> {
    await this.pool.query(`UPDATE connect_platform_schema.connect_identities SET phone_verified_at = coalesce(phone_verified_at, now()), updated_at = now() WHERE id = $1`, [identityId]);
  }

  async updatePhone(identityId: string, phone: string, phoneHash: string): Promise<void> {
    await this.pool.query(
      `UPDATE connect_platform_schema.connect_identities SET phone_e164 = $2, phone_hash = $3, phone_verified_at = now(), updated_at = now() WHERE id = $1`,
      [identityId, phone, phoneHash],
    );
  }

  async markIdentityLeft(identityId: string): Promise<void> {
    await this.pool.query(`UPDATE connect_platform_schema.connect_identity_tenants SET status = 'left' WHERE identity_id = $1`, [identityId]);
    await this.pool.query(`UPDATE connect_platform_schema.connect_identities SET status = 'left', updated_at = now() WHERE id = $1`, [identityId]);
  }

  async link(identityId: string, tenantId: string, accountId: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO connect_platform_schema.connect_identity_tenants (identity_id, tenant_id, customer_account_id) VALUES ($1, $2, $3)
       ON CONFLICT (identity_id, tenant_id) DO UPDATE SET status = 'active', customer_account_id = EXCLUDED.customer_account_id`,
      [identityId, tenantId, accountId],
    );
  }

  async memberships(identityId: string): Promise<Array<{ tenant_id: string; slug: string; name: string; customer_account_id: string }>> {
    const result = await this.pool.query(
      `SELECT it.tenant_id, t.slug, t.name, it.customer_account_id FROM connect_platform_schema.connect_identity_tenants it
         JOIN tenancy_schema.tenants t ON t.id = it.tenant_id AND t.status = 'active'
        WHERE it.identity_id = $1 AND it.status = 'active' ORDER BY t.name`,
      [identityId],
    );
    return result.rows as never;
  }

  async membership(identityId: string, tenantId: string): Promise<{ customer_account_id: string } | null> {
    const result = await this.pool.query<{ customer_account_id: string }>(
      `SELECT customer_account_id FROM connect_platform_schema.connect_identity_tenants WHERE identity_id = $1 AND tenant_id = $2 AND status = 'active'`,
      [identityId, tenantId],
    );
    return result.rows[0] ?? null;
  }

  async insertIdentitySession(input: { identityId: string; refreshHash: string; userAgent: string; ipHash: string | null; ip?: string | null; platform: string; ttlDays: number }): Promise<string> {
    const result = await this.pool.query<{ id: string }>(
      `INSERT INTO connect_platform_schema.connect_identity_sessions (identity_id, refresh_hash, user_agent, ip_hash, platform, expires_at, ip, last_ip)
       VALUES ($1, $2, $3, $4, $5, ${sessionExpirySql('$5::varchar', '$6')}, $7, $7) RETURNING id`,
      [input.identityId, input.refreshHash, input.userAgent.slice(0, 300), input.ipHash, input.platform, String(input.ttlDays), input.ip ?? null],
    );
    return result.rows[0].id;
  }

  async liveIdentitySession(sessionId: string, identityId: string): Promise<IdentityRow | null> {
    const result = await this.pool.query<IdentityRow>(
      `SELECT i.* FROM connect_platform_schema.connect_identity_sessions s JOIN connect_platform_schema.connect_identities i ON i.id = s.identity_id
        WHERE s.id = $1 AND s.identity_id = $2 AND s.revoked_at IS NULL AND s.expires_at > now() AND i.status = 'active'`,
      [sessionId, identityId],
    );
    return result.rows[0] ?? null;
  }

  async identitySessionByRefresh(hash: string): Promise<{ id: string; identity_id: string; reused: boolean; live: boolean } | null> {
    const result = await this.pool.query<{ id: string; identity_id: string; matches_previous: boolean; live: boolean }>(
      `SELECT id, identity_id, (previous_refresh_hash = $1) AS matches_previous, (revoked_at IS NULL AND expires_at > now()) AS live
         FROM connect_platform_schema.connect_identity_sessions WHERE refresh_hash = $1 OR previous_refresh_hash = $1`,
      [hash],
    );
    const row = result.rows[0];
    return row ? { id: row.id, identity_id: row.identity_id, reused: row.matches_previous, live: row.live } : null;
  }

  /** Nền tảng của phiên danh tính (`web`/`android`/`ios`): thẻ theo tenant cấp từ phiên này cùng nền tảng (phiên ứng dụng không hết hạn theo thời gian). */
  async identitySessionPlatform(sessionId: string): Promise<string> {
    const result = await this.pool.query<{ platform: string }>(`SELECT platform FROM connect_platform_schema.connect_identity_sessions WHERE id = $1`, [sessionId]);
    return result.rows[0]?.platform ?? 'web';
  }

  /** Xoay vòng refresh danh tính và TRƯỢT hạn phiên (trình duyệt `now() + ttlDays`, ứng dụng không hết hạn; không rút ngắn); phiên đã thu hồi hay hết hạn không được làm mới. */
  async rotateIdentityRefresh(sessionId: string, oldHash: string, newHash: string, ttlDays: number, ip?: string | null): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE connect_platform_schema.connect_identity_sessions
          SET previous_refresh_hash = refresh_hash, refresh_hash = $3, last_used_at = now(), expires_at = GREATEST(expires_at, ${sessionExpirySql('platform', '$4')}),
              last_ip = COALESCE($5, last_ip)
        WHERE id = $1 AND refresh_hash = $2 AND revoked_at IS NULL AND expires_at > now()`,
      [sessionId, oldHash, newHash, String(ttlDays), ip ?? null],
    );
    return (result.rowCount ?? 0) === 1;
  }

  async revokeIdentitySession(sessionId: string): Promise<void> {
    await this.pool.query(`UPDATE connect_platform_schema.connect_identity_sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`, [sessionId]);
  }

  async revokeAllIdentitySessions(identityId: string): Promise<string[]> {
    const result = await this.pool.query<{ id: string }>(
      `UPDATE connect_platform_schema.connect_identity_sessions SET revoked_at = now() WHERE identity_id = $1 AND revoked_at IS NULL RETURNING id`,
      [identityId],
    );
    return result.rows.map((row) => row.id);
  }

  async identitySessions(identityId: string): Promise<Array<{ id: string; platform: string; user_agent: string; created_at: Date; last_used_at: Date }>> {
    const result = await this.pool.query(
      `SELECT id, platform, user_agent, created_at, last_used_at FROM connect_platform_schema.connect_identity_sessions
        WHERE identity_id = $1 AND revoked_at IS NULL AND expires_at > now() ORDER BY last_used_at DESC LIMIT 20`,
      [identityId],
    );
    return result.rows as never;
  }

  async audit(identityId: string | null, action: string, detail: Record<string, unknown> = {}, ip?: string | null): Promise<void> {
    await this.pool.query(`INSERT INTO connect_platform_schema.identity_audit (identity_id, action, detail, ip) VALUES ($1, $2, $3::jsonb, $4)`, [identityId, action, JSON.stringify(detail), ip ?? null]);
  }

  /* ------------------- Đăng nhập bằng số + mật khẩu (migration platform 0035): chỉ mục số → doanh nghiệp, mã chuyển một lần ------------------- */

  /** Các (doanh nghiệp, tài khoản khách) có mật khẩu đăng nhập gắn với số đã băm này. DB chưa có bảng thì rỗng. */
  async loginIndex(phoneHash: string): Promise<Array<{ tenant_id: string; account_id: string }>> {
    try {
      const result = await this.pool.query<{ tenant_id: string; account_id: string }>(
        `SELECT tenant_id::text AS tenant_id, account_id::text AS account_id FROM connect_platform_schema.customer_login_index WHERE phone_hash = $1 ORDER BY created_at LIMIT 50`,
        [phoneHash],
      );
      return result.rows;
    } catch (error) {
      if (missingTable(error)) return [];
      throw error;
    }
  }

  async addLoginIndex(phoneHash: string, tenantId: string, accountId: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO connect_platform_schema.customer_login_index (phone_hash, tenant_id, account_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [phoneHash, tenantId, accountId],
    );
  }

  async removeLoginIndex(phoneHash: string, tenantId: string, accountId: string): Promise<void> {
    try {
      await this.pool.query(`DELETE FROM connect_platform_schema.customer_login_index WHERE phone_hash = $1 AND tenant_id = $2 AND account_id = $3`, [phoneHash, tenantId, accountId]);
    } catch (error) {
      if (!missingTable(error)) throw error;
    }
  }

  /** Mã chuyển đăng nhập DÙNG MỘT LẦN (chỉ lưu sha256 của mã). */
  async createLoginHandoff(input: { codeHash: string; tenantId: string; accountId: string; ttlSeconds: number }): Promise<void> {
    await this.pool.query(
      `INSERT INTO connect_platform_schema.customer_login_handoffs (code_hash, tenant_id, account_id, expires_at) VALUES ($1, $2, $3, now() + ($4 || ' seconds')::interval)`,
      [input.codeHash, input.tenantId, input.accountId, String(input.ttlSeconds)],
    );
  }

  /** Dùng mã chuyển: chỉ MỘT lời gọi thắng (đánh dấu đã dùng nguyên tử), mã hết hạn hay đã dùng thì null. */
  async consumeLoginHandoff(codeHash: string): Promise<{ tenant_id: string; account_id: string } | null> {
    try {
      const result = await this.pool.query<{ tenant_id: string; account_id: string }>(
        `UPDATE connect_platform_schema.customer_login_handoffs SET used_at = now() WHERE code_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING tenant_id::text AS tenant_id, account_id::text AS account_id`,
        [codeHash],
      );
      return result.rows[0] ?? null;
    } catch (error) {
      if (missingTable(error)) return null;
      throw error;
    }
  }

  /* --------------------------------------- OTP (mức danh tính) --------------------------------------- */

  async insertOtp(input: {
    id: string; purpose: 'login' | 'change_phone' | 'change_phone_old' | 'delete' | 'upgrade'; tenantId: string | null; identityId: string | null; accountId?: string | null; phone: string; channel: string;
    invitationHash: string | null; codeHash: string; status: 'pending' | 'suppressed'; maxAttempts: number; ttlSeconds: number; resendSeconds: number; ipHash: string | null; ip?: string | null;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO connect_platform_schema.connect_otp_requests
         (id, purpose, tenant_id, identity_id, account_id, phone, channel, invitation_hash, code_hash, status, max_attempts, expires_at, resend_after, ip_hash, ip)
       VALUES ($1, $2, $3, $4, $14, $5, $6, $7, $8, $9, $10, now() + ($11 || ' seconds')::interval, now() + ($12 || ' seconds')::interval, $13, $15)`,
      [input.id, input.purpose, input.tenantId, input.identityId, input.phone, input.channel, input.invitationHash, input.codeHash, input.status, input.maxAttempts, String(input.ttlSeconds), String(input.resendSeconds), input.ipHash, input.accountId ?? null, input.ip ?? null],
    );
  }

  async setOtpDelivery(id: string, messageId: string | null, status: 'pending' | 'suppressed'): Promise<void> {
    await this.pool.query(`UPDATE connect_platform_schema.connect_otp_requests SET provider_message_id = $2, status = $3 WHERE id = $1 AND status IN ('pending', 'suppressed')`, [id, messageId, status]);
  }

  async otpById(id: string): Promise<OtpRow | null> {
    const result = await this.pool.query<OtpRow>(`SELECT * FROM connect_platform_schema.connect_otp_requests WHERE id = $1`, [id]);
    return result.rows[0] ?? null;
  }

  /** Tăng số lần thử nguyên tử; `null` nếu không còn thử được (hết hạn, đã khoá, đã dùng, hết lượt). */
  async consumeOtpAttempt(id: string): Promise<OtpRow | null> {
    const result = await this.pool.query<OtpRow>(
      `UPDATE connect_platform_schema.connect_otp_requests SET attempts = attempts + 1,
              status = CASE WHEN attempts + 1 >= max_attempts THEN 'locked' ELSE status END
        WHERE id = $1 AND status = 'pending' AND expires_at > now() AND attempts < max_attempts RETURNING *`,
      [id],
    );
    return result.rows[0] ?? null;
  }

  /** Đánh dấu đã dùng; chỉ MỘT lời gọi thắng (mã không dùng lại được). */
  async markOtpVerified(id: string, db: Queryable = this.pool): Promise<boolean> {
    const result = await db.query(
      `UPDATE connect_platform_schema.connect_otp_requests SET status = 'verified', verified_at = now()
        WHERE id = $1 AND status IN ('pending', 'locked') AND verified_at IS NULL AND expires_at > now()`,
      [id],
    );
    return (result.rowCount ?? 0) === 1;
  }

  /* ------------------------------ Ghép thiết bị bằng QR / mã ngắn ------------------------------ */

  async createPairing(input: { codeHash: string; pollHash: string; deviceName: string; userAgent: string; ipHash: string | null; ip?: string | null; ipHint?: string; ttlSeconds: number }): Promise<string> {
    const result = await this.pool.query<{ id: string }>(
      `INSERT INTO connect_platform_schema.device_pairings (code_hash, poll_hash, device_name, user_agent, ip_hash, ip_hint, expires_at, ip)
       VALUES ($1, $2, $3, $4, $5, $7, now() + ($6 || ' seconds')::interval, $8) RETURNING id`,
      [input.codeHash, input.pollHash, input.deviceName, input.userAgent.slice(0, 300), input.ipHash, String(input.ttlSeconds), input.ipHint ?? '', input.ip ?? null],
    );
    return result.rows[0].id;
  }

  async pairingByCode(codeHash: string): Promise<PairingRow | null> {
    const result = await this.pool.query<PairingRow>(`SELECT * FROM connect_platform_schema.device_pairings WHERE code_hash = $1 AND expires_at > now()`, [codeHash]);
    return result.rows[0] ?? null;
  }

  async pairingById(id: string): Promise<PairingRow | null> {
    const result = await this.pool.query<PairingRow>(`SELECT * FROM connect_platform_schema.device_pairings WHERE id = $1`, [id]);
    return result.rows[0] ?? null;
  }

  /** Duyệt hoặc từ chối một lần (chỉ khi còn `pending` và chưa hết hạn). */
  async decidePairing(id: string, decision: 'approved' | 'denied', tenantId: string, accountId: string, sessionId: string): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE connect_platform_schema.device_pairings SET status = $2, tenant_id = $3, account_id = $4, approved_by_session = $5, decided_at = now()
        WHERE id = $1 AND status = 'pending' AND expires_at > now()`,
      [id, decision, tenantId, accountId, sessionId],
    );
    return (result.rowCount ?? 0) === 1;
  }

  /** Thiết bị mới nhận phiên: chỉ MỘT lần, chỉ khi đã được duyệt. */
  async claimPairing(id: string, pollHash: string): Promise<PairingRow | null> {
    const result = await this.pool.query<PairingRow>(
      `UPDATE connect_platform_schema.device_pairings SET status = 'claimed'
        WHERE id = $1 AND poll_hash = $2 AND status = 'approved' AND expires_at + interval '2 minutes' > now() RETURNING *`,
      [id, pollHash],
    );
    return result.rows[0] ?? null;
  }
}

export interface PairingRow {
  readonly id: string;
  readonly code_hash: string;
  readonly poll_hash: string;
  readonly device_name: string;
  readonly user_agent: string;
  readonly ip_hint: string;
  readonly created_at: Date;
  readonly status: 'pending' | 'approved' | 'denied' | 'claimed';
  readonly tenant_id: string | null;
  readonly account_id: string | null;
  readonly expires_at: Date;
}

export interface IdentityRow {
  readonly id: string;
  readonly phone_e164: string;
  readonly phone_hash: string;
  readonly phone_verified_at: Date | null;
  readonly display_name: string;
  readonly status: 'active' | 'left';
}

export interface OtpRow {
  readonly id: string;
  readonly purpose: 'login' | 'change_phone' | 'change_phone_old' | 'delete' | 'upgrade';
  readonly tenant_id: string | null;
  readonly identity_id: string | null;
  readonly account_id: string | null;
  readonly phone: string;
  readonly channel: string;
  readonly invitation_hash: string | null;
  readonly code_hash: string;
  readonly status: 'pending' | 'verified' | 'locked' | 'expired' | 'suppressed';
  readonly attempts: number;
  readonly max_attempts: number;
  readonly expires_at: Date;
}