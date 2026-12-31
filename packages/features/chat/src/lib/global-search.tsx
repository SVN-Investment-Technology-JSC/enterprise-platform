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

/** Chữ của ô tìm (mặc định tiếng Việt; cổng khách truyền bản theo ngôn ngữ khách chọn). */
export interface ChatSearchLabels {
  readonly tabs: Readonly<Record<ChatSearchTab, string>>;
  readonly tabsLabel: string;
  readonly messages: string;
  readonly files: string;
  readonly loading: string;
  readonly retry: string;
  readonly failed: string;
  readonly noMessages: string;
  readonly noFiles: string;
  readonly seeAllMessages: string;
  readonly seeAllFiles: string;
  readonly more: string;
  readonly loadingMore: string;
  readonly you: string;
  readonly conversation: string;
}

export const CHAT_SEARCH_LABELS_VI: ChatSearchLabels = {
  tabs: { all: 'Tất cả', contacts: 'Liên hệ', messages: 'Tin nhắn', files: 'File' },
  tabsLabel: 'Kết quả tìm kiếm',
  messages: 'Tin nhắn',
  files: 'File',
  loading: 'Đang tìm…',
  retry: 'Thử lại',
  failed: 'Không tìm được, thử lại sau.',
  noMessages: 'Không tìm thấy tin nhắn phù hợp.',
  noFiles: 'Không tìm thấy file phù hợp.',
  seeAllMessages: 'Xem tất cả tin nhắn',
  seeAllFiles: 'Xem tất cả file',
  more: 'Xem thêm',
  loadingMore: 'Đang tải…',
  you: 'Bạn',
  conversation: 'Cuộc trò chuyện',
};

/** Một tin tìm được, đã dựng sẵn để vẽ (chat nội bộ hoặc nguồn ngoài như chat khách). `senderName` vắng thì lấy tên theo `senderId` từ danh bạ. */
export interface ChatSearchMessageRow {
  readonly key: string;
  readonly conversationId: string;
  readonly messageId: string;
  readonly title: string;
  readonly senderId: string;
  readonly senderName?: string;
  readonly body: string;
  readonly createdAt: string;
  readonly avatar?: ReactNode;
}

/** Một tệp tìm được (tab File). */
export interface ChatSearchFileRow {
  readonly key: string;
  readonly conversationId: string;
  readonly messageId: string;
  readonly title: string;
  readonly senderId: string;
  readonly senderName?: string;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly createdAt: string;
}

/**
 * Nơi lấy kết quả Tin nhắn / File của ô tìm. Chat nội bộ dùng API chat; nguồn ngoài (ERP Connect: chat khách) đưa hàm của nó để tab Khách hàng tìm y như tab
 * Nội bộ. `messages`: trang 20 tin, `before` = `next` của trang trước; `files`: một trang (như chat nội bộ).
 */
export interface ChatSearchProvider {
  readonly messages: (query: string, before: string | null) => Promise<{ readonly rows: readonly ChatSearchMessageRow[]; readonly hasMore: boolean; readonly next: string | null }>;
  readonly files: (query: string) => Promise<{ readonly rows: readonly ChatSearchFileRow[]; readonly hasMore: boolean }>;
}

/** Câu tìm đủ dài để tìm tin/tệp trên máy chủ (như máy chủ: tính sau khi trim, theo ký tự). */
export function isGlobalSearchQuery(query: string): boolean {
  return Array.from(query.trim()).length >= CHAT_GLOBAL_SEARCH_MIN_LENGTH;
}

/** Thanh tab Tất cả · Liên hệ · Tin nhắn · File, ngay dưới ô tìm. */
export function ChatSearchTabs({
  value,
  onChange,
  labels = CHAT_SEARCH_LABELS_VI,
}: {
  readonly value: ChatSearchTab;
  readonly onChange: (tab: ChatSearchTab) => void;
  readonly labels?: ChatSearchLabels;
}) {
  return (
    <div className={styles.tabs} role="tablist" aria-label={labels.tabsLabel}>
      {CHAT_SEARCH_TABS.map((tab) => (
        <button key={tab.id} type="button" role="tab" aria-selected={value === tab.id} className={styles.tab} onClick={() => onChange(tab.id)}>
          {labels.tabs[tab.id]}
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

export interface ChatSearchSource {
  readonly conversations: readonly ChatConversationView[];
  readonly titleOf: (conversation: ChatConversationView) => string;
  readonly nameOf: NameOf;
  readonly me: string;
}

/** Tên hiện của một cuộc (cuộc không có trong danh sách, vd đã ẩn: "Cuộc trò chuyện"). */
function conversationTitle(source: ChatSearchSource, conversationId: string): { readonly title: string; readonly conversation?: ChatConversationView } {
  const conversation = source.conversations.find((item) => item.id === conversationId);
  return conversation ? { title: source.titleOf(conversation), conversation } : { title: 'Cuộc trò chuyện' };
}

/** Tìm của chat nội bộ (API chat): tin và tệp trên mọi cuộc mình tham gia. */
function internalProvider(source: ChatSearchSource): ChatSearchProvider {
  return {
    messages: async (q, before) => {
      const page = await chatApi.searchAllMessages(q, { before, limit: 20 });
      return {
        rows: page.hits.map((hit: ChatGlobalMessageHit) => {
          const { title, conversation } = conversationTitle(source, hit.conversationId);
          return {
            key: hit.message.id,
            conversationId: hit.conversationId,
            messageId: hit.message.id,
            title,
            senderId: hit.message.senderId,
            body: hit.message.body,
            createdAt: hit.message.createdAt,
            avatar: conversation ? <ConversationAvatar conversation={conversation} size={34} /> : undefined,
          };
        }),
        hasMore: page.hasMore,
        next: page.nextBefore,
      };
    },
    files: async (q) => {
      const page = await chatApi.searchAllFiles(q, { limit: 30 });
      return {
        rows: page.hits.map((hit: ChatGlobalFileHit) => ({
          key: hit.attachment.id,
          conversationId: hit.conversationId,
          messageId: hit.messageId,
          title: conversationTitle(source, hit.conversationId).title,
          senderId: hit.senderId,
          fileName: hit.attachment.fileName,
          sizeBytes: hit.attachment.sizeBytes,
          createdAt: hit.createdAt,
        })),
        hasMore: page.hasMore,
      };
    },
  };
}

type Loaded<T> = { readonly state: 'loading' } | { readonly state: 'error'; readonly message: string } | { readonly state: 'done'; readonly hits: readonly T[]; readonly hasMore: boolean; readonly next: string | null };

/** Gọi tìm trên máy chủ sau khi ngừng gõ ~300ms; bỏ kết quả của câu tìm cũ (gõ tiếp, đổi tab). */
function useServerSearch<T>(
  query: string,
  fetch: (q: string, before: string | null) => Promise<{ hits: readonly T[]; hasMore: boolean; next: string | null }>,
  enabled: boolean,
  failed = 'Không tìm được, thử lại sau.',
) {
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
        (cause: unknown) => id === run.current && setResult({ state: 'error', message: cause instanceof Error && cause.message ? cause.message : failed }),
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
      (cause: unknown) => id === run.current && setResult({ state: 'error', message: cause instanceof Error && cause.message ? cause.message : failed }),
    );
  };
  return { result, more, busyMore, retry };
}

const PREVIEW_ROWS = 3;

/**
 * Kết quả "Tin nhắn" hoặc "File" của ô tìm danh sách chat (như Zalo). `preview` (tab Tất cả): tiêu đề phần có số ("Tin nhắn (20+)"), tối đa 3 dòng và nút
 * "Xem tất cả" chuyển sang tab riêng. Bấm một dòng: mở đúng cuộc và cuộn tới tin. `provider` vắng = chat nội bộ (`source`); có = nguồn ngoài (chat khách).
 */
export function ChatGlobalSearchResults({
  kind,
  query,
  preview = false,
  onMore,
  onOpen,
  source,
  provider,
  labels = CHAT_SEARCH_LABELS_VI,
}: {
  readonly kind: 'messages' | 'files';
  readonly query: string;
  readonly preview?: boolean;
  readonly onMore?: () => void;
  readonly onOpen: (conversationId: string, messageId: string) => void;
  readonly source: ChatSearchSource;
  readonly provider?: ChatSearchProvider;
  readonly labels?: ChatSearchLabels;
}) {
  const from = provider ?? internalProvider(source);
  const messages = useServerSearch<ChatSearchMessageRow>(
    query,
    async (q, before) => {
      const page = await from.messages(q, before);
      return { hits: page.rows, hasMore: page.hasMore, next: page.next };
    },
    kind === 'messages',
    labels.failed,
  );
  const files = useServerSearch<ChatSearchFileRow>(
    query,
    async (q) => {
      const page = await from.files(q);
      return { hits: page.rows, hasMore: page.hasMore, next: null };
    },
    kind === 'files',
    labels.failed,
  );
  const search = kind === 'messages' ? messages : files;
  const { result } = search;
  const label = kind === 'messages' ? labels.messages : labels.files;
  const count = result.state === 'done' ? `${result.hits.length}${result.hasMore ? '+' : ''}` : null;
  const shown = result.state === 'done' ? (preview ? result.hits.slice(0, PREVIEW_ROWS) : result.hits) : [];
  const senderOf = (row: { readonly senderId: string; readonly senderName?: string }) =>
    row.senderId && row.senderId.toLowerCase() === source.me.toLowerCase() ? labels.you : (row.senderName ?? source.nameOf(row.senderId));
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
      {result.state === 'loading' ? <p className={styles.muted}>{labels.loading}</p> : null}
      {result.state === 'error' ? (
        <p className={styles.muted} role="alert">
          {result.message}{' '}
          <button type="button" className={styles.link} onClick={search.retry}>
            {labels.retry}
          </button>
        </p>
      ) : null}
      {result.state === 'done' && result.hits.length === 0 ? <p className={styles.muted}>{kind === 'messages' ? labels.noMessages : labels.noFiles}</p> : null}
      <div role="list">
        {kind === 'messages'
          ? (shown as readonly ChatSearchMessageRow[]).map((row) => (
              <button key={row.key} type="button" role="listitem" className={styles.row} onClick={() => onOpen(row.conversationId, row.messageId)}>
                {row.avatar ?? (
                  <span className={styles.fileIcon} aria-hidden="true">
                    <MessageSquareText />
                  </span>
                )}
                <span className={styles.rowText}>
                  <span className={styles.rowTop}>
                    <span className={styles.rowTitle}>{row.title || labels.conversation}</span>
                    <span className={styles.rowTime}>{shortTime(row.createdAt)}</span>
                  </span>
                  <span className={styles.rowSub}>
                    {senderOf(row)}: {highlightMatch(row.body, query)}
                  </span>
                </span>
              </button>
            ))
          : (shown as readonly ChatSearchFileRow[]).map((row) => {
              const Icon = fileIcon(row.fileName);
              return (
                <button key={row.key} type="button" role="listitem" className={styles.row} onClick={() => onOpen(row.conversationId, row.messageId)}>
                  <span className={styles.fileIcon} aria-hidden="true">
                    <Icon />
                  </span>
                  <span className={styles.rowText}>
                    <span className={styles.rowTop}>
                      <span className={styles.rowTitle}>{highlightMatch(row.fileName, query, 60)}</span>
                    </span>
                    <span className={styles.rowSub}>
                      {formatBytes(row.sizeBytes)} · {senderOf(row)} · {row.title || labels.conversation} · {shortTime(row.createdAt)}
                    </span>
                  </span>
                </button>
              );
            })}
      </div>
      {preview && result.state === 'done' && (result.hits.length > PREVIEW_ROWS || result.hasMore) && onMore ? (
        <button type="button" className={styles.more} onClick={onMore}>
          {kind === 'messages' ? labels.seeAllMessages : labels.seeAllFiles}
        </button>
      ) : null}
      {!preview && result.state === 'done' && result.next ? (
        <button type="button" className={styles.more} disabled={search.busyMore} onClick={() => void search.more()}>
          {search.busyMore ? labels.loadingMore : labels.more}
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
