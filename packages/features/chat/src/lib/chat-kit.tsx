'use client';

import type { ChatAttachmentView } from '@enterprise-platform/contracts-chat';
import { useFileDrop } from '@enterprise-platform/shared-ui';
import { addContextMenuSection, isContextMenuRootActive } from '@enterprise-platform/shared-ui/context-menu';
import { ArrowDown, ArrowLeft, BellOff, MoreHorizontal, Pin } from 'lucide-react';
import { forwardRef, useCallback, useEffect, useRef, useState, type CSSProperties, type DragEvent, type MouseEvent, type ReactNode, type TouchEvent, type UIEventHandler } from 'react';
import { fileIcon, ImageReplyButton, useFittedImage } from './attachments';
import { formatBytes } from './chat-model';
import { ConversationMenu } from './conversation-menu';
import type { MenuItemSpec } from './conversation-prefs';
import { COMPOSER_DROP_ATTR } from './thread-drop';
import { ListResizer, useListWidth } from './list-resizer';
import styles from './chat.module.scss';
import groupStyles from './group-info.module.scss';
import { useInView } from './use-in-view';

/**
 * Bộ khung giao diện của cổng chat nội bộ cho nơi khác dựng một hệ chat cùng kiểu mà KHÔNG dùng dữ liệu chat nội bộ (ví dụ cổng
 * khách ERP Connect: khách không có phiên nhân viên nên không gọi được danh bạ, tệp, cuộc trò chuyện của chat nội bộ). Mọi khối chỉ
 * vẽ bằng CSS của chat nội bộ, không gọi API nào; dữ liệu và thao tác do nơi dùng truyền vào. Chat nội bộ không dùng bộ này nên
 * không bị ảnh hưởng.
 */

/** Khung trang chat chiếm trọn chỗ (như trang chat riêng của trợ lý): rộng thì hai cột, hẹp (≤ 720px) mỗi lúc một cột. */
export function ChatPageFrame({ label, className, children }: { readonly label: string; readonly className?: string; readonly children: ReactNode }) {
  return (
    <div className={[styles.panel, styles.panelPage, styles.panelEmbed, className ?? ''].filter(Boolean).join(' ')} role="main" aria-label={label}>
      {children}
    </div>
  );
}

/**
 * Thân hai cột (danh sách | cuộc đang mở). `threadOpen`: màn hẹp ẩn danh sách, hiện cuộc đang mở (có nút quay lại).
 * Màn rộng có thanh kéo giữa hai cột như chat nội bộ (kéo chuột/mũi tên trái phải, nhớ bề rộng trên máy).
 */
export function ChatPageBody({ threadOpen, children }: { readonly threadOpen: boolean; readonly children: ReactNode }) {
  const [listWidth, setListWidth] = useListWidth();
  return (
    <div className={[styles.body, threadOpen ? styles.bodyThreadOpen : '', styles.bodyResizable].filter(Boolean).join(' ')} style={{ '--chat-list-w': `${listWidth}px` } as CSSProperties}>
      {children}
      <ListResizer width={listWidth} onChange={setListWidth} />
    </div>
  );
}

/** Cột danh sách: phần đầu tuỳ ý (`head`), hàng công cụ (ô tìm, nút) và danh sách cuộn. */
export function ChatSidebar({ label, head, tools, children }: { readonly label: string; readonly head?: ReactNode; readonly tools?: ReactNode; readonly children: ReactNode }) {
  return (
    <aside className={styles.sidebar} aria-label={label}>
      {head}
      {tools ? <div className={styles.sidebarTools}>{tools}</div> : null}
      <div className={styles.list} role="list">
        {children}
      </div>
    </aside>
  );
}

/** Dòng chữ giữa danh sách (đang tải, lỗi, chưa có cuộc nào). */
export function ChatListNotice({ children, alert }: { readonly children: ReactNode; readonly alert?: boolean }) {
  return (
    <p className={styles.emptyList} role={alert ? 'alert' : undefined}>
      {children}
    </p>
  );
}

/** Nhấn giữ chừng này (ms) trên màn cảm ứng thì mở menu của dòng (như chuột phải). */
export const CHAT_ITEM_LONG_PRESS_MS = 550;
/** Ngón tay xê dịch quá chừng này (px) là đang cuộn danh sách: huỷ nhấn giữ. */
const LONG_PRESS_SLOP_PX = 10;

/**
 * Một dòng cuộc trò chuyện: ảnh, tên, giờ, xem trước tin, ghim, tắt thông báo, số chưa đọc (như danh sách chat nội bộ).
 * `menu` (tuỳ chọn): có thì dòng có menu như chat nội bộ — chuột phải, nút "…" (hiện khi rê chuột/tab tới, máy cảm ứng luôn hiện),
 * nhấn giữ trên màn cảm ứng, phím Menu / Shift+F10. Vắng `menu` thì dòng như cũ.
 */
export function ChatConversationItem({
  avatar,
  title,
  titleHint,
  titleTag,
  time,
  preview,
  unread = 0,
  markedUnread,
  draft,
  active,
  muted,
  pinned,
  onOpen,
  menu,
}: {
  readonly avatar: ReactNode;
  readonly title: string;
  /** Chữ khi rê chuột lên tên (ví dụ "tên gợi nhớ (tên thật)"); vắng thì là `title`. */
  readonly titleHint?: string;
  /** Nhãn nhỏ ngay sau tên (cổng khách: "Kênh chính", "Nhóm của tôi"). */
  readonly titleTag?: ReactNode;
  readonly time?: string;
  readonly preview?: ReactNode;
  readonly unread?: number;
  /** Người dùng tự "Đánh dấu chưa đọc": đậm tên + chấm xanh khi không có số chưa đọc. */
  readonly markedUnread?: boolean;
  /** Nháp chưa gửi: nhãn đỏ "Chưa gửi" thay giờ, dòng dưới là nội dung nháp. */
  readonly draft?: string;
  readonly active?: boolean;
  readonly muted?: boolean;
  readonly pinned?: boolean;
  readonly onOpen: () => void;
  /** Mục menu của dòng, dựng lúc mở (mục của chat nội bộ: `conversationMenuItems`). */
  readonly menu?: () => readonly MenuItemSpec[];
}) {
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  /** Vừa mở menu bằng nhấn giữ: bỏ cú "bấm" sinh ra khi nhấc tay (không mở cuộc trò chuyện). */
  const swallowClick = useRef(false);
  const close = useCallback(() => setPoint(null), []);
  const cancelPress = useCallback(() => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  }, []);
  useEffect(() => cancelPress, [cancelPress]);
  const unreadMark = unread > 0 || Boolean(markedUnread);
  const hasDraft = draft !== undefined;

  const rowMenu = menu
    ? {
        onContextMenu: (event: MouseEvent<HTMLDivElement>) => {
          if (isContextMenuRootActive()) {
            addContextMenuSection(event, () => ({ id: 'conversation', title, items: [...menu()] }));
            return;
          }
          event.preventDefault();
          // Phím Menu / Shift+F10 sinh sự kiện không có toạ độ chuột: mở ngay dưới dòng.
          if (event.clientX === 0 && event.clientY === 0) {
            const rect = root.current?.getBoundingClientRect();
            setPoint({ x: (rect?.left ?? 0) + 24, y: (rect?.top ?? 0) + (rect?.height ?? 0) });
          } else setPoint({ x: event.clientX, y: event.clientY });
        },
        onTouchStart: (event: TouchEvent<HTMLDivElement>) => {
          // Lần chạm mới: bỏ dấu "nuốt cú bấm" còn sót (Android mở menu bằng `contextmenu` và không sinh cú bấm sau đó).
          swallowClick.current = false;
          const touch = event.touches[0];
          if (!touch || event.touches.length > 1) return cancelPress();
          cancelPress();
          const at = { x: touch.clientX, y: touch.clientY };
          press.current = {
            ...at,
            timer: setTimeout(() => {
              press.current = null;
              swallowClick.current = true;
              setPoint(at);
            }, CHAT_ITEM_LONG_PRESS_MS),
          };
        },
        onTouchMove: (event: TouchEvent<HTMLDivElement>) => {
          const touch = event.touches[0];
          const start = press.current;
          if (start && touch && Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > LONG_PRESS_SLOP_PX) cancelPress();
        },
        onTouchEnd: (event: TouchEvent<HTMLDivElement>) => {
          cancelPress();
          // Menu vừa mở bằng nhấn giữ: chặn sự kiện chuột giả lập sau khi nhấc tay (nếu không, cú "mousedown" đó đóng ngay menu).
          if (swallowClick.current && event.cancelable) event.preventDefault();
        },
        onTouchCancel: cancelPress,
      }
    : null;

  return (
    <div ref={root} role="listitem" className={styles.itemRow} data-menu-open={point ? 'true' : undefined} {...(rowMenu ?? {})}>
      <button
        type="button"
        aria-current={active ? 'true' : undefined}
        className={[styles.item, active ? styles.itemActive : '', unreadMark ? styles.itemUnread : ''].filter(Boolean).join(' ')}
        // Nhấn giữ không bật khung "sao chép/chia sẻ" của iOS đè lên menu của dòng.
        style={menu ? { WebkitTouchCallout: 'none' } : undefined}
        onClick={() => {
          if (swallowClick.current) {
            swallowClick.current = false;
            return;
          }
          onOpen();
        }}
      >
        {avatar}
        <span className={styles.itemText}>
          <span className={styles.itemTop}>
            {/* Có nhãn: tên co theo chữ, nhãn đứng ngay sau tên (giờ vẫn sát phải). */}
            <span className={styles.itemName} title={titleHint ?? title} style={titleTag ? { flex: '0 1 auto' } : undefined}>
              {title}
            </span>
            {titleTag ? <span style={{ flexShrink: 0, marginRight: 'auto' }}>{titleTag}</span> : null}
            {hasDraft ? <span className={styles.itemDraft}>Chưa gửi</span> : time ? <span className={styles.itemTime}>{time}</span> : null}
          </span>
          <span className={styles.itemTop}>
            <span className={styles.itemSub}>{hasDraft ? draft : preview}</span>
            <span className={styles.itemBadges}>
              {pinned ? <Pin className={styles.pinIcon} aria-label="Đã ghim" /> : null}
              {muted ? <BellOff className={styles.mutedIcon} aria-label="Đã tắt thông báo" /> : null}
              {unread > 0 ? (
                <span className={muted ? `${styles.unreadBadge} ${styles.unreadBadgeMuted}` : styles.unreadBadge} aria-label={`${unread} tin chưa đọc`}>
                  {unread > 99 ? '99+' : unread}
                </span>
              ) : markedUnread ? (
                <span className={styles.unreadDot} role="img" aria-label="Đã đánh dấu chưa đọc" />
              ) : null}
            </span>
          </span>
        </span>
      </button>
      {menu ? (
        <button
          type="button"
          className={`${styles.itemMore} ${styles.itemMoreKit}`}
          aria-label={`Tuỳ chọn cuộc trò chuyện ${title}`}
          title="Tuỳ chọn"
          aria-haspopup="menu"
          aria-expanded={point ? true : undefined}
          onClick={(event) => {
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            setPoint(point ? null : { x: rect.right - 8, y: rect.bottom + 4 });
          }}
        >
          <MoreHorizontal aria-hidden="true" />
        </button>
      ) : null}
      {point && menu ? <ConversationMenu x={point.x} y={point.y} label={`Tuỳ chọn ${title}`} items={menu()} onClose={close} /> : null}
    </div>
  );
}

/** Nút biểu tượng của cổng chat (đầu khung, hàng công cụ). */
export function ChatIconButton({
  label,
  title,
  className,
  active,
  pressed,
  expanded,
  disabled,
  onClick,
  children,
  ...rest
}: {
  readonly label: string;
  readonly title?: string;
  /** Lớp thêm của nơi dùng (ví dụ ẩn nút ở màn hẹp). */
  readonly className?: string;
  readonly active?: boolean;
  readonly pressed?: boolean;
  readonly expanded?: boolean;
  readonly disabled?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
} & { readonly [data: `data-${string}`]: string | undefined }) {
  return (
    <button
      type="button"
      className={[styles.iconButton, active ? styles.iconButtonActive : '', className ?? ''].filter(Boolean).join(' ')}
      aria-label={label}
      title={title ?? label}
      aria-pressed={pressed}
      aria-expanded={expanded}
      disabled={disabled}
      onClick={onClick}
      {...rest}
    >
      {children}
    </button>
  );
}

/** Vùng bên phải danh sách: khung tin + (khi mở) cột thông tin; `narrow` thì cột thông tin phủ lên như ngăn kéo. */
export function ChatThreadArea({ narrow, children }: { readonly narrow?: boolean; readonly children: ReactNode }) {
  return <div className={[styles.threadArea, narrow ? styles.threadAreaNarrow : ''].filter(Boolean).join(' ')}>{children}</div>;
}

/** Lớp mờ sau cột thông tin dạng ngăn kéo (bấm để đóng). */
export function ChatInfoScrim({ onClose }: { readonly onClose: () => void }) {
  return <div className={styles.infoScrim} aria-hidden="true" onClick={onClose} />;
}

/**
 * Khung một cuộc trò chuyện (đầu khung, dải tin, ô soạn). `onDropFiles` (tuỳ chọn): kéo tệp từ máy thả vào ĐÂU trong khung cũng được (như chat nội bộ),
 * thường là đưa vào ô soạn (`ComposerHandle.addFiles`); ô soạn vẫn tự nhận lượt thả trên chính nó nên lượt đó không bị đính kèm hai lần.
 */
export function ChatThreadFrame({
  label,
  children,
  onDropFiles,
  dropDisabled,
}: {
  readonly label: string;
  readonly children: ReactNode;
  readonly onDropFiles?: (files: File[]) => void;
  /** Tạm không nhận thả (không được gửi tin, đang sửa tin...). */
  readonly dropDisabled?: boolean;
}) {
  const { dragging, dropProps } = useFileDrop({ disabled: !onDropFiles || dropDisabled, onFiles: (files) => onDropFiles?.(files) });
  const outsideComposer =
    (handler: (event: DragEvent<HTMLElement>) => void) =>
    (event: DragEvent<HTMLElement>) => {
      if (event.target instanceof Element && event.target.closest(`[${COMPOSER_DROP_ATTR}]`)) return;
      handler(event);
    };
  return (
    <section
      className={styles.thread}
      aria-label={label}
      {...(onDropFiles
        ? {
            onDragEnter: outsideComposer(dropProps.onDragEnter),
            onDragOver: outsideComposer(dropProps.onDragOver),
            onDragLeave: outsideComposer(dropProps.onDragLeave),
            onDrop: outsideComposer(dropProps.onDrop),
          }
        : {})}
    >
      {dragging ? <div className={styles.threadDropHint}>Thả để đính kèm vào tin nhắn</div> : null}
      {children}
    </section>
  );
}

/** Màn trống của khung chat (chưa chọn cuộc, lỗi tải...). */
export function ChatThreadEmpty({ icon, title, children }: { readonly icon?: ReactNode; readonly title: string; readonly children?: ReactNode }) {
  return (
    <div className={styles.empty} role="status">
      {icon}
      <strong>{title}</strong>
      {children}
    </div>
  );
}

const ONE_LINE: CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

/**
 * Đầu khung chat: nút quay lại (chỉ hiện ở màn hẹp), ảnh + tên + dòng phụ (bấm để mở/đóng thông tin hội thoại), các nút bên phải.
 */
export function ChatThreadHeader({
  avatar,
  title,
  subtitle,
  subtitleOnline,
  infoOpen,
  onToggleInfo,
  onBack,
  actions,
  headerRef,
}: {
  readonly avatar: ReactNode;
  readonly title: string;
  readonly subtitle?: string;
  /** Dòng phụ màu xanh "đang hoạt động". */
  readonly subtitleOnline?: boolean;
  readonly infoOpen?: boolean;
  readonly onToggleInfo?: () => void;
  readonly onBack?: () => void;
  readonly actions?: ReactNode;
  /** Gắn vào thẻ `<header>` để nơi dùng đo bề rộng khung (vd. gom nút phụ vào "⋯" khi hẹp). */
  readonly headerRef?: (element: HTMLElement | null) => void;
}) {
  const identity = (
    <>
      {avatar}
      <span className={styles.threadTitle}>
        <strong title={title}>{title}</strong>
        {subtitle ? (
          <span title={subtitle} className={subtitleOnline ? styles.threadStatusOnline : undefined} style={ONE_LINE}>
            {subtitle}
          </span>
        ) : null}
      </span>
    </>
  );
  return (
    <header className={styles.threadHeader} ref={headerRef}>
      {onBack ? (
        <button type="button" className={`${styles.iconButton} ${styles.backButton}`} aria-label="Quay lại danh sách" onClick={onBack}>
          <ArrowLeft aria-hidden="true" />
        </button>
      ) : null}
      {onToggleInfo ? (
        <button
          type="button"
          className={styles.threadIdentity}
          aria-label={`Xem thông tin hội thoại ${title}`}
          aria-expanded={Boolean(infoOpen)}
          title={infoOpen ? 'Ẩn thông tin hội thoại' : 'Xem thông tin hội thoại'}
          onClick={onToggleInfo}
        >
          {identity}
        </button>
      ) : (
        <div className={styles.threadIdentity}>{identity}</div>
      )}
      {actions}
    </header>
  );
}

/** Dải tin cuộn được (ref để nơi dùng tự cuộn/giữ vị trí khi nạp tin cũ). */
export const ChatMessageList = forwardRef<HTMLDivElement, { readonly onScroll?: UIEventHandler<HTMLDivElement>; readonly children: ReactNode }>(function ChatMessageList({ onScroll, children }, ref) {
  return (
    <div className={styles.messages} ref={ref} onScroll={onScroll} role="log" aria-live="polite" aria-label="Tin nhắn">
      {children}
    </div>
  );
});

export function ChatDateDivider({ children }: { readonly children: ReactNode }) {
  return <div className={styles.dateDivider}>{children}</div>;
}

export function ChatSystemLine({ children }: { readonly children: ReactNode }) {
  return <div className={styles.systemMessage}>{children}</div>;
}

/** Dòng nhỏ giữa dải tin ("Đang tải tin nhắn…", "Đang tải tin cũ hơn…"). */
export function ChatThreadNotice({ children }: { readonly children: ReactNode }) {
  return <div className={styles.threadNotice}>{children}</div>;
}

/** Nút "Tin mới" nổi khi đang cuộn lên mà có tin mới. */
export function ChatJumpLatest({ onClick }: { readonly onClick: () => void }) {
  return (
    <button type="button" className={styles.jumpLatest} onClick={onClick}>
      <ArrowDown aria-hidden="true" /> Tin mới
    </button>
  );
}

/** Dòng trạng thái ngay trên ô soạn: lỗi thao tác (có nút Đóng) hoặc chữ tuỳ ý. */
export function ChatThreadStatus({ error, onDismiss, children }: { readonly error?: string | null; readonly onDismiss?: () => void; readonly children?: ReactNode }) {
  return (
    <div className={styles.typing} aria-live="polite">
      {error ? (
        <span className={styles.statusFailed} role="alert">
          {error}{' '}
          {onDismiss ? (
            <button type="button" className={styles.linkButton} onClick={onDismiss}>
              Đóng
            </button>
          ) : null}
        </span>
      ) : (
        children
      )}
    </div>
  );
}

/**
 * Lớp của nút Quay lại trong đầu khung chat nội bộ: chỉ hiện khi danh sách và khung chat KHÔNG nằm cạnh nhau (màn hẹp), như chat nội bộ.
 * Nơi dựng đầu khung riêng (ERP Connect) bọc nút quay lại bằng lớp này.
 */
export const chatBackButtonClass: string = styles.backButton;

/** Ba chấm động "đang soạn" của chat nội bộ (đặt trước tên người đang nhập trong {@link ChatThreadStatus}). */
export function ChatTypingDots() {
  return (
    <span className={styles.typingDots} aria-hidden="true">
      <span />
      <span />
      <span />
    </span>
  );
}

/** Thay ô soạn khi không được gửi tin (nhóm chỉ trưởng/phó nhóm gửi...). */
export function ChatPostLocked({ icon, children }: { readonly icon?: ReactNode; readonly children: ReactNode }) {
  return (
    <div className={groupStyles.postLocked} role="status">
      {icon}
      {children}
    </div>
  );
}

/* --------------------------- Tệp trong tin (nguồn ngoài) --------------------------- */

function ExternalImageThumb({ attachment, single, resolveUrl, onOpen, onReply }: {
  attachment: ChatAttachmentView;
  single: boolean;
  resolveUrl: (attachment: ChatAttachmentView) => Promise<string>;
  onOpen: (attachment: ChatAttachmentView, url: string) => void;
  /** Ảnh trong album: nút "Trả lời ảnh này" khi rê chuột. */
  onReply?: () => void;
}) {
  const [ref, inView] = useInView<HTMLButtonElement>();
  const [url, setUrl] = useState<string>();
  const fit = useFittedImage(attachment.id, single);
  useEffect(() => {
    if (!inView) return undefined;
    let live = true;
    resolveUrl(attachment).then((value) => live && setUrl(value)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [attachment, inView, resolveUrl]);
  const thumb = (
    <button
      ref={ref}
      type="button"
      className={fit.className}
      style={fit.style as CSSProperties | undefined}
      data-attachment-id={attachment.id}
      onClick={() => url && onOpen(attachment, url)}
      aria-label={`Xem ảnh ${attachment.fileName}`}
    >
      {url ? <img src={url} alt={attachment.fileName} loading="lazy" onLoad={fit.onLoad} /> : null}
    </button>
  );
  if (!onReply) return thumb;
  return (
    <div className={styles.imageCell}>
      {thumb}
      <ImageReplyButton onReply={onReply} />
    </div>
  );
}

/**
 * Ảnh trong tin xếp như chat nội bộ (một ảnh: trọn theo tỉ lệ thật; nhiều ảnh: lưới ô vuông), với URL do nơi dùng cấp (`resolveUrl`)
 * thay cho API tệp của chat nội bộ. Bấm ảnh gọi `onOpen` (nơi dùng mở màn xem ảnh). `onReplyImage`: album có nút "Trả lời ảnh này" trên
 * từng ảnh (rê chuột), trả lời đúng ảnh đó.
 */
export function ChatImageGrid({ attachments, resolveUrl, onOpen, onReplyImage }: {
  readonly attachments: readonly ChatAttachmentView[];
  readonly resolveUrl: (attachment: ChatAttachmentView) => Promise<string>;
  readonly onOpen: (attachment: ChatAttachmentView, url: string) => void;
  readonly onReplyImage?: (attachment: ChatAttachmentView) => void;
}) {
  if (attachments.length === 0) return null;
  return (
    <div className={attachments.length === 1 ? `${styles.images} ${styles.imagesSingle}` : styles.images}>
      {attachments.map((attachment) => (
        <ExternalImageThumb
          key={attachment.id}
          attachment={attachment}
          single={attachments.length === 1}
          resolveUrl={resolveUrl}
          onOpen={onOpen}
          {...(onReplyImage && attachments.length > 1 ? { onReply: () => onReplyImage(attachment) } : {})}
        />
      ))}
    </div>
  );
}

/** Thẻ tệp trong tin (biểu tượng theo loại, tên, dung lượng) như chat nội bộ; bấm gọi `onOpen`. */
export function ChatFileChips({ attachments, onOpen }: { readonly attachments: readonly ChatAttachmentView[]; readonly onOpen: (attachment: ChatAttachmentView) => void }) {
  if (attachments.length === 0) return null;
  return (
    <div className={styles.files}>
      {attachments.map((attachment) => {
        const Icon = fileIcon(attachment.contentType);
        return (
          <button
            key={attachment.id}
            type="button"
            className={styles.fileChip}
            data-attachment-id={attachment.id}
            onClick={() => onOpen(attachment)}
            title={attachment.fileName}
            aria-label={`Mở ${attachment.fileName}`}
          >
            <span className={styles.fileIcon} aria-hidden="true">
              <Icon />
            </span>
            <span className={styles.fileText}>
              <span className={styles.fileName}>{attachment.fileName}</span>
              <span className={styles.fileSize}>{formatBytes(attachment.sizeBytes)}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
