import type { OtpSettings, TenantConnectOverrides } from '@enterprise-platform/contracts-connect';
import type { Pool, PoolClient } from 'pg';

type Queryable = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;

export interface OaRow {
  readonly app_id: string;
  readonly oa_id: string;
  readonly otp_template_id: string;
  readonly otp_param_name: string;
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
  readonly errorCode: string | null;
  readonly messageId: string | null;
}

export const DEFAULT_OTP_SETTINGS: OtpSettings = {
  zaloEnabled: false,
  emailEnabled: true,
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
        app_id: '', oa_id: '', otp_template_id: '', otp_param_name: 'otp', app_secret_cipher: null, refresh_token_cipher: null, access_token_cipher: null,
        access_token_expires_at: null, refresh_token_obtained_at: null, last_refreshed_at: null, last_error: null, last_error_at: null, consecutive_failures: 0,
      }
    );
  }

  async saveOaPlain(fields: { appId?: string; oaId?: string; otpTemplateId?: string; otpParamName?: string }, adminId: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO connect_platform_schema.zalo_oa_config (id) VALUES (true) ON CONFLICT DO NOTHING`,
    );
    await this.pool.query(
      `UPDATE connect_platform_schema.zalo_oa_config
          SET app_id = coalesce($1, app_id), oa_id = coalesce($2, oa_id), otp_template_id = coalesce($3, otp_template_id),
              otp_param_name = coalesce($4, otp_param_name), updated_by = $5, updated_at = now()
        WHERE id = true`,
      [fields.appId ?? null, fields.oaId ?? null, fields.otpTemplateId ?? null, fields.otpParamName ?? null, adminId],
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
      zalo_enabled: boolean; email_enabled: boolean; otp_ttl_seconds: number; otp_max_attempts: number; otp_resend_seconds: number;
      lock_seconds: number; per_phone_hour: number; per_ip_hour: number;
    }>(`SELECT * FROM connect_platform_schema.otp_settings WHERE id = true`);
    const row = result.rows[0];
    if (!row) return DEFAULT_OTP_SETTINGS;
    return {
      zaloEnabled: row.zalo_enabled, emailEnabled: row.email_enabled, otpTtlSeconds: row.otp_ttl_seconds, otpMaxAttempts: row.otp_max_attempts,
      otpResendSeconds: row.otp_resend_seconds, lockSeconds: row.lock_seconds, perPhoneHour: row.per_phone_hour, perIpHour: row.per_ip_hour,
    };
  }

  async saveSettings(settings: OtpSettings, adminId: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO connect_platform_schema.otp_settings
         (id, zalo_enabled, email_enabled, otp_ttl_seconds, otp_max_attempts, otp_resend_seconds, lock_seconds, per_phone_hour, per_ip_hour, updated_by, updated_at)
       VALUES (true, $1, $2, $3, $4, $5, $6, $7, $8, $9, now())
       ON CONFLICT (id) DO UPDATE SET zalo_enabled = EXCLUDED.zalo_enabled, email_enabled = EXCLUDED.email_enabled, otp_ttl_seconds = EXCLUDED.otp_ttl_seconds,
         otp_max_attempts = EXCLUDED.otp_max_attempts, otp_resend_seconds = EXCLUDED.otp_resend_seconds, lock_seconds = EXCLUDED.lock_seconds,
         per_phone_hour = EXCLUDED.per_phone_hour, per_ip_hour = EXCLUDED.per_ip_hour, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [settings.zaloEnabled, settings.emailEnabled, settings.otpTtlSeconds, settings.otpMaxAttempts, settings.otpResendSeconds, settings.lockSeconds, settings.perPhoneHour, settings.perIpHour, adminId],
    );
  }

  async tenantOverrides(tenantId: string): Promise<TenantConnectOverrides> {
    const result = await this.pool.query<{ otp_ttl_seconds: number | null; otp_max_attempts: number | null; otp_resend_seconds: number | null }>(
      `SELECT otp_ttl_seconds, otp_max_attempts, otp_resend_seconds FROM connect_platform_schema.tenant_connect_overrides WHERE tenant_id = $1`,
      [tenantId],
    );
    const row = result.rows[0];
    return { tenantId, otpTtlSeconds: row?.otp_ttl_seconds ?? null, otpMaxAttempts: row?.otp_max_attempts ?? null, otpResendSeconds: row?.otp_resend_seconds ?? null };
  }

  async saveTenantOverrides(value: TenantConnectOverrides, adminId: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO connect_platform_schema.tenant_connect_overrides (tenant_id, otp_ttl_seconds, otp_max_attempts, otp_resend_seconds, updated_by, updated_at)
       VALUES ($1, $2, $3, $4, $5, now())
       ON CONFLICT (tenant_id) DO UPDATE SET otp_ttl_seconds = EXCLUDED.otp_ttl_seconds, otp_max_attempts = EXCLUDED.otp_max_attempts,
         otp_resend_seconds = EXCLUDED.otp_resend_seconds, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [value.tenantId, value.otpTtlSeconds, value.otpMaxAttempts, value.otpResendSeconds, adminId],
    );
  }

  async logOtp(entry: OtpLogEntry): Promise<void> {
    await this.pool.query(
      `INSERT INTO connect_platform_schema.otp_log (tenant_id, channel, outcome, phone_hash, phone_tail, ip_hash, error_code, provider_message_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [entry.tenantId, entry.channel, entry.outcome, entry.phoneHash, entry.phoneTail, entry.ipHash, entry.errorCode, entry.messageId],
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
}
