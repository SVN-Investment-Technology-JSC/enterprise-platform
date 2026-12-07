import {
  DRAFT_LABEL,
  DRAFT_MAX_AGE_MS,
  decideDraftSync,
  draftKey,
  draftPreviewText,
  messageRefOf,
  parseDraft,
  parseDraftKey,
  selectDraftsToPrune,
  serializeDraft,
  type ChatDraft,
} from './chat-draft';
import { ChatDraftStore, type DraftStorage } from './chat-draft-store';

class MemoryStorage implements DraftStorage {
  readonly data = new Map<string, string>();
  failWrites = false;
  get length() {
    return this.data.size;
  }
  key(index: number) {
    return [...this.data.keys()][index] ?? null;
  }
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    if (this.failWrites) throw new Error('QuotaExceededError');
    this.data.set(key, value);
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
}

const A = { host: 'a.erp.test', userId: 'U1' };
const draft = (text: string, extra: Partial<ChatDraft> = {}): Omit<ChatDraft, 'updatedAt'> => ({ text, mentions: [], message: null, ...extra });

describe('khoá và tuần tự hoá nháp', () => {
  it('khoá chứa tenant, người dùng, loại và cuộc; đọc ngược lại được', () => {
    const key = draftKey(A, 'chat', 'conv:1/x', true);
    expect(key).toContain('a.erp.test');
    expect(parseDraftKey(key)).toEqual({ scope: 'a.erp.test:u1', kind: 'chat', conversationId: 'conv:1/x', edit: true });
    expect(parseDraftKey('khac:abc')).toBeNull();
    expect(draftKey(A, 'chat', 'c')).not.toBe(draftKey({ ...A, userId: 'U2' }, 'chat', 'c'));
    expect(draftKey(A, 'chat', 'c')).not.toBe(draftKey({ ...A, host: 'b.erp.test' }, 'chat', 'c'));
    expect(draftKey(A, 'chat', 'c')).not.toBe(draftKey(A, 'work', 'c'));
  });

  it('serialize/parse giữ chữ, người nhắc và tin đang trả lời; dữ liệu hỏng thì bỏ', () => {
    const message = messageRefOf({ id: 'm1', senderId: 'u2', body: 'xin chào', attachments: [1, 2] });
    const raw = serializeDraft({ text: 'ok', mentions: [['u3', 'An']], message, updatedAt: 5 });
    expect(parseDraft(raw)).toEqual({ text: 'ok', mentions: [['u3', 'An']], message, updatedAt: 5 });
    expect(parseDraft('{hỏng')).toBeNull();
    expect(parseDraft(JSON.stringify({ v: 2, t: 'x', u: 1 }))).toBeNull();
    expect(parseDraft(null)).toBeNull();
  });

  it('cắt chữ quá dài khi lưu', () => {
    expect(parseDraft(serializeDraft({ text: 'a'.repeat(9000), mentions: [], message: null, updatedAt: 1 }))?.text).toHaveLength(5000);
  });
});

describe('dọn nháp cũ', () => {
  const now = 100 * DRAFT_MAX_AGE_MS;
  it('xoá nháp quá 30 ngày và khoá hỏng', () => {
    const fresh = draftKey(A, 'chat', 'new');
    const old = draftKey(A, 'chat', 'old');
    const doomed = selectDraftsToPrune(
      [
        { key: fresh, updatedAt: now - 1000 },
        { key: old, updatedAt: now - DRAFT_MAX_AGE_MS - 1 },
        { key: 'ep-chat-draft:v1:rac', updatedAt: now },
        { key: draftKey(A, 'chat', 'nan'), updatedAt: Number.NaN },
      ],
      now,
    );
    expect(doomed.sort()).toEqual([old, 'ep-chat-draft:v1:rac', draftKey(A, 'chat', 'nan')].sort());
  });

  it('vượt số lượng thì bỏ cái cũ nhất, hạn mức tính riêng từng người dùng', () => {
    const entries = [
      ...[1, 2, 3, 4].map((n) => ({ key: draftKey(A, 'chat', `c${n}`), updatedAt: now - n * 1000 })),
      ...[1, 2].map((n) => ({ key: draftKey({ ...A, userId: 'U2' }, 'chat', `c${n}`), updatedAt: now - n * 1000 })),
    ];
    expect(selectDraftsToPrune(entries, now, { maxCount: 3 })).toEqual([draftKey(A, 'chat', 'c4')]);
  });
});

describe('đồng bộ giữa các tab', () => {
  const mk = (text: string, updatedAt: number): ChatDraft => ({ text, mentions: [], message: null, updatedAt });
  it('tab đang gõ thì giữ nguyên', () => {
    expect(decideDraftSync({ current: mk('đang gõ', 1), incoming: mk('khác', 9), focused: true })).toEqual({ type: 'keep' });
  });
  it('tab không focus thì lấy bản mới, kể cả khi nháp bị xoá ở tab kia', () => {
    expect(decideDraftSync({ current: mk('cũ', 1), incoming: mk('mới', 9), focused: false })).toEqual({ type: 'apply', draft: mk('mới', 9) });
    expect(decideDraftSync({ current: mk('cũ', 1), incoming: null, focused: false })).toEqual({ type: 'apply', draft: null });
  });
  it('giống nhau hoặc bản đến cũ hơn bản đang có thì giữ', () => {
    expect(decideDraftSync({ current: mk('a', 1), incoming: mk('a', 9), focused: false })).toEqual({ type: 'keep' });
    expect(decideDraftSync({ current: mk('a', 9), incoming: mk('b', 1), focused: false })).toEqual({ type: 'keep' });
  });
});

describe('định dạng hiển thị', () => {
  it('xem trước một dòng, gộp xuống dòng, cắt ngắn', () => {
    expect(draftPreviewText('  xin\n\n chào   bạn ')).toBe('xin chào bạn');
    const long = draftPreviewText('x'.repeat(200));
    expect(long.length).toBeLessThanOrEqual(80);
    expect(long.endsWith('…')).toBe(true);
    expect(DRAFT_LABEL).toBe('Chưa gửi');
  });
});

describe('ChatDraftStore', () => {
  it('lưu, đọc, xoá; chữ trống thì xoá nháp', () => {
    const storage = new MemoryStorage();
    const store = new ChatDraftStore(storage, A);
    store.write('chat', 'c1', draft('xin chào'));
    expect(store.read('chat', 'c1')?.text).toBe('xin chào');
    store.write('chat', 'c1', draft('   '));
    expect(store.read('chat', 'c1')).toBeNull();
    expect(storage.length).toBe(0);
  });

  it('nháp thường và nháp sửa tách riêng; reply-to và người nhắc được giữ', () => {
    const store = new ChatDraftStore(new MemoryStorage(), A);
    const reply = messageRefOf({ id: 'm1', senderId: 'u2', body: 'hỏi gì đó', attachments: [] });
    store.write('chat', 'c1', draft('trả lời', { message: reply, mentions: [['u2', 'An']] }));
    store.write('chat', 'c1', draft('sửa tin', { message: messageRefOf({ id: 'm9', senderId: 'u1', body: 'cũ', attachments: [] }) }), true);
    expect(store.read('chat', 'c1')).toMatchObject({ text: 'trả lời', message: reply, mentions: [['u2', 'An']] });
    expect(store.read('chat', 'c1', true)).toMatchObject({ text: 'sửa tin', message: { id: 'm9' } });
    store.remove('chat', 'c1', true);
    expect(store.read('chat', 'c1')?.text).toBe('trả lời');
  });

  it('tách theo người dùng và tenant trên cùng trình duyệt', () => {
    const storage = new MemoryStorage();
    new ChatDraftStore(storage, A).write('chat', 'c1', draft('của U1'));
    expect(new ChatDraftStore(storage, { ...A, userId: 'U2' }).read('chat', 'c1')).toBeNull();
    expect(new ChatDraftStore(storage, { ...A, host: 'b.erp.test' }).read('chat', 'c1')).toBeNull();
    expect(new ChatDraftStore(storage, { ...A, userId: 'u1' }).read('chat', 'c1')?.text).toBe('của U1');
    expect(new ChatDraftStore(storage, { ...A, userId: 'U2' }).listText('chat').size).toBe(0);
  });

  it('listText chỉ trả nháp thường đúng loại', () => {
    const store = new ChatDraftStore(new MemoryStorage(), A);
    store.write('chat', 'c1', draft('một'));
    store.write('chat', 'c2', draft('sửa'), true);
    store.write('work', 'w1', draft('việc'));
    expect([...store.listText('chat')]).toEqual([['c1', 'một']]);
    expect([...store.listText('work')]).toEqual([['w1', 'việc']]);
  });

  it('dọn nháp quá hạn khi mở kho', () => {
    const storage = new MemoryStorage();
    const old = new ChatDraftStore(storage, A, () => 1000);
    old.write('chat', 'cu', draft('cũ'));
    const later = new ChatDraftStore(storage, A, () => 1000 + DRAFT_MAX_AGE_MS + 5);
    expect(later.read('chat', 'cu')).toBeNull();
    expect(storage.length).toBe(0);
  });

  it('storage lỗi (đầy hoặc bị chặn): không ném lỗi, nháp giữ trong bộ nhớ phiên', () => {
    const storage = new MemoryStorage();
    storage.failWrites = true;
    const store = new ChatDraftStore(storage, A);
    expect(() => store.write('chat', 'c1', draft('vẫn giữ'))).not.toThrow();
    expect(store.read('chat', 'c1')?.text).toBe('vẫn giữ');
    const broken = new ChatDraftStore(
      {
        length: 0,
        key: () => {
          throw new Error('x');
        },
        getItem: () => {
          throw new Error('x');
        },
        setItem: () => {
          throw new Error('x');
        },
        removeItem: () => {
          throw new Error('x');
        },
      },
      A,
    );
    expect(() => broken.write('chat', 'c1', draft('a'))).not.toThrow();
    expect(broken.read('chat', 'c1')?.text).toBe('a');
    expect(() => broken.remove('chat', 'c1')).not.toThrow();
    expect(new ChatDraftStore(null, A).read('chat', 'c1')).toBeNull();
  });

  it('báo thay đổi trong tab và nhận sự kiện storage của tab khác (chỉ khoá của mình)', () => {
    const store = new ChatDraftStore(new MemoryStorage(), A);
    const seen: string[] = [];
    store.subscribe((change) => seen.push(`${change.conversationId}:${change.external}`));
    store.write('chat', 'c1', draft('a'));
    store.handleStorageEvent({ key: draftKey(A, 'chat', 'c2') });
    store.handleStorageEvent({ key: draftKey({ ...A, userId: 'U2' }, 'chat', 'c3') });
    store.handleStorageEvent({ key: 'khong-lien-quan' });
    expect(seen).toEqual(['c1:false', 'c2:true']);
  });

  it('ghi lại cùng nội dung không bắn sự kiện thừa', () => {
    const store = new ChatDraftStore(new MemoryStorage(), A);
    const listener = jest.fn();
    store.write('chat', 'c1', draft('a'));
    store.subscribe(listener);
    store.write('chat', 'c1', draft('a'));
    expect(listener).not.toHaveBeenCalled();
  });

  it('clearAll chỉ xoá nháp của người dùng này', () => {
    const storage = new MemoryStorage();
    const mine = new ChatDraftStore(storage, A);
    const other = new ChatDraftStore(storage, { ...A, userId: 'U2' });
    mine.write('chat', 'c1', draft('a'));
    other.write('chat', 'c1', draft('b'));
    mine.clearAll();
    expect(mine.read('chat', 'c1')).toBeNull();
    expect(other.read('chat', 'c1')?.text).toBe('b');
  });
});
