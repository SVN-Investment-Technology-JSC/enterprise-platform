import type { MailAddress, MailAttachmentInfo, MailFolderRole } from '@enterprise-platform/contracts-mail';

/** Cấu trúc MIME của imapflow (phần cần dùng). */
export interface MimeNode {
  part?: string;
  type: string;
  parameters?: { [key: string]: string };
  id?: string;
  encoding?: string;
  size?: number;
  disposition?: string;
  dispositionParameters?: { [key: string]: string };
  childNodes?: MimeNode[];
}

export interface TextPart {
  readonly part: string;
  readonly charset: string;
  readonly size: number;
}

export interface MessageParts {
  readonly text: TextPart | null;
  readonly html: TextPart | null;
  readonly attachments: readonly MailAttachmentInfo[];
}

const isMultipart = (node: MimeNode) => node.type.toLowerCase().startsWith('multipart/');

function partId(node: MimeNode, fallback: string): string {
  return node.part && node.part !== '' ? node.part : fallback;
}

function fileNameOf(node: MimeNode): string {
  return (node.dispositionParameters?.filename ?? node.parameters?.name ?? '').trim();
}

/**
 * Duyệt cấu trúc MIME: lấy phần văn bản chính (text/plain, text/html đầu tiên không phải tệp đính kèm) và danh sách tệp.
 * Ảnh nhúng trong thân (có Content-ID, không phải `attachment`) đánh dấu `inline`.
 */
export function describeParts(root: MimeNode | undefined): MessageParts {
  let text: TextPart | null = null;
  let html: TextPart | null = null;
  const attachments: MailAttachmentInfo[] = [];

  const visit = (node: MimeNode, fallbackPart: string): void => {
    if (isMultipart(node)) {
      (node.childNodes ?? []).forEach((child, index) => visit(child, `${node.part ? `${node.part}.` : ''}${index + 1}`));
      return;
    }
    const type = node.type.toLowerCase();
    const part = partId(node, fallbackPart);
    const filename = fileNameOf(node);
    const disposition = (node.disposition ?? '').toLowerCase();
    const isAttachment = disposition === 'attachment' || (filename !== '' && !(type.startsWith('text/') && disposition === 'inline' && !filename));
    if (!isAttachment && (type === 'text/plain' || type === 'text/html')) {
      const entry: TextPart = { part, charset: node.parameters?.charset ?? 'utf-8', size: node.size ?? 0 };
      if (type === 'text/plain' && !text) text = entry;
      if (type === 'text/html' && !html) html = entry;
      return;
    }
    if (type === 'message/delivery-status' || type === 'message/disposition-notification') return;
    const inline = !!node.id && disposition !== 'attachment' && type.startsWith('image/');
    attachments.push({
      part,
      filename: filename || (type.startsWith('image/') ? 'anh' : type === 'message/rfc822' ? 'thu-dinh-kem.eml' : 'tep-dinh-kem'),
      contentType: type,
      size: node.size ?? 0,
      inline,
    });
  };

  if (root) visit(root, '1');
  return { text, html, attachments };
}

/** Thư có tệp đính kèm thật (không tính ảnh nhúng trong thân). */
export function hasRealAttachment(root: MimeNode | undefined): boolean {
  return describeParts(root).attachments.some((attachment) => !attachment.inline);
}

export function addressOf(entry: { name?: string | undefined; address?: string | undefined } | undefined): MailAddress | null {
  const address = entry?.address?.trim();
  if (!address) return null;
  return { name: entry?.name?.trim() ?? '', address };
}

export function addressList(list: readonly { name?: string | undefined; address?: string | undefined }[] | undefined): MailAddress[] {
  const out: MailAddress[] = [];
  for (const entry of list ?? []) {
    const item = addressOf(entry);
    if (item) out.push(item);
  }
  return out;
}

function roleFromSpecialUse(specialUse: string | undefined): MailFolderRole | undefined {
  switch ((specialUse ?? '').toLowerCase()) {
    case '\\sent':
      return 'sent';
    case '\\drafts':
      return 'drafts';
    case '\\trash':
      return 'trash';
    case '\\junk':
      return 'junk';
    case '\\archive':
    case '\\all':
      return 'archive';
    default:
      return undefined;
  }
}

/** Tên thư mục gốc không dấu, chỉ còn chữ-số thường ("Thư đã gửi" thành "thudagui", "Sent Items" thành "sentitems"). */
function foldName(path: string): string {
  const last = path.split(/[/.\\]/).filter(Boolean).pop() ?? path;
  return last
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

const NAME_ROLES: Readonly<Record<string, MailFolderRole>> = {
  draft: 'drafts',
  drafts: 'drafts',
  thunhap: 'drafts',
  nhap: 'drafts',
  sent: 'sent',
  sentitems: 'sent',
  sentmail: 'sent',
  sentmessages: 'sent',
  dagui: 'sent',
  thudagui: 'sent',
  trash: 'trash',
  deleted: 'trash',
  deleteditems: 'trash',
  deletedmessages: 'trash',
  bin: 'trash',
  thungrac: 'trash',
  junk: 'junk',
  junkemail: 'junk',
  junkmail: 'junk',
  spam: 'junk',
  bulk: 'junk',
  bulkmail: 'junk',
  thurac: 'junk',
  archive: 'archive',
  archives: 'archive',
  luutru: 'archive',
};

/** Vai trò thư mục: ưu tiên thuộc tính special-use của máy chủ, rồi tới tên quen dùng (Sent Items, Spam, Thư rác...); INBOX là hộp thư đến. */
export function folderRole(path: string, specialUse: string | undefined): MailFolderRole {
  if (path.toUpperCase() === 'INBOX') return 'inbox';
  return roleFromSpecialUse(specialUse) ?? NAME_ROLES[foldName(path)] ?? 'other';
}

/**
 * Gán vai trò cho cả danh sách thư mục: mỗi vai trò (trừ hộp thư đến) chỉ một thư mục "chính" (ưu tiên có special-use, rồi tên ngắn hơn);
 * thư mục trùng vai trò còn lại thành "other" và giữ tên gốc để không có hai "Thư rác" gây nhầm chỗ chuyển thư.
 */
export function assignFolderRoles(entries: readonly { path: string; specialUse?: string | undefined }[]): Map<string, MailFolderRole> {
  const result = new Map<string, MailFolderRole>();
  const winners = new Map<MailFolderRole, { path: string; special: boolean }>();
  for (const entry of entries) {
    const role = folderRole(entry.path, entry.specialUse);
    if (role === 'inbox' || role === 'other') continue;
    const special = roleFromSpecialUse(entry.specialUse) !== undefined;
    const current = winners.get(role);
    if (!current || (special && !current.special) || (special === current.special && entry.path.length < current.path.length)) winners.set(role, { path: entry.path, special });
  }
  for (const entry of entries) {
    const role = folderRole(entry.path, entry.specialUse);
    result.set(entry.path, role === 'inbox' || role === 'other' ? role : winners.get(role)?.path === entry.path ? role : 'other');
  }
  return result;
}

/** Tên hiển thị tiếng Việt của thư mục hệ thống; thư mục tự tạo giữ tên gốc. */
export const FOLDER_ROLE_LABEL: Readonly<Partial<Record<MailFolderRole, string>>> = {
  inbox: 'Hộp thư đến',
  drafts: 'Thư nháp',
  sent: 'Đã gửi',
  archive: 'Lưu trữ',
  junk: 'Thư rác',
  trash: 'Thùng rác',
};

const ROLE_ORDER: Readonly<Record<MailFolderRole, number>> = { inbox: 0, drafts: 1, sent: 2, archive: 3, junk: 4, trash: 5, other: 6 };

export function compareFolders(a: { role: MailFolderRole; name: string }, b: { role: MailFolderRole; name: string }): number {
  return ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || a.name.localeCompare(b.name, 'vi');
}

/** Giải mã nội dung một phần văn bản theo bộ ký tự khai báo; bộ ký tự lạ thì dùng UTF-8. */
export function decodeText(buffer: Buffer, charset: string): string {
  try {
    return new TextDecoder(charset.toLowerCase() === 'us-ascii' ? 'utf-8' : charset).decode(buffer);
  } catch {
    return new TextDecoder('utf-8').decode(buffer);
  }
}

/** Tên tệp an toàn cho tiêu đề tải xuống và tệp đính kèm khi gửi: bỏ đường dẫn, ký tự điều khiển, giới hạn độ dài. */
export function safeFileName(name: string, fallback = 'tep-dinh-kem'): string {
  const cleaned = Array.from(name.split(/[\\/]/).pop() ?? '', (char) => {
    const code = char.charCodeAt(0);
    return code < 32 || code === 127 || '"<>|:*?'.includes(char) ? '_' : char;
  }).join('');
  const base = cleaned.trim();
  return (base || fallback).slice(0, 200);
}
