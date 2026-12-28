import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { inTransaction, type createPostgresPool } from '@enterprise-platform/adapter-database';
import {
  formatFromHeader,
  isEmailAddress,
  parseFromHeader,
  smtpConfigFromEnv,
  type SmtpConfig,
} from '@enterprise-platform/adapter-mail';
import type { PlatformMailSettings, SavePlatformMailSettingsRequest } from '@enterprise-platform/contracts-identity';
import { BadRequestException, ConflictException, Logger } from '@nestjs/common';
import { audit } from './tenant-limits-db.js';

type Pool = ReturnType<typeof createPostgresPool>;

/**
 * Khoá gốc dùng để mã hoá mật khẩu SMTP: DÙNG LẠI `MAIL_SECRET_KEY` đã đặt cho `api` và `worker` (khoá của tính năng Mail), nhưng tách khoá CON
 * riêng bằng HKDF với nhãn khác (`platform/system-mail-smtp-password`) nên bản mã của hai tính năng không lẫn được sang nhau. Không có khoá
 * thì không lưu được mật khẩu (màn Super admin báo rõ), không bao giờ lưu thô.
 */
export const SYSTEM_MAIL_SECRET_ENV = 'MAIL_SECRET_KEY';
const MIN_SECRET_LENGTH = 32;
const CIPHER_PREFIX = 'v1';
const KEY_LABEL = 'platform/system-mail-smtp-password';
const AAD = 'platform/system-mail';

export class SystemMailSecrets {
  private constructor(private readonly key: Buffer) {}

  static fromEnv(env: NodeJS.ProcessEnv = process.env): SystemMailSecrets | undefined {
    const secret = env[SYSTEM_MAIL_SECRET_ENV]?.trim();
    if (!secret || secret.length < MIN_SECRET_LENGTH) return undefined;
    return SystemMailSecrets.fromSecret(secret);
  }

  static fromSecret(secret: string): SystemMailSecrets {
    return new SystemMailSecrets(Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.alloc(0), KEY_LABEL, 32)));
  }

  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(AAD, 'utf8'));
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return [CIPHER_PREFIX, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
  }

  /** Ném lỗi khi bản mã hỏng hoặc mã bằng khoá gốc khác. */
  decrypt(token: string): string {
    const [prefix, iv, tag, body] = token.split('.');
    if (prefix !== CIPHER_PREFIX || !iv || !tag || body === undefined) throw new Error('Bản mã không đúng định dạng.');
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64url'));
    decipher.setAAD(Buffer.from(AAD, 'utf8'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
  }
}

interface MailRow {
  host: string;
  port: number;
  secure: boolean;
  username: string | null;
  password_enc: string | null;
  from_address: string;
  from_name: string | null;
  updated_at: Date;
}

const SELECT = `SELECT host, port, secure, username, password_enc, from_address, from_name, updated_at
                  FROM subscription_schema.platform_system_mail WHERE id = 1`;

/** Cấu hình đọc lại sau chừng này (mỗi replica `api`); lưu ở replica nào thì replica đó xoá cache ngay. */
const CACHE_MS = 30_000;
const HOST = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
const DECRYPT_PROBLEM = 'Không giải mã được mật khẩu SMTP đã lưu (khoá MAIL_SECRET_KEY trên máy chủ đã đổi). Nhập lại mật khẩu rồi lưu.';

function missingTable(error: unknown): boolean {
  const code = (error as { code?: string }).code;
  return code === '42P01' || code === '42703' || code === '3F000';
}

const invalid = (message: string) => new BadRequestException({ code: 'INVALID_INPUT', message });

function oneLine(value: unknown, label: string, max: number, required: boolean): string | null {
  if (value === undefined || value === null || value === '') {
    if (required) throw invalid(`Chưa nhập ${label}.`);
    return null;
  }
  if (typeof value !== 'string') throw invalid(`${label[0]?.toUpperCase()}${label.slice(1)} không hợp lệ.`);
  const trimmed = value.trim();
  if (!trimmed) {
    if (required) throw invalid(`Chưa nhập ${label}.`);
    return null;
  }
  if (trimmed.length > max || /[\r\n\0]/.test(trimmed)) throw invalid(`${label[0]?.toUpperCase()}${label.slice(1)} không hợp lệ.`);
  return trimmed;
}

interface Resolved {
  readonly settings: PlatformMailSettings;
  readonly config: SmtpConfig | null;
}

/**
 * Cấu hình thư hệ thống của Super admin: ưu tiên dòng trong DB nền tảng, không có thì biến `SMTP_*`, không có nữa thì chưa cấu hình. `resolve()`
 * là nguồn động của `SmtpMailer` (cache 30 giây, lưu là xoá cache) nên đổi cấu hình là có hiệu lực ngay. Mật khẩu chỉ ghi, không bao giờ trả ra.
 */
export class SystemMailSettingsService {
  private readonly logger = new Logger('SystemMail');
  private cached: { readonly value: Resolved; readonly at: number } | undefined;

  constructor(
    private readonly pool: Pool,
    private readonly secrets: SystemMailSecrets | undefined = SystemMailSecrets.fromEnv(),
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly now: () => number = Date.now,
  ) {}

  /** Nguồn cấu hình cho `SmtpMailer`. */
  async resolveConfig(): Promise<SmtpConfig | null> {
    return (await this.resolve()).config;
  }

  async settings(): Promise<PlatformMailSettings> {
    return (await this.resolve(true)).settings;
  }

  invalidate(): void {
    this.cached = undefined;
  }

  private async resolve(fresh = false): Promise<Resolved> {
    if (!fresh && this.cached && this.now() - this.cached.at < CACHE_MS) return this.cached.value;
    const value = await this.load();
    this.cached = { value, at: this.now() };
    return value;
  }

  private async row(): Promise<MailRow | undefined> {
    try {
      return (await this.pool.query<MailRow>(SELECT)).rows[0];
    } catch (error) {
      if (missingTable(error)) return undefined;
      throw error;
    }
  }

  private async load(): Promise<Resolved> {
    const encryptionReady = Boolean(this.secrets);
    const row = await this.row();
    if (row) {
      let pass: string | undefined;
      let problem: string | null = null;
      if (row.password_enc) {
        try {
          if (!this.secrets) throw new Error('Thiếu khoá.');
          pass = this.secrets.decrypt(row.password_enc);
        } catch {
          problem = DECRYPT_PROBLEM;
          this.logger.warn('Không giải mã được mật khẩu SMTP của thư hệ thống (MAIL_SECRET_KEY đã đổi hoặc chưa đặt).');
        }
      }
      const plaintext = this.env['SMTP_PLAINTEXT']?.trim().toLowerCase() === 'true' && this.env['NODE_ENV'] !== 'production';
      const config: SmtpConfig | null = problem
        ? null
        : {
            host: row.host,
            port: row.port,
            secure: row.secure,
            requireTls: !row.secure && !plaintext,
            user: row.username ?? undefined,
            pass: row.username ? pass : undefined,
            from: formatFromHeader(row.from_address, row.from_name),
          };
      return {
        config,
        settings: {
          source: 'database',
          configured: config !== null,
          host: row.host,
          port: row.port,
          secure: row.secure,
          user: row.username,
          hasPassword: Boolean(row.password_enc),
          from: row.from_address,
          fromName: row.from_name,
          updatedAt: row.updated_at.toISOString(),
          encryptionReady,
          problem,
        },
      };
    }
    const env = smtpConfigFromEnv(this.env);
    if (env) {
      const from = parseFromHeader(env.from);
      return {
        config: env,
        settings: {
          source: 'env',
          configured: true,
          host: env.host,
          port: env.port,
          secure: env.secure,
          user: env.user ?? null,
          hasPassword: Boolean(env.pass),
          from: from.address,
          fromName: from.name,
          updatedAt: null,
          encryptionReady,
          problem: null,
        },
      };
    }
    return {
      config: null,
      settings: {
        source: 'none',
        configured: false,
        host: null,
        port: null,
        secure: false,
        user: null,
        hasPassword: false,
        from: null,
        fromName: null,
        updatedAt: null,
        encryptionReady,
        problem: null,
      },
    };
  }

  async save(input: SavePlatformMailSettingsRequest, actorId: string): Promise<PlatformMailSettings> {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) throw invalid('Dữ liệu không hợp lệ.');
    const host = oneLine(input.host, 'máy chủ SMTP', 253, true) as string;
    if (!HOST.test(host)) throw invalid('Máy chủ SMTP chỉ gồm tên miền hoặc địa chỉ IP, không có http:// hay cổng.');
    const port = typeof input.port === 'string' ? Number(input.port) : input.port;
    if (typeof port !== 'number' || !Number.isInteger(port) || port <= 0 || port >= 65_536) throw invalid('Cổng không hợp lệ.');
    if (typeof input.secure !== 'boolean') throw invalid('Kiểu bảo mật không hợp lệ.');
    const user = oneLine(input.user, 'tài khoản', 255, false);
    const from = oneLine(input.from, 'địa chỉ gửi', 254, true) as string;
    if (!isEmailAddress(from)) throw invalid('Địa chỉ gửi không hợp lệ.');
    const fromName = oneLine(input.fromName, 'tên người gửi', 120, false)?.replace(/["<>\\]/g, '').trim() || null;
    if (input.password !== undefined && input.password !== null && typeof input.password !== 'string') throw invalid('Mật khẩu không hợp lệ.');
    const password = typeof input.password === 'string' && input.password !== '' ? input.password : undefined;
    if (password !== undefined && (password.length > 512 || /[\r\n\0]/.test(password))) throw invalid('Mật khẩu không hợp lệ.');
    let passwordCipher: string | undefined;
    if (password !== undefined) {
      if (!user) throw invalid('Nhập tài khoản SMTP trước khi đặt mật khẩu.');
      if (!this.secrets) {
        throw new ConflictException({
          code: 'SECRET_KEY_MISSING',
          message: 'Máy chủ chưa có khoá mã hoá MAIL_SECRET_KEY nên chưa lưu được mật khẩu SMTP.',
        });
      }
      passwordCipher = this.secrets.encrypt(password);
    }

    await inTransaction(this.pool, async (client) => {
      const before = (await client.query<MailRow>(`${SELECT} FOR UPDATE`)).rows[0];
      // Bỏ tài khoản thì bỏ luôn mật khẩu; đổi tài khoản mà không nhập mật khẩu mới thì giữ mật khẩu cũ.
      const cipher = !user ? null : passwordCipher !== undefined ? passwordCipher : (before?.password_enc ?? null);
      await client.query(
        `INSERT INTO subscription_schema.platform_system_mail
           (id, host, port, secure, username, password_enc, from_address, from_name, updated_by, updated_at)
         VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, now())
         ON CONFLICT (id) DO UPDATE SET
           host = EXCLUDED.host, port = EXCLUDED.port, secure = EXCLUDED.secure, username = EXCLUDED.username,
           password_enc = EXCLUDED.password_enc, from_address = EXCLUDED.from_address, from_name = EXCLUDED.from_name,
           updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [host, port, input.secure, user, cipher, from, fromName, actorId],
      );
      // Nhật ký không bao giờ chứa mật khẩu, chỉ ghi "đổi/giữ/xoá".
      await audit(client, actorId, null, 'platform.system-mail.set', {
        host,
        port,
        secure: input.secure,
        user,
        from,
        fromName,
        password: passwordCipher !== undefined ? 'changed' : cipher ? 'unchanged' : 'none',
      });
    });
    this.invalidate();
    return this.settings();
  }
}
