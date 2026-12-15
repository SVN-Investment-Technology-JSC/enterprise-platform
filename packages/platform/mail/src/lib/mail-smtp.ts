import { sniName } from './mail-host-policy.js';
import { randomUUID } from 'node:crypto';
import { createTransport, type Transporter } from 'nodemailer';
import { htmlToPlainText, sanitizeMailHtml } from './mail-html.js';
import { safeFileName } from './mail-parse.js';

export interface SmtpConnection {
  readonly host: string;
  readonly port: number;
  readonly security: 'ssl' | 'starttls';
  readonly servername: string | undefined;
  readonly allowInvalidCertificate: boolean;
  readonly username: string;
  readonly password: string;
  /** Tên khai báo trong EHLO: tên miền của email người gửi. */
  readonly clientName: string;
}

export function createSmtpTransport(connection: SmtpConnection): Transporter {
  return createTransport({
    host: connection.host,
    port: connection.port,
    secure: connection.security === 'ssl',
    requireTLS: connection.security === 'starttls',
    // Không có tên đăng nhập thì bắt tay không đăng nhập (dùng cho "Kiểm tra kết nối" của quản trị).
    ...(connection.username ? { auth: { user: connection.username, pass: connection.password } } : {}),
    name: connection.clientName,
    tls: {
      rejectUnauthorized: !connection.allowInvalidCertificate,
      ...(sniName(connection.servername) ? { servername: sniName(connection.servername) } : {}),
    },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 60_000,
    logger: false,
  });
}

export interface OutgoingAttachment {
  readonly filename: string;
  readonly content: Buffer;
  readonly contentType?: string;
}

export interface OutgoingMessage {
  readonly from: { readonly name: string; readonly address: string };
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly subject: string;
  readonly html: string;
  readonly inReplyTo?: string;
  readonly references?: readonly string[];
  readonly attachments: readonly OutgoingAttachment[];
  readonly priority?: 'high' | 'normal' | 'low';
  readonly readReceipt?: boolean;
  /** Tiêu đề thêm (thư tự động: Auto-Submitted...). */
  readonly headers?: Readonly<Record<string, string>>;
  /** Phần lịch (iCalendar) kèm theo, ví dụ lời mời họp hoặc phản hồi. */
  readonly icalEvent?: { readonly method: string; readonly content: string };
}

export interface BuiltMessage {
  readonly messageId: string;
  /** Thư gửi đi (không có Bcc trong tiêu đề). */
  readonly wire: Buffer;
  /** Bản lưu (giữ Bcc), dùng cho thư mục Đã gửi và Nháp. */
  readonly stored: Buffer;
  readonly recipients: readonly string[];
}

/** Dòng tiêu đề không được chứa xuống dòng (chống chèn tiêu đề). */
export function singleLine(value: string): string {
  return value.replace(/[\r\n\u2028\u2029]+/g, ' ').trim();
}

/** Dựng thư MIME: HTML đã làm sạch kèm bản văn bản thuần và tệp đính kèm. Không gửi gì. */
export async function buildMessage(message: OutgoingMessage): Promise<BuiltMessage> {
  const domain = message.from.address.slice(message.from.address.lastIndexOf('@') + 1) || 'localhost';
  const messageId = `<${randomUUID()}@${domain}>`;
  const html = sanitizeMailHtml(message.html, { allowRemoteImages: true }).html;
  const options = {
    from: { name: singleLine(message.from.name), address: message.from.address },
    to: [...message.to],
    cc: [...message.cc],
    bcc: [...message.bcc],
    subject: singleLine(message.subject),
    html,
    text: htmlToPlainText(html),
    messageId,
    ...(message.inReplyTo ? { inReplyTo: message.inReplyTo } : {}),
    ...(message.references?.length ? { references: [...message.references] } : {}),
    ...(message.icalEvent ? { icalEvent: { method: message.icalEvent.method, content: message.icalEvent.content } } : {}),
    attachments: message.attachments.map((attachment) => ({
      filename: safeFileName(attachment.filename),
      content: attachment.content,
      ...(attachment.contentType ? { contentType: attachment.contentType } : {}),
    })),
    ...(message.priority && message.priority !== 'normal' ? { priority: message.priority } : {}),
    headers: {
      'X-Mailer': 'ERP Mail',
      ...(message.headers ?? {}),
      ...(message.readReceipt ? { 'Disposition-Notification-To': message.from.address } : {}),
    },
  };
  const build = async (keepBcc: boolean): Promise<Buffer> => {
    const transport = createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
    const info = (await transport.sendMail({ ...options, keepBcc } as Parameters<typeof transport.sendMail>[0])) as unknown as { message: Buffer };
    return info.message;
  };
  const [wire, stored] = await Promise.all([build(false), build(true)]);
  return { messageId, wire, stored, recipients: [...new Set([...message.to, ...message.cc, ...message.bcc].map((item) => item.trim()))] };
}

export async function sendRaw(transport: Transporter, from: string, built: BuiltMessage): Promise<void> {
  await transport.sendMail({ envelope: { from, to: [...built.recipients] }, raw: built.wire });
}
