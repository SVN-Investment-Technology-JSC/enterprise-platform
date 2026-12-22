'use client';

import type { ChatAttachmentView } from '@enterprise-platform/contracts-chat';
import { ArrowDown, ArrowLeft, BellOff, Pin } from 'lucide-react';
import { forwardRef, useEffect, useState, type CSSProperties, type ReactNode, type UIEventHandler } from 'react';
import { fileIcon, ImageReplyButton, useFittedImage } from './attachments';
import { formatBytes } from './chat-model';
import { ListResizer, useListWidth } from './list-resizer';
import styles from './chat.module.scss';
import groupStyles from './group-info.module.scss';
import { useInView } from './use-in-view';

/**
 * Bộ khung giao diện của cổng chat nội bộ cho nơi khác dựng một hệ chat cùng kiểu mà KHÔNG dùng dữ liệu chat nội bộ (ví dụ cổng
 * khách SVN Connect: khách không có phiên nhân viên nên không gọi được danh bạ, tệp, cuộc trò chuyện của chat nội bộ). Mọi khối chỉ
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

/** Một dòng cuộc trò chuyện: ảnh, tên, giờ, xem trước tin, ghim, tắt thông báo, số chưa đọc (như danh sách chat nội bộ). */
export function ChatConversationItem({
  avatar,
  title,
  time,
  preview,
  unread = 0,
  active,
  muted,
  pinned,
  onOpen,
}: {
  readonly avatar: ReactNode;
  readonly title: string;
  readonly time?: string;
  readonly preview?: ReactNode;
  readonly unread?: number;
  readonly active?: boolean;
  readonly muted?: boolean;
  readonly pinned?: boolean;
  readonly onOpen: () => void;
}) {
  return (
    <div role="listitem" className={styles.itemRow}>
      <button
        type="button"
        aria-current={active ? 'true' : undefined}
        className={[styles.item, active ? styles.itemActive : '', unread > 0 ? styles.itemUnread : ''].filter(Boolean).join(' ')}
        onClick={onOpen}
      >
        {avatar}
        <span className={styles.itemText}>
          <span className={styles.itemTop}>
            <span className={styles.itemName} title={title}>
              {title}
            </span>
            {time ? <span className={styles.itemTime}>{time}</span> : null}
          </span>
          <span className={styles.itemTop}>
            <span className={styles.itemSub}>{preview}</span>
            <span className={styles.itemBadges}>
              {pinned ? <Pin className={styles.pinIcon} aria-label="Đã ghim" /> : null}
              {muted ? <BellOff className={styles.mutedIcon} aria-label="Đã tắt thông báo" /> : null}
              {unread > 0 ? (
                <span className={muted ? `${styles.unreadBadge} ${styles.unreadBadgeMuted}` : styles.unreadBadge} aria-label={`${unread} tin chưa đọc`}>
                  {unread > 99 ? '99+' : unread}
                </span>
              ) : null}
            </span>
          </span>
        </span>
      </button>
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

/** Khung một cuộc trò chuyện (đầu khung, dải tin, ô soạn). */
export function ChatThreadFrame({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <section className={styles.thread} aria-label={label}>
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
    <header className={styles.threadHeader}>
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
