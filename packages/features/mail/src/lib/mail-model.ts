import type { MailAddress, MailFolder, MailListItem, MailMessageDetail } from '@enterprise-platform/contracts-mail';
import { mailDisplayName, normalizeMailSubject } from '@enterprise-platform/contracts-mail';

export interface DateGroup {
  readonly label: string;
  readonly items: MailListItem[];
}

const DAY = 86_400_000;

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** Nhãn nhóm ngày kiểu Outlook: Hôm nay, Hôm qua, Tuần này, Tuần trước, Tháng này, Cũ hơn. */
export function dateGroupLabel(iso: string | null, now: Date): string {
  if (!iso) return 'Không rõ ngày';
  const date = new Date(iso);
  const today = startOfDay(now);
  const day = startOfDay(date);
  if (day >= today) return 'Hôm nay';
  if (day >= today - DAY) return 'Hôm qua';
  // Tuần bắt đầu từ thứ Hai.
  const weekday = (now.getDay() + 6) % 7;
  const weekStart = today - weekday * DAY;
  if (day >= weekStart) return 'Tuần này';
  if (day >= weekStart - 7 * DAY) return 'Tuần trước';
  if (date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth()) return 'Tháng này';
  return 'Cũ hơn';
}

/** Gom thư (đã sắp mới nhất trước) thành các nhóm ngày liền nhau. */
export function groupByDate(items: readonly MailListItem[], now = new Date()): DateGroup[] {
  const groups: DateGroup[] = [];
  for (const item of items) {
    const label = dateGroupLabel(item.date, now);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.items.push(item);
    else groups.push({ label, items: [item] });
  }
  return groups;
}

const pad = (value: number) => String(value).padStart(2, '0');

/** Ngày hiện ở danh sách: hôm nay là giờ, trong năm là ngày/tháng, khác năm đủ ngày. */
export function listDate(iso: string | null, now = new Date()): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (startOfDay(date) >= startOfDay(now)) return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (date.getFullYear() === now.getFullYear()) return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}`;
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`;
}

export function fullDate(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  return `${pad(date.getHours())}:${pad(date.getMinutes())} ${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`;
}

export function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const address = (item: MailAddress): string => (item.name ? `${escapeHtml(item.name)} &lt;${escapeHtml(item.address)}&gt;` : escapeHtml(item.address));

/** Phần thư gốc trích dẫn ở cuối thư trả lời / chuyển tiếp. */
export function quotedOriginal(message: MailMessageDetail, kind: 'reply' | 'forward'): string {
  const body = message.html || `<p>${escapeHtml(message.text).replace(/\n/g, '<br>')}</p>`;
  const head =
    kind === 'reply'
      ? `<p>Vào ${escapeHtml(fullDate(message.date))}, ${message.from ? address(message.from) : ''} đã viết:</p>`
      : `<p>---------- Thư được chuyển tiếp ----------<br>Từ: ${message.from ? address(message.from) : ''}<br>Ngày: ${escapeHtml(fullDate(message.date))}<br>Chủ đề: ${escapeHtml(message.subject)}<br>Đến: ${message.to.map(address).join(', ')}</p>`;
  return kind === 'reply' ? `${head}<blockquote>${body}</blockquote>` : `${head}${body}`;
}

export interface ComposeSeed {
  readonly to: string[];
  readonly cc: string[];
  readonly subject: string;
  readonly html: string;
  /** Trích dẫn thư gốc (trả lời): tách riêng để thu gọn trong khung soạn. */
  readonly quote?: string;
  readonly replyTo?: { folder: string; uid: number; all?: boolean };
  readonly forwardOf?: { folder: string; uid: number; includeAttachments?: boolean };
}

/** Điền sẵn thư trả lời: người nhận (bỏ chính mình), chủ đề Re:, nội dung gốc trích dẫn. */
export function replySeed(message: MailMessageDetail, me: string, all: boolean, signatureHtml = ''): ComposeSeed {
  const mine = me.toLowerCase();
  const target = message.replyTo[0] ?? message.from;
  const to = target && target.address.toLowerCase() !== mine ? [target.address] : [];
  let cc: string[] = [];
  if (all) {
    const known = new Set([mine, ...to.map((item) => item.toLowerCase())]);
    const everyone = [...message.to, ...message.cc].map((item) => item.address).filter((item) => !known.has(item.toLowerCase()));
    cc = [...new Set(everyone)];
    if (to.length === 0 && message.to[0]) to.push(message.to[0].address);
  }
  return {
    to,
    cc,
    subject: normalizeMailSubject(message.subject, 'Re'),
    html: `<p></p>${signatureHtml}`,
    quote: quotedOriginal(message, 'reply'),
    replyTo: { folder: message.folder, uid: message.uid, ...(all ? { all: true } : {}) },
  };
}

export function forwardSeed(message: MailMessageDetail, signatureHtml = ''): ComposeSeed {
  return {
    to: [],
    cc: [],
    subject: normalizeMailSubject(message.subject, 'Fwd'),
    html: `<p></p>${signatureHtml}${quotedOriginal(message, 'forward')}`,
    forwardOf: { folder: message.folder, uid: message.uid, includeAttachments: message.attachments.some((item) => !item.inline) },
  };
}

export interface FolderNode {
  readonly folder: MailFolder;
  readonly depth: number;
  readonly label: string;
}

const SYSTEM_ROLES = new Set(['inbox', 'drafts', 'sent', 'archive', 'junk', 'trash']);

/** Thư mục hệ thống ở trên; thư mục tuỳ chỉnh xếp thành cây theo dấu phân cách của máy chủ (Cha/Con). */
export function folderTree(folders: readonly MailFolder[]): { system: FolderNode[]; custom: FolderNode[] } {
  const system = folders.filter((folder) => SYSTEM_ROLES.has(folder.role)).map((folder) => ({ folder, depth: 0, label: folder.name }));
  const custom = folders
    .filter((folder) => !SYSTEM_ROLES.has(folder.role))
    .map((folder) => {
      const parts = folder.delimiter ? folder.path.split(folder.delimiter) : [folder.path];
      // Thư mục con của hộp thư đến ("INBOX.Khách") hiển thị theo tên con, thụt theo cấp.
      const trimmed = parts[0]?.toUpperCase() === 'INBOX' && parts.length > 1 ? parts.slice(1) : parts;
      return { folder, depth: trimmed.length - 1, label: trimmed[trimmed.length - 1] ?? folder.name, key: trimmed.join('\u0000') };
    })
    .sort((a, b) => a.key.localeCompare(b.key, 'vi'))
    .map(({ folder, depth, label }) => ({ folder, depth, label }));
  return { system, custom };
}

export function senderLabel(item: Pick<MailListItem, 'from'>): string {
  return mailDisplayName(item.from) || '(không rõ người gửi)';
}

export function fileSizeProblem(files: readonly File[], maxMb: number): string | undefined {
  const total = files.reduce((sum, file) => sum + file.size, 0);
  return total > maxMb * 1024 * 1024 ? `Tệp đính kèm vượt giới hạn ${maxMb} MB mỗi thư.` : undefined;
}

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Tô sáng mọi chỗ khớp `term` (không phân biệt hoa thường) trong phần văn bản của HTML đã làm sạch; trả HTML mới và số chỗ khớp. */
export function highlightHtml(html: string, term: string): { html: string; count: number } {
  const needle = term.trim();
  if (needle.length < 2 || typeof DOMParser === 'undefined') return { html, count: 0 };
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const pattern = new RegExp(escapeRegex(needle), 'gi');
  let count = 0;
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const targets: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (pattern.test(node.nodeValue ?? '')) targets.push(node as Text);
    pattern.lastIndex = 0;
  }
  for (const node of targets) {
    const text = node.nodeValue ?? '';
    const fragment = doc.createDocumentFragment();
    let last = 0;
    for (const match of text.matchAll(pattern)) {
      const index = match.index ?? 0;
      fragment.append(text.slice(last, index));
      const mark = doc.createElement('mark');
      mark.setAttribute('style', 'background-color:#fde047');
      mark.textContent = match[0];
      fragment.append(mark);
      last = index + match[0].length;
      count += 1;
    }
    fragment.append(text.slice(last));
    node.replaceWith(fragment);
  }
  return { html: doc.body.innerHTML, count };
}

/** Loại tệp xem trước được bằng trình xem sẵn có của ERP (PDF, ảnh, Word .docx, Excel .xlsx, CSV, văn bản). */
export function isPreviewable(contentType: string, filename: string): boolean {
  const type = contentType.toLowerCase();
  return (
    type === 'application/pdf' ||
    /^image\/(png|jpe?g|gif|webp)$/.test(type) ||
    type === 'text/plain' ||
    type === 'text/csv' ||
    type.includes('wordprocessingml') ||
    type.includes('spreadsheetml') ||
    /\.(pdf|png|jpe?g|gif|webp|txt|csv|docx|xlsx)$/i.test(filename)
  );
}

// ------------------------------------------------------------------------------------------------ bố cục co giãn

export type LayoutMode = 'wide' | 'medium' | 'compact' | 'single';

/** Chế độ bố cục theo bề rộng THẬT của khung Mail (không theo cửa sổ: trang còn có thanh bên của shell). */
export function layoutMode(width: number): LayoutMode {
  if (width >= 1100) return 'wide';
  if (width >= 900) return 'medium';
  if (width >= 600) return 'compact';
  return 'single';
}

export const FOLDER_WIDTH = { min: 168, max: 320, default: 224 } as const;
export const LIST_WIDTH = { min: 280, max: 640, default: 380 } as const;
/** Khung đọc luôn còn ít nhất ngần này khi chia ba cột. */
export const READER_MIN_WIDTH = 360;

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** Độ rộng hai cột trái, kẹp trong giới hạn và để chừa chỗ tối thiểu cho khung đọc. */
export function clampColumns(total: number, folder: number, list: number): { folder: number; list: number } {
  const folderWidth = clamp(Math.round(folder), FOLDER_WIDTH.min, FOLDER_WIDTH.max);
  const room = Math.max(LIST_WIDTH.min, total - folderWidth - READER_MIN_WIDTH);
  return { folder: folderWidth, list: clamp(Math.round(list), LIST_WIDTH.min, Math.min(LIST_WIDTH.max, room)) };
}

export type RibbonMode = 'full' | 'icon' | 'menu';

export interface RibbonSlot {
  readonly id: string;
  readonly label: string;
  /** Nút luôn thấy (Thư mới, Xoá, Lưu trữ, Trả lời...): không bao giờ vào menu "…". */
  readonly primary: boolean;
}

const ICON_WIDTH = 34;
const GAP = 2;
const MORE_WIDTH = 38;
const fullWidth = (slot: RibbonSlot): number => 16 + 15 + 6 + Math.ceil(slot.label.length * 7.2);

/**
 * Thu gọn thanh lệnh theo bề rộng còn lại, từng bậc: (1) mọi nút có nhãn; (2) nút chính có nhãn, nút phụ chỉ icon; (3) mọi nút chỉ icon;
 * (4) nút phụ gom vào menu "…". Nút chính luôn hiện. `reserved` là bề rộng các nút cố định bên phải (nếu có).
 */
export function planRibbon(available: number, slots: readonly RibbonSlot[], reserved = 0): { modes: Record<string, RibbonMode>; overflow: boolean; level: 1 | 2 | 3 | 4 } {
  const room = Math.max(0, available - reserved);
  const width = (level: 1 | 2 | 3 | 4): number => {
    let total = 0;
    for (const slot of slots) {
      if (level === 1 || (level === 2 && slot.primary)) total += fullWidth(slot) + GAP;
      else if (level === 4 && !slot.primary) continue;
      else total += ICON_WIDTH + GAP;
    }
    return total + (level === 4 ? MORE_WIDTH : 0);
  };
  let level: 1 | 2 | 3 | 4 = 4;
  for (const candidate of [1, 2, 3] as const) {
    if (width(candidate) <= room) {
      level = candidate;
      break;
    }
  }
  const modes: Record<string, RibbonMode> = {};
  for (const slot of slots) {
    modes[slot.id] = level === 1 ? 'full' : level === 2 ? (slot.primary ? 'full' : 'icon') : level === 3 ? 'icon' : slot.primary ? 'icon' : 'menu';
  }
  return { modes, overflow: level === 4, level };
}

// ------------------------------------------------------------------------------------------------ phân trang

export const PAGE_SIZES = [25, 50, 100] as const;
export type PageSize = (typeof PAGE_SIZES)[number];

export function pageCount(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(Math.max(0, total) / Math.max(1, pageSize)));
}

/** Khoảng thứ tự đang xem, ví dụ trang 2 cỡ 50 trên 1234 thư: từ 51 đến 100. Danh sách rỗng thì 0–0. */
export function pageRange(page: number, pageSize: number, total: number): { from: number; to: number } {
  if (total <= 0) return { from: 0, to: 0 };
  const from = (Math.max(1, page) - 1) * pageSize + 1;
  return { from: Math.min(from, total), to: Math.min(total, from + pageSize - 1) };
}

/** Số có dấu chấm ngăn nghìn kiểu Việt: 1234 thành 1.234. */
export function thousands(value: number): string {
  return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/**
 * Gộp danh sách thư của nhiều hộp thư rồi lấy đúng một trang theo thời gian (mới nhất trước). Mỗi hộp phải đã tải đủ `page * pageSize` thư mới nhất
 * của nó (hoặc hết thư) thì trang gộp mới chính xác; hàm này chỉ cắt trang. Thư không có ngày xếp cuối; cùng ngày thì giữ thứ tự ổn định.
 */
export function mergePage<T extends { date: string | null }>(lists: readonly (readonly T[])[], page: number, pageSize: number): T[] {
  const value = (item: T): number => (item.date ? Date.parse(item.date) || 0 : 0);
  const merged = lists.flat().map((item, index) => ({ item, index }));
  merged.sort((a, b) => value(b.item) - value(a.item) || a.index - b.index);
  return merged.slice((Math.max(1, page) - 1) * pageSize, Math.max(1, page) * pageSize).map((entry) => entry.item);
}

/** Số thư tối đa mỗi hộp phải tải để dựng trang `page` của danh sách gộp. */
export function mergeNeed(page: number, pageSize: number): number {
  return Math.max(1, page) * pageSize;
}
