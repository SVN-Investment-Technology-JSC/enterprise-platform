import type { MailAccountStatus, MailServerSettings, SaveMailServerSettingsRequest } from '@enterprise-platform/contracts-mail';
import { MAIL_DEFAULT_MAX_ATTACHMENT_MB } from '@enterprise-platform/contracts-mail';
import { mailNotReady } from './mail-errors.js';

export interface MailDb {
  query<R = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: R[]; rowCount?: number | null }>;
}

/** Nơi lấy kết nối DB core của tenant (TenantCoreAccess ở môi trường thật, pool giả ở test). */
export interface MailDatabases {
  pool(tenantId: string): Promise<MailDb>;
}

/** Lỗi Postgres do thiếu bảng/cột của migration core 0057 (tenant chưa cập nhật). */
export function isMissingMailSchema(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === '42P01' || code === '42703';
}

export const MAIL_SCHEMA_MISSING_MESSAGE = 'Mail chưa được bật cho công ty này (hệ thống chưa cập nhật cơ sở dữ liệu). Liên hệ quản trị nền tảng.';

/** Chạy một thao tác DB của Mail; thiếu bảng thì đổi thành 503 tiếng Việt, không vỡ chức năng khác. */
export async function guardMailSchema<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isMissingMailSchema(error)) throw mailNotReady(MAIL_SCHEMA_MISSING_MESSAGE);
    throw error;
  }
}

export interface MailAccountRow {
  readonly userId: string;
  readonly email: string;
  readonly username: string;
  readonly passwordCipher: string;
  readonly displayName: string;
  readonly signature: string;
  readonly status: MailAccountStatus;
  readonly lastError: string;
  readonly lastCheckedAt: string | null;
  readonly lastActiveAt: string | null;
  readonly notifiedUidValidity: string | null;
  readonly notifiedUidNext: number | null;
}

interface AccountSqlRow {
  user_id: string;
  email: string;
  username: string;
  password_cipher: string;
  display_name: string;
  signature: string;
  status: MailAccountStatus;
  last_error: string;
  last_checked_at: Date | string | null;
  last_active_at: Date | string | null;
  notified_uid_validity: string | number | null;
  notified_uid_next: number | null;
}

const iso = (value: Date | string | null): string | null => (value === null ? null : new Date(value).toISOString());

function mapAccount(row: AccountSqlRow): MailAccountRow {
  return {
    userId: row.user_id,
    email: row.email,
    username: row.username,
    passwordCipher: row.password_cipher,
    displayName: row.display_name,
    signature: row.signature,
    status: row.status,
    lastError: row.last_error,
    lastCheckedAt: iso(row.last_checked_at),
    lastActiveAt: iso(row.last_active_at),
    notifiedUidValidity: row.notified_uid_validity === null ? null : String(row.notified_uid_validity),
    notifiedUidNext: row.notified_uid_next,
  };
}

const ACCOUNT_COLUMNS =
  'user_id, email, username, password_cipher, display_name, signature, status, last_error, last_checked_at, last_active_at, notified_uid_validity, notified_uid_next';

interface SettingsSqlRow {
  enabled: boolean;
  imap_host: string;
  imap_port: number;
  imap_security: 'ssl' | 'starttls';
  smtp_host: string;
  smtp_port: number;
  smtp_security: 'ssl' | 'starttls';
  email_domain: string;
  tls_servername: string;
  username_mode: 'email' | 'local';
  allow_invalid_certificate: boolean;
  max_attachment_mb: number;
  save_sent_copy: boolean;
  updated_at: Date | string;
}

export const EMPTY_MAIL_SETTINGS: MailServerSettings = {
  configured: false,
  enabled: true,
  imap: { host: '', port: 993, security: 'ssl' },
  smtp: { host: '', port: 465, security: 'ssl' },
  emailDomain: '',
  tlsServername: '',
  usernameMode: 'email',
  allowInvalidCertificate: false,
  maxAttachmentMb: MAIL_DEFAULT_MAX_ATTACHMENT_MB,
  saveSentCopy: true,
  updatedAt: null,
};

function mapSettings(row: SettingsSqlRow): MailServerSettings {
  return {
    configured: row.imap_host.trim() !== '' && row.smtp_host.trim() !== '',
    enabled: row.enabled,
    imap: { host: row.imap_host, port: row.imap_port, security: row.imap_security },
    smtp: { host: row.smtp_host, port: row.smtp_port, security: row.smtp_security },
    emailDomain: row.email_domain,
    tlsServername: row.tls_servername,
    usernameMode: row.username_mode,
    allowInvalidCertificate: row.allow_invalid_certificate,
    maxAttachmentMb: row.max_attachment_mb,
    saveSentCopy: row.save_sent_copy,
    updatedAt: iso(row.updated_at),
  };
}

/** Giao diện kho (để test thay bằng bản trong bộ nhớ). */
export type MailStorePort = Pick<MailStore, 'settings' | 'saveSettings' | 'account' | 'saveAccount' | 'updateProfile' | 'deleteAccount' | 'markStatus' | 'touchActive'>;

/** Kho dữ liệu Mail: chỉ cấu hình máy chủ và tài khoản hộp thư (mật khẩu đã mã hoá). Không lưu thư. */
export class MailStore {
  constructor(private readonly databases: MailDatabases) {}

  async settings(tenantId: string): Promise<MailServerSettings> {
    return guardMailSchema(async () => {
      const db = await this.databases.pool(tenantId);
      const { rows } = await db.query<SettingsSqlRow>(
        `SELECT enabled, imap_host, imap_port, imap_security, smtp_host, smtp_port, smtp_security, email_domain,
                tls_servername, username_mode, allow_invalid_certificate, max_attachment_mb, save_sent_copy, updated_at
           FROM core_schema.mail_server_settings WHERE id`,
      );
      return rows[0] ? mapSettings(rows[0]) : EMPTY_MAIL_SETTINGS;
    });
  }

  async saveSettings(tenantId: string, userId: string, input: SaveMailServerSettingsRequest): Promise<MailServerSettings> {
    return guardMailSchema(async () => {
      const db = await this.databases.pool(tenantId);
      const { rows } = await db.query<SettingsSqlRow>(
        `INSERT INTO core_schema.mail_server_settings
           (id, enabled, imap_host, imap_port, imap_security, smtp_host, smtp_port, smtp_security, email_domain,
            tls_servername, username_mode, allow_invalid_certificate, max_attachment_mb, save_sent_copy, updated_by, updated_at)
         VALUES (true, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, now())
         ON CONFLICT (id) DO UPDATE SET
           enabled = EXCLUDED.enabled, imap_host = EXCLUDED.imap_host, imap_port = EXCLUDED.imap_port,
           imap_security = EXCLUDED.imap_security, smtp_host = EXCLUDED.smtp_host, smtp_port = EXCLUDED.smtp_port,
           smtp_security = EXCLUDED.smtp_security, email_domain = EXCLUDED.email_domain,
           tls_servername = EXCLUDED.tls_servername, username_mode = EXCLUDED.username_mode, allow_invalid_certificate = EXCLUDED.allow_invalid_certificate,
           max_attachment_mb = EXCLUDED.max_attachment_mb, save_sent_copy = EXCLUDED.save_sent_copy, updated_by = EXCLUDED.updated_by, updated_at = now()
         RETURNING enabled, imap_host, imap_port, imap_security, smtp_host, smtp_port, smtp_security, email_domain,
                   tls_servername, username_mode, allow_invalid_certificate, max_attachment_mb, save_sent_copy, updated_at`,
        [
          input.enabled,
          input.imap.host,
          input.imap.port,
          input.imap.security,
          input.smtp.host,
          input.smtp.port,
          input.smtp.security,
          input.emailDomain,
          input.tlsServername,
          input.usernameMode,
          input.allowInvalidCertificate,
          input.maxAttachmentMb,
          input.saveSentCopy,
          userId,
        ],
      );
      return mapSettings(rows[0]!);
    });
  }

  async account(tenantId: string, userId: string): Promise<MailAccountRow | null> {
    return guardMailSchema(async () => {
      const db = await this.databases.pool(tenantId);
      const { rows } = await db.query<AccountSqlRow>(`SELECT ${ACCOUNT_COLUMNS} FROM core_schema.mail_accounts WHERE user_id = $1`, [userId]);
      return rows[0] ? mapAccount(rows[0]) : null;
    });
  }

  async saveAccount(
    tenantId: string,
    input: { userId: string; email: string; username: string; passwordCipher: string; displayName: string },
  ): Promise<MailAccountRow> {
    return guardMailSchema(async () => {
      const db = await this.databases.pool(tenantId);
      const { rows } = await db.query<AccountSqlRow>(
        `INSERT INTO core_schema.mail_accounts (id, user_id, email, username, password_cipher, display_name, status, last_error, last_checked_at)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, 'ok', '', now())
         ON CONFLICT (user_id) DO UPDATE SET
           email = EXCLUDED.email, username = EXCLUDED.username, password_cipher = EXCLUDED.password_cipher,
           display_name = EXCLUDED.display_name, status = 'ok', last_error = '', last_checked_at = now(), updated_at = now(),
           notified_uid_validity = CASE WHEN core_schema.mail_accounts.email = EXCLUDED.email THEN core_schema.mail_accounts.notified_uid_validity END,
           notified_uid_next = CASE WHEN core_schema.mail_accounts.email = EXCLUDED.email THEN core_schema.mail_accounts.notified_uid_next END
         RETURNING ${ACCOUNT_COLUMNS}`,
        [input.userId, input.email, input.username, input.passwordCipher, input.displayName],
      );
      return mapAccount(rows[0]!);
    });
  }

  async updateProfile(tenantId: string, userId: string, displayName: string, signature: string): Promise<MailAccountRow | null> {
    return guardMailSchema(async () => {
      const db = await this.databases.pool(tenantId);
      const { rows } = await db.query<AccountSqlRow>(
        `UPDATE core_schema.mail_accounts SET display_name = $2, signature = $3, updated_at = now()
          WHERE user_id = $1 RETURNING ${ACCOUNT_COLUMNS}`,
        [userId, displayName, signature],
      );
      return rows[0] ? mapAccount(rows[0]) : null;
    });
  }

  async deleteAccount(tenantId: string, userId: string): Promise<boolean> {
    return guardMailSchema(async () => {
      const db = await this.databases.pool(tenantId);
      const result = await db.query(`DELETE FROM core_schema.mail_accounts WHERE user_id = $1`, [userId]);
      return (result.rowCount ?? 0) > 0;
    });
  }

  /** Ghi trạng thái hộp thư (mật khẩu sai, lỗi) để lần sau không tự thử lại dồn dập. Không ném lỗi khi thiếu bảng. */
  async markStatus(tenantId: string, userId: string, status: MailAccountStatus, error: string): Promise<void> {
    try {
      const db = await this.databases.pool(tenantId);
      await db.query(
        `UPDATE core_schema.mail_accounts SET status = $2, last_error = $3, last_checked_at = now(), updated_at = now() WHERE user_id = $1`,
        [userId, status, error.slice(0, 500)],
      );
    } catch (cause) {
      if (!isMissingMailSchema(cause)) throw cause;
    }
  }

  /** Đánh dấu người này đang dùng Mail (cho việc quét thư mới); chỉ ghi nếu lần trước đã quá 30 giây. */
  async touchActive(tenantId: string, userId: string): Promise<void> {
    try {
      const db = await this.databases.pool(tenantId);
      await db.query(
        `UPDATE core_schema.mail_accounts SET last_active_at = now()
          WHERE user_id = $1 AND (last_active_at IS NULL OR last_active_at < now() - interval '30 seconds')`,
        [userId],
      );
    } catch (cause) {
      if (!isMissingMailSchema(cause)) throw cause;
    }
  }
}
