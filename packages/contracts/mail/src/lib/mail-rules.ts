import type { MailEndpointSettings, MailSecurity, SaveMailServerSettingsRequest } from './mail-contracts.js';

/** Giới hạn dùng chung cho web và API. */
export const MAIL_PAGE_SIZE = 30;
export const MAIL_MAX_PAGE_SIZE = 100;
export const MAIL_MAX_RECIPIENTS = 50;
export const MAIL_MAX_SUBJECT = 300;
export const MAIL_DEFAULT_MAX_ATTACHMENT_MB = 20;
export const MAIL_ABSOLUTE_MAX_ATTACHMENT_MB = 50;
export const MAIL_MAX_ATTACHMENT_FILES = 10;
export const MAIL_MAX_SIGNATURE = 4000;
export const MAIL_DEFAULT_MAX_ACCOUNTS = 10;
export const MAIL_MAX_ACCOUNTS_LIMIT = 20;
/** Số kết nối IMAP đồng thời tối đa mỗi người (mỗi hộp thư một kết nối; vượt thì đóng kết nối nhàn rỗi lâu nhất). */
export const MAIL_MAX_SESSIONS_PER_USER = 3;
/** Danh mục màu của thư (IMAP keyword `$label<n>`). Tên hiển thị mặc định; màu cố định. */
export const MAIL_CATEGORIES = [
  { id: 1, label: 'Quan trọng', color: '#dc2626' },
  { id: 2, label: 'Công việc', color: '#ea580c' },
  { id: 3, label: 'Cá nhân', color: '#16a34a' },
  { id: 4, label: 'Cần làm', color: '#2563eb' },
  { id: 5, label: 'Để sau', color: '#7c3aed' },
  { id: 6, label: 'Khách hàng', color: '#0891b2' },
] as const;

/** Chuẩn hoá chủ đề để gom hội thoại: bỏ tiền tố Re:/Fwd:/Trả lời:/Chuyển tiếp: lặp lại, khoảng trắng, hoa thường. */
export function conversationKey(subject: string): string {
  let text = subject.trim();
  for (let guard = 0; guard < 6; guard += 1) {
    const next = text.replace(/^(re|fwd?|fw|trả lời|chuyển tiếp)\s*(\[\d+\])?\s*:\s*/i, '');
    if (next === text) break;
    text = next;
  }
  return text.replace(/\s+/g, ' ').toLowerCase();
}

export const MAIL_ACCOUNT_COLORS = ['#2563eb', '#0f766e', '#b45309', '#7c3aed', '#be123c', '#475569'] as const;

export function isMailColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

const EMAIL = /^[^\s@<>()[\],;:"\\]+@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

export function isMailAddress(value: string): boolean {
  const text = value.trim();
  return text.length <= 254 && EMAIL.test(text);
}

/** Tên miền của một địa chỉ email (chữ thường), rỗng nếu không hợp lệ. */
export function mailDomainOf(email: string): string {
  const text = email.trim().toLowerCase();
  return isMailAddress(text) ? text.slice(text.lastIndexOf('@') + 1) : '';
}

/** Tên miền hợp lệ (không có `@`, `/`, khoảng trắng). */
export function isMailDomain(value: string): boolean {
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(value.trim());
}

/**
 * Gợi ý cấu hình theo tên miền email: máy chủ `mail.{tên miền}`, IMAP SSL 993, SMTP SSL 465. Chỉ là mặc định gợi ý,
 * chưa xác minh với nhà cung cấp; quản trị sửa tự do trước khi lưu.
 */
export function suggestMailServers(domain: string): { readonly imap: MailEndpointSettings; readonly smtp: MailEndpointSettings } {
  const host = isMailDomain(domain) ? `mail.${domain.trim().toLowerCase()}` : '';
  return {
    imap: { host, port: 993, security: 'ssl' },
    smtp: { host, port: 465, security: 'ssl' },
  };
}

/** Cổng gợi ý theo cách bảo mật, để đổi kiểu thì cổng đổi theo. */
export function defaultMailPort(kind: 'imap' | 'smtp', security: MailSecurity): number {
  if (kind === 'imap') return security === 'ssl' ? 993 : 143;
  return security === 'ssl' ? 465 : 587;
}

const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i;

function endpointProblem(label: string, value: MailEndpointSettings): string | undefined {
  const host = value.host?.trim() ?? '';
  if (!host) return `Nhập máy chủ ${label}.`;
  if (!HOST.test(host)) return `Máy chủ ${label} chỉ gồm tên miền hoặc địa chỉ IP, không kèm giao thức hay đường dẫn.`;
  if (!Number.isInteger(value.port) || value.port < 1 || value.port > 65535) return `Cổng ${label} phải từ 1 đến 65535.`;
  if (value.security !== 'ssl' && value.security !== 'starttls') return `Chọn kiểu bảo mật cho ${label}.`;
  return undefined;
}

/** Kiểm cấu hình máy chủ admin gửi lên; trả câu lỗi tiếng Việt đầu tiên, hoặc `undefined` khi hợp lệ. */
export function mailSettingsProblem(input: SaveMailServerSettingsRequest): string | undefined {
  const imap = endpointProblem('IMAP (nhận thư)', input.imap);
  if (imap) return imap;
  const smtp = endpointProblem('SMTP (gửi thư)', input.smtp);
  if (smtp) return smtp;
  if (input.emailDomain && !isMailDomain(input.emailDomain)) return 'Tên miền email không hợp lệ (ví dụ congty.vn).';
  const servername = input.tlsServername?.trim() ?? '';
  if (servername && !HOST.test(servername)) return 'Tên máy chủ trong chứng chỉ chỉ gồm tên miền.';
  if (!Number.isInteger(input.maxAccountsPerUser) || input.maxAccountsPerUser < 1 || input.maxAccountsPerUser > MAIL_MAX_ACCOUNTS_LIMIT) {
    return `Số hộp thư tối đa mỗi người phải từ 1 đến ${MAIL_MAX_ACCOUNTS_LIMIT}.`;
  }
  if (!Number.isFinite(input.maxAttachmentMb) || input.maxAttachmentMb < 1 || input.maxAttachmentMb > MAIL_ABSOLUTE_MAX_ATTACHMENT_MB) {
    return `Dung lượng tệp đính kèm tối đa phải từ 1 đến ${MAIL_ABSOLUTE_MAX_ATTACHMENT_MB} MB.`;
  }
  return undefined;
}

/** Tách chuỗi nhiều địa chỉ (phân cách `,` hoặc `;` hoặc xuống dòng), bỏ trống và trùng. */
export function splitMailAddresses(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of text.split(/[,;\n]+/)) {
    const match = /<([^<>]+)>\s*$/.exec(part.trim());
    const address = (match?.[1] ?? part).trim();
    if (!address) continue;
    const key = address.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(address);
  }
  return out;
}

export function normalizeMailSubject(subject: string, prefix: 'Re' | 'Fwd'): string {
  const text = subject.trim();
  const pattern = prefix === 'Re' ? /^(re|trả lời)\s*:/i : /^(fwd?|chuyển tiếp)\s*:/i;
  return pattern.test(text) ? text : `${prefix}: ${text}`.trim();
}

/** Tên hiển thị của một địa chỉ: tên nếu có, không thì phần trước `@`. */
export function mailDisplayName(address: { readonly name: string; readonly address: string } | null | undefined): string {
  if (!address) return '';
  return address.name.trim() || address.address;
}

/** Dựng tài liệu cho iframe sandbox: CSP chặn mọi tải ngoài (ảnh chỉ khi người dùng cho phép), mở liên kết ở tab mới. */
export function mailFrameDocument(html: string, allowRemoteImages: boolean): string {
  const images = allowRemoteImages ? "img-src data: https: http:" : 'img-src data:';
  const csp = `default-src 'none'; ${images}; style-src 'unsafe-inline'; font-src 'none'; frame-src 'none'; form-action 'none'`;
  return (
    `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}">` +
    `<base target="_blank"><style>html{overflow-x:hidden;scrollbar-width:thin;scrollbar-color:#cbd5e1 transparent}body{margin:0;padding:10px 12px;font:13.5px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1e293b;word-wrap:break-word;overflow-wrap:anywhere;overflow-x:hidden}` +
    `img,video,iframe{max-width:100%;height:auto}img:not([src]){display:none}table{max-width:100%}td,th{max-width:100%}blockquote{margin:8px 0 8px 4px;padding-left:10px;border-left:3px solid #cbd5e1;color:#475569}` +
    `a{color:#2563eb}pre{white-space:pre-wrap;max-width:100%;overflow-x:auto}</style></head><body>${html}</body></html>`
  );
}
