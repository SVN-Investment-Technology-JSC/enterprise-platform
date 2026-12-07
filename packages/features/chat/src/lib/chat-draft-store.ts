import {
  DRAFT_PREFIX,
  draftKey,
  isDraftWorthKeeping,
  parseDraft,
  parseDraftKey,
  scopeKey,
  selectDraftsToPrune,
  serializeDraft,
  type ChatDraft,
  type DraftKind,
  type DraftScope,
} from './chat-draft';

/** Phần của `Storage` mà kho nháp dùng (để test bằng bản giả). */
export interface DraftStorage {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface DraftChange {
  readonly kind: DraftKind;
  readonly conversationId: string;
  readonly edit: boolean;
  /** `true` khi thay đổi đến từ tab khác (sự kiện `storage`). */
  readonly external: boolean;
}

type Listener = (change: DraftChange) => void;

/**
 * Kho nháp của MỘT người dùng ở MỘT tenant. Mọi thao tác bọc try/catch: trình duyệt chặn bộ nhớ (chế độ riêng tư) hay đầy
 * dung lượng thì nháp chỉ giữ trong bộ nhớ của phiên, không làm hỏng ô soạn.
 */
export class ChatDraftStore {
  private readonly listeners = new Set<Listener>();
  /** Dự phòng khi `localStorage` không dùng được. */
  private readonly memory = new Map<string, string>();
  private pruned = false;

  constructor(
    private readonly storage: DraftStorage | null,
    readonly scope: DraftScope,
    private readonly now: () => number = Date.now,
  ) {}

  private get prefix(): string {
    return `${DRAFT_PREFIX}${scopeKey(this.scope)}:`;
  }

  private rawGet(key: string): string | null {
    try {
      const stored = this.storage?.getItem(key) ?? null;
      if (stored !== null) return stored;
    } catch {
      // rơi xuống bộ nhớ
    }
    return this.memory.get(key) ?? null;
  }

  private rawSet(key: string, value: string): void {
    try {
      if (this.storage) {
        this.storage.setItem(key, value);
        this.memory.delete(key);
        return;
      }
    } catch {
      this.prune(true);
      try {
        this.storage?.setItem(key, value);
        return;
      } catch {
        // đầy hoặc bị chặn: giữ trong bộ nhớ
      }
    }
    this.memory.set(key, value);
  }

  private rawRemove(key: string): void {
    this.memory.delete(key);
    try {
      this.storage?.removeItem(key);
    } catch {
      // bỏ qua
    }
  }

  private allKeys(): string[] {
    const keys = new Set<string>(this.memory.keys());
    try {
      if (this.storage) for (let i = 0; i < this.storage.length; i += 1) keys.add(this.storage.key(i) ?? '');
    } catch {
      // bỏ qua
    }
    return [...keys].filter((key) => key.startsWith(DRAFT_PREFIX));
  }

  /** Dọn nháp quá hạn/quá số lượng (mọi người dùng trên trình duyệt này); `aggressive` bỏ thêm nửa số nháp cũ nhất khi đầy dung lượng. */
  prune(aggressive = false): void {
    const now = this.now();
    const entries = this.allKeys().map((key) => ({ key, updatedAt: parseDraft(this.rawGet(key))?.updatedAt ?? Number.NaN }));
    const doomed = new Set(selectDraftsToPrune(entries, now));
    if (aggressive) {
      const mine = entries.filter((entry) => !doomed.has(entry.key) && entry.key.startsWith(this.prefix)).sort((a, b) => a.updatedAt - b.updatedAt);
      for (const entry of mine.slice(0, Math.ceil(mine.length / 2))) doomed.add(entry.key);
    }
    for (const key of doomed) this.rawRemove(key);
  }

  read(kind: DraftKind, conversationId: string, edit = false): ChatDraft | null {
    if (!this.pruned) {
      this.pruned = true;
      this.prune();
    }
    return parseDraft(this.rawGet(draftKey(this.scope, kind, conversationId, edit)));
  }

  /** Lưu nháp; chữ rỗng (chỉ khoảng trắng) thì xoá nháp. */
  write(kind: DraftKind, conversationId: string, draft: Omit<ChatDraft, 'updatedAt'>, edit = false): void {
    if (!isDraftWorthKeeping(draft.text)) {
      this.remove(kind, conversationId, edit);
      return;
    }
    const key = draftKey(this.scope, kind, conversationId, edit);
    const next = serializeDraft({ ...draft, updatedAt: this.now() });
    const previous = this.rawGet(key);
    // Không đổi nội dung thì khỏi ghi (tránh bắn sự kiện `storage` sang tab khác vô ích).
    const strip = (value: string) => value.replace(/"u":\d+/, '');
    if (previous && strip(previous) === strip(next)) return;
    this.rawSet(key, next);
    this.emit({ kind, conversationId, edit, external: false });
  }

  remove(kind: DraftKind, conversationId: string, edit = false): void {
    const key = draftKey(this.scope, kind, conversationId, edit);
    if (this.rawGet(key) === null) return;
    this.rawRemove(key);
    this.emit({ kind, conversationId, edit, external: false });
  }

  /** Xem trước một dòng cho danh sách: các nháp THƯỜNG của người dùng này theo loại (nháp sửa không tính). */
  listText(kind: DraftKind): Map<string, string> {
    const result = new Map<string, string>();
    for (const key of this.allKeys()) {
      if (!key.startsWith(this.prefix)) continue;
      const parsed = parseDraftKey(key);
      if (!parsed || parsed.edit || parsed.kind !== kind) continue;
      const draft = parseDraft(this.rawGet(key));
      if (draft && isDraftWorthKeeping(draft.text)) result.set(parsed.conversationId, draft.text);
    }
    return result;
  }

  /** Xoá mọi nháp của người dùng này (đăng xuất). */
  clearAll(): void {
    for (const key of this.allKeys()) if (key.startsWith(this.prefix)) this.rawRemove(key);
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(change: DraftChange): void {
    for (const listener of [...this.listeners]) listener(change);
  }

  /** Chuyển một sự kiện `storage` (tab khác ghi) thành thay đổi của kho này; khoá của người khác bị bỏ qua. */
  handleStorageEvent(event: { key: string | null }): void {
    if (event.key === null) {
      // `localStorage.clear()` ở tab khác.
      this.emit({ kind: 'chat', conversationId: '', edit: false, external: true });
      this.emit({ kind: 'work', conversationId: '', edit: false, external: true });
      return;
    }
    if (!event.key.startsWith(this.prefix)) return;
    const parsed = parseDraftKey(event.key);
    if (parsed) this.emit({ kind: parsed.kind, conversationId: parsed.conversationId, edit: parsed.edit, external: true });
  }
}
