import { createTransport } from 'nodemailer';

/**
 * Gửi thư hệ thống qua SMTP (mã xác nhận, mật khẩu mới, thư thử cấu hình). Cấu hình lấy từ một NGUỒN ĐỘNG (Super admin lưu trong DB nền tảng,
 * không có thì biến `SMTP_*`, docs/smtp.md) hoặc một cấu hình cố định; thiếu máy chủ hay người gửi là tắt. Không bao giờ tắt kiểm chứng chỉ TLS
 * của máy chủ thư.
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
  /** Có đăng nhập SMTP hay gửi không xác thực. */
  readonly authenticated?: boolean;
}

/**
 * Nguồn cấu hình động: gọi trước MỖI lần gửi (nguồn tự cache ngắn), nên đổi cấu hình là có hiệu lực ngay, không cần khởi động lại.
 * `null`: chưa cấu hình.
 */
export type SmtpConfigSource = () => Promise<SmtpConfig | null>;

export const MAIL_NOT_CONFIGURED_MESSAGE = 'Hệ thống chưa cấu hình email.';

export class MailNotConfiguredError extends Error {
  constructor() {
    super(MAIL_NOT_CONFIGURED_MESSAGE);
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
  /** Đóng kết nối khi cấu hình đổi (transport của nodemailer có `close`). */
  close?(): void;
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

/**
 * Tiêu đề `From` từ tên hiển thị và địa chỉ: `"Tên" <địa chỉ>`; tên rỗng thì chỉ địa chỉ. Bỏ ký tự làm hỏng tiêu đề (xuống dòng,
 * ngoặc kép, dấu `<>`, gạch chéo ngược) để tên không chèn được tiêu đề khác.
 */
export function formatFromHeader(address: string, name?: string | null): string {
  const clean = (name ?? '').replace(/[\r\n"<>\\]+/g, ' ').replace(/\s+/g, ' ').trim();
  return clean ? `"${clean}" <${address}>` : address;
}

/** Tách `Tên <địa chỉ>` (hoặc chỉ địa chỉ) của `SMTP_FROM` để màn quản trị hiển thị; không khớp thì cả chuỗi là địa chỉ. */
export function parseFromHeader(value: string): { readonly address: string; readonly name: string | null } {
  const match = /^\s*"?([^"<]*?)"?\s*<([^<>\s]+)>\s*$/.exec(value);
  if (match) return { address: match[2] ?? '', name: match[1]?.trim() || null };
  return { address: value.trim(), name: null };
}

/** Khoá so sánh hai cấu hình để biết có cần mở kết nối mới không (mật khẩu chỉ nằm trong bộ nhớ). */
const transportKey = (config: SmtpConfig) =>
  JSON.stringify([config.host, config.port, config.secure, config.requireTls, config.user ?? '', config.pass ?? '']);

/** Diễn giải lỗi của nodemailer cho người quản trị: lỗi gì, kiểm biến nào. */
export function describeMailError(error: unknown): MailDeliveryError {
  const detail = error as { code?: unknown; responseCode?: unknown; response?: unknown; message?: unknown };
  const code = typeof detail?.code === 'string' ? detail.code : undefined;
  const reply = typeof detail?.response === 'string' ? singleLine(detail.response).slice(0, 160) : '';
  const suffix = reply ? ` Máy chủ trả: ${reply}` : '';
  switch (code) {
    case 'EAUTH':
      return new MailDeliveryError(`Máy chủ thư từ chối đăng nhập: kiểm tra tài khoản và mật khẩu SMTP.${suffix}`, code);
    case 'ECONNECTION':
    case 'ESOCKET':
    case 'ETIMEDOUT':
    case 'EDNS':
      return new MailDeliveryError(`Không kết nối được máy chủ thư: kiểm tra máy chủ, cổng và kiểu bảo mật.${suffix}`, code);
    case 'ETLS':
      return new MailDeliveryError(`Không bắt tay TLS được với máy chủ thư: kiểm tra cổng và kiểu bảo mật.${suffix}`, code);
    case 'EENVELOPE':
      return new MailDeliveryError(`Máy chủ thư từ chối địa chỉ gửi hoặc nhận: kiểm tra địa chỉ gửi và địa chỉ nhận.${suffix}`, code);
    default: {
      const status = typeof detail?.responseCode === 'number' ? ` (mã ${detail.responseCode})` : '';
      return new MailDeliveryError(`Máy chủ thư không nhận thư${status}.${suffix}`, code);
    }
  }
}

export class SmtpMailer {
  private transport: { readonly key: string; readonly value: MailTransport } | undefined;
  private readonly source: SmtpConfigSource;

  /** `config`: cấu hình cố định (`null` = tắt) hoặc nguồn động gọi trước mỗi lần gửi. Mặc định đọc biến `SMTP_*` một lần. */
  constructor(
    config: SmtpConfig | null | SmtpConfigSource = smtpConfigFromEnv(),
    private readonly createMailTransport: MailTransportFactory = smtpTransport,
  ) {
    this.source = typeof config === 'function' ? config : async () => config;
  }

  /** Cấu hình đang có hiệu lực (đọc lại nguồn). */
  current(): Promise<SmtpConfig | null> {
    return this.source();
  }

  async isConfigured(): Promise<boolean> {
    return (await this.current()) !== null;
  }

  async status(): Promise<MailStatus> {
    const config = await this.current();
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
    const config = await this.current();
    if (!config) throw new MailNotConfiguredError();
    if (!isEmailAddress(message.to)) throw new MailDeliveryError('Địa chỉ nhận không hợp lệ.', 'EENVELOPE');
    const transport = this.connection(config);
    try {
      const info = await transport.sendMail({
        from: config.from,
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

  /** Dùng lại một kết nối cho tới khi máy chủ, cổng, bảo mật hay tài khoản đổi; đổi thì đóng kết nối cũ, mở kết nối mới. */
  private connection(config: SmtpConfig): MailTransport {
    const key = transportKey(config);
    if (this.transport?.key === key) return this.transport.value;
    try {
      this.transport?.value.close?.();
    } catch {
      // Kết nối cũ đã đứt: bỏ qua.
    }
    const value = this.createMailTransport(config);
    this.transport = { key, value };
    return value;
  }
}
