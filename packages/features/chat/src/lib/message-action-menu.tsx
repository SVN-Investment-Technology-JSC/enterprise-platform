'use client';

import { CHAT_EDIT_WINDOW_MINUTES, CHAT_REACTIONS, CHAT_REACTION_LABELS, type ChatAttachmentView, type ChatMessageView, type ChatReaction } from '@enterprise-platform/contracts-chat';
import { AlarmClock, Copy, CornerUpLeft, Download, Forward, ImageUp, Mail, Pencil, Pin, PinOff, Star, StarOff, Trash2, Undo2 } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { copyMessageBody } from './clipboard';
import { DeleteConversationDialog } from './conversation-dialogs';
import { downloadAttachments } from './download-attachments';
import chatStyles from './chat.module.scss';
import styles from './message-action-menu.module.scss';
import { REACTION_ICONS } from './reaction-icons';
import { useLongPress, type LongPressPoint } from './use-long-press';

/** Chỗ mở menu (toạ độ màn hình); `attachmentId`: ảnh/tệp đang trỏ vào (một ảnh của album) để "Trả lời ảnh này", "Tải xuống" đúng tệp đó. */
export interface MessageMenuAnchor {
  readonly x: number;
  readonly y: number;
  readonly attachmentId?: string;
}

/** Mục riêng của phân hệ (spec mục 11: "Tạo việc", "Biến thành…", "Gỡ tin"), đứng sau "Đặt làm ảnh nhóm", trước vạch ngăn. */
export interface MessageMenuExtraItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly danger?: boolean;
  /** `true` hoặc lý do (hiện khi rê chuột) thì mục mờ, không bấm được. */
  readonly disabled?: boolean | string;
  readonly onSelect?: () => unknown;
}

/** Một mục đã dựng của menu tin (theo đúng thứ tự của chuẩn thao tác chat, mục 2). */
export interface MessageMenuEntry {
  readonly id: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly danger?: boolean;
  readonly disabled?: boolean;
  /** Chữ nhỏ bên phải ("Quá hạn"). */
  readonly note?: string;
  /** Lý do khi rê chuột lên mục mờ. */
  readonly title?: string;
  /** Vạch ngăn đứng trước mục này (trước nhóm mục đỏ). */
  readonly separatorBefore?: boolean;
  readonly select: () => void;
}

/** Menu đã dựng: hàng 6 cảm xúc (nếu có), các mục, dòng ghi hạn thu hồi (khi tin của mình quá hạn thu hồi). */
export interface MessageMenuModel {
  readonly reactions: { readonly picked: ChatReaction | null; readonly pick: (reaction: ChatReaction | null) => void } | null;
  readonly items: readonly MessageMenuEntry[];
  readonly footnote?: string;
}

/**
 * Khả năng + hàm xử lý của MỘT khung chat cho menu tin. Hàm nào vắng thì mục đó ẩn (không đổi thứ tự hay chữ của các mục còn lại); `readOnly` (nhóm đã giải
 * tán, bị khoá) ẩn cảm xúc, Trả lời, Ghim, Nhắc hẹn, Sửa tin, Thu hồi, Đặt làm ảnh nhóm (và mục riêng). Tin đã thu hồi: chỉ còn Xoá chỉ ở phía tôi.
 */
export interface MessageMenuOptions<M extends ChatMessageView = ChatMessageView> {
  readonly meId: string;
  readonly readOnly?: boolean;
  /** Được gửi tin (mục "Trả lời"); mặc định có. */
  readonly canPost?: boolean;
  /** Tin này đang được ghim (mục "Bỏ ghim tin nhắn"). */
  readonly isPinned?: (message: M) => boolean;
  /** Cửa sổ sửa tin (phút); mặc định của chat nội bộ. */
  readonly editWindowMinutes?: number;
  /** Hạn thu hồi (phút); vắng hoặc 0 là không giới hạn. Quá hạn thì "Thu hồi" mờ + "Quá hạn" và dòng {@link recallNote}. */
  readonly recallWindowMinutes?: number;
  /** Có quyền thu hồi quá hạn. */
  readonly canRecallLate?: boolean;
  /** Dòng ghi hạn dưới menu khi quá hạn thu hồi ("Thu hồi trong 15 phút sau khi gửi"). */
  readonly recallNote?: string;
  /** Trả lời riêng một ảnh/tệp của tin nhiều tệp (bong bóng tự vẽ tệp có `data-attachment-id`); mặc định có. */
  readonly replyPerAttachment?: boolean;
  readonly onReact?: (message: M, reaction: ChatReaction | null) => void;
  readonly onReply?: (message: M, attachmentId?: string) => void;
  readonly onForward?: (message: M) => void;
  /** Vắng: chép nội dung tin vào bộ nhớ tạm như chat nội bộ. */
  readonly onCopy?: (message: M) => void;
  /** Tải MỘT tệp của tin (đường của nút "Tải về" trong khung xem); có thì tin có tệp có "Tải xuống" / "Tải xuống tất cả (n tệp)". */
  readonly onDownloadAttachment?: (attachment: ChatAttachmentView) => Promise<void>;
  readonly onPin?: (message: M, pin: boolean) => void;
  /** Lưu / bỏ lưu tin (tin nhắn đã lưu); lỗi thì ném `Error` có câu tiếng Việt. */
  readonly onSave?: (message: M, saved: boolean) => Promise<unknown> | void;
  readonly onRemind?: (message: M) => void;
  /** Đánh dấu chưa đọc từ tin này; lỗi thì ném `Error`. */
  readonly onMarkUnread?: (message: M) => Promise<unknown> | void;
  readonly onEdit?: (message: M) => void;
  /** Nhóm, người được đổi ảnh nhóm: đặt ảnh đang trỏ (hoặc ảnh duy nhất của tin) làm ảnh nhóm. */
  readonly onSetGroupAvatar?: (message: M, attachment: ChatAttachmentView) => void;
  readonly extraItems?: (message: M) => readonly MessageMenuExtraItem[];
  /** Thu hồi với mọi người (đã qua hộp xác nhận); lỗi thì ném `Error` để hộp báo. */
  readonly onRecall?: (message: M) => Promise<unknown> | void;
  /** Xoá chỉ ở phía tôi (đã qua hộp xác nhận); lỗi thì ném `Error` để hộp báo. */
  readonly onHide?: (message: M) => Promise<unknown> | void;
  /** Báo lỗi của các thao tác không có hộp (lưu, chưa đọc). */
  readonly onError?: (text: string) => void;
  /** Báo xong một thao tác (vd. "Đã lưu tin nhắn"). */
  readonly onNotice?: (text: string) => void;
}

/** Hộp xác nhận "Thu hồi" (chuẩn thao tác chat, cuối mục 2). */
export const RECALL_CONFIRM = {
  title: 'Thu hồi tin nhắn?',
  description: 'Mọi người trong cuộc trò chuyện sẽ không còn thấy nội dung và tệp của tin này.',
  confirm: 'Thu hồi',
  busy: 'Đang thu hồi…',
  error: 'Không thu hồi được tin nhắn.',
} as const;

/** Hộp xác nhận "Xoá chỉ ở phía tôi". */
export const HIDE_CONFIRM = {
  title: 'Xoá tin nhắn ở phía bạn?',
  description: 'Tin chỉ mất ở phía bạn, người khác vẫn thấy.',
  confirm: 'Xoá',
  busy: 'Đang xoá…',
  error: 'Không xoá được tin nhắn.',
} as const;

const sameId = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** Tin thường (không phải tin hệ thống, thẻ cuộc gọi). Thẻ nghiệp vụ ERP của Connect (`erp_card`) cũng là tin thường. */
const isContent = (message: ChatMessageView) => message.kind !== 'system' && message.kind !== 'call';

/** Câu ngắn của một tin cho hộp xác nhận / danh sách tin đã lưu. */
export function messageExcerpt(message: Pick<ChatMessageView, 'body' | 'attachments' | 'sticker' | 'isDeleted'>): string {
  if (message.sticker) return '[Nhãn dán]';
  if (message.body) return message.body.slice(0, 160);
  if (message.attachments.length === 1) return message.attachments[0].fileName;
  if (message.attachments.length > 1) return `${message.attachments.length} tệp đính kèm`;
  return 'Tin nhắn';
}

/**
 * Dựng menu của một tin theo ĐÚNG thứ tự chuẩn: (hàng cảm xúc) · Trả lời · Chuyển tiếp · Sao chép · Tải xuống · Ghim · Lưu · Nhắc hẹn · Đánh dấu chưa đọc ·
 * Sửa tin · Đặt làm ảnh nhóm · mục riêng │ Thu hồi · Xoá chỉ ở phía tôi. Thuần (không có trạng thái): mọi khung chat cho cùng khả năng thì ra cùng mục, cùng chữ.
 * `confirm` mở hộp xác nhận thu hồi / xoá; `now` để kiểm thử hạn sửa / thu hồi.
 */
export function messageMenuModel<M extends ChatMessageView>(
  message: M,
  attachmentId: string | undefined,
  options: MessageMenuOptions<M>,
  confirm: (kind: 'recall' | 'hide') => void,
  now: Date = new Date(),
): MessageMenuModel {
  const mine = sameId(message.senderId, options.meId);
  const deleted = message.isDeleted;
  const content = isContent(message);
  const live = !deleted && content;
  const writable = live && !options.readOnly;
  const files = deleted ? [] : message.attachments;
  const pointed = files.length > 1 ? files.find((file) => file.id === attachmentId) : undefined;
  const single = files.length > 1 ? pointed : files[0];
  const items: MessageMenuEntry[] = [];
  const add = (entry: MessageMenuEntry) => items.push(entry);

  const picked = message.reactions.find((group) => group.userIds.some((id) => sameId(id, options.meId)))?.reaction ?? null;
  const onReact = options.onReact;
  const reactions = writable && message.kind === 'text' && onReact ? { picked, pick: (reaction: ChatReaction | null) => onReact(message, reaction) } : null;

  const { onReply, onForward, onDownloadAttachment: download, onPin, onSave, onRemind, onMarkUnread, onEdit, onSetGroupAvatar, onRecall, onHide } = options;
  if (writable && onReply && options.canPost !== false) {
    const perFile = options.replyPerAttachment !== false ? pointed : undefined;
    add({
      id: 'reply',
      label: perFile ? (perFile.isImage ? 'Trả lời ảnh này' : 'Trả lời tệp này') : 'Trả lời',
      icon: <CornerUpLeft />,
      select: () => onReply(message, perFile?.id),
    });
  }
  if (live && onForward) add({ id: 'forward', label: 'Chuyển tiếp', icon: <Forward />, select: () => onForward(message) });
  if (live && message.body && !message.sticker) {
    const copy = options.onCopy ?? ((target: M) => void copyMessageBody(target.body));
    add({ id: 'copy', label: 'Sao chép', icon: <Copy />, select: () => copy(message) });
  }
  if (download && files.length > 0 && content) {
    if (single) add({ id: 'download', label: 'Tải xuống', icon: <Download />, select: () => void downloadAttachments([single], download) });
    if (files.length > 1) add({ id: 'download-all', label: `Tải xuống tất cả (${files.length} tệp)`, icon: <Download />, select: () => void downloadAttachments(files, download) });
  }
  if (writable && onPin) {
    const pinned = options.isPinned?.(message) ?? false;
    add({ id: 'pin', label: pinned ? 'Bỏ ghim tin nhắn' : 'Ghim tin nhắn', icon: pinned ? <PinOff /> : <Pin />, select: () => onPin(message, !pinned) });
  }
  if (live && onSave && (message.body || files.length > 0)) {
    const saved = Boolean(message.saved);
    add({ id: 'save', label: saved ? 'Bỏ lưu tin nhắn' : 'Lưu tin nhắn', icon: saved ? <StarOff /> : <Star />, select: () => void Promise.resolve(onSave(message, !saved)) });
  }
  if (writable && onRemind) add({ id: 'remind', label: 'Nhắc hẹn', icon: <AlarmClock />, select: () => onRemind(message) });
  if (onMarkUnread && !deleted) add({ id: 'unread', label: 'Đánh dấu chưa đọc', icon: <Mail />, select: () => void Promise.resolve(onMarkUnread(message)) });
  const editWindow = options.editWindowMinutes ?? CHAT_EDIT_WINDOW_MINUTES;
  if (writable && mine && onEdit && message.kind === 'text' && !message.sticker && now.getTime() - Date.parse(message.createdAt) <= editWindow * 60_000) {
    add({ id: 'edit', label: 'Sửa tin', icon: <Pencil />, select: () => onEdit(message) });
  }
  if (writable && onSetGroupAvatar && single?.isImage) add({ id: 'group-avatar', label: 'Đặt làm ảnh nhóm', icon: <ImageUp />, select: () => onSetGroupAvatar(message, single) });
  if (!options.readOnly && !deleted) {
    for (const extra of options.extraItems?.(message) ?? []) {
      add({
        id: extra.id,
        label: extra.label,
        icon: extra.icon ?? null,
        ...(extra.danger ? { danger: true } : {}),
        ...(extra.disabled ? { disabled: true } : {}),
        ...(typeof extra.disabled === 'string' ? { title: extra.disabled } : {}),
        select: () => void extra.onSelect?.(),
      });
    }
  }

  // Nhóm mục đỏ cuối menu, sau một vạch ngăn.
  const danger: MessageMenuEntry[] = [];
  let footnote: string | undefined;
  if (mine && !deleted && content && !options.readOnly && onRecall) {
    const windowMinutes = options.recallWindowMinutes ?? 0;
    const late = windowMinutes > 0 && !options.canRecallLate && now.getTime() - Date.parse(message.createdAt) > windowMinutes * 60_000;
    danger.push({ id: 'recall', label: 'Thu hồi', icon: <Undo2 />, danger: true, ...(late ? { disabled: true, note: 'Quá hạn' } : {}), select: () => confirm('recall') });
    if (late && options.recallNote) footnote = options.recallNote;
  }
  if (onHide) danger.push({ id: 'hide', label: 'Xoá chỉ ở phía tôi', icon: <Trash2 />, danger: true, select: () => confirm('hide') });
  danger.forEach((entry, index) => items.push(index === 0 && items.length > 0 ? { ...entry, separatorBefore: true } : entry));
  return { reactions, items, ...(footnote ? { footnote } : {}) };
}

/**
 * Hộp menu của một tin: nền theo giao diện ứng dụng, biểu tượng bên trái mỗi mục, mục đỏ cuối. Nằm gọn trong khung nhìn (lệch trái/lên khi tràn mép), mở là
 * đặt con trỏ vào mục đầu; ↑/↓ (Home/End) đi giữa các mục; Esc, bấm ra ngoài, lăn chuột / vuốt ngoài menu hay đổi cỡ cửa sổ thì đóng (dải tin tự cuộn thì không).
 */
export function MessageActionMenu({ anchor, model, onClose }: { anchor: MessageMenuAnchor; model: MessageMenuModel; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number }>({ left: anchor.x, top: anchor.y });
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const element = box.current;
    if (!element || typeof window === 'undefined') return;
    const rect = element.getBoundingClientRect();
    const left = Math.max(8, Math.min(anchor.x, window.innerWidth - rect.width - 8));
    const top = anchor.y + rect.height + 8 > window.innerHeight ? Math.max(8, anchor.y - rect.height) : anchor.y;
    setPosition({ left, top });
  }, [anchor.x, anchor.y]);
  useEffect(() => {
    const before = typeof document === 'undefined' ? null : document.activeElement;
    box.current?.querySelector<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close.current();
    };
    // Đóng khi NGƯỜI DÙNG cuộn (lăn chuột, vuốt) ngoài menu. Không nghe sự kiện `scroll`: dải tin tự bám cuối (viền vàng của tin đang mở menu, ảnh tải
    // xong, tin mới) cũng sinh `scroll` và làm menu vừa mở đã tắt (gặp ở khung trao đổi của chi tiết công việc).
    const onUserScroll = (event: Event) => {
      if (box.current && event.target instanceof Node && box.current.contains(event.target)) return;
      close.current();
    };
    const onResize = () => close.current();
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('wheel', onUserScroll, { capture: true, passive: true });
    window.addEventListener('touchmove', onUserScroll, { capture: true, passive: true });
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('wheel', onUserScroll, true);
      window.removeEventListener('touchmove', onUserScroll, true);
      window.removeEventListener('resize', onResize);
      // Đóng menu mà con trỏ còn trong menu (Esc, chọn mục): trả con trỏ về chỗ cũ (nút "⋯", ô đang chọn) để dùng tiếp bằng bàn phím.
      const active = document.activeElement;
      if (before instanceof HTMLElement && before.isConnected && (active === document.body || active === null || !active.isConnected)) before.focus({ preventScroll: true });
    };
  }, []);
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const buttons = [...(box.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)') ?? [])];
    if (buttons.length === 0) return;
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (at + (event.key === 'ArrowDown' ? 1 : buttons.length - 1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  };
  const choose = (work: () => void) => () => {
    onClose();
    work();
  };
  const { reactions } = model;
  // Vẽ ra thẳng <body>: khung chat nằm trong hộp có `transform` (chi tiết công việc, ngăn kéo trao đổi) thì `position: fixed` bị neo theo hộp
  // và menu bị cắt ở mép hộp; ra <body> thì menu luôn canh theo cửa sổ (lật lên khi sát mép dưới).
  if (typeof document === 'undefined') return null;
  return createPortal(
    <>
      <div className={styles.scrim} aria-hidden="true" onMouseDown={onClose} onTouchStart={onClose} onContextMenu={(event) => event.preventDefault()} />
      <div ref={box} className={styles.menu} role="menu" aria-label="Thao tác với tin nhắn" style={{ left: position.left, top: position.top }} onKeyDown={onKeyDown}>
        {reactions ? (
          <div className={styles.reactions} role="group" aria-label="Thả cảm xúc">
            {CHAT_REACTIONS.map((reaction) => {
              const Icon = REACTION_ICONS[reaction];
              return (
                <button
                  key={reaction}
                  type="button"
                  className={styles.reaction}
                  aria-label={CHAT_REACTION_LABELS[reaction]}
                  title={CHAT_REACTION_LABELS[reaction]}
                  aria-pressed={reactions.picked === reaction}
                  onClick={choose(() => reactions.pick(reactions.picked === reaction ? null : reaction))}
                >
                  <Icon aria-hidden="true" className={chatStyles[`reaction-${reaction}`]} />
                </button>
              );
            })}
          </div>
        ) : null}
        {model.items.map((entry) => (
          <div key={entry.id} role="none">
            {entry.separatorBefore ? <div className={styles.separator} role="separator" /> : null}
            <button
              type="button"
              role="menuitem"
              className={entry.danger ? `${styles.item} ${styles.danger}` : styles.item}
              disabled={entry.disabled}
              title={entry.title}
              data-action={entry.id}
              onClick={choose(entry.select)}
            >
              <span className={styles.icon} aria-hidden="true">
                {entry.icon}
              </span>
              <span className={styles.label}>{entry.label}</span>
              {entry.note ? <span className={styles.note}>{entry.note}</span> : null}
            </button>
          </div>
        ))}
        {model.footnote ? <p className={styles.footnote}>{model.footnote}.</p> : null}
      </div>
    </>,
    document.body,
  );
}

/**
 * Menu thao tác tin của MỘT khung chat (mọi khung chat dùng chung): `open(message, anchor)` từ chuột phải / nút "⋯" / phím Menu, Shift+F10 (qua
 * `MessageBubble.onOpenMenu`) hoặc nhấn giữ (`useLongPress`). Tin đang mở menu có viền vàng (`data-menu-open` trên hàng tin). Thu hồi và xoá chỉ ở phía tôi
 * hỏi lại bằng cùng một hộp xác nhận ở mọi nơi. Đặt `element` vào cây của khung chat.
 */
export function useMessageActionMenu<M extends ChatMessageView>(options: MessageMenuOptions<M>) {
  const [state, setState] = useState<{ message: M; anchor: MessageMenuAnchor } | null>(null);
  const [confirming, setConfirming] = useState<{ kind: 'recall' | 'hide'; message: M } | null>(null);
  const config = useRef(options);
  config.current = options;

  useEffect(() => {
    if (!state || typeof document === 'undefined') return undefined;
    const id = state.message.id;
    const row = /^[\w:-]+$/.test(id) ? document.querySelector(`[data-message-id="${id}"]`) : null;
    row?.setAttribute('data-menu-open', 'true');
    return () => row?.removeAttribute('data-menu-open');
  }, [state]);

  const open = useCallback((message: M, anchor: MessageMenuAnchor) => {
    if (message.kind === 'system' || message.id.startsWith('pending:')) return;
    setState({ message, anchor });
  }, []);
  const close = useCallback(() => setState(null), []);

  const fail = (cause: unknown, fallback: string) => {
    const text = cause instanceof Error && cause.message ? cause.message : fallback;
    config.current.onError?.(text);
  };
  // Lưu và chưa đọc không có hộp: báo lỗi qua `onError` của nơi dùng.
  const guarded: MessageMenuOptions<M> = {
    ...options,
    ...(options.onSave
      ? {
          onSave: (message: M, saved: boolean) =>
            Promise.resolve()
              .then(() => config.current.onSave?.(message, saved))
              .then(() => config.current.onNotice?.(saved ? 'Đã lưu tin nhắn.' : 'Đã bỏ lưu tin nhắn.'))
              .catch((cause: unknown) => fail(cause, saved ? 'Không lưu được tin nhắn.' : 'Không bỏ lưu được tin nhắn.')),
        }
      : {}),
    ...(options.onMarkUnread
      ? {
          onMarkUnread: (message: M) =>
            Promise.resolve()
              .then(() => config.current.onMarkUnread?.(message))
              .catch((cause: unknown) => fail(cause, 'Không đánh dấu chưa đọc được.')),
        }
      : {}),
  };

  const element = (
    <>
      {state ? (
        <MessageActionMenu
          anchor={state.anchor}
          model={messageMenuModel(state.message, state.anchor.attachmentId, guarded, (kind) => setConfirming({ kind, message: state.message }))}
          onClose={close}
        />
      ) : null}
      {confirming ? (
        <DeleteConversationDialog
          {...(confirming.kind === 'recall' ? RECALL_CONFIRM_PROPS : HIDE_CONFIRM_PROPS)}
          name={messageExcerpt(confirming.message)}
          onConfirm={async () => {
            const target = confirming.message;
            if (confirming.kind === 'recall') await config.current.onRecall?.(target);
            else await config.current.onHide?.(target);
          }}
          onClose={() => setConfirming(null)}
        />
      ) : null}
    </>
  );
  return { open, close, element, isOpen: state !== null };
}

/**
 * Vùng bao dải tin: nhấn giữ ~0,45 giây trên một tin (màn cảm ứng) gọi `onLongPress` với mã tin và chỗ ngón tay; vuốt hoặc nhấc tay sớm thì không. Màn cảm ứng
 * không hiện khung chọn chữ của hệ điều hành khi nhấn giữ. Không chiếm chỗ (`display: contents`).
 */
export function MessagePressZone({ onLongPress, children }: { readonly onLongPress: (messageId: string, point: LongPressPoint) => void; readonly children: ReactNode }) {
  const handlers = useLongPress(onLongPress);
  return (
    <div className={styles.pressZone} {...handlers}>
      {children}
    </div>
  );
}

const RECALL_CONFIRM_PROPS = {
  title: RECALL_CONFIRM.title,
  description: RECALL_CONFIRM.description,
  confirmLabel: RECALL_CONFIRM.confirm,
  busyLabel: RECALL_CONFIRM.busy,
  errorFallback: RECALL_CONFIRM.error,
};
const HIDE_CONFIRM_PROPS = {
  title: HIDE_CONFIRM.title,
  description: HIDE_CONFIRM.description,
  confirmLabel: HIDE_CONFIRM.confirm,
  busyLabel: HIDE_CONFIRM.busy,
  errorFallback: HIDE_CONFIRM.error,
};
