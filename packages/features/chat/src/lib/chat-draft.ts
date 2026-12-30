/**
 * Bản nháp tin nhắn chat: phần thuần (không React), lưu ở `localStorage` theo từng người dùng và từng cuộc trò chuyện.
 *
 * Khoá: `ep-chat-draft:v1:<phạm vi>:<loại>:<cuộc>[:edit]` với phạm vi = máy chủ (tenant) + mã người dùng, nên hai người
 * dùng chung một trình duyệt, hay hai tenant, không thấy nháp của nhau. Nháp thường và nháp đang SỬA tin là hai khoá riêng.
 * Tệp đính kèm chưa gửi (File) không lưu bền được nên không nằm ở đây (xem `composer.tsx`).
 */

export const DRAFT_PREFIX = 'ep-chat-draft:v1:';
export const DRAFT_MAX_COUNT = 200;
export const DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const DRAFT_MAX_TEXT = 5000;
export const DRAFT_EXCERPT_MAX = 200;
export const DRAFT_PREVIEW_MAX = 80;
/** Nhãn đỏ ở danh sách hội thoại, thay cho giờ của tin cuối. */
export const DRAFT_LABEL = 'Chưa gửi';

/** `chat`: chat nội bộ; `work`: trao đổi công việc/dự án; `connect`: hội thoại với khách (ERP Connect) của nhân viên; `connect-customer`: khung chat phía khách. */
export type DraftKind = 'chat' | 'work' | 'connect' | 'connect-customer';

/** Tin đang được trả lời / đang sửa, chỉ giữ phần đủ để dựng lại ngữ cảnh. */
export interface DraftMessageRef {
  readonly id: string;
  readonly senderId: string;
  readonly excerpt: string;
  readonly attachmentCount: number;
  /** Nháp trả lời ĐÚNG một ảnh/tệp của tin (một ảnh trong album); vắng là trả lời cả tin (nháp cũ cũng vậy). */
  readonly attachmentId?: string;
}

export interface ChatDraft {
  readonly text: string;
  /** Người đã chọn khi gõ "@": `[mã, tên]`. */
  readonly mentions: readonly (readonly [string, string])[];
  /** Nháp thường: tin đang trả lời. Nháp sửa: tin đang sửa. */
  readonly message: DraftMessageRef | null;
  readonly updatedAt: number;
}

export interface DraftScope {
  readonly host: string;
  readonly userId: string;
}

export function scopeKey(scope: DraftScope): string {
  return `${encodeURIComponent(scope.host.toLowerCase())}:${encodeURIComponent(scope.userId.toLowerCase())}`;
}

export function draftKey(scope: DraftScope, kind: DraftKind, conversationId: string, edit = false): string {
  return `${DRAFT_PREFIX}${scopeKey(scope)}:${kind}:${encodeURIComponent(conversationId)}${edit ? ':edit' : ''}`;
}

export interface ParsedDraftKey {
  readonly scope: string;
  readonly kind: DraftKind;
  readonly conversationId: string;
  readonly edit: boolean;
}

export function parseDraftKey(key: string): ParsedDraftKey | null {
  if (!key.startsWith(DRAFT_PREFIX)) return null;
  const parts = key.slice(DRAFT_PREFIX.length).split(':');
  const edit = parts[parts.length - 1] === 'edit';
  const core = edit ? parts.slice(0, -1) : parts;
  if (core.length !== 4) return null;
  const [host, user, kind, conversation] = core;
  if (kind !== 'chat' && kind !== 'work' && kind !== 'connect' && kind !== 'connect-customer') return null;
  try {
    return { scope: `${host}:${user}`, kind, conversationId: decodeURIComponent(conversation), edit };
  } catch {
    return null;
  }
}

export function serializeDraft(draft: ChatDraft): string {
  const message = draft.message
    ? {
        id: draft.message.id,
        s: draft.message.senderId,
        b: draft.message.excerpt.slice(0, DRAFT_EXCERPT_MAX),
        a: draft.message.attachmentCount,
        ...(draft.message.attachmentId ? { f: draft.message.attachmentId } : {}),
      }
    : undefined;
  return JSON.stringify({ v: 1, t: draft.text.slice(0, DRAFT_MAX_TEXT), m: draft.mentions.length > 0 ? draft.mentions : undefined, r: message, u: draft.updatedAt });
}

/** Đọc lại một nháp đã lưu; dữ liệu hỏng hay sai dạng thì coi như không có. */
export function parseDraft(raw: string | null): ChatDraft | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown> | null;
    if (!value || typeof value !== 'object' || value['v'] !== 1 || typeof value['t'] !== 'string' || typeof value['u'] !== 'number') return null;
    const mentions = Array.isArray(value['m'])
      ? (value['m'] as unknown[]).filter((pair): pair is [string, string] => Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string')
      : [];
    const ref = value['r'] as Record<string, unknown> | undefined;
    const message =
      ref && typeof ref['id'] === 'string' && typeof ref['s'] === 'string'
        ? {
            id: ref['id'],
            senderId: ref['s'],
            excerpt: typeof ref['b'] === 'string' ? ref['b'] : '',
            attachmentCount: typeof ref['a'] === 'number' ? ref['a'] : 0,
            ...(typeof ref['f'] === 'string' && ref['f'] ? { attachmentId: ref['f'] } : {}),
          }
        : null;
    return { text: value['t'], mentions, message, updatedAt: value['u'] };
  } catch {
    return null;
  }
}

/** Nháp có nội dung đáng giữ không (chỉ toàn khoảng trắng thì bỏ). */
export function isDraftWorthKeeping(text: string): boolean {
  return text.trim().length > 0;
}

export interface StoredEntry {
  readonly key: string;
  readonly updatedAt: number;
}

/**
 * Khoá cần xoá để dọn: nháp quá hạn, nháp hỏng (`updatedAt` không hợp lệ), rồi cắt bớt các nháp CŨ NHẤT khi vượt số lượng tối đa.
 * Mỗi phạm vi (người dùng) có hạn mức riêng nên một người nhiều nháp không đẩy nháp của người khác ra.
 */
export function selectDraftsToPrune(entries: readonly StoredEntry[], now: number, options: { maxCount?: number; maxAgeMs?: number } = {}): string[] {
  const maxCount = options.maxCount ?? DRAFT_MAX_COUNT;
  const maxAge = options.maxAgeMs ?? DRAFT_MAX_AGE_MS;
  const remove = new Set<string>();
  const byScope = new Map<string, StoredEntry[]>();
  for (const entry of entries) {
    const parsed = parseDraftKey(entry.key);
    if (!parsed || !Number.isFinite(entry.updatedAt) || now - entry.updatedAt > maxAge) {
      remove.add(entry.key);
      continue;
    }
    const list = byScope.get(parsed.scope) ?? [];
    list.push(entry);
    byScope.set(parsed.scope, list);
  }
  for (const list of byScope.values()) {
    if (list.length <= maxCount) continue;
    list.sort((a, b) => b.updatedAt - a.updatedAt);
    for (const entry of list.slice(maxCount)) remove.add(entry.key);
  }
  return [...remove];
}

export type DraftSyncAction = { readonly type: 'keep' } | { readonly type: 'apply'; readonly draft: ChatDraft | null };

/**
 * Nháp đổi ở TAB KHÁC (sự kiện `storage`): ô soạn đang được gõ ở tab này thì không ghi đè; ngược lại lấy bản mới
 * (hoặc xoá chữ khi tab kia đã gửi/xoá nháp). Không đổi gì thì giữ nguyên.
 */
export function decideDraftSync(input: { current: ChatDraft | null; incoming: ChatDraft | null; focused: boolean }): DraftSyncAction {
  const { current, incoming, focused } = input;
  if (focused) return { type: 'keep' };
  if ((current?.text ?? '') === (incoming?.text ?? '')) return { type: 'keep' };
  if (current && incoming && incoming.updatedAt < current.updatedAt) return { type: 'keep' };
  return { type: 'apply', draft: incoming };
}

/** Một dòng gọn cho danh sách hội thoại: gộp xuống dòng và khoảng trắng, cắt ngắn. */
export function draftPreviewText(text: string, max = DRAFT_PREVIEW_MAX): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

export interface MessageLike {
  readonly id: string;
  readonly senderId: string;
  readonly body: string;
  readonly attachments: readonly unknown[];
}

/** `attachmentId`: ảnh/tệp đang được trả lời riêng (chỉ có ở nháp trả lời). */
export function messageRefOf(message: MessageLike, attachmentId?: string | null): DraftMessageRef {
  return {
    id: message.id,
    senderId: message.senderId,
    excerpt: message.body.slice(0, DRAFT_EXCERPT_MAX),
    attachmentCount: message.attachments.length,
    ...(attachmentId ? { attachmentId } : {}),
  };
}
