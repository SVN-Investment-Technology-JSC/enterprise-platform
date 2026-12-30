'use client';

import {
  AVATAR_MAX_SOURCE_BYTES,
  CHAT_COMPANY_GROUP_LABEL,
  CHAT_COMPANY_TITLE,
  CHAT_MAX_TITLE_LENGTH,
  CHAT_SHARED_PAGE_SIZE,
  isChatGroupAdmin,
  type ChatAttachmentView,
  type ChatConversationView,
  type ChatPerson,
  type ChatPinnedMessageView,
  type ChatSharedItem,
  type ChatSharedKind,
} from '@enterprise-platform/contracts-chat';
import { Popconfirm, toast } from '@enterprise-platform/shared-ui';
import { AlarmClock, BarChart3, Camera, ChevronDown, Copy, EyeOff, Film, ImageMinus, ImageUp, Link2, LoaderCircle, LogOut, NotebookPen, Pencil, PinOff, Trash2, Users, X } from 'lucide-react';
import { useContextMenuSection } from '@enterprise-platform/shared-ui/context-menu';
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import {
  attachmentUrl,
  ChatImageViewer,
  fileIcon,
  openFile,
  showOriginalMenuItem,
  showOriginalPreviewAction,
  useAttachmentUrl,
  useChatFilePreview,
  useInView,
  type SetGroupAvatar,
  type ShowOriginalMessage,
} from './attachments';
import { prepareAvatarImage } from './avatar-image';
import { chatApi } from './chat-api';
import { dateTimeLabel, formatBytes, isSafeLink, linkHost, type NameOf } from './chat-model';
import styles from './chat.module.scss';
import { LeaveSilentOption } from './leave-silent-option';
import { ConversationAvatar } from './conversation-avatar';
import { AliasDialog } from './alias-dialog';
import { DeleteConversationDialog } from './conversation-dialogs';
import type { ConversationPrefsChange } from './chat-context';
import { DirectAliasControls } from './direct-alias-controls';
import { NotesDialog, PollsDialog } from './group-board';
import { CreateGroupDialog } from './group-dialog';
import { GroupManageDialog } from './group-manage-dialog';
import { GroupMembersDialog } from './group-members-dialog';
import { inviteUrl, mayEditGroupInfo, mayPinInGroup } from './group-model';
import info from './group-info.module.scss';
import { InfoQuickActions } from './info-quick-actions';
import { useGroupBoard, useGroupInfo } from './use-group-info';
import { UserAvatar } from './user-avatar';

/** Số mục xem trước trong panel; "Xem tất cả" mở hộp thoại có phân trang. */
export const SHARED_PREVIEW_LIMIT: Readonly<Record<ChatSharedKind, number>> = { media: 6, file: 3, link: 3 };

const SECTION_TITLES: Readonly<Record<ChatSharedKind, string>> = { media: 'Ảnh/Video', file: 'File', link: 'Link' };
const EMPTY_TEXT: Readonly<Record<ChatSharedKind, string>> = {
  media: 'Chưa có ảnh hoặc video nào được chia sẻ.',
  file: 'Chưa có tệp nào được chia sẻ.',
  link: 'Chưa có liên kết nào được chia sẻ.',
};

type SectionKey = ChatSharedKind | 'members' | 'board' | 'pinned' | 'common' | 'security';
type SectionState = Readonly<Record<SectionKey, boolean>>;

const SECTIONS_STORAGE_KEY = 'ep-chat:info-sections';
const DEFAULT_SECTIONS: SectionState = { members: true, board: true, pinned: true, common: true, security: true, media: true, file: true, link: true };

function readSections(): SectionState {
  try {
    const raw = window.localStorage.getItem(SECTIONS_STORAGE_KEY);
    if (!raw) return DEFAULT_SECTIONS;
    const parsed = JSON.parse(raw) as Partial<Record<SectionKey, unknown>>;
    const pick = (key: SectionKey) => (typeof parsed[key] === 'boolean' ? (parsed[key] as boolean) : DEFAULT_SECTIONS[key]);
    return {
      members: pick('members'),
      board: pick('board'),
      pinned: pick('pinned'),
      common: pick('common'),
      security: pick('security'),
      media: pick('media'),
      file: pick('file'),
      link: pick('link'),
    };
  } catch {
    return DEFAULT_SECTIONS;
  }
}

function writeSections(state: SectionState): void {
  try {
    window.localStorage.setItem(SECTIONS_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Trình duyệt chặn lưu trữ (chế độ riêng tư...): chỉ không nhớ được, không ảnh hưởng gì khác.
  }
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

/* ------------------------------ Tải danh sách chia sẻ ------------------------------ */

interface SharedListState {
  readonly items: readonly ChatSharedItem[];
  readonly hasMore: boolean;
  readonly nextBefore: string | null;
  readonly loading: boolean;
  readonly loadingMore: boolean;
  readonly error: string | null;
}

const EMPTY_LIST: SharedListState = { items: [], hasMore: false, nextBefore: null, loading: true, loadingMore: false, error: null };

/** Mục chia sẻ của một loại: tải trang đầu khi `enabled` (và mỗi lần `version` đổi), "Tải thêm" theo `nextBefore`. */
function useSharedList(conversationId: string, kind: ChatSharedKind, limit: number, enabled: boolean, version: number) {
  const [state, setState] = useState<SharedListState>(EMPTY_LIST);
  const latest = useRef(state);
  latest.current = state;
  const sequence = useRef(0);

  const load = useCallback(async () => {
    const mine = ++sequence.current;
    setState((current) => ({ ...current, loading: true, error: null }));
    try {
      const page = await chatApi.shared(conversationId, kind, { limit });
      if (mine !== sequence.current) return;
      setState({
        items: Array.isArray(page?.items) ? page.items : [],
        hasMore: Boolean(page?.hasMore),
        nextBefore: page?.nextBefore ?? null,
        loading: false,
        loadingMore: false,
        error: null,
      });
    } catch (cause) {
      if (mine === sequence.current) setState((current) => ({ ...current, loading: false, error: errorText(cause, 'Không tải được danh sách.') }));
    }
  }, [conversationId, kind, limit]);

  useEffect(() => {
    if (enabled) void load();
  }, [enabled, load, version]);

  const loadMore = useCallback(async () => {
    const current = latest.current;
    if (!current.nextBefore || current.loadingMore || current.loading) return;
    const mine = sequence.current;
    setState((value) => ({ ...value, loadingMore: true, error: null }));
    try {
      const page = await chatApi.shared(conversationId, kind, { before: current.nextBefore, limit });
      if (mine !== sequence.current) return;
      setState((value) => {
        const known = new Set(value.items.map((item) => item.key));
        const incoming = (Array.isArray(page?.items) ? page.items : []).filter((item) => !known.has(item.key));
        return { ...value, items: [...value.items, ...incoming], hasMore: Boolean(page?.hasMore), nextBefore: page?.nextBefore ?? null, loadingMore: false };
      });
    } catch (cause) {
      if (mine === sequence.current) setState((value) => ({ ...value, loadingMore: false, error: errorText(cause, 'Không tải thêm được.') }));
    }
  }, [conversationId, kind, limit]);

  return { ...state, reload: load, loadMore };
}

/** Chỉ xin URL ảnh khi ô đã cuộn tới gần (trình duyệt không có IntersectionObserver thì xin luôn). */
/* ---------------------------------- Từng mục ---------------------------------- */

type OpenImage = (url: string, attachment: ChatAttachmentView, item: ChatSharedItem) => void;

/** Ảnh đang mở từ mục Ảnh/Video: có `item` để màn xem ảnh duyệt tiếp ảnh trước/sau của cuộc. */
interface OpenedImage {
  readonly url: string;
  readonly attachment: ChatAttachmentView;
  readonly item: ChatSharedItem;
}

function SharedImageViewer({
  conversationId,
  opened,
  nameOf,
  onClose,
  onSetGroupAvatar,
  onShowMessage,
}: {
  conversationId: string;
  opened: OpenedImage;
  nameOf?: NameOf;
  onClose: () => void;
  onSetGroupAvatar?: SetGroupAvatar;
  onShowMessage?: ShowOriginalMessage;
}) {
  const { item } = opened;
  return (
    <ChatImageViewer
      target={{
        conversationId,
        nameOf,
        seed: [{ key: item.key, attachment: opened.attachment, messageId: item.messageId, senderId: item.senderId, createdAt: item.createdAt }],
      }}
      url={opened.url}
      attachment={opened.attachment}
      onClose={onClose}
      onSetGroupAvatar={onSetGroupAvatar}
      {...(onShowMessage ? { onShowMessage } : {})}
    />
  );
}

/** Chuột phải trên một mục của Ảnh/Video, File, Link: "Xem tin nhắn gốc" (vắng khi nơi dùng không cho tới tin). */
type ItemMenu = ((event: ReactMouseEvent<Element>, item: ChatSharedItem) => void) | undefined;

function useItemMenu(onShowMessage?: ShowOriginalMessage): { readonly onItemMenu: ItemMenu; readonly element: ReactNode } {
  const menu = useContextMenuSection('Thao tác với mục đã chia sẻ');
  const open = menu.onContextMenu;
  const onItemMenu = useMemo<ItemMenu>(
    () =>
      onShowMessage
        ? (event, item) => open(event, () => ({ id: 'chat-shared-item', items: [showOriginalMenuItem(() => onShowMessage(item.messageId, item.attachment?.id))] }))
        : undefined,
    [onShowMessage, open],
  );
  return { onItemMenu, element: menu.element };
}

function MediaCell({ item, onOpenImage, onItemMenu }: { item: ChatSharedItem; onOpenImage: OpenImage; onItemMenu?: ItemMenu }) {
  const attachment = item.attachment;
  const [ref, inView] = useInView<HTMLButtonElement>();
  const url = useAttachmentUrl(attachment?.id ?? '', Boolean(attachment && inView && !item.isVideo));
  if (!attachment) return null;
  const open = () => {
    if (item.isVideo) {
      void openFile(attachment).catch(() => undefined);
      return;
    }
    if (url) onOpenImage(url, attachment, item);
    else void attachmentUrl(attachment.id).then((value) => onOpenImage(value, attachment, item)).catch(() => undefined);
  };
  return (
    <button
      ref={ref}
      type="button"
      className={styles.mediaCell}
      onClick={open}
      onContextMenu={onItemMenu ? (event) => onItemMenu(event, item) : undefined}
      aria-label={`${item.isVideo ? 'Xem video' : 'Xem ảnh'} ${attachment.fileName}`}
      title={`${attachment.fileName} · ${dateTimeLabel(item.createdAt)}`}
    >
      {item.isVideo ? (
        <span className={styles.mediaVideo} aria-hidden="true">
          <Film />
        </span>
      ) : url ? (
        <img src={url} alt="" loading="lazy" draggable={false} />
      ) : null}
    </button>
  );
}

function FileRow({ item, onOpen, onItemMenu }: { item: ChatSharedItem; onOpen: (attachment: ChatAttachmentView) => void; onItemMenu?: ItemMenu }) {
  const attachment = item.attachment;
  if (!attachment) return null;
  const Icon = fileIcon(attachment.contentType);
  return (
    <button
      type="button"
      className={styles.sharedRow}
      onClick={() => onOpen(attachment)}
      onContextMenu={onItemMenu ? (event) => onItemMenu(event, item) : undefined}
      title={attachment.fileName}
    >
      <span className={styles.sharedRowIcon} aria-hidden="true">
        <Icon />
      </span>
      <span className={styles.sharedRowText}>
        <span className={styles.sharedRowTitle}>{attachment.fileName}</span>
        <span className={styles.sharedRowMeta}>
          {formatBytes(attachment.sizeBytes)} · {dateTimeLabel(item.createdAt)}
        </span>
      </span>
    </button>
  );
}

function LinkRow({ item, onItemMenu }: { item: ChatSharedItem; onItemMenu?: ItemMenu }) {
  const url = item.url;
  if (!url) return null;
  const onContextMenu = onItemMenu ? (event: ReactMouseEvent<Element>) => onItemMenu(event, item) : undefined;
  const body = (
    <>
      <span className={styles.sharedRowIcon} aria-hidden="true">
        <Link2 />
      </span>
      <span className={styles.sharedRowText}>
        <span className={styles.sharedRowTitle}>{url}</span>
        <span className={styles.sharedRowMeta}>
          {linkHost(url)} · {dateTimeLabel(item.createdAt)}
        </span>
      </span>
    </>
  );
  // Liên kết không phải http/https (dữ liệu bẩn) thì chỉ hiện chữ, không cho bấm.
  if (!isSafeLink(url)) return <div className={styles.sharedRow} onContextMenu={onContextMenu}>{body}</div>;
  return (
    <a className={styles.sharedRow} href={url} target="_blank" rel="noopener noreferrer" title={url} onContextMenu={onContextMenu}>
      {body}
    </a>
  );
}

function SharedItems({
  kind,
  items,
  onOpenImage,
  wide,
  onShowMessage,
}: {
  kind: ChatSharedKind;
  items: readonly ChatSharedItem[];
  onOpenImage: OpenImage;
  wide?: boolean;
  onShowMessage?: ShowOriginalMessage;
}) {
  const { onItemMenu, element } = useItemMenu(onShowMessage);
  if (kind === 'media') {
    return (
      <div className={wide ? `${styles.mediaGrid} ${styles.mediaGridWide}` : styles.mediaGrid}>
        {items.map((item) => (
          <MediaCell key={item.key} item={item} onOpenImage={onOpenImage} onItemMenu={onItemMenu} />
        ))}
        {element}
      </div>
    );
  }
  return <SharedList kind={kind} items={items} onShowMessage={onShowMessage} onItemMenu={onItemMenu} menu={element} />;
}

function SharedList({
  kind,
  items,
  onShowMessage,
  onItemMenu,
  menu,
}: {
  kind: ChatSharedKind;
  items: readonly ChatSharedItem[];
  onShowMessage?: ShowOriginalMessage;
  onItemMenu?: ItemMenu;
  menu?: ReactNode;
}) {
  const actions = useMemo(() => (onShowMessage ? [showOriginalPreviewAction(onShowMessage)] : undefined), [onShowMessage]);
  const { preview, open } = useChatFilePreview(actions);
  const files = items.flatMap((item) => (item.attachment ? [item.attachment] : []));
  const messageOf = (attachmentId: string) => items.find((item) => item.attachment?.id === attachmentId)?.messageId;
  return (
    <div className={styles.sharedList}>
      {items.map((item) =>
        kind === 'file' ? (
          <FileRow key={item.key} item={item} onOpen={(attachment) => open(attachment, files, messageOf)} onItemMenu={onItemMenu} />
        ) : (
          <LinkRow key={item.key} item={item} onItemMenu={onItemMenu} />
        ),
      )}
      {preview}
      {menu}
    </div>
  );
}

/* ---------------------------------- Mục thu gọn ---------------------------------- */

function Section({
  id,
  title,
  open,
  onToggle,
  action,
  children,
}: {
  id: string;
  title: string;
  open: boolean;
  onToggle: () => void;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className={styles.infoSection} aria-labelledby={`${id}-title`}>
      <div className={styles.infoSectionHead}>
        <button
          type="button"
          id={`${id}-title`}
          className={styles.infoSectionToggle}
          aria-expanded={open}
          aria-controls={`${id}-body`}
          onClick={onToggle}
        >
          {title}
          <ChevronDown aria-hidden="true" className={open ? styles.chevronOpen : styles.chevron} />
        </button>
      </div>
      {open ? (
        <div id={`${id}-body`} className={styles.infoSectionBody}>
          {children}
          {action}
        </div>
      ) : null}
    </section>
  );
}

function SharedSection({
  conversationId,
  kind,
  open,
  version,
  onToggle,
  onViewAll,
  onOpenImage,
  onShowMessage,
}: {
  conversationId: string;
  kind: ChatSharedKind;
  open: boolean;
  version: number;
  onToggle: () => void;
  onViewAll: () => void;
  onOpenImage: OpenImage;
  onShowMessage?: ShowOriginalMessage;
}) {
  const list = useSharedList(conversationId, kind, SHARED_PREVIEW_LIMIT[kind], open, version);
  const items = list.items.slice(0, SHARED_PREVIEW_LIMIT[kind]);
  return (
    <Section
      id={`chat-info-${kind}`}
      title={SECTION_TITLES[kind]}
      open={open}
      onToggle={onToggle}
      action={
        items.length > 0 ? (
          <button type="button" className={styles.infoViewAll} onClick={onViewAll}>
            Xem tất cả
          </button>
        ) : null
      }
    >
      {list.error && items.length === 0 ? (
        <p className={styles.infoNotice} role="alert">
          {list.error}{' '}
          <button type="button" className={styles.linkButton} onClick={() => void list.reload()}>
            Thử lại
          </button>
        </p>
      ) : list.loading && items.length === 0 ? (
        <p className={styles.infoNotice}>Đang tải…</p>
      ) : items.length === 0 ? (
        <p className={styles.infoNotice}>{EMPTY_TEXT[kind]}</p>
      ) : (
        <SharedItems kind={kind} items={items} onOpenImage={onOpenImage} onShowMessage={onShowMessage} />
      )}
    </Section>
  );
}

/* ------------------------------ Hộp thoại "Xem tất cả" ------------------------------ */

const KINDS: readonly ChatSharedKind[] = ['media', 'file', 'link'];

function LibraryTab({
  conversationId,
  kind,
  onOpenImage,
  onShowMessage,
}: {
  conversationId: string;
  kind: ChatSharedKind;
  onOpenImage: OpenImage;
  onShowMessage?: ShowOriginalMessage;
}) {
  const list = useSharedList(conversationId, kind, CHAT_SHARED_PAGE_SIZE, true, 0);
  return (
    <div className={styles.libraryBody} role="tabpanel" id={`chat-library-${kind}`} aria-labelledby={`chat-library-tab-${kind}`}>
      {list.loading && list.items.length === 0 ? <p className={styles.infoNotice}>Đang tải…</p> : null}
      {!list.loading && !list.error && list.items.length === 0 ? <p className={styles.infoNotice}>{EMPTY_TEXT[kind]}</p> : null}
      {list.items.length > 0 ? <SharedItems kind={kind} items={list.items} onOpenImage={onOpenImage} onShowMessage={onShowMessage} wide /> : null}
      {list.error ? (
        <p className={styles.infoNotice} role="alert">
          {list.error}{' '}
          <button type="button" className={styles.linkButton} onClick={() => void (list.items.length > 0 ? list.loadMore() : list.reload())}>
            Thử lại
          </button>
        </p>
      ) : null}
      {list.hasMore && list.nextBefore && !list.error ? (
        <div className={styles.libraryMore}>
          <button type="button" className={styles.ghost} disabled={list.loadingMore} onClick={() => void list.loadMore()}>
            {list.loadingMore ? 'Đang tải…' : 'Tải thêm'}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function SharedLibraryDialog({
  conversationId,
  initialKind,
  onClose,
  onSetGroupAvatar,
  nameOf,
  onShowMessage,
}: {
  conversationId: string;
  initialKind: ChatSharedKind;
  onClose: () => void;
  onSetGroupAvatar?: SetGroupAvatar;
  nameOf?: NameOf;
  /** "Xem tin nhắn gốc": đóng Kho lưu trữ rồi tới tin. */
  onShowMessage?: ShowOriginalMessage;
}) {
  const [kind, setKind] = useState(initialKind);
  const showAndClose = useMemo<ShowOriginalMessage | undefined>(
    () =>
      onShowMessage
        ? (messageId, attachmentId) => {
            onClose();
            onShowMessage(messageId, attachmentId);
          }
        : undefined,
    [onClose, onShowMessage],
  );
  const [preview, setPreview] = useState<OpenedImage | null>(null);
  const previewOpen = preview !== null;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Đang xem ảnh lớn thì Esc chỉ đóng ảnh (hộp xem ảnh tự xử lý).
      if (event.key !== 'Escape' || previewOpen) return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose, previewOpen]);
  return (
    <div className={styles.overlay} onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className={`${styles.dialog} ${styles.libraryDialog}`} role="dialog" aria-modal="true" aria-labelledby="chat-library-title">
        <div className={styles.dialogHead}>
          <div className={styles.dialogHeadInfo}>
            <h3 id="chat-library-title">Kho lưu trữ</h3>
            <p>Ảnh, video, tệp và liên kết đã chia sẻ trong cuộc trò chuyện</p>
          </div>
          <button type="button" className={styles.iconButton} aria-label="Đóng" onClick={onClose}>
            <X aria-hidden="true" />
          </button>
        </div>
        <div className={styles.libraryTabs} role="tablist" aria-label="Loại nội dung">
          {KINDS.map((value) => (
            <button
              key={value}
              type="button"
              role="tab"
              id={`chat-library-tab-${value}`}
              aria-selected={kind === value}
              aria-controls={`chat-library-${value}`}
              className={kind === value ? `${styles.libraryTab} ${styles.libraryTabActive}` : styles.libraryTab}
              onClick={() => setKind(value)}
            >
              {SECTION_TITLES[value]}
            </button>
          ))}
        </div>
        <LibraryTab key={kind} conversationId={conversationId} kind={kind} onOpenImage={(url, attachment, item) => setPreview({ url, attachment, item })} onShowMessage={showAndClose} />
      </div>
      {preview ? (
        <SharedImageViewer
          conversationId={conversationId}
          opened={preview}
          nameOf={nameOf}
          onClose={() => setPreview(null)}
          onSetGroupAvatar={onSetGroupAvatar}
          {...(showAndClose ? { onShowMessage: showAndClose } : {})}
        />
      ) : null}
    </div>
  );
}

/* ------------------------------ Đổi ảnh nhóm từ máy ------------------------------ */

/** Ảnh chọn từ máy để làm ảnh nhóm. */
export const GROUP_AVATAR_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif';
const GROUP_AVATAR_TYPES = GROUP_AVATAR_ACCEPT.split(',');

/** Lỗi của ảnh chọn làm ảnh nhóm; null khi dùng được. */
export function groupAvatarProblem(file: Pick<File, 'type' | 'size'>): string | null {
  if (!GROUP_AVATAR_TYPES.includes(file.type.toLowerCase())) return 'Chỉ nhận ảnh PNG, JPG, WebP hoặc GIF.';
  if (file.size === 0) return 'Ảnh rỗng, hãy chọn ảnh khác.';
  if (file.size > AVATAR_MAX_SOURCE_BYTES) return `Ảnh tối đa ${Math.round(AVATAR_MAX_SOURCE_BYTES / 1024 / 1024)} MB.`;
  return null;
}

/**
 * Ảnh gửi lên: PNG/JPG/WebP được cắt vuông ở giữa và thu nhỏ ngay trên trình duyệt (cùng bộ xử lý ảnh đại diện ở
 * "Tài khoản của tôi"); GIF giữ nguyên để không mất ảnh động.
 */
async function groupAvatarFile(file: File): Promise<File> {
  if (file.type.toLowerCase() === 'image/gif') return file;
  const blob = await prepareAvatarImage(file);
  const extension = blob.type === 'image/webp' ? 'webp' : blob.type === 'image/png' ? 'png' : 'jpg';
  return new File([blob], `anh-nhom.${extension}`, { type: blob.type });
}

function GroupAvatarDialog({
  conversationId,
  file,
  onClose,
  onSaved,
}: {
  conversationId: string;
  file: File;
  onClose: () => void;
  onSaved: (conversation: ChatConversationView) => void;
}) {
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof URL.createObjectURL !== 'function') return;
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      if (!busy) onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [busy, onClose]);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const upload = await groupAvatarFile(file);
      const attachment = await chatApi.upload(conversationId, upload);
      onSaved(await chatApi.setGroupAvatar(conversationId, attachment.id));
      toast.success('Đã đổi ảnh nhóm.');
    } catch (cause) {
      const message = errorText(cause, 'Không đổi được ảnh nhóm.');
      setError(message);
      toast.error(message);
      setBusy(false);
    }
  };

  return (
    <div className={styles.overlay} onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}>
      <div className={`${styles.dialog} ${styles.avatarDialog}`} role="dialog" aria-modal="true" aria-labelledby="chat-group-avatar-title">
        <div className={styles.dialogHead}>
          <div className={styles.dialogHeadInfo}>
            <h3 id="chat-group-avatar-title">Đổi ảnh nhóm</h3>
            <p>Ảnh được cắt vuông ở giữa và hiện dạng tròn.</p>
          </div>
          <button type="button" className={styles.iconButton} aria-label="Đóng" disabled={busy} onClick={onClose}>
            <X aria-hidden="true" />
          </button>
        </div>
        <div className={`${styles.dialogBody} ${styles.avatarDialogBody}`}>
          <span className={styles.avatarPreview}>{preview ? <img src={preview} alt="Xem trước ảnh nhóm" /> : null}</span>
          <span className={styles.avatarFileName} title={file.name}>
            {file.name} · {formatBytes(file.size)}
          </span>
          {error ? (
            <p className={styles.formError} role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <div className={styles.dialogFoot}>
          <button type="button" className={styles.ghost} disabled={busy} onClick={onClose}>
            Huỷ
          </button>
          <button type="button" className={styles.primary} disabled={busy} onClick={() => void save()}>
            {busy ? (
              <>
                <LoaderCircle aria-hidden="true" className={styles.spin} /> Đang tải lên…
              </>
            ) : (
              'Lưu'
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------ Panel ------------------------------------ */

export interface ConversationInfoPanelProps {
  readonly conversation: ChatConversationView;
  readonly title: string;
  readonly nameOf: NameOf;
  /** Mã người dùng của mình (cho bộ chọn thành viên và quyền tạo bình chọn). */
  readonly me?: string;
  readonly people?: readonly ChatPerson[];
  /** Tăng mỗi khi có tin mới/sửa/thu hồi: panel tải lại các mục đang mở. */
  readonly version: number;
  readonly onClose: () => void;
  readonly onChanged: (conversation: ChatConversationView) => void;
  /** Đã xoá lịch sử phía mình: cuộc đang mở xoá dải tin. */
  readonly onCleared: () => void;
  readonly onLeft: () => void;
  /** Chỉ có ở nhóm. */
  readonly onSetGroupAvatar?: SetGroupAvatar;
  /** Có thì hiện dòng "Danh sách nhắc hẹn" mở danh sách nhắc hẹn của hội thoại. */
  readonly onOpenReminders?: () => void;
  /** Ghim cuộc, tắt thông báo (có hạn), ẩn trò chuyện: do khung chat áp (cập nhật ngay, lỗi thì báo). */
  readonly onPrefs?: (patch: ConversationPrefsChange) => void;
  /** Nút "Tìm tin nhắn": mở ô tìm của hội thoại. */
  readonly onSearch?: () => void;
  /** Mở chat 1-1 với một người (menu thành viên). */
  readonly onOpenDirect?: (userId: string) => void;
  /** Mở một cuộc khác (nhóm chung, nhóm vừa tạo). */
  readonly onOpenConversation?: (conversation: ChatConversationView) => void;
  /** Tin đang ghim (mới ghim trước) và các thao tác trên chúng. */
  readonly pins?: readonly ChatPinnedMessageView[];
  /** Tới một tin trong khung (tin ghim, "Xem tin nhắn gốc" của ảnh/tệp/link đã chia sẻ: kèm `attachmentId` để nháy đúng ảnh). */
  readonly onJumpToMessage?: (messageId: string, attachmentId?: string) => void;
  readonly onUnpin?: (messageId: string) => void;
  /** Ghi chú và bình chọn của nhóm (do khung chat giữ để hiện thanh ở đầu hội thoại). */
  readonly board?: ReturnType<typeof useGroupBoard>;
  /** Chat 1-1: các nhóm mình và người kia cùng ở. */
  readonly commonGroups?: readonly ChatConversationView[];
}

/**
 * Panel "Thông tin hội thoại" bên phải khung tin (màn hẹp thì phủ lên như ngăn kéo), theo bố cục của Zalo: ảnh và tên, hàng nút nhanh
 * (tắt thông báo, ghim, thêm thành viên / tạo nhóm, quản lý nhóm, tìm tin), Thành viên nhóm, Bảng tin nhóm (nhắc hẹn, ghi chú, bình chọn),
 * Tin nhắn đã ghim, Ảnh/Video, File, Link, Thiết lập bảo mật (ẩn trò chuyện), rồi xoá lịch sử, rời nhóm, giải tán nhóm.
 */
export function ConversationInfoPanel({
  conversation,
  title,
  nameOf,
  me = '',
  people = [],
  version,
  onClose,
  onChanged,
  onCleared,
  onLeft,
  onSetGroupAvatar,
  onOpenReminders,
  onPrefs,
  onSearch,
  onOpenDirect,
  onOpenConversation,
  pins = [],
  onJumpToMessage,
  onUnpin,
  board,
  commonGroups = [],
}: ConversationInfoPanelProps) {
  const [sections, setSections] = useState<SectionState>(readSections);
  const [library, setLibrary] = useState<ChatSharedKind | null>(null);
  const [preview, setPreview] = useState<OpenedImage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [renamingCompany, setRenamingCompany] = useState(false);
  const [renamingGroup, setRenamingGroup] = useState(false);
  const [leaveSilently, setLeaveSilently] = useState(false);
  const [dialog, setDialog] = useState<'members' | 'add' | 'manage' | 'notes' | 'polls' | 'new-group' | 'dissolve' | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  // Gộp các lần tăng liền nhau (nhiều tín hiệu cùng lúc) thành một lần tải lại.
  const [settledVersion, setSettledVersion] = useState(version);
  useEffect(() => {
    const timer = setTimeout(() => setSettledVersion(version), 300);
    return () => clearTimeout(timer);
  }, [version]);

  const id = conversation.id;
  const isGroup = conversation.kind === 'group';
  const isDirect = conversation.kind === 'direct';
  const isMember = conversation.myRole !== null;
  // Nhóm: đổi ảnh/tên theo thiết lập nhóm (trưởng/phó nhóm luôn được). Cuộc chung toàn công ty: chỉ người có quyền quản lý (máy chủ báo `canManage`).
  const isCompany = conversation.kind === 'company';
  const admin = isGroup && isChatGroupAdmin(conversation.myRole);
  const canEditIdentity = (isGroup && mayEditGroupInfo(conversation)) || (isCompany && conversation.canManage === true);
  const customCompanyTitle = isCompany && conversation.title && conversation.title !== CHAT_COMPANY_TITLE ? conversation.title : '';
  const { info: groupInfo, setInfo: setGroupInfo } = useGroupInfo(id, isGroup, version);
  const canPinBoard = mayPinInGroup(conversation);
  const inviteToken = groupInfo?.inviteToken ?? null;
  const pendingRequests = groupInfo?.joinRequests.length ?? 0;
  const closeDialog = () => setDialog(null);
  const closeLibrary = useCallback(() => setLibrary(null), []);

  const toggle = (key: SectionKey) =>
    setSections((current) => {
      const next = { ...current, [key]: !current[key] };
      writeSections(next);
      return next;
    });

  const run = async (work: () => Promise<void>, fallback: string) => {
    setError(null);
    try {
      await work();
    } catch (cause) {
      setError(errorText(cause, fallback));
    }
  };

  const hideConversation = () => onPrefs?.({ hidden: true });

  const copyInvite = async () => {
    if (!inviteToken) return;
    try {
      await navigator.clipboard.writeText(inviteUrl(inviteToken));
      toast.success('Đã sao chép link tham gia nhóm.');
    } catch {
      toast.error('Không sao chép được link.');
    }
  };

  const clearHistory = () =>
    run(async () => {
      await chatApi.clearHistory(id);
      onCleared();
    }, 'Không xoá được lịch sử trò chuyện.');

  const removeAvatar = () =>
    run(async () => onChanged(await chatApi.removeGroupAvatar(id)), isCompany ? 'Không gỡ được ảnh đại diện.' : 'Không gỡ được ảnh nhóm.');

  const leave = () =>
    run(async () => {
      await chatApi.leave(id, { silent: leaveSilently });
      onLeft();
    }, 'Không rời nhóm được.');

  const pickAvatar = () => fileInput.current?.click();

  const onAvatarPicked = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Xoá giá trị để chọn lại đúng tệp đó vẫn kích hoạt sự kiện.
    event.target.value = '';
    if (!file) return;
    const problem = groupAvatarProblem(file);
    if (problem) {
      setError(problem);
      toast.error(problem);
      return;
    }
    setError(null);
    setAvatarFile(file);
  };

  const subtitle =
    conversation.kind === 'direct'
      ? 'Trò chuyện 1-1'
      : conversation.companyWide
        ? `${CHAT_COMPANY_GROUP_LABEL} · ${conversation.memberCount} thành viên`
        : `${conversation.memberCount} thành viên`;
  const groupAvatarAction = canEditIdentity ? onSetGroupAvatar : undefined;
  const openImage: OpenImage = (url, attachment, item) => setPreview({ url, attachment, item });
  const noteCount = board?.notes.length ?? 0;
  const openPolls = board?.polls.filter((poll) => !poll.closed).length ?? 0;
  const peer = isDirect && conversation.peerUserId ? people.find((person) => person.id.toLowerCase() === conversation.peerUserId?.toLowerCase()) : undefined;

  return (
    <>
      <aside className={styles.infoPanel} aria-label="Thông tin hội thoại">
        <div className={styles.infoHeader}>
          <strong>Thông tin hội thoại</strong>
          <button type="button" className={styles.iconButton} aria-label="Đóng thông tin hội thoại" title="Đóng" onClick={onClose}>
            <X aria-hidden="true" />
          </button>
        </div>
        <div className={styles.infoScroll}>
          <div className={styles.infoHero}>
            {canEditIdentity ? (
              <>
                <button
                  type="button"
                  className={styles.infoAvatarButton}
                  aria-label={isCompany ? 'Đổi ảnh đại diện' : 'Đổi ảnh nhóm'}
                  title={isCompany ? 'Đổi ảnh đại diện' : 'Đổi ảnh nhóm'}
                  disabled={avatarFile !== null}
                  onClick={pickAvatar}
                >
                  <ConversationAvatar conversation={conversation} size={64} />
                  <span className={styles.infoAvatarBadge} aria-hidden="true">
                    <Camera />
                  </span>
                </button>
                <input
                  ref={fileInput}
                  type="file"
                  accept={GROUP_AVATAR_ACCEPT}
                  hidden
                  aria-label="Chọn ảnh nhóm từ máy"
                  data-testid="group-avatar-input"
                  onChange={onAvatarPicked}
                />
              </>
            ) : (
              <ConversationAvatar conversation={conversation} size={64} />
            )}
            <strong className={styles.infoTitle}>{conversation.kind === 'company' ? (conversation.title ?? CHAT_COMPANY_TITLE) : title}</strong>
            <span className={styles.infoSubtitle}>{subtitle}</span>
            {conversation.kind === 'direct' && conversation.peerUserId ? (
              <DirectAliasControls peerUserId={conversation.peerUserId} realName={nameOf(conversation.peerUserId)} />
            ) : null}
            {canEditIdentity ? (
              <div className={styles.infoHeroActions}>
                <button type="button" className={styles.infoChip} onClick={isCompany ? () => setRenamingCompany(true) : () => setRenamingGroup(true)}>
                  <Pencil aria-hidden="true" /> Đổi tên
                </button>
                <button type="button" className={styles.infoChip} disabled={avatarFile !== null} onClick={pickAvatar}>
                  <ImageUp aria-hidden="true" /> Đổi ảnh
                </button>
                {conversation.avatarVersion !== null && conversation.avatarVersion !== undefined ? (
                  <Popconfirm
                    title={isCompany ? 'Gỡ ảnh đại diện?' : 'Gỡ ảnh nhóm?'}
                    description={isCompany ? 'Cuộc trò chuyện chung sẽ quay về biểu tượng toà nhà mặc định.' : 'Nhóm sẽ quay về biểu tượng mặc định.'}
                    okText="Gỡ ảnh"
                    okType="danger"
                    placement="bottom"
                    onConfirm={removeAvatar}
                  >
                    <button type="button" className={styles.infoChip}>
                      <ImageMinus aria-hidden="true" /> {isCompany ? 'Gỡ ảnh đại diện' : 'Gỡ ảnh nhóm'}
                    </button>
                  </Popconfirm>
                ) : null}
              </div>
            ) : null}
            {onPrefs ? (
              <InfoQuickActions
                conversation={conversation}
                canAddMembers={isGroup && isMember}
                canManage={admin}
                onPrefs={onPrefs}
                onSearch={() => onSearch?.()}
                onAddMembers={() => setDialog('add')}
                onCreateGroup={() => setDialog('new-group')}
                onManage={() => setDialog('manage')}
              />
            ) : null}
          </div>

          {error ? (
            <p className={styles.formError} role="alert">
              {error}
            </p>
          ) : null}

          {isGroup ? (
            <Section id="chat-info-members" title="Thành viên nhóm" open={sections.members} onToggle={() => toggle('members')}>
              <button type="button" className={styles.sharedRow} onClick={() => setDialog('members')}>
                <span className={styles.sharedRowIcon} aria-hidden="true">
                  <Users />
                </span>
                <span className={styles.sharedRowText}>
                  <span className={styles.sharedRowTitle}>{conversation.memberCount} thành viên</span>
                </span>
                {pendingRequests > 0 && admin ? <span className={info.rowDot} title="Yêu cầu chờ duyệt">{pendingRequests}</span> : null}
                <span className={styles.memberStack} aria-hidden="true">
                  {conversation.memberIds.slice(0, 4).map((userId) => (
                    <UserAvatar key={userId} userId={userId} size={22} title={nameOf(userId)} />
                  ))}
                </span>
              </button>
            </Section>
          ) : null}

          {isGroup && board ? (
            <Section id="chat-info-board" title="Bảng tin nhóm" open={sections.board} onToggle={() => toggle('board')}>
              {onOpenReminders ? <BoardRow icon={<AlarmClock />} title="Danh sách nhắc hẹn" onClick={onOpenReminders} /> : null}
              <BoardRow icon={<NotebookPen />} title="Ghi chú" count={noteCount} onClick={() => setDialog('notes')} />
              <BoardRow icon={<BarChart3 />} title="Bình chọn" count={openPolls} onClick={() => setDialog('polls')} />
            </Section>
          ) : onOpenReminders ? (
            <div className={info.looseRow}>
              <BoardRow icon={<AlarmClock />} title="Danh sách nhắc hẹn" onClick={onOpenReminders} />
            </div>
          ) : null}

          {pins.length > 0 ? (
            <Section id="chat-info-pinned" title={`Tin nhắn đã ghim (${pins.length})`} open={sections.pinned} onToggle={() => toggle('pinned')}>
              <div className={styles.sharedList}>
                {pins.map((pin) => (
                  <div key={pin.message.id} className={styles.sharedRow}>
                    <button type="button" className={info.pinJump} onClick={() => onJumpToMessage?.(pin.message.id)} title="Xem tin nhắn">
                      <span className={styles.sharedRowTitle}>{nameOf(pin.message.senderId)}</span>
                      <span className={styles.sharedRowMeta}>{pin.message.body.replace(/\s+/g, ' ').trim() || 'Tệp đính kèm'}</span>
                    </button>
                    {onUnpin && (conversation.kind !== 'group' || canPinBoard) ? (
                      <button type="button" className={styles.iconButton} aria-label="Bỏ ghim" title="Bỏ ghim" onClick={() => onUnpin(pin.message.id)}>
                        <PinOff aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
            </Section>
          ) : null}

          {isDirect && commonGroups.length > 0 ? (
            <Section id="chat-info-common" title={`Nhóm chung (${commonGroups.length})`} open={sections.common} onToggle={() => toggle('common')}>
              <div className={styles.sharedList}>
                {commonGroups.map((group) => (
                  <button key={group.id} type="button" className={styles.sharedRow} onClick={() => onOpenConversation?.(group)}>
                    <ConversationAvatar conversation={group} size={32} />
                    <span className={styles.sharedRowText}>
                      <span className={styles.sharedRowTitle}>{group.title ?? 'Nhóm'}</span>
                      <span className={styles.sharedRowMeta}>{group.memberCount} thành viên</span>
                    </span>
                  </button>
                ))}
              </div>
            </Section>
          ) : null}

          <SharedSection
            conversationId={id}
            kind="media"
            open={sections.media}
            version={settledVersion}
            onToggle={() => toggle('media')}
            onViewAll={() => setLibrary('media')}
            onOpenImage={openImage}
            onShowMessage={onJumpToMessage}
          />
          <SharedSection
            conversationId={id}
            kind="file"
            open={sections.file}
            version={settledVersion}
            onToggle={() => toggle('file')}
            onViewAll={() => setLibrary('file')}
            onOpenImage={openImage}
            onShowMessage={onJumpToMessage}
          />
          <SharedSection
            conversationId={id}
            kind="link"
            open={sections.link}
            version={settledVersion}
            onToggle={() => toggle('link')}
            onViewAll={() => setLibrary('link')}
            onOpenImage={openImage}
            onShowMessage={onJumpToMessage}
          />

          {onPrefs || (isGroup && inviteToken) ? (
            <Section id="chat-info-security" title="Thiết lập bảo mật" open={sections.security} onToggle={() => toggle('security')}>
              {isGroup && inviteToken ? (
                <div className={info.linkRow}>
                  <code title={inviteUrl(inviteToken)}>{inviteUrl(inviteToken)}</code>
                  <button type="button" className={styles.iconButton} aria-label="Sao chép link tham gia nhóm" title="Sao chép link tham gia nhóm" onClick={() => void copyInvite()}>
                    <Copy aria-hidden="true" />
                  </button>
                </div>
              ) : null}
              {onPrefs ? <BoardRow icon={<EyeOff />} title="Ẩn trò chuyện" onClick={hideConversation} /> : null}
            </Section>
          ) : null}

          <div className={styles.infoDangerZone}>
            <Popconfirm
              title="Xoá lịch sử trò chuyện?"
              description="Chỉ xoá ở phía bạn: toàn bộ tin nhắn cũ sẽ biến mất khỏi máy của bạn, người khác trong cuộc trò chuyện vẫn thấy đầy đủ. Không thể khôi phục."
              okText="Xoá lịch sử"
              okType="danger"
              placement="top"
              onConfirm={clearHistory}
            >
              <button type="button" className={styles.infoDangerButton}>
                <Trash2 aria-hidden="true" /> Xoá lịch sử trò chuyện
              </button>
            </Popconfirm>
            {isGroup && isMember ? (
              <Popconfirm
                title="Rời nhóm?"
                description={
                  conversation.myRole === 'owner'
                    ? 'Bạn là trưởng nhóm: quyền trưởng nhóm sẽ chuyển cho phó nhóm (hoặc người vào nhóm sớm nhất). Người trong nhóm có thể thêm bạn lại.'
                    : 'Bạn sẽ không còn nhận tin của nhóm này. Người trong nhóm có thể thêm bạn lại.'
                }
                extra={<LeaveSilentOption checked={leaveSilently} onChange={setLeaveSilently} />}
                okText="Rời nhóm"
                okType="danger"
                placement="top"
                onConfirm={leave}
              >
                <button type="button" className={styles.infoDangerButton}>
                  <LogOut aria-hidden="true" /> Rời nhóm
                </button>
              </Popconfirm>
            ) : null}
            {/* Nhóm chung công ty không giải tán được (máy chủ cũng chặn). */}
            {isGroup && conversation.myRole === 'owner' && !conversation.companyWide ? (
              <button type="button" className={styles.infoDangerButton} onClick={() => setDialog('dissolve')}>
                <Trash2 aria-hidden="true" /> Giải tán nhóm
              </button>
            ) : null}
          </div>
        </div>
      </aside>
      {renamingCompany ? (
        <AliasDialog
          realName={CHAT_COMPANY_TITLE}
          initial={customCompanyTitle}
          title="Đổi tên cuộc trò chuyện chung"
          description="Mọi người trong công ty đều thấy tên mới. Để trống để quay về tên mặc định."
          fieldLabel="Tên hiển thị"
          clearLabel="Dùng tên mặc định"
          showRealName={false}
          maxLength={CHAT_MAX_TITLE_LENGTH}
          onSave={async (name) => onChanged(await chatApi.update(id, { title: name?.trim() ?? '' }))}
          onClose={() => setRenamingCompany(false)}
        />
      ) : null}
      {renamingGroup ? (
        <AliasDialog
          realName={conversation.title ?? ''}
          initial={conversation.title ?? ''}
          title="Đổi tên nhóm"
          description="Mọi thành viên đều thấy tên mới."
          fieldLabel="Tên nhóm"
          clearLabel={null}
          showRealName={false}
          maxLength={CHAT_MAX_TITLE_LENGTH}
          onSave={async (name) => {
            if (!name?.trim()) throw new Error('Nhập tên nhóm.');
            onChanged(await chatApi.update(id, { title: name.trim() }));
          }}
          onClose={() => setRenamingGroup(false)}
        />
      ) : null}
      {avatarFile ? (
        <GroupAvatarDialog
          conversationId={id}
          file={avatarFile}
          onClose={() => setAvatarFile(null)}
          onSaved={(next) => {
            setAvatarFile(null);
            onChanged(next);
          }}
        />
      ) : null}
      {library ? (
        <SharedLibraryDialog
          conversationId={id}
          initialKind={library}
          onClose={closeLibrary}
          onSetGroupAvatar={groupAvatarAction}
          nameOf={nameOf}
          {...(onJumpToMessage ? { onShowMessage: onJumpToMessage } : {})}
        />
      ) : null}
      {preview ? (
        <SharedImageViewer
          conversationId={id}
          opened={preview}
          nameOf={nameOf}
          onClose={() => setPreview(null)}
          onSetGroupAvatar={groupAvatarAction}
          {...(onJumpToMessage ? { onShowMessage: onJumpToMessage } : {})}
        />
      ) : null}
      {dialog === 'members' || dialog === 'add' ? (
        <GroupMembersDialog
          conversation={conversation}
          groupInfo={groupInfo}
          nameOf={nameOf}
          people={people}
          me={me}
          startAdding={dialog === 'add'}
          onClose={closeDialog}
          onConversation={onChanged}
          onGroupInfo={setGroupInfo}
          onOpenDirect={(userId) => {
            closeDialog();
            onOpenDirect?.(userId);
          }}
        />
      ) : null}
      {dialog === 'manage' ? (
        <GroupManageDialog
          conversation={conversation}
          groupInfo={groupInfo}
          nameOf={nameOf}
          me={me}
          onGroupInfo={setGroupInfo}
          onConversation={onChanged}
          onDissolved={() => {
            closeDialog();
            onLeft();
          }}
          onClose={closeDialog}
        />
      ) : null}
      {dialog === 'notes' && board ? (
        <NotesDialog
          conversationId={id}
          notes={board.notes}
          canWrite={canPinBoard}
          isAdmin={admin}
          me={me}
          nameOf={nameOf}
          onChange={board.setNotes}
          onClose={closeDialog}
        />
      ) : null}
      {dialog === 'polls' && board ? (
        <PollsDialog
          conversationId={id}
          polls={board.polls}
          canCreate={canPinBoard}
          isAdmin={admin}
          me={me}
          nameOf={nameOf}
          onChange={board.setPolls}
          onClose={closeDialog}
        />
      ) : null}
      {dialog === 'new-group' ? (
        <CreateGroupDialog
          floating
          me={me}
          people={people}
          initialMembers={peer ? [peer] : []}
          onClose={closeDialog}
          onCreated={(created) => {
            closeDialog();
            onOpenConversation?.(created);
          }}
        />
      ) : null}
      {dialog === 'dissolve' ? (
        <DeleteConversationDialog
          title="Giải tán nhóm?"
          name={conversation.title ?? 'Nhóm'}
          description="Mọi thành viên sẽ rời nhóm và không mở lại được. Hành động này không hoàn tác được."
          confirmLabel="Giải tán nhóm"
          busyLabel="Đang giải tán…"
          errorFallback="Không giải tán được nhóm."
          onConfirm={async () => {
            await chatApi.dissolveGroup(id);
            onLeft();
          }}
          onClose={closeDialog}
        />
      ) : null}
    </>
  );
}

/** Một dòng của "Bảng tin nhóm" / "Thiết lập bảo mật": biểu tượng, tên, (số lượng), bấm để mở. */
function BoardRow({ icon, title, count, onClick }: { icon: ReactNode; title: string; count?: number; onClick: () => void }) {
  return (
    <button type="button" className={styles.sharedRow} onClick={onClick}>
      <span className={styles.sharedRowIcon} aria-hidden="true">
        {icon}
      </span>
      <span className={styles.sharedRowText}>
        <span className={styles.sharedRowTitle}>{title}</span>
      </span>
      {count ? <span className={info.rowDot}>{count}</span> : null}
    </button>
  );
}
