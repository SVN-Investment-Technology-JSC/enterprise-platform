import {
  buildChatReplyPreview,
  CHAT_MENTION_ALL_ID,
  CHAT_MENTION_ALL_PATTERN,
  CHAT_MENTION_ALL_TOKEN,
  chatReplyAttachmentLabel,
  type ChatConversationKind,
  type ChatMemberView,
  type ChatMessagePreview,
  type ChatMessageView,
  type ChatPerson,
  type ChatReplyPreview,
  type ChatSystemEvent,
} from '@enterprise-platform/contracts-chat';
import { callPreviewText, readCallCard, type CallCard } from './call-card';

/* --------------------------------- Trả lời --------------------------------- */

/**
 * Trích dẫn của tin đang được trả lời (khung "Đang trả lời" trên ô soạn, tin "đang gửi"), dựng y như máy chủ (`buildChatReplyPreview`):
 * `attachmentId` là ảnh/tệp người dùng chọn (một ảnh trong album), vắng là cả tin (ảnh đầu).
 */
export function replyPreviewOf(message: ChatMessageView, attachmentId?: string | null): ChatReplyPreview {
  return buildChatReplyPreview(
    { id: message.id, senderId: message.senderId, body: message.body, isDeleted: message.isDeleted, attachments: message.attachments },
    attachmentId,
    (body) => body.replace(/\s+/g, ' ').trim(),
  );
}

/**
 * Dòng chữ của trích dẫn: "Ảnh 2/5" / tên tệp (kèm " · chữ của tin" nếu có), hoặc chữ của tin; tin gốc thu hồi thì dòng thu hồi. Máy chủ cũ
 * (chưa có `text`/`attachment`) thì dùng `excerpt`, trống thì "Tệp đính kèm" như trước.
 */
export function replyQuoteLine(reply: ChatReplyPreview): string {
  if (reply.isDeleted) return 'Tin nhắn đã được thu hồi';
  const text = reply.text ?? reply.excerpt;
  const label = chatReplyAttachmentLabel(reply);
  if (label) return text ? `${label} · ${text}` : label;
  return text || 'Tệp đính kèm';
}

/* -------------------------------- Chữ và tên -------------------------------- */

/** Bỏ dấu, chữ thường: gõ "binh" tìm được "Bình". */
export function fold(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}

export function matchesPerson(person: Pick<ChatPerson, 'fullName' | 'email'>, query: string): boolean {
  const needle = fold(query.trim());
  if (!needle) return true;
  return fold(person.fullName).includes(needle) || fold(person.email).includes(needle);
}

/* --------------------------------- Nhắc tên --------------------------------- */

export interface MentionQuery {
  /** Vị trí ký tự "@". */
  readonly start: number;
  readonly query: string;
}

/**
 * Đang gõ một lời nhắc tên ngay trước con trỏ: "@" ở đầu dòng hoặc sau khoảng trắng, theo sau là chữ (cho phép
 * khoảng trắng vì tên tiếng Việt có nhiều tiếng), chưa xuống dòng và chưa quá dài.
 */
export function findMentionQuery(text: string, caret: number): MentionQuery | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf('@');
  if (at < 0) return null;
  if (at > 0 && !/\s/.test(before[at - 1])) return null;
  const query = before.slice(at + 1);
  if (query.length > 40 || /[\n@]/.test(query) || /\s{2,}/.test(query)) return null;
  return { start: at, query };
}

export function suggestPeople(
  people: readonly ChatPerson[],
  query: string,
  options: { readonly excludeId?: string; readonly allowedIds?: ReadonlySet<string>; readonly limit?: number } = {},
): ChatPerson[] {
  const exclude = options.excludeId?.toLowerCase();
  return people
    .filter((person) => person.id.toLowerCase() !== exclude)
    .filter((person) => !options.allowedIds || options.allowedIds.has(person.id.toLowerCase()))
    .filter((person) => matchesPerson(person, query))
    .slice(0, options.limit ?? 8);
}

/** Thay "@truy-van" trước con trỏ bằng "@Họ Tên " và trả vị trí con trỏ mới. */
export function applyMention(text: string, mention: MentionQuery, caret: number, name: string): { text: string; caret: number } {
  const inserted = `@${name} `;
  const next = text.slice(0, mention.start) + inserted + text.slice(caret);
  return { text: next, caret: mention.start + inserted.length };
}

/**
 * Thẻ @all có nên hiện trong gợi ý khi đang gõ `@query`: gõ trống, "a", "al", "all" hoặc "tat ca"/"moi nguoi". Chỉ gọi khi cuộc
 * cho phép @all (nhóm có từ 2 người và cuộc chung; chat 1-1 thì không).
 */
export function matchesMentionAll(query: string): boolean {
  const needle = fold(query.trim());
  if (!needle) return true;
  // "@a", "@al", "@all"; hoặc đầu cụm "tất cả"/"mọi người" (từ 3 ký tự, để "@t" hay "@ngu" không chen @all vào gợi ý tên người).
  return 'all'.startsWith(needle) || (needle.length >= 3 && ('tat ca'.startsWith(needle) || 'moi nguoi'.startsWith(needle)));
}

/** Danh sách id nhắc gửi lên: người còn "@Họ Tên" trong nội dung, cộng id đặc biệt khi còn chữ `@all` (và cuộc cho phép). */
export function mentionIdsOf(text: string, picked: ReadonlyMap<string, string>, allowAll: boolean): string[] {
  const ids = keptMentions(text, picked);
  return allowAll && CHAT_MENTION_ALL_PATTERN.test(text) ? [...ids, CHAT_MENTION_ALL_ID] : ids;
}

/**
 * Tách nội dung ĐANG SOẠN thành chữ thường và lời nhắc để tô xanh ngay trong ô nhập. Chỉ người đã chọn từ danh sách gợi ý (`picked`)
 * và `@all` (khi nhóm cho phép) mới tô; chữ gõ tay "@abc" chưa chọn thì để nguyên. Liên kết không tách ra (ô nhập chỉ cần tô tên).
 */
export function composerSegments(
  text: string,
  picked: ReadonlyMap<string, string>,
  allowAll: boolean,
): { readonly kind: 'text' | 'mention'; readonly text: string; readonly userId: string }[] {
  const mentioned = [...picked.entries()].map(([id, name]) => ({ id, name }));
  if (allowAll) mentioned.push({ id: CHAT_MENTION_ALL_ID, name: '' });
  return splitBody(text, mentioned).map((segment) =>
    segment.kind === 'mention'
      ? { kind: 'mention' as const, text: segment.text, userId: segment.userId }
      : { kind: 'text' as const, text: segment.text, userId: '' },
  );
}

/** Chỉ giữ người còn "@Họ Tên" trong nội dung (người dùng có thể đã xoá lời nhắc). */
export function keptMentions(text: string, picked: ReadonlyMap<string, string>): string[] {
  return [...picked.entries()].filter(([, name]) => text.includes(`@${name}`)).map(([id]) => id);
}

export type BodySegment =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'mention'; readonly text: string; readonly userId: string }
  | { readonly kind: 'link'; readonly text: string; readonly href: string };

const LINK = /https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]}]/gi;

function linkify(text: string): BodySegment[] {
  const segments: BodySegment[] = [];
  let last = 0;
  for (const match of text.matchAll(LINK)) {
    const index = match.index ?? 0;
    if (index > last) segments.push({ kind: 'text', text: text.slice(last, index) });
    segments.push({ kind: 'link', text: match[0], href: match[0] });
    last = index + match[0].length;
  }
  if (last < text.length) segments.push({ kind: 'text', text: text.slice(last) });
  return segments;
}

/**
 * Tách nội dung tin thành chữ thường, lời nhắc tên (tô màu) và liên kết. Lời nhắc chỉ tính với người thật sự được
 * nhắc trong tin (`mentions`), dò tên dài trước để "@Nguyễn Văn An" không bị cắt thành "@Nguyễn".
 */
export function splitBody(body: string, mentioned: readonly { readonly id: string; readonly name: string }[]): BodySegment[] {
  const names = [...mentioned].filter((m) => m.name && m.id !== CHAT_MENTION_ALL_ID).sort((a, b) => b.name.length - a.name.length);
  // Thẻ @all (id đặc biệt trong `mentions`): chỉ tô khi đứng riêng (đầu dòng/sau khoảng trắng), không tô "email@allhands".
  const hasAll = mentioned.some((m) => m.id === CHAT_MENTION_ALL_ID);
  const allStarts = hasAll
    ? [...body.matchAll(new RegExp(CHAT_MENTION_ALL_PATTERN.source, 'gi'))].map((match) => (match.index ?? 0) + match[1].length)
    : [];
  const segments: BodySegment[] = [];
  let rest = body;
  while (rest.length > 0) {
    const offset = body.length - rest.length;
    let best: { index: number; id: string; token: string } | null = null;
    for (const person of names) {
      const token = `@${person.name}`;
      const index = rest.indexOf(token);
      if (index >= 0 && (!best || index < best.index)) best = { index, id: person.id, token };
    }
    const allAt = allStarts.find((position) => position >= offset);
    if (allAt !== undefined && (!best || allAt - offset < best.index)) {
      best = { index: allAt - offset, id: CHAT_MENTION_ALL_ID, token: body.slice(allAt, allAt + CHAT_MENTION_ALL_TOKEN.length) };
    }
    if (!best) {
      segments.push(...linkify(rest));
      break;
    }
    if (best.index > 0) segments.push(...linkify(rest.slice(0, best.index)));
    segments.push({ kind: 'mention', text: best.token, userId: best.id });
    rest = rest.slice(best.index + best.token.length);
  }
  return segments;
}

/* ------------------------------ Danh sách tin ------------------------------ */

/** Gộp trang tin mới tải vào danh sách đang có: tin trùng id lấy bản mới, sắp theo thời gian. */
/**
 * Chữ ký những gì giao diện của một tin phụ thuộc: cùng chữ ký thì dùng lại đúng đối tượng cũ để bong bóng (đã `memo`) không vẽ
 * lại. Cảm xúc, tệp, trích dẫn không làm đổi `updatedAt` nên phải nằm trong chữ ký.
 */
function messageSignature(message: ChatMessageView): string {
  return JSON.stringify([
    message.updatedAt,
    message.body,
    message.isEdited,
    message.isDeleted,
    message.mentions,
    message.reactions,
    message.attachments.map((file) => file.id),
    message.replyTo,
    message.systemEvent,
    (message as { call?: unknown }).call,
  ]);
}

export function mergeMessages(current: readonly ChatMessageView[], incoming: readonly ChatMessageView[]): ChatMessageView[] {
  const byId = new Map(current.map((message) => [message.id, message]));
  for (const message of incoming) {
    const existing = byId.get(message.id);
    // Tải lại trang mới nhất trả về cả trang: tin không đổi giữ nguyên đối tượng cũ (không kéo theo vẽ lại cả dải tin).
    if (existing && existing !== message && messageSignature(existing) === messageSignature(message)) continue;
    byId.set(message.id, message);
  }
  return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

const RUN_GAP_MS = 5 * 60_000;

export type ThreadItem =
  | { readonly kind: 'date'; readonly key: string; readonly label: string }
  | { readonly kind: 'system'; readonly key: string; readonly message: ChatMessageView }
  /** Thẻ cuộc gọi (tin `kind: 'call'` có dữ liệu `call` hợp lệ). */
  | { readonly kind: 'call'; readonly key: string; readonly message: ChatMessageView; readonly card: CallCard }
  | {
      readonly kind: 'message';
      readonly key: string;
      readonly message: ChatMessageView;
      /** Tin đầu của một chuỗi tin liền nhau của cùng người (hiện tên, ảnh). */
      readonly first: boolean;
      /** Tin cuối của chuỗi. */
      readonly last: boolean;
    };

function dayKey(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

export function dayLabel(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const that = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const days = Math.round((today.getTime() - that.getTime()) / 86_400_000);
  if (days === 0) return 'Hôm nay';
  if (days === 1) return 'Hôm qua';
  return `${String(date.getDate()).padStart(2, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}/${date.getFullYear()}`;
}

/** Dải tin để vẽ: mốc ngày, tin hệ thống, và các chuỗi tin liền nhau của cùng một người (cách nhau dưới 5 phút). */
export function threadItems(messages: readonly ChatMessageView[], now: Date = new Date()): ThreadItem[] {
  const items: ThreadItem[] = [];
  let previousDay = '';
  messages.forEach((message, index) => {
    const day = dayKey(message.createdAt);
    if (day !== previousDay) {
      items.push({ kind: 'date', key: `date-${day}`, label: dayLabel(message.createdAt, now) });
      previousDay = day;
    }
    if (message.kind === 'system') {
      items.push({ kind: 'system', key: message.id, message });
      return;
    }
    const card = readCallCard(message as ChatMessageView & { call?: unknown });
    if (card) {
      items.push({ kind: 'call', key: message.id, message, card });
      return;
    }
    const before = messages[index - 1];
    const after = messages[index + 1];
    const joins = (other: ChatMessageView | undefined) =>
      Boolean(
        other &&
          other.kind === 'text' &&
          other.senderId === message.senderId &&
          dayKey(other.createdAt) === day &&
          Math.abs(Date.parse(other.createdAt) - Date.parse(message.createdAt)) < RUN_GAP_MS,
      );
    items.push({ kind: 'message', key: message.id, message, first: !joins(before), last: !joins(after) });
  });
  return items;
}

/* ------------------------------ Trạng thái tin ------------------------------ */

export type DeliveryStatus =
  | { readonly kind: 'sending' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'sent' }
  | { readonly kind: 'delivered' }
  | { readonly kind: 'seen'; readonly readers: readonly string[] };

/**
 * Trạng thái tin của chính mình: đã xem khi có ít nhất một người khác đọc tới tin này, đã nhận khi trình duyệt của
 * người khác đã tải về, còn lại là đã gửi. `readers` là những người đã xem (để hiện ảnh nhỏ).
 */
export function deliveryStatus(message: Pick<ChatMessageView, 'createdAt'>, members: readonly ChatMemberView[], me: string): DeliveryStatus {
  const others = members.filter((member) => member.userId.toLowerCase() !== me.toLowerCase());
  const readers = others.filter((member) => member.lastReadAt && member.lastReadAt >= message.createdAt).map((m) => m.userId);
  if (readers.length > 0) return { kind: 'seen', readers };
  if (others.some((member) => member.lastDeliveredAt && member.lastDeliveredAt >= message.createdAt)) return { kind: 'delivered' };
  return { kind: 'sent' };
}

export function canEdit(message: Pick<ChatMessageView, 'createdAt'>, windowMinutes: number, now: Date = new Date()): boolean {
  return now.getTime() - Date.parse(message.createdAt) <= windowMinutes * 60_000;
}

/* ------------------------------ Chữ hiển thị ------------------------------ */

export type NameOf = (userId: string) => string;

/** `kind` 'company': cuộc chung toàn công ty (không gọi là "nhóm" khi quản trị đổi tên hoặc ảnh). */
export function systemText(event: ChatSystemEvent, actor: string, nameOf: NameOf, kind?: ChatConversationKind): string {
  switch (event.type) {
    case 'group.created':
      return `${actor} đã tạo nhóm "${event.title}"`;
    case 'members.added':
      return `${actor} đã thêm ${event.userIds.map(nameOf).join(', ')} vào nhóm`;
    case 'member.removed':
      return `${actor} đã mời ${nameOf(event.userId)} ra khỏi nhóm`;
    case 'member.left':
      // Rời trong im lặng: tin này chỉ trưởng/phó nhóm nhận được từ máy chủ.
      return event.silent ? `${actor} đã rời nhóm trong im lặng` : `${actor} đã rời nhóm`;
    case 'title.changed':
      return kind === 'company' ? `${actor} đã đổi tên cuộc trò chuyện thành "${event.title}"` : `${actor} đã đổi tên nhóm thành "${event.title}"`;
    case 'avatar.changed':
      if (kind === 'company') return event.removed ? `${actor} đã gỡ ảnh đại diện` : `${actor} đã đổi ảnh đại diện`;
      return event.removed ? `${actor} đã gỡ ảnh nhóm` : `${actor} đã đổi ảnh nhóm`;
    case 'role.changed':
      return event.role === 'deputy' ? `${actor} đã bổ nhiệm ${nameOf(event.userId)} làm phó nhóm` : `${actor} đã gỡ vai trò phó nhóm của ${nameOf(event.userId)}`;
    case 'owner.transferred':
      return `${actor} đã nhường quyền trưởng nhóm cho ${nameOf(event.userId)}`;
    case 'member.joined':
      return event.viaLink ? `${actor} đã tham gia nhóm bằng liên kết` : `${actor} đã tham gia nhóm`;
    case 'note.created':
      return `${actor} đã tạo ghi chú "${event.title}"`;
    case 'poll.created':
      return `${actor} đã tạo bình chọn "${event.question}"`;
    default:
      // Loại sự kiện chat nội bộ chưa biết (máy chủ mới hơn, hoặc nguồn khác như ERP Connect `group.dissolved`): nơi gọi tự dùng chữ máy chủ viết sẵn.
      return '';
  }
}

/** Dòng phụ dưới tên cuộc trò chuyện ở danh sách: "Bạn: ...", "An: ...", "[Ảnh]"... */
export function previewText(
  preview: ChatMessagePreview | null,
  options: { readonly me: string; readonly kind: ChatConversationKind; readonly nameOf: NameOf },
): string {
  if (!preview) return 'Chưa có tin nhắn';
  const mine = preview.senderId.toLowerCase() === options.me.toLowerCase();
  const sender = mine ? 'Bạn' : options.nameOf(preview.senderId);
  if ((preview.kind as string) === 'call') {
    const card = readCallCard(preview as ChatMessagePreview & { call?: unknown });
    if (card) return callPreviewText(card, options.me);
    return preview.excerpt || 'Cuộc gọi';
  }
  if (preview.kind === 'system' && preview.systemEvent) return systemText(preview.systemEvent, sender, options.nameOf, options.kind) || preview.excerpt;
  if (preview.isDeleted) return `${sender} đã thu hồi một tin nhắn`;
  const content =
    preview.excerpt ||
    (preview.hasImage ? (preview.attachmentCount > 1 ? `${preview.attachmentCount} ảnh` : 'Ảnh') : `${preview.attachmentCount} tệp đính kèm`);
  // 1-1 thì tin của người kia không cần ghi tên (đã là tên cuộc trò chuyện).
  return mine || options.kind !== 'direct' ? `${sender}: ${content}` : content;
}

/** Giờ ở danh sách: hôm nay "08:30", trong tuần "Th 3", cũ hơn "12/10". */
/**
 * Giờ trong danh sách chat, cùng cách gọi với mốc ngày trong khung chat (`dayLabel`): hôm nay "09:42", hôm qua "Hôm qua", 2–6 ngày trước "T2".."CN",
 * cũ hơn "dd/MM". Tính theo NGÀY LỊCH (không theo số giờ) để tin thứ Tư tuần trước không hiện "T4" trùng với hôm nay.
 */
export function shortTime(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const that = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const days = Math.round((today.getTime() - that.getTime()) / 86_400_000);
  if (days <= 0) return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  if (days === 1) return 'Hôm qua';
  if (days < 7) return date.getDay() === 0 ? 'CN' : `T${date.getDay() + 1}`;
  return `${String(date.getDate()).padStart(2, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}`;
}

export function clockTime(iso: string): string {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** Ngày giờ đầy đủ theo chuẩn của hệ thống: dd/MM/yyyy HH:mm. */
export function dateTimeLabel(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Tên miền của liên kết (bỏ "www."); liên kết hỏng thì trả lại nguyên chuỗi. */
export function linkHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return url;
  }
}

/** Chỉ mở liên kết http/https (chặn "javascript:" và các giao thức lạ do dữ liệu bẩn). */
export function isSafeLink(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const protocol = new URL(url).protocol;
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

/** Ảnh dán từ khay nhớ tạm hay kéo thả vào (tệp ảnh trong `DataTransfer`). */
export function filesOf(list: FileList | readonly File[] | null | undefined): File[] {
  if (!list) return [];
  return Array.from(list as ArrayLike<File>).filter((file) => file && file.size > 0);
}

/** Ảnh chụp màn hình dán vào thường tên "image.png" ở mọi lần: đặt tên riêng để phân biệt. */
export function namePastedFile(file: File, index: number, now: Date = new Date()): File {
  if (file.name && file.name !== 'image.png' && file.name !== 'blob') return file;
  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
  const extension = (file.type.split('/')[1] ?? 'png').replace('jpeg', 'jpg').replace(/[^a-z0-9]/gi, '') || 'png';
  return new File([file], `anh-dan-${stamp}${index > 0 ? `-${index + 1}` : ''}.${extension}`, { type: file.type || 'image/png' });
}
