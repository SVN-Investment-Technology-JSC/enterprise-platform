'use client';

import {
  CHAT_COMPANY_TITLE,
  CHAT_GLOBAL_SEARCH_MIN_LENGTH,
  type ChatConversationView,
  type ChatGlobalFileHit,
  type ChatGlobalMessageHit,
} from '@enterprise-platform/contracts-chat';
import { AppIcon } from '@enterprise-platform/shared-ui';
import { File, FileArchive, FileImage, FileSpreadsheet, FileText, MessageSquareText, Search, UsersRound } from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { chatApi } from './chat-api';
import { fold, formatBytes, shortTime, type NameOf } from './chat-model';
import { ConversationAvatar } from './conversation-avatar';
import { Shell } from './conversation-dialogs';
import styles from './global-search.module.scss';

/** Tab của ô tìm danh sách chat (như Zalo). */
export type ChatSearchTab = 'all' | 'contacts' | 'messages' | 'files';

export const CHAT_SEARCH_TABS: ReadonlyArray<{ readonly id: ChatSearchTab; readonly label: string }> = [
  { id: 'all', label: 'Tất cả' },
  { id: 'contacts', label: 'Liên hệ' },
  { id: 'messages', label: 'Tin nhắn' },
  { id: 'files', label: 'File' },
];

/** Câu tìm đủ dài để tìm tin/tệp trên máy chủ (như máy chủ: tính sau khi trim, theo ký tự). */
export function isGlobalSearchQuery(query: string): boolean {
  return Array.from(query.trim()).length >= CHAT_GLOBAL_SEARCH_MIN_LENGTH;
}

/** Thanh tab Tất cả · Liên hệ · Tin nhắn · File, ngay dưới ô tìm. */
export function ChatSearchTabs({ value, onChange }: { readonly value: ChatSearchTab; readonly onChange: (tab: ChatSearchTab) => void }) {
  return (
    <div className={styles.tabs} role="tablist" aria-label="Kết quả tìm kiếm">
      {CHAT_SEARCH_TABS.map((tab) => (
        <button key={tab.id} type="button" role="tab" aria-selected={value === tab.id} className={styles.tab} onClick={() => onChange(tab.id)}>
          {tab.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Tô đậm chỗ khớp, KHÔNG phân biệt dấu ("thong bao" tô "thông báo"): bỏ dấu từng ký tự (một ký tự ra một ký tự) nên vị trí khớp trên bản bỏ dấu đúng vị
 * trí trên bản gốc. Chữ dài thì cắt quanh chỗ khớp đầu tiên.
 */
export function highlightMatch(text: string, query: string, around = 48): ReactNode {
  const chars = Array.from(text.normalize('NFC'));
  const folded = chars.map((char) => Array.from(fold(char))[0] ?? char);
  const needle = Array.from(fold(query.trim()).replace(/\s+/g, ' '));
  if (needle.length === 0) return text;
  // Khoảng trắng của câu tìm khớp mọi ký tự không phải chữ/số ("thong bao" khớp "Thong_Bao", như máy chủ so tên tệp theo từ).
  const same = (have: string, want: string) => (want === ' ' ? /[^\p{L}\p{N}]/u.test(have) : have === want);
  let start = -1;
  for (let i = 0; i + needle.length <= folded.length && start < 0; i += 1) {
    if (needle.every((char, j) => same(folded[i + j] as string, char))) start = i;
  }
  if (start < 0) return chars.length > around * 2 ? `${chars.slice(0, around * 2).join('')}…` : text;
  const end = start + needle.length;
  const from = Math.max(0, start - around);
  const to = Math.min(chars.length, end + around);
  return (
    <>
      {from > 0 ? '…' : ''}
      {chars.slice(from, start).join('')}
      <mark className={styles.mark}>{chars.slice(start, end).join('')}</mark>
      {chars.slice(end, to).join('')}
      {to < chars.length ? '…' : ''}
    </>
  );
}

function fileIcon(name: string) {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'bmp'].includes(ext)) return FileImage;
  if (['xls', 'xlsx', 'csv', 'ods'].includes(ext)) return FileSpreadsheet;
  if (['zip', 'rar', '7z', 'gz', 'tar'].includes(ext)) return FileArchive;
  if (['pdf', 'doc', 'docx', 'txt', 'odt', 'ppt', 'pptx'].includes(ext)) return FileText;
  return File;
}

interface SearchSource {
  readonly conversations: readonly ChatConversationView[];
  readonly titleOf: (conversation: ChatConversationView) => string;
  readonly nameOf: NameOf;
  readonly me: string;
}

/** Tên hiện của một cuộc (cuộc không có trong danh sách, vd đã ẩn: "Cuộc trò chuyện"). */
function conversationTitle(source: SearchSource, conversationId: string): { readonly title: string; readonly conversation?: ChatConversationView } {
  const conversation = source.conversations.find((item) => item.id === conversationId);
  return conversation ? { title: source.titleOf(conversation), conversation } : { title: 'Cuộc trò chuyện' };
}

type Loaded<T> = { readonly state: 'loading' } | { readonly state: 'error'; readonly message: string } | { readonly state: 'done'; readonly hits: readonly T[]; readonly hasMore: boolean; readonly next: string | null };

/** Gọi tìm trên máy chủ sau khi ngừng gõ ~300ms; bỏ kết quả của câu tìm cũ (gõ tiếp, đổi tab). */
function useServerSearch<T>(query: string, fetch: (q: string, before: string | null) => Promise<{ hits: readonly T[]; hasMore: boolean; next: string | null }>, enabled: boolean) {
  const [result, setResult] = useState<Loaded<T>>({ state: 'loading' });
  const [busyMore, setBusyMore] = useState(false);
  const run = useRef(0);
  const fetchRef = useRef(fetch);
  fetchRef.current = fetch;
  const q = query.trim();
  useEffect(() => {
    if (!enabled) return undefined;
    const id = ++run.current;
    setResult({ state: 'loading' });
    const timer = setTimeout(() => {
      fetchRef.current(q, null).then(
        (page) => id === run.current && setResult({ state: 'done', hits: page.hits, hasMore: page.hasMore, next: page.next }),
        (cause: unknown) => id === run.current && setResult({ state: 'error', message: cause instanceof Error && cause.message ? cause.message : 'Không tìm được, thử lại sau.' }),
      );
    }, 300);
    return () => clearTimeout(timer);
  }, [enabled, q]);
  const more = async () => {
    if (result.state !== 'done' || !result.next || busyMore) return;
    const id = run.current;
    setBusyMore(true);
    try {
      const page = await fetchRef.current(q, result.next);
      if (id !== run.current) return;
      setResult({ state: 'done', hits: [...result.hits, ...page.hits], hasMore: page.hasMore, next: page.next });
    } catch {
      // Giữ trang đã có; bấm lại "Xem thêm" để thử lại.
    } finally {
      setBusyMore(false);
    }
  };
  const retry = () => {
    run.current += 1;
    setResult({ state: 'loading' });
    const id = run.current;
    fetchRef.current(q, null).then(
      (page) => id === run.current && setResult({ state: 'done', hits: page.hits, hasMore: page.hasMore, next: page.next }),
      (cause: unknown) => id === run.current && setResult({ state: 'error', message: cause instanceof Error && cause.message ? cause.message : 'Không tìm được, thử lại sau.' }),
    );
  };
  return { result, more, busyMore, retry };
}

const PREVIEW_ROWS = 3;

/**
 * Kết quả "Tin nhắn" hoặc "File" của ô tìm danh sách chat (như Zalo). `preview` (tab Tất cả): tiêu đề phần có số ("Tin nhắn (20+)"), tối đa 3 dòng và nút
 * "Xem tất cả" chuyển sang tab riêng. Bấm một dòng: mở đúng cuộc và cuộn tới tin.
 */
export function ChatGlobalSearchResults({
  kind,
  query,
  preview = false,
  onMore,
  onOpen,
  source,
}: {
  readonly kind: 'messages' | 'files';
  readonly query: string;
  readonly preview?: boolean;
  readonly onMore?: () => void;
  readonly onOpen: (conversationId: string, messageId: string) => void;
  readonly source: SearchSource;
}) {
  const messages = useServerSearch<ChatGlobalMessageHit>(
    query,
    async (q, before) => {
      const page = await chatApi.searchAllMessages(q, { before, limit: 20 });
      return { hits: page.hits, hasMore: page.hasMore, next: page.nextBefore };
    },
    kind === 'messages',
  );
  const files = useServerSearch<ChatGlobalFileHit>(
    query,
    async (q) => {
      const page = await chatApi.searchAllFiles(q, { limit: 30 });
      return { hits: page.hits, hasMore: page.hasMore, next: null };
    },
    kind === 'files',
  );
  const search = kind === 'messages' ? messages : files;
  const { result } = search;
  const label = kind === 'messages' ? 'Tin nhắn' : 'File';
  const count = result.state === 'done' ? `${result.hits.length}${result.hasMore ? '+' : ''}` : null;
  const shown = result.state === 'done' ? (preview ? result.hits.slice(0, PREVIEW_ROWS) : result.hits) : [];
  if (preview && result.state === 'done' && result.hits.length === 0) return null;
  return (
    <section className={styles.section} aria-label={label}>
      {preview ? (
        <div className={styles.sectionHead}>
          <AppIcon slot={kind === 'messages' ? 'chat.search.messages' : 'chat.search.files'} fallback={kind === 'messages' ? MessageSquareText : FileText} className={styles.sectionIcon} />
          {label}
          {count ? ` (${count})` : ''}
        </div>
      ) : null}
      {result.state === 'loading' ? <p className={styles.muted}>Đang tìm…</p> : null}
      {result.state === 'error' ? (
        <p className={styles.muted} role="alert">
          {result.message}{' '}
          <button type="button" className={styles.link} onClick={search.retry}>
            Thử lại
          </button>
        </p>
      ) : null}
      {result.state === 'done' && result.hits.length === 0 ? <p className={styles.muted}>Không tìm thấy {kind === 'messages' ? 'tin nhắn' : 'file'} phù hợp.</p> : null}
      <div role="list">
        {kind === 'messages'
          ? (shown as readonly ChatGlobalMessageHit[]).map((hit) => {
              const { title, conversation } = conversationTitle(source, hit.conversationId);
              const sender = hit.message.senderId.toLowerCase() === source.me.toLowerCase() ? 'Bạn' : source.nameOf(hit.message.senderId);
              return (
                <button key={hit.message.id} type="button" role="listitem" className={styles.row} onClick={() => onOpen(hit.conversationId, hit.message.id)}>
                  {conversation ? (
                    <ConversationAvatar conversation={conversation} size={34} />
                  ) : (
                    <span className={styles.fileIcon} aria-hidden="true">
                      <MessageSquareText />
                    </span>
                  )}
                  <span className={styles.rowText}>
                    <span className={styles.rowTop}>
                      <span className={styles.rowTitle}>{title}</span>
                      <span className={styles.rowTime}>{shortTime(hit.message.createdAt)}</span>
                    </span>
                    <span className={styles.rowSub}>
                      {sender}: {highlightMatch(hit.message.body, query)}
                    </span>
                  </span>
                </button>
              );
            })
          : (shown as readonly ChatGlobalFileHit[]).map((hit) => {
              const Icon = fileIcon(hit.attachment.fileName);
              const sender = hit.senderId.toLowerCase() === source.me.toLowerCase() ? 'Bạn' : source.nameOf(hit.senderId);
              return (
                <button key={hit.attachment.id} type="button" role="listitem" className={styles.row} onClick={() => onOpen(hit.conversationId, hit.messageId)}>
                  <span className={styles.fileIcon} aria-hidden="true">
                    <Icon />
                  </span>
                  <span className={styles.rowText}>
                    <span className={styles.rowTop}>
                      <span className={styles.rowTitle}>{highlightMatch(hit.attachment.fileName, query, 60)}</span>
                    </span>
                    <span className={styles.rowSub}>
                      {formatBytes(hit.attachment.sizeBytes)} · {sender} · {conversationTitle(source, hit.conversationId).title} · {shortTime(hit.createdAt)}
                    </span>
                  </span>
                </button>
              );
            })}
      </div>
      {preview && result.state === 'done' && (result.hits.length > PREVIEW_ROWS || result.hasMore) && onMore ? (
        <button type="button" className={styles.more} onClick={onMore}>
          Xem tất cả {kind === 'messages' ? 'tin nhắn' : 'file'}
        </button>
      ) : null}
      {!preview && result.state === 'done' && result.next ? (
        <button type="button" className={styles.more} disabled={search.busyMore} onClick={() => void search.more()}>
          {search.busyMore ? 'Đang tải…' : 'Xem thêm'}
        </button>
      ) : null}
    </section>
  );
}

/** Tiêu đề một phần trong tab Tất cả (Liên hệ), cùng kiểu với phần Tin nhắn / File. */
export function ChatSearchSectionHead({ children, onMore, moreLabel }: { readonly children: ReactNode; readonly onMore?: () => void; readonly moreLabel?: string }) {
  return (
    <Fragment>
      {children ? <div className={styles.sectionHead}>{children}</div> : null}
      {onMore ? (
        <button type="button" className={styles.moreInline} onClick={onMore}>
          {moreLabel ?? 'Xem tất cả'}
        </button>
      ) : null}
    </Fragment>
  );
}

/**
 * Hộp "Nhóm của tôi (N)": mọi nhóm mình đang tham gia (kể cả nhóm đã ẩn và cuộc chung toàn công ty), tìm không phân biệt dấu, bấm để mở.
 */
export function ChatMyGroupsDialog({ onOpen, onClose }: { readonly onOpen: (group: ChatConversationView) => void; readonly onClose: () => void }) {
  const [groups, setGroups] = useState<readonly ChatConversationView[]>();
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState('');
  useEffect(() => {
    let live = true;
    chatApi.myGroups().then(
      (result) => {
        if (!live) return;
        setGroups(result.groups);
        setHidden(new Set(result.hiddenIds));
      },
      (cause: unknown) => live && setError(cause instanceof Error && cause.message ? cause.message : 'Không tải được danh sách nhóm.'),
    );
    return () => {
      live = false;
    };
  }, []);
  const needle = fold(query.trim());
  const shown = useMemo(() => (groups ?? []).filter((group) => !needle || fold(group.title ?? CHAT_COMPANY_TITLE).includes(needle)), [groups, needle]);
  return (
    <Shell
      labelId="chat-my-groups"
      title={groups ? `Nhóm của tôi (${groups.length})` : 'Nhóm của tôi'}
      onClose={onClose}
      foot={
        <div className={styles.dialogFoot}>
          <button type="button" className={styles.footButton} onClick={onClose}>
            Đóng
          </button>
        </div>
      }
    >
      <div className={styles.dialogBody}>
        <label className={styles.searchBox}>
          <Search aria-hidden="true" />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Tìm nhóm" aria-label="Tìm nhóm" />
        </label>
        {error ? (
          <p className={styles.muted} role="alert">
            {error}
          </p>
        ) : null}
        {!groups && !error ? <p className={styles.muted}>Đang tải…</p> : null}
        {groups && shown.length === 0 ? <p className={styles.muted}>{needle ? 'Không tìm thấy nhóm phù hợp.' : 'Bạn chưa tham gia nhóm nào.'}</p> : null}
        <div role="list" className={styles.groupList}>
          {shown.map((group) => (
            <button key={group.id} type="button" role="listitem" className={styles.row} onClick={() => onOpen(group)}>
              <ConversationAvatar conversation={group} size={34} />
              <span className={styles.rowText}>
                <span className={styles.rowTop}>
                  <span className={styles.rowTitle}>{highlightMatch(group.title ?? CHAT_COMPANY_TITLE, query, 60)}</span>
                  {hidden.has(group.id) ? <span className={styles.tag}>Đã ẩn</span> : null}
                </span>
                <span className={styles.rowSub}>
                  <UsersRound aria-hidden="true" className={styles.inlineIcon} /> {group.memberCount} thành viên
                </span>
              </span>
            </button>
          ))}
        </div>
      </div>
    </Shell>
  );
}
