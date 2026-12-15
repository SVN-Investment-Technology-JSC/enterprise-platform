import type { MailAccountServerOverride, MailAccountStatus, MailServerSettings, SaveMailServerSettingsRequest } from '@enterprise-platform/contracts-mail';
import { MAIL_DEFAULT_MAX_ACCOUNTS, MAIL_DEFAULT_MAX_ATTACHMENT_MB } from '@enterprise-platform/contracts-mail';
import { mailInvalid, mailNotReady } from './mail-errors.js';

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

export const MAIL_SCHEMA_MISSING_MESSAGE = 'Mail (hoặc tính năng này của Mail) chưa sẵn sàng cho công ty này vì hệ thống chưa cập nhật cơ sở dữ liệu. Liên hệ quản trị nền tảng.';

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
  readonly id: string;
  readonly userId: string;
  readonly email: string;
  readonly username: string;
  readonly passwordCipher: string;
  readonly displayName: string;
  readonly color: string;
  readonly signature: string;
  readonly isDefault: boolean;
  readonly sortOrder: number;
  readonly notify: boolean;
  readonly serverOverride: MailAccountServerOverride | null;
  readonly status: MailAccountStatus;
  readonly lastError: string;
  readonly lastCheckedAt: string | null;
  readonly lastActiveAt: string | null;
  readonly notifiedUidValidity: string | null;
  readonly notifiedUidNext: number | null;
}

interface AccountSqlRow {
  id: string;
  user_id: string;
  email: string;
  username: string;
  password_cipher: string;
  display_name: string;
  color: string;
  signature: string;
  is_default: boolean;
  sort_order: number;
  notify: boolean;
  server_override: MailAccountServerOverride | null;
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
    id: row.id,
    userId: row.user_id,
    email: row.email,
    username: row.username,
    passwordCipher: row.password_cipher,
    displayName: row.display_name,
    color: row.color,
    signature: row.signature,
    isDefault: row.is_default,
    sortOrder: row.sort_order,
    notify: row.notify,
    serverOverride: row.server_override ?? null,
    status: row.status,
    lastError: row.last_error,
    lastCheckedAt: iso(row.last_checked_at),
    lastActiveAt: iso(row.last_active_at),
    notifiedUidValidity: row.notified_uid_validity === null ? null : String(row.notified_uid_validity),
    notifiedUidNext: row.notified_uid_next,
  };
}

const ACCOUNT_COLUMNS =
  'id, user_id, email, username, password_cipher, display_name, color, signature, is_default, sort_order, notify, server_override, status, last_error, last_checked_at, last_active_at, notified_uid_validity, notified_uid_next';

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
  max_accounts_per_user: number;
  allow_server_override: boolean;
  save_sent_copy: boolean;
  updated_at: Date | string;
}

const SETTINGS_COLUMNS = `enabled, imap_host, imap_port, imap_security, smtp_host, smtp_port, smtp_security, email_domain,
  tls_servername, username_mode, allow_invalid_certificate, max_attachment_mb, max_accounts_per_user, allow_server_override,
  save_sent_copy, updated_at`;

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
  maxAccountsPerUser: MAIL_DEFAULT_MAX_ACCOUNTS,
  allowServerOverride: false,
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
    maxAccountsPerUser: row.max_accounts_per_user,
    allowServerOverride: row.allow_server_override,
    saveSentCopy: row.save_sent_copy,
    updatedAt: iso(row.updated_at),
  };
}

/** Giao diện kho (để test thay bằng bản trong bộ nhớ). */
export type MailStorePort = Pick<
  MailStore,
  'settings' | 'saveSettings' | 'accounts' | 'saveAccount' | 'updateProfile' | 'deleteAccount' | 'markStatus' | 'touchActive'
>;

export interface SaveAccountInput {
  readonly id: string;
  readonly userId: string;
  readonly email: string;
  readonly username: string;
  readonly passwordCipher: string;
  readonly displayName: string;
  readonly color: string;
  readonly serverOverride: MailAccountServerOverride | null;
  /** Số hộp thư tối đa mỗi người; thêm mới vượt mức thì từ chối. */
  readonly maxAccounts: number;
}

export interface ProfilePatch {
  readonly displayName?: string;
  readonly signature?: string;
  readonly color?: string;
  readonly isDefault?: boolean;
  readonly notify?: boolean;
  readonly sortOrder?: number;
}

/** Kho dữ liệu Mail: chỉ cấu hình máy chủ và tài khoản hộp thư (mật khẩu đã mã hoá). Không lưu thư. */
export class MailStore {
  constructor(private readonly databases: MailDatabases) {}

  async settings(tenantId: string): Promise<MailServerSettings> {
    return guardMailSchema(async () => {
      const db = await this.databases.pool(tenantId);
      const { rows } = await db.query<SettingsSqlRow>(
        `SELECT ${SETTINGS_COLUMNS} FROM core_schema.mail_server_settings WHERE id`,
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
            tls_servername, username_mode, allow_invalid_certificate, max_attachment_mb, max_accounts_per_user,
            allow_server_override, save_sent_copy, updated_by, updated_at)
         VALUES (true, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, now())
         ON CONFLICT (id) DO UPDATE SET
           enabled = EXCLUDED.enabled, imap_host = EXCLUDED.imap_host, imap_port = EXCLUDED.imap_port,
           imap_security = EXCLUDED.imap_security, smtp_host = EXCLUDED.smtp_host, smtp_port = EXCLUDED.smtp_port,
           smtp_security = EXCLUDED.smtp_security, email_domain = EXCLUDED.email_domain,
           tls_servername = EXCLUDED.tls_servername, username_mode = EXCLUDED.username_mode,
           allow_invalid_certificate = EXCLUDED.allow_invalid_certificate, max_attachment_mb = EXCLUDED.max_attachment_mb,
           max_accounts_per_user = EXCLUDED.max_accounts_per_user, allow_server_override = EXCLUDED.allow_server_override,
           save_sent_copy = EXCLUDED.save_sent_copy, updated_by = EXCLUDED.updated_by, updated_at = now()
         RETURNING ${SETTINGS_COLUMNS}`,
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
          input.maxAccountsPerUser,
          input.allowServerOverride,
          input.saveSentCopy,
          userId,
        ],
      );
      return mapSettings(rows[0]!);
    });
  }

  /** Mọi hộp thư của một người theo thứ tự hiển thị. */
  async accounts(tenantId: string, userId: string): Promise<MailAccountRow[]> {
    return guardMailSchema(async () => {
      const db = await this.databases.pool(tenantId);
      const { rows } = await db.query<AccountSqlRow>(
        `SELECT ${ACCOUNT_COLUMNS} FROM core_schema.mail_accounts WHERE user_id = $1 ORDER BY sort_order, created_at`,
        [userId],
      );
      return rows.map(mapAccount);
    });
  }

  /** Thêm hộp thư mới hoặc cập nhật thông tin đăng nhập của hộp thư đã có (cùng `id` và `userId`). */
  async saveAccount(tenantId: string, input: SaveAccountInput): Promise<MailAccountRow> {
    return guardMailSchema(async () => {
      const db = await this.databases.pool(tenantId);
      try {
        const { rows } = await db.query<AccountSqlRow>(
          `INSERT INTO core_schema.mail_accounts
             (id, user_id, email, username, password_cipher, display_name, color, server_override, is_default, sort_order,
              status, last_error, last_checked_at)
           SELECT $1, $2, $3, $4, $5, $6, $7, $8::jsonb,
                  NOT EXISTS (SELECT 1 FROM core_schema.mail_accounts WHERE user_id = $2),
                  COALESCE((SELECT max(sort_order) + 1 FROM core_schema.mail_accounts WHERE user_id = $2), 0),
                  'ok', '', now()
            WHERE (SELECT count(*) FROM core_schema.mail_accounts WHERE user_id = $2) < $9
               OR EXISTS (SELECT 1 FROM core_schema.mail_accounts WHERE id = $1 AND user_id = $2)
           ON CONFLICT (id) DO UPDATE SET
             email = EXCLUDED.email, username = EXCLUDED.username, password_cipher = EXCLUDED.password_cipher,
             display_name = EXCLUDED.display_name, color = EXCLUDED.color, server_override = EXCLUDED.server_override,
             status = 'ok', last_error = '', last_checked_at = now(), updated_at = now(),
             notified_uid_validity = CASE WHEN core_schema.mail_accounts.email = EXCLUDED.email THEN core_schema.mail_accounts.notified_uid_validity END,
             notified_uid_next = CASE WHEN core_schema.mail_accounts.email = EXCLUDED.email THEN core_schema.mail_accounts.notified_uid_next END
           WHERE core_schema.mail_accounts.user_id = EXCLUDED.user_id
           RETURNING ${ACCOUNT_COLUMNS}`,
          [
            input.id,
            input.userId,
            input.email,
            input.username,
            input.passwordCipher,
            input.displayName,
            input.color,
            input.serverOverride ? JSON.stringify(input.serverOverride) : null,
            input.maxAccounts,
          ],
        );
        if (!rows[0]) throw mailInvalid(`Mỗi người tối đa ${input.maxAccounts} hộp thư.`);
        return mapAccount(rows[0]);
      } catch (error) {
        if ((error as { code?: string } | null)?.code === '23505') throw mailInvalid('Hộp thư này đã được thêm. Chọn "Đổi mật khẩu" nếu cần cập nhật.');
        throw error;
      }
    });
  }

  async updateProfile(tenantId: string, userId: string, accountId: string, patch: ProfilePatch): Promise<MailAccountRow | null> {
    return guardMailSchema(async () => {
      const db = await this.databases.pool(tenantId);
      const { rows } = await db.query<AccountSqlRow>(
        `UPDATE core_schema.mail_accounts SET
           display_name = COALESCE($3, display_name), signature = COALESCE($4, signature), color = COALESCE($5, color),
           notify = COALESCE($6, notify), sort_order = COALESCE($7, sort_order), updated_at = now()
         WHERE id = $1 AND user_id = $2 RETURNING ${ACCOUNT_COLUMNS}`,
        [accountId, userId, patch.displayName ?? null, patch.signature ?? null, patch.color ?? null, patch.notify ?? null, patch.sortOrder ?? null],
      );
      if (rows[0] && patch.isDefault === true) {
        await db.query(`UPDATE core_schema.mail_accounts SET is_default = (id = $1) WHERE user_id = $2`, [accountId, userId]);
        return { ...mapAccount(rows[0]), isDefault: true };
      }
      return rows[0] ? mapAccount(rows[0]) : null;
    });
  }

  /** Xoá một hộp thư (không đụng hộp thư khác); xoá hộp mặc định thì hộp đầu tiên còn lại thành mặc định. */
  async deleteAccount(tenantId: string, userId: string, accountId: string): Promise<boolean> {
    return guardMailSchema(async () => {
      const db = await this.databases.pool(tenantId);
      const result = await db.query(`DELETE FROM core_schema.mail_accounts WHERE id = $1 AND user_id = $2`, [accountId, userId]);
      if ((result.rowCount ?? 0) === 0) return false;
      await db.query(
        `UPDATE core_schema.mail_accounts SET is_default = true
          WHERE id = (SELECT id FROM core_schema.mail_accounts WHERE user_id = $1 ORDER BY sort_order, created_at LIMIT 1)
            AND NOT EXISTS (SELECT 1 FROM core_schema.mail_accounts WHERE user_id = $1 AND is_default)`,
        [userId],
      );
      return true;
    });
  }

  /** Ghi trạng thái hộp thư (mật khẩu sai, lỗi) để lần sau không tự thử lại dồn dập. Không ném lỗi khi thiếu bảng. */
  async markStatus(tenantId: string, accountId: string, status: MailAccountStatus, error: string): Promise<void> {
    try {
      const db = await this.databases.pool(tenantId);
      await db.query(
        `UPDATE core_schema.mail_accounts SET status = $2, last_error = $3, last_checked_at = now(), updated_at = now() WHERE id = $1`,
        [accountId, status, error.slice(0, 500)],
      );
    } catch (cause) {
      if (!isMissingMailSchema(cause)) throw cause;
    }
  }

  /** Đánh dấu hộp thư đang được dùng (cho việc quét thư mới); chỉ ghi nếu lần trước đã quá 30 giây. */
  async touchActive(tenantId: string, accountId: string): Promise<void> {
    try {
      const db = await this.databases.pool(tenantId);
      await db.query(
        `UPDATE core_schema.mail_accounts SET last_active_at = now()
          WHERE id = $1 AND (last_active_at IS NULL OR last_active_at < now() - interval '30 seconds')`,
        [accountId],
      );
    } catch (cause) {
      if (!isMissingMailSchema(cause)) throw cause;
    }
  }
}
