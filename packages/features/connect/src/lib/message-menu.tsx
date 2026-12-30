'use client';

import { CHAT_EDIT_WINDOW_MINUTES, CHAT_REACTIONS, CHAT_REACTION_LABELS, type ChatAttachmentView, type ChatReaction } from '@enterprise-platform/contracts-chat';
import { DEFAULT_CONNECT_MESSAGE_SETTINGS, recallWindowText, withinRecallWindow, type ConnectMessageView } from '@enterprise-platform/contracts-connect';
import { downloadAttachments } from '@enterprise-platform/feature-chat';
import { Angry, Download, Frown, ImageUp, Heart, Laugh, Pin, Sparkles, Star, ThumbsUp, type LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type TouchEvent } from 'react';
import { messageActionsApi, type MessageActionsApi } from './message-actions-api';
import mx from './message-actions.module.css';
import { Dialog } from './ui-parts';
import ui from './ui.module.css';

/** Chỗ mở menu (toạ độ màn hình; `attachmentId`: ảnh/tệp đang trỏ vào). */
export interface MessageMenuAnchor {
  readonly x: number;
  readonly y: number;
  readonly attachmentId?: string;
}

/** Biểu tượng cảm xúc trong menu (cùng 6 loại của chat nội bộ). */
const REACTION_ICONS: Readonly<Record<ChatReaction, LucideIcon>> = { like: ThumbsUp, love: Heart, haha: Laugh, wow: Sparkles, sad: Frown, angry: Angry };

const LONG_PRESS_MS = 450;
const LONG_PRESS_SLOP_PX = 10;

/**
 * Nhấn giữ một tin (điện thoại không có chuột phải): giữ yên ~0,45 giây trên một bong bóng (`[data-message-id]`) thì mở menu tại chỗ ngón tay.
 * Vuốt (lệch quá 10 px) hoặc nhấc tay sớm thì huỷ. Gắn các hàm này vào vùng bao dải tin.
 */
export function useLongPress(onLongPress: (messageId: string, anchor: MessageMenuAnchor) => void) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const start = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);
  const callback = useRef(onLongPress);
  callback.current = onLongPress;
  const cancel = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = undefined;
    start.current = null;
  }, []);
  useEffect(() => cancel, [cancel]);
  return {
    onTouchStart: (event: TouchEvent<HTMLElement>) => {
      if (event.touches.length !== 1) {
        cancel();
        return;
      }
      const touch = event.touches[0];
      const row = (event.target as Element | null)?.closest?.('[data-message-id]');
      const id = row?.getAttribute('data-message-id');
      fired.current = false;
      if (!id) return;
      // Nhấn vào nút/ô bấm trong tin (ảnh, tệp, liên kết, cảm xúc) vẫn mở menu khi giữ lâu; chạm nhanh thì như cũ.
      start.current = { x: touch.clientX, y: touch.clientY };
      const attachmentId = (event.target as Element | null)?.closest?.('[data-attachment-id]')?.getAttribute('data-attachment-id') ?? undefined;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        const point = start.current;
        cancel();
        if (!point) return;
        fired.current = true;
        try {
          navigator.vibrate?.(12);
        } catch {
          /* máy không rung được */
        }
        callback.current(id, { x: point.x, y: point.y, ...(attachmentId ? { attachmentId } : {}) });
      }, LONG_PRESS_MS);
    },
    onTouchMove: (event: TouchEvent<HTMLElement>) => {
      const point = start.current;
      const touch = event.touches[0];
      if (point && touch && Math.hypot(touch.clientX - point.x, touch.clientY - point.y) > LONG_PRESS_SLOP_PX) cancel();
    },
    onTouchEnd: (event: TouchEvent<HTMLElement>) => {
      cancel();
      // Đã mở menu bằng nhấn giữ: nhấc tay không được tính là bấm vào ảnh/liên kết bên dưới.
      if (fired.current) {
        event.preventDefault();
        fired.current = false;
      }
    },
    onTouchCancel: cancel,
  };
}

export interface ConnectMessageMenuItems {
  readonly message: ConnectMessageView;
  readonly mine: boolean;
  readonly pinned: boolean;
  /** Đang chọn cảm xúc này. */
  readonly myReaction: ChatReaction | null;
  readonly canReact: boolean;
  readonly canReply: boolean;
  readonly canPin: boolean;
  readonly canForward: boolean;
  readonly editable: boolean;
  /** Tin của mình còn trong thời hạn thu hồi (hoặc có quyền thu hồi quá hạn). */
  readonly recallable: boolean;
  readonly recallWindowMinutes: number;
  /** Mục thêm của phần khác (vd. "⚡ Biến thành…" của W5), hiện sau "Sửa tin", trước hai mục xoá. */
  readonly extra?: readonly ConnectMessageMenuExtraItem[];
  /** Có tải tệp: "Tải xuống" (tệp đang trỏ, hoặc tệp duy nhất) và "Tải xuống tất cả (n tệp)" như menu tin của chat nội bộ. */
  readonly canDownload?: boolean;
  /** Có "Đặt làm ảnh nhóm" (ảnh đang trỏ, hoặc ảnh duy nhất của tin). */
  readonly canSetGroupAvatar?: boolean;
}

/** Mục thêm vào menu nhấn giữ (cùng dạng mục menu chuột phải của chat nội bộ: `id`, `label`, `onSelect`). */
export interface ConnectMessageMenuExtraItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly danger?: boolean;
  readonly disabled?: boolean | string;
  readonly onSelect?: () => unknown;
}

export interface ConnectMessageMenuHandlers {
  readonly onReact: (reaction: ChatReaction | null) => void;
  readonly onReply: () => void;
  readonly onSave: (saved: boolean) => void;
  readonly onPin: (pin: boolean) => void;
  readonly onForward: () => void;
  readonly onMarkUnread: () => void;
  readonly onCopy: () => void;
  readonly onEdit: () => void;
  readonly onHide: () => void;
  readonly onRecall: () => void;
  readonly onClose: () => void;
  /** Tải các tệp này về máy (một tệp hoặc tất cả tệp của tin). */
  readonly onDownload?: (attachments: readonly ChatAttachmentView[]) => void;
  readonly onSetGroupAvatar?: (attachment: ChatAttachmentView) => void;
}

/**
 * Menu "Nhấn giữ tin nhắn" ĐÚNG mẫu màn 12: nền đen, ↩ Trả lời · ⭐ Lưu tin nhắn · 📌 Ghim · ↪ Chuyển tiếp · ✔ Đánh dấu chưa đọc · 🗑 Xoá với tôi · 🗑 Thu hồi với
 * mọi người (hai mục xoá màu đỏ). Giữ các thao tác sẵn có: hàng cảm xúc ở đầu, Sao chép, Sửa tin. Mũi tên lên/xuống đi giữa các mục, Esc đóng.
 */
export function ConnectMessageMenu({ anchor, items, handlers }: { anchor: MessageMenuAnchor; items: ConnectMessageMenuItems; handlers: ConnectMessageMenuHandlers }) {
  const box = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number }>({ left: anchor.x, top: anchor.y });
  // Đặt menu trong khung nhìn: lệch trái/lên nếu tràn mép.
  useLayoutEffect(() => {
    const element = box.current;
    if (!element || typeof window === 'undefined') return;
    const rect = element.getBoundingClientRect();
    const left = Math.max(8, Math.min(anchor.x, window.innerWidth - rect.width - 8));
    const top = anchor.y + rect.height + 8 > window.innerHeight ? Math.max(8, anchor.y - rect.height) : anchor.y;
    setPosition({ left, top });
  }, [anchor.x, anchor.y]);
  useEffect(() => {
    box.current?.querySelector<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        handlers.onClose();
      }
    };
    const onScroll = (event: Event) => {
      if (box.current && event.target instanceof Node && box.current.contains(event.target)) return;
      handlers.onClose();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', handlers.onClose);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', handlers.onClose);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- chỉ đăng ký một lần khi mở
  }, []);
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const buttons = [...(box.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)') ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[(at + (event.key === 'ArrowDown' ? 1 : buttons.length - 1) + buttons.length) % buttons.length]?.focus();
  };
  const { message } = items;
  const text = message.kind === 'text' || (message.kind as string) === 'erp_card';
  const choose = (work: () => void) => () => {
    handlers.onClose();
    work();
  };
  const savable = text && !message.isDeleted;
  const files = message.isDeleted ? [] : message.attachments;
  // Mở menu ĐÚNG trên một ảnh/tệp của tin nhiều tệp (album): trả lời riêng ảnh đó, tải đúng tệp đó.
  const pointed = files.length > 1 ? files.find((file) => file.id === anchor.attachmentId) : undefined;
  const downloadOne = files.length > 1 ? pointed : files[0];
  const avatarImage = downloadOne?.isImage ? downloadOne : undefined;
  const row = (icon: ReactNode, label: string, onSelect: () => void, options: { danger?: boolean; disabled?: boolean; note?: string; testId?: string } = {}): ReactNode => (
    <button type="button" role="menuitem" className={`${mx.item} ${options.danger ? mx.danger : ''}`} disabled={options.disabled} onClick={choose(onSelect)} data-action={options.testId}>
      <span className={mx.itemIcon} aria-hidden="true">{icon}</span>
      <span>{label}</span>
      {options.note ? <span className={mx.itemNote}>{options.note}</span> : null}
    </button>
  );
  return (
    <>
      <div className={mx.menuScrim} aria-hidden="true" onMouseDown={handlers.onClose} onTouchStart={handlers.onClose} />
      <div ref={box} className={mx.menu} role="menu" aria-label="Thao tác với tin nhắn" style={{ left: position.left, top: position.top }} onKeyDown={onKeyDown}>
        {items.canReact && !message.isDeleted && text ? (
          <div className={mx.reactions} role="group" aria-label="Thả cảm xúc">
            {CHAT_REACTIONS.map((reaction) => {
              const ReactionIcon = REACTION_ICONS[reaction];
              return (
                <button
                  key={reaction}
                  type="button"
                  className={mx.reaction}
                  aria-label={CHAT_REACTION_LABELS[reaction]}
                  title={CHAT_REACTION_LABELS[reaction]}
                  aria-pressed={items.myReaction === reaction}
                  onClick={choose(() => handlers.onReact(items.myReaction === reaction ? null : reaction))}
                >
                  <ReactionIcon aria-hidden="true" />
                </button>
              );
            })}
          </div>
        ) : null}
        {items.canReply && !message.isDeleted ? row('↩', pointed ? (pointed.isImage ? 'Trả lời ảnh này' : 'Trả lời tệp này') : 'Trả lời', handlers.onReply, { testId: 'reply' }) : null}
        {savable ? row(<Star size={16} />, message.saved ? 'Bỏ lưu tin nhắn' : 'Lưu tin nhắn', () => handlers.onSave(!message.saved), { testId: 'save' }) : null}
        {items.canPin && text && !message.isDeleted ? row(<Pin size={16} />, items.pinned ? 'Bỏ ghim' : 'Ghim', () => handlers.onPin(!items.pinned), { testId: 'pin' }) : null}
        {items.canForward && text && !message.isDeleted ? row('↪', 'Chuyển tiếp', handlers.onForward, { testId: 'forward' }) : null}
        {row('✔', 'Đánh dấu chưa đọc', handlers.onMarkUnread, { testId: 'unread' })}
        {message.body && !message.isDeleted && !message.sticker ? row('⧉', 'Sao chép', handlers.onCopy, { testId: 'copy' }) : null}
        {items.canDownload && handlers.onDownload && downloadOne ? row(<Download size={16} />, 'Tải xuống', () => handlers.onDownload?.([downloadOne]), { testId: 'download' }) : null}
        {items.canSetGroupAvatar && handlers.onSetGroupAvatar && avatarImage ? row(<ImageUp size={16} />, 'Đặt làm ảnh nhóm', () => handlers.onSetGroupAvatar?.(avatarImage), { testId: 'group-avatar' }) : null}
        {items.canDownload && handlers.onDownload && files.length > 1 ? row(<Download size={16} />, `Tải xuống tất cả (${files.length} tệp)`, () => handlers.onDownload?.(files), { testId: 'download-all' }) : null}
        {items.editable ? row('✎', 'Sửa tin', handlers.onEdit, { testId: 'edit' }) : null}
        {(items.extra ?? []).map((extra) => (
          <button
            key={extra.id}
            type="button"
            role="menuitem"
            className={`${mx.item} ${extra.danger ? mx.danger : ''}`}
            disabled={Boolean(extra.disabled)}
            title={typeof extra.disabled === 'string' ? extra.disabled : undefined}
            onClick={choose(() => void extra.onSelect?.())}
            data-action={extra.id}
          >
            {extra.icon ? <span className={mx.itemIcon} aria-hidden="true">{extra.icon}</span> : null}
            <span>{extra.label}</span>
          </button>
        ))}
        {row('🗑', 'Xoá với tôi', handlers.onHide, { danger: true, testId: 'hide' })}
        {items.mine && !message.isDeleted && message.kind !== 'call'
          ? row('🗑', 'Thu hồi với mọi người', handlers.onRecall, { danger: true, disabled: !items.recallable, note: items.recallable ? undefined : 'Quá hạn', testId: 'recall' })
          : null}
        {items.mine && !message.isDeleted && !items.recallable ? <p className={mx.menuNote}>{recallWindowText(items.recallWindowMinutes)}.</p> : null}
      </div>
    </>
  );
}

/** Hộp xác nhận gọn (Xoá với tôi, Thu hồi với mọi người). */
function ConfirmBox({ title, text, confirm, danger, onConfirm, onClose }: { title: string; text: string; confirm: string; danger?: boolean; onConfirm: () => Promise<void>; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <Dialog label={title} onClose={onClose}>
      <div className={ui.stack} style={{ padding: '0 16px 16px' }}>
        <p style={{ margin: 0 }}>{text}</p>
        {error ? <p className={ui.err} role="alert">{error}</p> : null}
        <div className={ui.actions}>
          <button type="button" className={ui.btn} onClick={onClose}>Huỷ</button>
          <button
            type="button"
            className={`${ui.btn} ${danger ? ui.danger : ui.primary}`}
            disabled={busy}
            onClick={() => {
              setBusy(true);
              setError(undefined);
              void onConfirm()
                .then(onClose)
                .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không thực hiện được.'))
                .finally(() => setBusy(false));
            }}
          >
            {busy ? 'Đang xử lý…' : confirm}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

export interface MessageMenuConfig {
  readonly kind: 'customer' | 'staff';
  readonly meId: string;
  /** Nhóm đã giải tán: chỉ còn lưu, sao chép, đánh dấu chưa đọc, xoá với tôi. */
  readonly readOnly?: boolean;
  readonly canPost: boolean;
  readonly canPin: boolean;
  readonly canForward: boolean;
  readonly pinnedIds: ReadonlySet<string>;
  readonly editWindowMinutes?: number;
  readonly onReply: (message: ConnectMessageView, attachmentId?: string) => void;
  readonly onEdit: (message: ConnectMessageView) => void;
  readonly onForward: (message: ConnectMessageView) => void;
  readonly onPin: (message: ConnectMessageView, pin: boolean) => void;
  readonly onReact: (message: ConnectMessageView, reaction: ChatReaction | null) => void;
  readonly onRecall: (message: ConnectMessageView) => Promise<void>;
  /** Dữ liệu tin đổi (lưu, xoá với tôi): tải lại trang tin. */
  readonly onChanged: () => void;
  /** Vừa đánh dấu chưa đọc từ một tin (nơi dùng có thể đóng khung chat để dấu chưa đọc còn đó). */
  readonly onMarkedUnread?: (message: ConnectMessageView, unreadCount: number) => void;
  readonly onError: (text: string) => void;
  readonly onNotice?: (text: string) => void;
  /** Thay API (kiểm thử). */
  readonly api?: MessageActionsApi;
  /** Mục thêm theo từng tin (vd. "⚡ Biến thành…" của W5 ở khung chat nhân viên). */
  readonly extraItems?: (message: ConnectMessageView) => readonly ConnectMessageMenuExtraItem[];
  /** Tải MỘT tệp của tin về máy; có thì menu có "Tải xuống" / "Tải xuống tất cả (n tệp)" (từng tệp một, như chat nội bộ). */
  readonly onDownloadAttachment?: (attachment: ChatAttachmentView) => Promise<void>;
  /** Nhóm: đặt một ảnh của tin làm ảnh nhóm (người được đổi ảnh nhóm). */
  readonly onSetGroupAvatar?: (message: ConnectMessageView, attachment: ChatAttachmentView) => void;
}

/**
 * Menu thao tác tin của MỘT khung chat Connect (hai phía): mở bằng chuột phải / nút "…" (qua `MessageBubble.onOpenMenu`) hoặc nhấn giữ (`useLongPress`).
 * Lưu, xoá với tôi, chưa đọc gọi API thao tác tin; trả lời/ghim/chuyển tiếp/cảm xúc/sửa/thu hồi đi qua hàm sẵn có của khung chat.
 * Thời hạn thu hồi đọc từ `GET chat/message-settings` (lỗi thì dùng mặc định 15 phút; máy chủ luôn kiểm lại).
 */
export function useConnectMessageMenu(config: MessageMenuConfig) {
  const api = useMemo(() => config.api ?? messageActionsApi(config.kind), [config.api, config.kind]);
  const [state, setState] = useState<{ message: ConnectMessageView; anchor: MessageMenuAnchor } | null>(null);
  const [confirming, setConfirming] = useState<{ kind: 'hide' | 'recall'; message: ConnectMessageView } | null>(null);
  const [recall, setRecall] = useState<{ windowMinutes: number; late: boolean }>({ windowMinutes: DEFAULT_CONNECT_MESSAGE_SETTINGS.recallWindowMinutes, late: false });
  const cfg = useRef(config);
  cfg.current = config;
  useEffect(() => {
    let alive = true;
    void Promise.resolve()
      .then(() => api.settings())
      .then((value) => {
        if (alive && value) setRecall({ windowMinutes: value.recallWindowMinutes, late: 'canRecallLate' in value ? value.canRecallLate : false });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [api]);
  // Tin đang mở menu: đánh dấu hàng để vẽ viền như mẫu.
  useEffect(() => {
    if (!state || typeof document === 'undefined') return undefined;
    const id = state.message.id;
    const row = /^[\w-]+$/.test(id) ? document.querySelector(`[data-message-id="${id}"]`) : null;
    row?.setAttribute('data-menu-open', 'true');
    return () => row?.removeAttribute('data-menu-open');
  }, [state]);

  const open = useCallback((message: ConnectMessageView, anchor: MessageMenuAnchor) => {
    if (message.kind === 'system') return;
    setState({ message, anchor });
  }, []);
  const close = useCallback(() => setState(null), []);
  const fail = (cause: unknown, fallback: string) => cfg.current.onError(cause instanceof Error && cause.message ? cause.message : fallback);

  let element: ReactNode = null;
  if (state) {
    const { message, anchor } = state;
    const c = cfg.current;
    const mine = message.senderId.toLowerCase() === c.meId.toLowerCase();
    const myReaction = message.reactions.find((group) => group.userIds.some((id) => id.toLowerCase() === c.meId.toLowerCase()))?.reaction ?? null;
    const editWindow = c.editWindowMinutes ?? CHAT_EDIT_WINDOW_MINUTES;
    const items: ConnectMessageMenuItems = {
      message,
      mine,
      pinned: c.pinnedIds.has(message.id),
      myReaction,
      canReact: !c.readOnly && message.kind === 'text',
      canReply: !c.readOnly && c.canPost && message.kind !== 'call',
      canPin: !c.readOnly && c.canPin,
      canForward: c.canForward,
      editable: !c.readOnly && mine && !message.isDeleted && !message.sticker && message.kind === 'text' && Date.now() - Date.parse(message.createdAt) <= editWindow * 60_000,
      recallable: !c.readOnly && (recall.late || withinRecallWindow(message.createdAt, recall.windowMinutes)),
      recallWindowMinutes: recall.windowMinutes,
      extra: c.readOnly ? [] : (c.extraItems?.(message) ?? []),
      canDownload: Boolean(c.onDownloadAttachment),
      canSetGroupAvatar: !c.readOnly && Boolean(c.onSetGroupAvatar),
    };
    element = (
      <ConnectMessageMenu
        anchor={anchor}
        items={items}
        handlers={{
          onClose: close,
          onReact: (reaction) => c.onReact(message, reaction),
          onReply: () => c.onReply(message, anchor.attachmentId),
          onSave: (saved) =>
            void api
              .save(message.id, saved)
              .then(() => {
                c.onNotice?.(saved ? 'Đã lưu tin nhắn. Xem lại ở “Tin nhắn đã lưu”.' : 'Đã bỏ lưu tin nhắn.');
                c.onChanged();
              })
              .catch((cause: unknown) => fail(cause, 'Không lưu được tin nhắn.')),
          onPin: (pin) => c.onPin(message, pin),
          onForward: () => c.onForward(message),
          onMarkUnread: () =>
            void api
              .markUnread(message.id)
              .then((result) => {
                c.onNotice?.('Đã đánh dấu chưa đọc từ tin này.');
                c.onMarkedUnread?.(message, result.unreadCount);
              })
              .catch((cause: unknown) => fail(cause, 'Không đánh dấu chưa đọc được.')),
          onCopy: () => void navigator.clipboard?.writeText(message.body).catch(() => undefined),
          onEdit: () => c.onEdit(message),
          onHide: () => setConfirming({ kind: 'hide', message }),
          onRecall: () => setConfirming({ kind: 'recall', message }),
          onSetGroupAvatar: (attachment) => c.onSetGroupAvatar?.(message, attachment),
          onDownload: (files) => {
            const one = c.onDownloadAttachment;
            if (one) void downloadAttachments(files, one);
          },
        }}
      />
    );
  }
  const dialogs = confirming ? (
    confirming.kind === 'hide' ? (
      <ConfirmBox
        title="Xoá với tôi?"
        text="Tin nhắn chỉ bị xoá ở phía bạn. Người khác trong cuộc trò chuyện vẫn thấy tin này."
        confirm="Xoá với tôi"
        danger
        onClose={() => setConfirming(null)}
        onConfirm={async () => {
          await api.hide(confirming.message.id);
          cfg.current.onChanged();
        }}
      />
    ) : (
      <ConfirmBox
        title="Thu hồi với mọi người?"
        text={`Mọi người sẽ thấy “Tin nhắn đã bị thu hồi” thay cho nội dung và tệp của tin này. ${recallWindowText(recall.windowMinutes)}.`}
        confirm="Thu hồi"
        danger
        onClose={() => setConfirming(null)}
        onConfirm={() => cfg.current.onRecall(confirming.message)}
      />
    )
  ) : null;
  return {
    open,
    close,
    /** Thời hạn thu hồi hiện hành (phút; 0 = không giới hạn) và có quyền thu hồi quá hạn không. */
    recall,
    element: (
      <>
        {element}
        {dialogs}
      </>
    ),
  };
}
