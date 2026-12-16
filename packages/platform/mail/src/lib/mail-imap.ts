import type { FetchMessageObject, ImapFlow } from 'imapflow';
import { simpleParser, type ParsedMail } from 'mailparser';
import {
  MAIL_MAX_PAGE_SIZE,
  MAIL_PAGE_SIZE,
  type MailFlagAction,
  type MailInvite,
  type MailFolder,
  type MailListFilter,
  type MailSearchScope,
  type MailListItem,
  type MailListResult,
  type MailMessageDetail,
} from '@enterprise-platform/contracts-mail';
import { mailInvalid, mailNotFound } from './mail-errors.js';
import { parseIcs } from './mail-ics.js';
import { htmlToPlainText, sanitizeMailHtml } from './mail-html.js';
import {
  addressList,
  addressOf,
  compareFolders,
  decodeText,
  describeParts,
  FOLDER_ROLE_LABEL,
  assignFolderRoles,
  folderRole,
  hasRealAttachment,
  type MimeNode,
} from './mail-parse.js';

/** Thư lớn hơn mức này thì không tải cả thư để đọc; chỉ tải phần văn bản. */
export const MAIL_SOURCE_LIMIT = 6 * 1024 * 1024;
/** Giới hạn dung lượng một phần văn bản được đọc. */
const TEXT_PART_LIMIT = 2 * 1024 * 1024;
/** Giới hạn tải một tệp đính kèm về máy chủ trước khi trả cho trình duyệt. */
export const MAIL_ATTACHMENT_LIMIT = 50 * 1024 * 1024;
const INLINE_IMAGE_LIMIT = 1024 * 1024;
const INLINE_TOTAL_LIMIT = 6 * 1024 * 1024;

/** Từ khoá IMAP đánh dấu thư đã ghim (đồng bộ giữa web, mobile, trợ lý). */
export const PIN_KEYWORD = 'ErpPinned';

const FLAG: Readonly<Record<MailFlagAction, { add: boolean; flag: string }>> = {
  seen: { add: true, flag: '\\Seen' },
  unseen: { add: false, flag: '\\Seen' },
  flag: { add: true, flag: '\\Flagged' },
  unflag: { add: false, flag: '\\Flagged' },
  pin: { add: true, flag: PIN_KEYWORD },
  unpin: { add: false, flag: PIN_KEYWORD },
};

/** Ngày YYYY-MM-DD hợp lệ thì trả về Date (đầu ngày, giờ máy chủ); ngược lại bỏ qua. */
function parseDay(value: string | undefined): Date | undefined {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export const uidRange = (uids: readonly number[]): string => {
  const list = [...new Set(uids)].filter((uid) => Number.isInteger(uid) && uid > 0);
  if (list.length === 0 || list.length > 500) throw mailInvalid('Chọn từ 1 đến 500 thư.');
  return list.join(',');
};

const isNotFound = (error: unknown) => {
  const code = (error as { code?: string } | null)?.code;
  return code === 'NoMailbox' || /mailbox|nonexistent|not found|no such/i.test(String((error as { message?: string } | null)?.message ?? ''));
};

/** Mở thư mục (khoá chọn thư mục) rồi chạy; thư mục không có thì báo không tìm thấy. */
export async function inFolder<T>(client: ImapFlow, folder: string, work: () => Promise<T>, readOnly = false): Promise<T> {
  if (!folder || folder.length > 500) throw mailInvalid('Thư mục không hợp lệ.');
  let lock;
  try {
    lock = await client.getMailboxLock(folder, readOnly ? { readOnly: true } : undefined);
  } catch (error) {
    if (isNotFound(error)) throw mailNotFound('Không tìm thấy thư mục này trên máy chủ mail.');
    throw error;
  }
  try {
    return await work();
  } finally {
    lock.release();
  }
}

export async function listFolders(client: ImapFlow): Promise<MailFolder[]> {
  const entries = await client.list({ statusQuery: { messages: true, unseen: true } });
  const visible = entries.filter((entry) => !entry.flags.has('\\Noselect') && !entry.flags.has('\\NonExistent')).slice(0, 200);
  const roles = assignFolderRoles(visible);
  const folders = visible
    .map((entry): MailFolder => {
      const role = roles.get(entry.path) ?? 'other';
      return {
      path: entry.path,
      name: FOLDER_ROLE_LABEL[role] ?? entry.name,
      role,
      total: entry.status?.messages ?? 0,
      unseen: entry.status?.unseen ?? 0,
      delimiter: entry.delimiter,
      };
    });
  return folders.sort(compareFolders);
}

/** Thư mục theo vai trò (Đã gửi, Nháp, Thùng rác...); không có thì `undefined`. */
export async function findFolder(client: ImapFlow, role: 'sent' | 'drafts' | 'trash'): Promise<string | undefined> {
  const folders = await listFoldersLight(client);
  return folders.find((folder) => folder.role === role)?.path;
}

export async function listFoldersLight(client: ImapFlow): Promise<{ path: string; role: ReturnType<typeof folderRole> }[]> {
  const entries = await client.list();
  const visible = entries.filter((entry) => !entry.flags.has('\\Noselect'));
  const roles = assignFolderRoles(visible);
  return visible.map((entry) => ({ path: entry.path, role: roles.get(entry.path) ?? 'other' }));
}

function mapListItem(folder: string, message: FetchMessageObject): MailListItem {
  const envelope = message.envelope;
  const flags = message.flags ?? new Set<string>();
  return {
    uid: message.uid,
    folder,
    subject: envelope?.subject?.trim() ?? '',
    from: addressOf(envelope?.from?.[0]),
    to: addressList(envelope?.to),
    date: envelope?.date ? new Date(envelope.date).toISOString() : message.internalDate ? new Date(message.internalDate).toISOString() : null,
    seen: flags.has('\\Seen'),
    flagged: flags.has('\\Flagged'),
    answered: flags.has('\\Answered'),
    draft: flags.has('\\Draft'),
    hasAttachments: hasRealAttachment(message.bodyStructure as MimeNode | undefined),
    pinned: [...flags].some((flag) => flag.toLowerCase() === PIN_KEYWORD.toLowerCase()),
    categories: [1, 2, 3, 4, 5, 6].filter((id) => [...flags].some((flag) => flag.toLowerCase() === `$label${id}`)),
    size: message.size ?? 0,
  };
}

const LIST_QUERY = { uid: true, flags: true, envelope: true, bodyStructure: true, size: true, internalDate: true } as const;

/**
 * Danh sách thư mới nhất trước. Không lọc, không tìm thì phân trang theo số thứ tự (nhanh với hộp thư lớn); có lọc hoặc
 * tìm thì SEARCH lấy UID rồi cắt trang.
 */
export async function listMessages(
  client: ImapFlow,
  input: { folder: string; filter?: MailListFilter; q?: string; scope?: MailSearchScope; since?: string; before?: string; page?: number; pageSize?: number; preview?: boolean },
): Promise<Omit<MailListResult, 'accountId'>> {
  const pageSize = Math.min(MAIL_MAX_PAGE_SIZE, Math.max(1, Math.floor(input.pageSize ?? MAIL_PAGE_SIZE)));
  const page = Math.max(1, Math.floor(input.page ?? 1));
  const filter = input.filter ?? 'all';
  const q = (input.q ?? '').trim().slice(0, 200);
  const since = parseDay(input.since);
  const before = parseDay(input.before);
  return inFolder(
    client,
    input.folder,
    async () => {
      const mailbox = client.mailbox;
      if (!mailbox) return { folder: input.folder, total: 0, page, pageSize, items: [] };
      let items: MailListItem[] = [];
      let total: number;
      let approximate = false;
      if (filter === 'all' && !q && !since && !before) {
        total = mailbox.exists;
        const last = total - (page - 1) * pageSize;
        if (last >= 1) {
          const first = Math.max(1, last - pageSize + 1);
          const messages = await client.fetchAll(`${first}:${last}`, LIST_QUERY);
          items = messages.map((message) => mapListItem(input.folder, message));
        }
      } else {
        const criteria: Record<string, unknown> = {};
        if (filter === 'unread') criteria.seen = false;
        if (filter === 'starred') criteria.flagged = true;
        if (q) {
          const scope = input.scope ?? 'all';
          if (scope === 'from') criteria.from = q;
          else if (scope === 'to') criteria.to = q;
          else if (scope === 'subject') criteria.subject = q;
          else if (scope === 'body') criteria.body = q;
          else criteria.or = [{ subject: q }, { from: q }, { to: q }, { body: q }];
        }
        if (since) criteria.since = since;
        if (before) criteria.before = before;
        if (Object.keys(criteria).length === 0) criteria.all = true;
        let uids = ((await client.search(criteria, { uid: true })) || []) as number[];
        if (filter === 'attachments') {
          // Máy chủ không tìm được theo tệp đính kèm: lọc sau khi lấy cấu trúc, trên tối đa 500 thư mới nhất.
          approximate = uids.length > 500;
          uids = uids.sort((a, b) => b - a).slice(0, 500);
          const messages = uids.length ? await client.fetchAll(uids.join(','), { uid: true, bodyStructure: true }, { uid: true }) : [];
          uids = messages.filter((message) => hasRealAttachment(message.bodyStructure as MimeNode | undefined)).map((message) => message.uid);
        }
        uids.sort((a, b) => b - a);
        total = uids.length;
        const slice = uids.slice((page - 1) * pageSize, page * pageSize);
        if (slice.length) {
          const messages = await client.fetchAll(slice.join(','), LIST_QUERY, { uid: true });
          items = messages.map((message) => mapListItem(input.folder, message));
        }
      }
      items.sort((a, b) => b.uid - a.uid);
      if (input.preview) items = await withPreviews(client, items);
      return { folder: input.folder, total, page, pageSize, items, ...(approximate ? { approximate } : {}) };
    },
    true,
  );
}

function decodeTransfer(data: Buffer, encoding: string | undefined): Buffer {
  const kind = (encoding ?? '').toLowerCase();
  if (kind === 'base64') {
    const text = data.toString('ascii').replace(/[^A-Za-z0-9+/]/g, '');
    return Buffer.from(text.slice(0, text.length - (text.length % 4)), 'base64');
  }
  if (kind === 'quoted-printable') {
    const text = data.toString('latin1').replace(/=\r?\n/g, '');
    const bytes: number[] = [];
    for (let i = 0; i < text.length; i += 1) {
      if (text[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(text.slice(i + 1, i + 3))) {
        bytes.push(parseInt(text.slice(i + 1, i + 3), 16));
        i += 2;
      } else bytes.push(text.charCodeAt(i) & 0xff);
    }
    return Buffer.from(bytes);
  }
  return data;
}

/** Vài dòng đầu của thư làm xem trước: tải tối đa ~1 KB của phần văn bản, bỏ dòng trích dẫn và khoảng trắng thừa. */
async function withPreviews(client: ImapFlow, items: MailListItem[]): Promise<MailListItem[]> {
  const out: MailListItem[] = [];
  for (const item of items) {
    try {
      const head = await client.fetchOne(String(item.uid), { uid: true, bodyStructure: true }, { uid: true });
      const parts = head ? describeParts(head.bodyStructure as MimeNode | undefined) : undefined;
      const part = parts?.text ?? parts?.html;
      if (!head || !part) {
        out.push(item);
        continue;
      }
      const node = (function find(n: MimeNode | undefined): MimeNode | undefined {
        if (!n) return undefined;
        if ((n.part ?? '1') === part.part && !n.childNodes?.length) return n;
        for (const child of n.childNodes ?? []) {
          const found = find(child);
          if (found) return found;
        }
        return undefined;
      })(head.bodyStructure as MimeNode | undefined);
      const body = await client.fetchOne(String(item.uid), { uid: true, bodyParts: [{ key: part.part, start: 0, maxLength: 1200 }] }, { uid: true });
      const raw = body && body.bodyParts?.get(part.part);
      if (!raw) {
        out.push(item);
        continue;
      }
      let text = decodeText(decodeTransfer(raw, node?.encoding), part.charset);
      if (parts?.text === null || parts?.text === undefined) text = htmlToPlainText(text);
      const preview = text
        .split(/\r?\n/)
        .filter((line) => !line.trim().startsWith('>'))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 160);
      out.push(preview ? { ...item, preview } : item);
    } catch {
      out.push(item);
    }
  }
  return out;
}

async function readAll(stream: NodeJS.ReadableStream, limit: number): Promise<{ data: Buffer; truncated: boolean }> {
  const chunks: Buffer[] = [];
  let size = 0;
  let truncated = false;
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    if (size + buffer.length > limit) {
      chunks.push(buffer.subarray(0, Math.max(0, limit - size)));
      truncated = true;
      break;
    }
    chunks.push(buffer);
    size += buffer.length;
  }
  return { data: Buffer.concat(chunks), truncated };
}

function referencesOf(parsed: ParsedMail): string[] {
  const raw = parsed.references;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.map((item) => item.trim()).filter(Boolean).slice(-20);
}

/** Ảnh nhúng (cid) của thư đã parse, đổi sang data URL có giới hạn dung lượng. */
function cidImages(parsed: ParsedMail): Map<string, string> {
  const map = new Map<string, string>();
  let total = 0;
  for (const attachment of parsed.attachments ?? []) {
    const cid = attachment.cid?.replace(/^<|>$/g, '').toLowerCase();
    if (!cid || !/^image\/(png|jpe?g|gif|webp|bmp)$/i.test(attachment.contentType)) continue;
    const size = attachment.content?.length ?? 0;
    if (size === 0 || size > INLINE_IMAGE_LIMIT || total + size > INLINE_TOTAL_LIMIT) continue;
    total += size;
    map.set(cid, `data:${attachment.contentType.toLowerCase()};base64,${attachment.content.toString('base64')}`);
  }
  return map;
}

/**
 * Đọc một thư: tiêu đề, nội dung đã làm sạch, danh sách tệp. `markSeen` đánh dấu đã đọc. Thư nhỏ hơn 6 MB tải cả thư
 * (để đọc ảnh nhúng), thư lớn hơn chỉ tải phần văn bản.
 */
export async function readMessage(
  client: ImapFlow,
  input: { folder: string; uid: number; markSeen: boolean; allowRemoteImages: boolean },
): Promise<MailMessageDetail> {
  return inFolder(client, input.folder, async () => {
    const uid = String(input.uid);
    const head = await client.fetchOne(uid, { uid: true, flags: true, envelope: true, bodyStructure: true, size: true }, { uid: true });
    if (!head) throw mailNotFound();
    const parts = describeParts(head.bodyStructure as MimeNode | undefined);
    const envelope = head.envelope;
    let html = '';
    let text = '';
    let truncated = false;
    let images = new Map<string, string>();
    let invite: MailInvite | undefined;
    let references: string[] = envelope?.inReplyTo ? [envelope.inReplyTo] : [];

    if ((head.size ?? 0) <= MAIL_SOURCE_LIMIT) {
      const full = await client.fetchOne(uid, { uid: true, source: true }, { uid: true });
      if (!full || !full.source) throw mailNotFound();
      const parsed = await simpleParser(full.source, { skipImageLinks: true });
      html = typeof parsed.html === 'string' ? parsed.html : '';
      text = parsed.text ?? '';
      images = cidImages(parsed);
      const calendar = (parsed.attachments ?? []).find((attachment) => /^text\/calendar/i.test(attachment.contentType) || /\.ics$/i.test(attachment.filename ?? ''));
      if (calendar) invite = parseIcs(calendar.content.toString('utf8'));
      references = referencesOf(parsed);
    } else {
      for (const [kind, part] of [
        ['html', parts.html],
        ['text', parts.text],
      ] as const) {
        if (!part) continue;
        const download = await client.download(uid, part.part, { uid: true, maxBytes: TEXT_PART_LIMIT });
        if (!('content' in download) || !download.content) continue;
        const { data, truncated: cut } = await readAll(download.content, TEXT_PART_LIMIT);
        truncated = truncated || cut;
        if (kind === 'html') html = decodeText(data, part.charset);
        else text = decodeText(data, part.charset);
      }
    }

    const clean = html ? sanitizeMailHtml(html, { allowRemoteImages: input.allowRemoteImages, cidImages: images }) : { html: '', blockedImages: 0 };
    if (!text && clean.html) text = htmlToPlainText(clean.html);
    if (input.markSeen && !head.flags?.has('\\Seen')) {
      await client.messageFlagsAdd(uid, ['\\Seen'], { uid: true });
    }
    return {
      uid: input.uid,
      folder: input.folder,
      messageId: envelope?.messageId ?? '',
      subject: envelope?.subject?.trim() ?? '',
      from: addressOf(envelope?.from?.[0]),
      to: addressList(envelope?.to),
      cc: addressList(envelope?.cc),
      replyTo: addressList(envelope?.replyTo),
      date: envelope?.date ? new Date(envelope.date).toISOString() : null,
      seen: input.markSeen || !!head.flags?.has('\\Seen'),
      flagged: !!head.flags?.has('\\Flagged'),
      html: clean.html,
      text: text.length > TEXT_PART_LIMIT ? text.slice(0, TEXT_PART_LIMIT) : text,
      blockedImages: input.allowRemoteImages ? 0 : clean.blockedImages,
      attachments: parts.attachments,
      references,
      truncated,
      ...(invite ? { invite } : {}),
      pinned: [...(head.flags ?? [])].some((flag) => flag.toLowerCase() === PIN_KEYWORD.toLowerCase()),
    };
  });
}

export interface DownloadedAttachment {
  readonly filename: string;
  readonly contentType: string;
  readonly data: Buffer;
}

export async function downloadAttachment(client: ImapFlow, input: { folder: string; uid: number; part: string }): Promise<DownloadedAttachment> {
  if (!/^\d+(\.\d+)*$/.test(input.part)) throw mailInvalid('Mã tệp đính kèm không hợp lệ.');
  return inFolder(
    client,
    input.folder,
    async () => {
      const head = await client.fetchOne(String(input.uid), { uid: true, bodyStructure: true }, { uid: true });
      if (!head) throw mailNotFound();
      const attachment = describeParts(head.bodyStructure as MimeNode | undefined).attachments.find((item) => item.part === input.part);
      if (!attachment) throw mailNotFound('Không tìm thấy tệp đính kèm.');
      if (attachment.size > MAIL_ATTACHMENT_LIMIT * 1.4) throw mailInvalid('Tệp quá lớn để tải qua ERP.');
      const download = await client.download(String(input.uid), input.part, { uid: true, maxBytes: MAIL_ATTACHMENT_LIMIT });
      if (!('content' in download) || !download.content) throw mailNotFound('Không tải được tệp đính kèm.');
      const { data, truncated } = await readAll(download.content, MAIL_ATTACHMENT_LIMIT);
      if (truncated) throw mailInvalid('Tệp quá lớn để tải qua ERP.');
      return { filename: attachment.filename, contentType: attachment.contentType, data };
    },
    true,
  );
}

/** Thư gốc đầy đủ (để chuyển tiếp kèm tệp, hoặc lấy tiêu đề trả lời). */
export async function fetchSource(client: ImapFlow, folder: string, uid: number): Promise<Buffer> {
  return inFolder(
    client,
    folder,
    async () => {
      const head = await client.fetchOne(String(uid), { uid: true, size: true }, { uid: true });
      if (!head) throw mailNotFound();
      if ((head.size ?? 0) > MAIL_SOURCE_LIMIT * 4) throw mailInvalid('Thư gốc quá lớn để chuyển tiếp kèm tệp.');
      const full = await client.fetchOne(String(uid), { uid: true, source: true }, { uid: true });
      if (!full || !full.source) throw mailNotFound();
      return full.source;
    },
    true,
  );
}

/** Mã thư và chuỗi tham chiếu của thư gốc, để đặt In-Reply-To và References khi trả lời. */
export async function replyHeaders(client: ImapFlow, folder: string, uid: number) {
  return inFolder(
    client,
    folder,
    async () => {
      const head = await client.fetchOne(String(uid), { uid: true, envelope: true, headers: ['references'] }, { uid: true });
      if (!head) throw mailNotFound();
      const raw = head.headers?.toString('utf8') ?? '';
      const references = raw
        .replace(/^references:/i, '')
        .split(/\s+/)
        .filter((item) => item.startsWith('<'))
        .slice(-20);
      return { messageId: head.envelope?.messageId ?? '', references };
    },
    true,
  );
}

export async function setFlags(client: ImapFlow, input: { folder: string; uids: readonly number[]; action: MailFlagAction }): Promise<void> {
  const range = uidRange(input.uids);
  const { add, flag } = FLAG[input.action];
  await inFolder(client, input.folder, async () => {
    if (add) await client.messageFlagsAdd(range, [flag], { uid: true });
    else await client.messageFlagsRemove(range, [flag], { uid: true });
  });
}

/** Gắn/bỏ danh mục màu (`$label1..$label6`) cho các thư. */
export async function setCategory(client: ImapFlow, input: { folder: string; uids: readonly number[]; category: number; on: boolean }): Promise<void> {
  if (!Number.isInteger(input.category) || input.category < 1 || input.category > 6) throw mailInvalid('Danh mục không hợp lệ.');
  const range = uidRange(input.uids);
  const flag = `$label${input.category}`;
  await inFolder(client, input.folder, async () => {
    if (input.on) await client.messageFlagsAdd(range, [flag], { uid: true });
    else await client.messageFlagsRemove(range, [flag], { uid: true });
  });
}

const SYSTEM_ROLES = new Set(['inbox', 'sent', 'drafts', 'trash', 'junk', 'archive']);

function folderName(path: string): string {
  const name = path.trim();
  if (!name || name.length > 200 || Array.from(name).some((char) => char.charCodeAt(0) < 32 || '*%'.includes(char))) throw mailInvalid('Tên thư mục không hợp lệ.');
  return name;
}

/** Tạo thư mục (đường dẫn đầy đủ, ví dụ "Khách hàng" hoặc "Khách hàng/Hà Nội" tuỳ dấu phân cách của máy chủ). */
export async function createFolder(client: ImapFlow, path: string): Promise<void> {
  await client.mailboxCreate(folderName(path));
}

async function ensureCustom(client: ImapFlow, path: string): Promise<void> {
  const folders = await listFoldersLight(client);
  const found = folders.find((folder) => folder.path === path);
  if (!found) throw mailNotFound('Không tìm thấy thư mục này trên máy chủ mail.');
  if (SYSTEM_ROLES.has(found.role) || path.toUpperCase() === 'INBOX') throw mailInvalid('Không đổi được thư mục hệ thống.');
}

export async function renameFolder(client: ImapFlow, path: string, newPath: string): Promise<void> {
  await ensureCustom(client, path);
  const target = folderName(newPath);
  // Tên không đổi: không gọi máy chủ (nhiều máy chủ trả "Can't rename mailbox to itself").
  if (target === path) return;
  await client.mailboxRename(path, target);
}

export async function deleteFolder(client: ImapFlow, path: string): Promise<void> {
  await ensureCustom(client, path);
  await client.mailboxDelete(path);
}

export async function addKeyword(client: ImapFlow, folder: string, uid: number, flag: string): Promise<void> {
  await inFolder(client, folder, async () => {
    await client.messageFlagsAdd(String(uid), [flag], { uid: true });
  });
}

/** Chuyển thư sang thư mục khác; không nêu đích thì vào Thùng rác, và xoá hẳn khi đang ở Thùng rác hoặc không có Thùng rác. */
export async function moveMessages(client: ImapFlow, input: { folder: string; uids: readonly number[]; target?: string }): Promise<{ deleted: boolean }> {
  const range = uidRange(input.uids);
  const folders = await listFoldersLight(client);
  const source = folders.find((folder) => folder.path === input.folder);
  const trash = folders.find((folder) => folder.role === 'trash')?.path;
  let target = input.target;
  if (target && !folders.some((folder) => folder.path === target)) throw mailNotFound('Không tìm thấy thư mục đích.');
  if (!target && trash && source?.role !== 'trash') target = trash;
  if (target && target === input.folder) return { deleted: false };
  return inFolder(client, input.folder, async () => {
    if (target) {
      await client.messageMove(range, target, { uid: true });
      return { deleted: false };
    }
    await client.messageFlagsAdd(range, ['\\Deleted'], { uid: true });
    await client.messageDelete(range, { uid: true });
    return { deleted: true };
  });
}

export async function appendMessage(client: ImapFlow, folder: string, raw: Buffer, flags: string[]): Promise<number | null> {
  const result = await client.append(folder, raw, flags);
  return result && typeof result === 'object' && typeof result.uid === 'number' ? result.uid : null;
}

export async function deleteDraft(client: ImapFlow, folder: string, uid: number): Promise<void> {
  await inFolder(client, folder, async () => {
    await client.messageFlagsAdd(String(uid), ['\\Deleted'], { uid: true });
    await client.messageDelete(String(uid), { uid: true });
  });
}

/** Số thư chưa đọc và UIDNEXT của một thư mục, không mở thư mục (nhẹ). */
export async function folderStatus(client: ImapFlow, folder: string) {
  const status = await client.status(folder, { messages: true, unseen: true, uidNext: true, uidValidity: true });
  if (!status) throw mailNotFound('Không tìm thấy thư mục này trên máy chủ mail.');
  return {
    total: status.messages ?? 0,
    unseen: status.unseen ?? 0,
    uidNext: status.uidNext ?? 0,
    uidValidity: status.uidValidity === undefined ? '' : String(status.uidValidity),
  };
}
