import { createTransport } from 'nodemailer';

/**
 * Gửi thư hệ thống qua SMTP (mã xác minh, thư thử cấu hình). Cấu hình bằng biến `SMTP_*` (docs/smtp.md); thiếu `SMTP_HOST`
 * hoặc `SMTP_FROM` là tắt. Không bao giờ tắt kiểm chứng chỉ TLS của máy chủ thư.
 */
export interface SmtpConfig {
  readonly host: string;
  readonly port: number;
  /** `true`: TLS ngay từ đầu (thường cổng 465). `false`: nâng lên STARTTLS (thường cổng 587). */
  readonly secure: boolean;
  /** Bắt buộc STARTTLS khi `secure` là `false`. Chỉ tắt được ở máy dev (`SMTP_PLAINTEXT=true`), cho hộp thư thử không có TLS. */
  readonly requireTls: boolean;
  readonly user?: string;
  readonly pass?: string;
  /** Người gửi, ví dụ `SVN ERP <no-reply@auth.svndts.com>`. */
  readonly from: string;
}

export interface MailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html?: string;
}

/** Tình trạng cấu hình để màn quản trị hiển thị; không chứa mật khẩu. */
export interface MailStatus {
  readonly configured: boolean;
  readonly host?: string;
  readonly port?: number;
  readonly secure?: boolean;
  readonly from?: string;
  /** Có đăng nhập SMTP (`SMTP_USER`) hay gửi không xác thực. */
  readonly authenticated?: boolean;
}

export class MailNotConfiguredError extends Error {
  constructor() {
    super('Chưa cấu hình máy chủ thư (SMTP_HOST, SMTP_FROM).');
    this.name = 'MailNotConfiguredError';
  }
}

/** Máy chủ thư từ chối hoặc không kết nối được. `message` đã viết sẵn cho người quản trị đọc. */
export class MailDeliveryError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'MailDeliveryError';
  }
}

const EMAIL = /^[^\s@<>()[\],;:"\\]+@[^\s@<>()[\],;:"\\]+\.[^\s@<>()[\],;:"\\]+$/;

/** Một địa chỉ thư đơn (không nhận danh sách, không nhận dạng `Tên <địa chỉ>`). */
export function isEmailAddress(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 254 && EMAIL.test(value);
}

export function smtpConfigFromEnv(env: NodeJS.ProcessEnv = process.env): SmtpConfig | null {
  const host = env['SMTP_HOST']?.trim();
  const from = env['SMTP_FROM']?.trim();
  if (!host || !from) return null;
  const parsedPort = Number.parseInt(env['SMTP_PORT']?.trim() ?? '', 10);
  const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort < 65_536 ? parsedPort : 587;
  const secureFlag = env['SMTP_SECURE']?.trim().toLowerCase();
  const secure = secureFlag === 'true' ? true : secureFlag === 'false' ? false : port === 465;
  const plaintext = env['SMTP_PLAINTEXT']?.trim().toLowerCase() === 'true' && env['NODE_ENV'] !== 'production';
  const user = env['SMTP_USER']?.trim() || undefined;
  const pass = user ? env['SMTP_PASS'] || undefined : undefined;
  return { host, port, secure, requireTls: !secure && !plaintext, user, pass, from };
}

/** Phần của transport nodemailer mà adapter dùng (để test thay bằng bản giả). */
export interface MailTransport {
  sendMail(options: {
    from: string;
    to: string;
    subject: string;
    text: string;
    html?: string;
    headers?: Record<string, string>;
  }): Promise<{ messageId?: string }>;
}

export type MailTransportFactory = (config: SmtpConfig) => MailTransport;

export const smtpTransport: MailTransportFactory = (config) =>
  createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    requireTLS: config.requireTls,
    auth: config.user ? { user: config.user, pass: config.pass } : undefined,
    tls: { minVersion: 'TLSv1.2' },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });

const singleLine = (value: string) => value.replace(/[\r\n]+/g, ' ').trim();

/** Diễn giải lỗi của nodemailer cho người quản trị: lỗi gì, kiểm biến nào. */
export function describeMailError(error: unknown): MailDeliveryError {
  const detail = error as { code?: unknown; responseCode?: unknown; response?: unknown; message?: unknown };
  const code = typeof detail?.code === 'string' ? detail.code : undefined;
  const reply = typeof detail?.response === 'string' ? singleLine(detail.response).slice(0, 160) : '';
  const suffix = reply ? ` Máy chủ trả: ${reply}` : '';
  switch (code) {
    case 'EAUTH':
      return new MailDeliveryError(`Máy chủ thư từ chối đăng nhập: kiểm tra SMTP_USER và SMTP_PASS.${suffix}`, code);
    case 'ECONNECTION':
    case 'ESOCKET':
    case 'ETIMEDOUT':
    case 'EDNS':
      return new MailDeliveryError(`Không kết nối được máy chủ thư: kiểm tra SMTP_HOST, SMTP_PORT và SMTP_SECURE.${suffix}`, code);
    case 'ETLS':
      return new MailDeliveryError(`Không bắt tay TLS được với máy chủ thư: kiểm tra SMTP_PORT và SMTP_SECURE.${suffix}`, code);
    case 'EENVELOPE':
      return new MailDeliveryError(`Máy chủ thư từ chối địa chỉ gửi hoặc nhận: kiểm tra SMTP_FROM và địa chỉ nhận.${suffix}`, code);
    default: {
      const status = typeof detail?.responseCode === 'number' ? ` (mã ${detail.responseCode})` : '';
      return new MailDeliveryError(`Máy chủ thư không nhận thư${status}.${suffix}`, code);
    }
  }
}

export class SmtpMailer {
  private transport: MailTransport | undefined;

  constructor(
    private readonly config: SmtpConfig | null = smtpConfigFromEnv(),
    private readonly createMailTransport: MailTransportFactory = smtpTransport,
  ) {}

  get configured(): boolean {
    return this.config !== null;
  }

  status(): MailStatus {
    const config = this.config;
    if (!config) return { configured: false };
    return {
      configured: true,
      host: config.host,
      port: config.port,
      secure: config.secure,
      from: config.from,
      authenticated: Boolean(config.user),
    };
  }

  async send(message: MailMessage): Promise<{ messageId: string }> {
    const transport = this.connection();
    if (!isEmailAddress(message.to)) throw new MailDeliveryError('Địa chỉ nhận không hợp lệ.', 'EENVELOPE');
    try {
      const info = await transport.sendMail({
        from: this.requireConfig().from,
        to: message.to,
        subject: singleLine(message.subject),
        text: message.text,
        ...(message.html ? { html: message.html } : {}),
        // Thư tự động: hộp thư không trả lời vắng mặt, bộ lọc không coi là thư người viết.
        headers: { 'Auto-Submitted': 'auto-generated' },
      });
      return { messageId: info.messageId ?? '' };
    } catch (error) {
      throw describeMailError(error);
    }
  }

  private requireConfig(): SmtpConfig {
    if (!this.config) throw new MailNotConfiguredError();
    return this.config;
  }

  private connection(): MailTransport {
    const config = this.requireConfig();
    this.transport ??= this.createMailTransport(config);
    return this.transport;
  }
}
