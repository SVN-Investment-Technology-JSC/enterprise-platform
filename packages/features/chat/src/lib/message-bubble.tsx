'use client';

import {
  CHAT_EDIT_WINDOW_MINUTES,
  CHAT_MENTION_ALL_ID,
  CHAT_REACTIONS,
  CHAT_REACTION_LABELS,
  type ChatAttachmentView,
  type ChatMessageView,
  type ChatReaction,
  type ChatReplyAttachment,
  type ChatReplyPreview,
} from '@enterprise-platform/contracts-chat';
import { Popconfirm } from '@enterprise-platform/shared-ui';
import { addContextMenuSection, isContextMenuRootActive } from '@enterprise-platform/shared-ui/context-menu';
import { AlertCircle, Check, CheckCheck, Clock, CornerUpLeft, Heart, MoreHorizontal, Pencil, Pin, SmilePlus, Trash2 } from 'lucide-react';
import { Fragment, memo, useMemo, useState, type MouseEvent, type ReactNode } from 'react';
import { MessageAttachments, ReplyThumb, type SetGroupAvatar } from './attachments';
import { downloadAttachments } from './download-attachments';
import styles2 from './emoji-sticker.module.scss';
import { LocationCard } from './location/location-card';
import { NasLinkCard } from './nas-link-card';
import { parseNasLink } from './nas-link';
import { typedTextOfLocationMessage } from './location/location-model';
import { useMeetingOpener } from './call/call-button';
import { meetingCodeFromHref } from './call/meeting-link';
import { canEdit, clockTime, replyQuoteLine, splitBody, type DeliveryStatus, type NameOf } from './chat-model';
import styles from './chat.module.scss';
import { DeleteConversationDialog } from './conversation-dialogs';
import { ConversationMenu } from './conversation-menu';
import type { MenuItemSpec } from './conversation-prefs';
import { FILLED_REACTIONS, QUICK_REACTION, REACTION_ICONS } from './reaction-icons';
import { StickerMessage } from './stickers/sticker-message';
import { UserAvatar } from './user-avatar';

/** Biểu tượng tim đầy của nút thả tim nhanh (đặt tên PascalCase để dùng như thành phần JSX). */
const QuickReactionIcon = REACTION_ICONS[QUICK_REACTION];

export interface BubbleProps {
  readonly message: ChatMessageView;
  readonly me: string;
  readonly mine: boolean;
  readonly first: boolean;
  readonly last: boolean;
  readonly showSender: boolean;
  readonly nameOf: NameOf;
  /**
   * Tên THẬT để dò "@Họ Tên" trong nội dung tin. `nameOf` trả "Bạn" cho chính mình nên người khác tag mình ("@Hồ Thọ") không
   * khớp và hiện như chữ thường; bỏ trống thì dùng `nameOf`.
   */
  readonly mentionNameOf?: NameOf;
  /** Trạng thái gửi (chỉ cho tin cuối của mình). */
  readonly status?: DeliveryStatus;
  /**
   * Chỉ xem (ví dụ nhóm khách đã giải tán): không thả cảm xúc, trả lời, sửa, thu hồi, ghim; menu chỉ còn sao chép, chuyển tiếp, tải xuống.
   * Vắng là như cũ.
   */
  readonly readOnly?: boolean;
  /** Trả lời tin; `attachmentId` là ảnh/tệp cụ thể được chọn (một ảnh trong album), vắng là cả tin. */
  readonly onReply: (message: ChatMessageView, attachmentId?: string) => void;
  readonly onEdit: (message: ChatMessageView) => void;
  readonly onRecall: (message: ChatMessageView) => void;
  readonly onReact: (message: ChatMessageView, reaction: ChatReaction | null) => void;
  readonly onRetry?: () => void;
  /** Bấm trích dẫn: tới tin gốc; `attachmentId` là ảnh được trả lời (để làm nổi đúng ảnh đó trong album). */
  readonly onJump?: (messageId: string, attachmentId?: string) => void;
  /**
   * URL ảnh thu nhỏ trong trích dẫn (ảnh được trả lời). Mặc định tệp chat nội bộ; Connect truyền đường lấy tệp của mình. Trao đổi công việc
   * không có ảnh trong trích dẫn nên không cần.
   */
  readonly replyThumbUrl?: (attachment: ChatReplyAttachment) => Promise<string>;
  /**
   * Cho trả lời từng ảnh/tệp ("Trả lời ảnh này" trong menu chuột phải khi trỏ vào một ảnh của tin nhiều tệp). Mặc định bật khi bong bóng tự
   * vẽ tệp (chat nội bộ); nơi tự vẽ tệp (`renderAttachments`) bật khi nơi đó gửi được ảnh được chọn (Connect), trao đổi công việc thì không.
   */
  readonly replyPerAttachment?: boolean;
  /** Chỉ có ở nhóm: "Đặt làm ảnh nhóm" khi xem ảnh lớn. */
  readonly onSetGroupAvatar?: SetGroupAvatar;
  /**
   * `recall` (chat nội bộ): xoá thì còn dòng "Tin nhắn đã được thu hồi". `delete` (trao đổi công việc): xoá là biến mất luôn,
   * không để lại dòng nào.
   */
  readonly deleteMode?: 'recall' | 'delete';
  /** Cửa sổ sửa tin (phút); mặc định theo chat nội bộ. */
  readonly editWindowMinutes?: number;
  /** Thay cách hiện tệp đính kèm (trao đổi công việc: tệp là tài liệu của Workspace, không phải tệp chat). */
  readonly renderAttachments?: (message: ChatMessageView, pending: boolean) => ReactNode;
  /** Có ít nhất một trong ba (sao chép, chuyển tiếp, ghim) thì hiện nút "…" và menu chuột phải của tin. */
  readonly onCopy?: (message: ChatMessageView) => void;
  readonly onForward?: (message: ChatMessageView) => void;
  readonly onPin?: (message: ChatMessageView, pin: boolean) => void;
  readonly onCreateTask?: (message: ChatMessageView) => void;
  /**
   * Tải MỘT tệp/ảnh của tin về máy (đúng đường của nút "Tải về" trong khung xem). Có thì tin có tệp đính kèm sẽ có mục "Tải xuống" (và
   * "Tải xuống tất cả (N tệp)" khi nhiều tệp) trong menu; lỗi thì ném ra để hiện thông báo.
   */
  readonly onDownloadAttachment?: (attachment: ChatAttachmentView) => Promise<void>;
  /** Bấm avatar hoặc tên người gửi (người khác) để nhắn riêng 1-1 với họ; vắng thì avatar không bấm được. */
  readonly onOpenDirect?: (userId: string) => void;
  /** Mục thêm vào menu chuột phải của tin (ví dụ "Nhắc về tin này"); đặt sau các mục chuẩn, trước mục xoá. */
  readonly extraMenuItems?: (message: ChatMessageView) => MenuItemSpec[];
  /** Tin đang được ghim ở đầu cuộc. */
  readonly pinned?: boolean;
  /** Ảnh người gửi do nơi dùng tự dựng (vd. khách của ERP Connect không có trong danh bạ nhân viên); trả `undefined` hoặc bỏ trống: ảnh đại diện nhân viên như cũ. */
  readonly renderAvatar?: (senderId: string) => ReactNode;
  /** Ảnh nhỏ của người đã xem ở dòng "Đã xem" do nơi dùng tự dựng (cổng khách không có danh bạ nhân viên); vắng: ảnh đại diện nhân viên như cũ. */
  readonly renderReaderAvatar?: (userId: string) => ReactNode;
  /**
   * Nơi dùng tự vẽ menu thao tác của tin (ERP Connect: menu nhấn giữ theo mẫu). Có thì chuột phải, phím Menu và nút "…" gọi hàm này với toạ độ mở menu
   * thay cho menu có sẵn (kể cả khi có menu chuột phải chung của ứng dụng). Vắng là như cũ.
   */
  readonly onOpenMenu?: (message: ChatMessageView, anchor: { readonly x: number; readonly y: number; readonly attachmentId?: string }) => void;
  /** Chữ thay cho tin đã thu hồi (mẫu Connect: "Tin nhắn đã bị thu hồi"); vắng là chữ của chat nội bộ. */
  readonly recalledText?: { readonly mine: string; readonly theirs: string };
  /** `false`: ẩn nút thu hồi nhanh (thùng rác) và mục thu hồi của menu có sẵn (ví dụ quá thời hạn thu hồi). Vắng là như cũ. */
  readonly canRemove?: boolean;
  /** Dòng giờ + trạng thái ngay trong bong bóng ("10:42 ✔✔ Đã xem", mẫu Connect); vắng thì không có. So theo nội dung. */
  readonly receipt?: { readonly text: string; readonly title?: string; readonly state?: 'sent' | 'delivered' | 'seen' };
}

/**
 * Link họp (`/meet/<mã>`) dán trong chat: bấm mở cuộc họp bằng cửa sổ riêng của web (hoặc ngay trong khung chat ở trợ lý máy tính, nơi không có
 * popup; không đẩy ra trình duyệt). Trang không có tính năng họp thì là link thường, mở thẻ mới tới `/meet/<mã>`.
 */
function MeetingLink({ code, href, text }: { code: string; href: string; text: string }) {
  const opener = useMeetingOpener();
  return (
    <a
      className={styles.messageLink}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title="Vào cuộc họp"
      onClick={(event) => {
        if (!opener) return;
        event.preventDefault();
        opener.open(code);
      }}
    >
      {text}
    </a>
  );
}

function Body({ message, me, nameOf }: { message: ChatMessageView; me: string; nameOf: NameOf }): ReactNode {
  const segments = splitBody(
    message.body,
    message.mentions.map((id) => ({ id, name: nameOf(id) })),
  );
  return segments.map((segment, index) => {
    if (segment.kind === 'mention') {
      const isAll = segment.userId === CHAT_MENTION_ALL_ID;
      const isMe = segment.userId.toLowerCase() === me.toLowerCase();
      return (
        <span
          key={index}
          className={isAll ? `${styles.mention} ${styles.mentionAll}` : isMe ? `${styles.mention} ${styles.mentionMe}` : styles.mention}
          title={isAll ? 'Nhắc tất cả mọi người trong nhóm' : undefined}
        >
          {segment.text}
        </span>
      );
    }
    if (segment.kind === 'link') {
      const meetingCode = typeof window === 'undefined' ? null : meetingCodeFromHref(segment.href, window.location.origin);
      if (meetingCode) return <MeetingLink key={index} code={meetingCode} href={segment.href} text={segment.text} />;
      // Liên kết Kho NAS của chính ERP này: thẻ gọn (tên, loại, đường dẫn); tin vẫn lưu nguyên URL.
      const nasTarget = typeof window === 'undefined' ? undefined : parseNasLink(segment.href, window.location.origin);
      if (nasTarget) return <NasLinkCard key={index} href={segment.href} target={nasTarget} />;
      return (
        <a key={index} className={styles.messageLink} href={segment.href} target="_blank" rel="noopener noreferrer">
          {segment.text}
        </a>
      );
    }
    return <span key={index}>{segment.text}</span>;
  });
}

function StatusLine({ status, nameOf, onRetry, renderReader }: { status: DeliveryStatus; nameOf: NameOf; onRetry?: () => void; renderReader?: (userId: string) => ReactNode }) {
  if (status.kind === 'sending')
    return (
      <span className={styles.status}>
        <Clock aria-hidden="true" /> Đang gửi
      </span>
    );
  if (status.kind === 'failed')
    return (
      <span className={`${styles.status} ${styles.statusFailed}`}>
        <AlertCircle aria-hidden="true" /> Gửi lỗi.{' '}
        {onRetry ? (
          <button type="button" className={styles.linkButton} onClick={onRetry}>
            Gửi lại
          </button>
        ) : null}
      </span>
    );
  if (status.kind === 'sent')
    return (
      <span className={styles.status}>
        <Check aria-hidden="true" /> Đã gửi
      </span>
    );
  if (status.kind === 'delivered')
    return (
      <span className={styles.status}>
        <CheckCheck aria-hidden="true" /> Đã nhận
      </span>
    );
  const names = status.readers.map(nameOf);
  return (
    <span className={styles.status} title={`Đã xem: ${names.join(', ')}`}>
      Đã xem
      <span className={styles.readers}>
        {status.readers.slice(0, 4).map((userId) =>
          renderReader ? <Fragment key={userId}>{renderReader(userId)}</Fragment> : <UserAvatar key={userId} userId={userId} size={16} />,
        )}
      </span>
      {status.readers.length > 4 ? `+${status.readers.length - 4}` : null}
    </span>
  );
}

/**
 * Trích dẫn tin gốc trong tin trả lời (như Zalo). Tin gốc có ảnh/tệp: ảnh thu nhỏ đúng ảnh được trả lời (tệp: biểu tượng) bên trái, tên
 * người gửi và "Ảnh 2/5" / tên tệp (kèm chữ của tin nếu có) bên phải. Tin chữ: "Tên: chữ" như cũ. Bấm: tới tin gốc, làm nổi đúng ảnh đó.
 */
function ReplyQuote({
  reply,
  nameOf,
  onJump,
  thumbUrl,
}: {
  reply: ChatReplyPreview;
  nameOf: NameOf;
  onJump?: (messageId: string, attachmentId?: string) => void;
  thumbUrl?: (attachment: ChatReplyAttachment) => Promise<string>;
}) {
  const attachment = reply.isDeleted ? null : (reply.attachment ?? null);
  const line = replyQuoteLine(reply);
  if (!attachment) {
    return (
      <button type="button" className={styles.quote} onClick={() => onJump?.(reply.id)}>
        <strong>{nameOf(reply.senderId)}</strong>
        {': '}
        {line}
      </button>
    );
  }
  return (
    <button
      type="button"
      className={`${styles.quote} ${styles.quoteMedia}`}
      title={`${nameOf(reply.senderId)}: ${line}`}
      onClick={() => onJump?.(reply.id, attachment.id)}
    >
      <ReplyThumb attachment={attachment} {...(thumbUrl ? { resolveUrl: thumbUrl } : {})} />
      <span className={styles.quoteBody}>
        <strong className={styles.quoteName}>{nameOf(reply.senderId)}</strong>
        <span className={styles.quoteLine}>{line}</span>
      </span>
    </button>
  );
}

/** Mã tệp/ảnh đính kèm dưới con trỏ chuột phải (ô ảnh, thẻ tệp mang `data-attachment-id`); ngoài tệp thì `undefined`. */
function attachmentIdAt(target: EventTarget | null): string | undefined {
  return target instanceof Element ? (target.closest('[data-attachment-id]')?.getAttribute('data-attachment-id') ?? undefined) : undefined;
}

function BubbleImpl(props: BubbleProps) {
  const { message, me, mine, first, last, showSender, nameOf, status } = props;
  const [picking, setPicking] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; attachmentId?: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const deleteMode = props.deleteMode ?? 'recall';
  const recalled = message.isDeleted;
  const myReaction = message.reactions.find((group) => group.userIds.some((id) => id.toLowerCase() === me.toLowerCase()))?.reaction;
  const imagesOnly = !recalled && !message.body && message.attachments.length > 0 && message.attachments.every((a) => a.isImage) && !message.replyTo;
  const sticker = recalled ? undefined : message.sticker;
  const editable = mine && !recalled && !sticker && canEdit(message, props.editWindowMinutes ?? CHAT_EDIT_WINDOW_MINUTES);
  const pending = status?.kind === 'sending' || status?.kind === 'failed';
  const canReact = !recalled && !pending && !props.readOnly;
  // Thả nhanh (nút tim, bấm đúp): đang thả đúng cảm xúc đó thì bỏ, không thì đổi sang nó.
  const quickReact = () => props.onReact(message, myReaction === QUICK_REACTION ? null : QUICK_REACTION);
  const iconClass = (reaction: ChatReaction) =>
    [styles[`reaction-${reaction}`], FILLED_REACTIONS.has(reaction) ? styles.reactionFilled : ''].filter(Boolean).join(' ');
  // Menu chuột phải (và nút "…") luôn có cho tin đã gửi: thao tác nào chưa có hàm xử lý thì không hiện mục đó.
  const hasMenu = true;
  const removeLabel = deleteMode === 'delete' ? 'Xoá tin nhắn' : 'Thu hồi';
  const removable = mine && props.canRemove !== false;
  const replyPerAttachment = props.replyPerAttachment ?? !props.renderAttachments;

  /**
   * Menu "…" và chuột phải: mọi thao tác của tin (nhanh ở thanh công cụ, đủ ở đây). `attachmentId`: tệp/ảnh đang trỏ chuột phải vào
   * (nếu có) để "Tải xuống" tải đúng tệp đó; không trỏ vào tệp nào mà tin nhiều tệp thì chỉ có "Tải xuống tất cả".
   */
  const menuItemsFor = useMemo(() => (attachmentId?: string): MenuItemSpec[] => {
    const items: MenuItemSpec[] = [
      {
        id: 'react',
        label: 'Thả cảm xúc',
        children: CHAT_REACTIONS.map((reaction) => ({
          id: `react-${reaction}`,
          label: CHAT_REACTION_LABELS[reaction],
          note: reaction === myReaction ? 'Đã chọn' : undefined,
          onSelect: () => props.onReact(message, reaction === myReaction ? null : reaction),
        })),
      },
      { id: 'reply', label: 'Trả lời', onSelect: () => props.onReply(message) },
    ];
    // Trỏ chuột phải ĐÚNG vào một ảnh/tệp của tin nhiều tệp (album): trả lời riêng ảnh đó (trích dẫn hiện đúng ảnh, "Ảnh 2/5").
    const pointedFile = replyPerAttachment && message.attachments.length > 1 ? message.attachments.find((file) => file.id === attachmentId) : undefined;
    if (pointedFile) {
      items.push({
        id: 'reply-attachment',
        label: pointedFile.isImage ? 'Trả lời ảnh này' : 'Trả lời tệp này',
        onSelect: () => props.onReply(message, pointedFile.id),
      });
    }
    if (props.onCopy && message.body && !message.sticker) items.push({ id: 'copy', label: 'Sao chép nội dung', onSelect: () => props.onCopy?.(message) });
    if (props.onForward) items.push({ id: 'forward', label: 'Chuyển tiếp', onSelect: () => props.onForward?.(message) });
    const download = props.onDownloadAttachment;
    const files = message.attachments;
    if (download && files.length > 0 && !message.isDeleted) {
      const pointed = files.length > 1 ? files.find((file) => file.id === attachmentId) : files[0];
      if (pointed) items.push({ id: 'download', label: 'Tải xuống', onSelect: () => void downloadAttachments([pointed], download) });
      if (files.length > 1) items.push({ id: 'download-all', label: `Tải xuống tất cả (${files.length} tệp)`, onSelect: () => void downloadAttachments(files, download) });
    }
    if (props.onPin) {
      items.push({
        id: 'pin',
        label: props.pinned ? 'Bỏ ghim tin nhắn' : 'Ghim tin nhắn',
        onSelect: () => props.onPin?.(message, !props.pinned),
      });
    }
    if (props.onCreateTask && message.kind === 'text' && message.body && !message.sticker)
      items.push({ id: 'task', label: 'Tạo việc', onSelect: () => props.onCreateTask?.(message) });
    if (editable) items.push({ id: 'edit', label: 'Sửa tin', onSelect: () => props.onEdit(message) });
    items.push(...(props.extraMenuItems?.(message) ?? []));
    if (removable) items.push({ id: 'remove', label: removeLabel, danger: true, separatorBefore: true, onSelect: () => setConfirming(true) });
    return props.readOnly ? items.filter((item) => READ_ONLY_MENU_ITEMS.has(item.id)) : items;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- các hàm xử lý do nơi dùng truyền vào, đổi theo mỗi lần vẽ
  }, [message, props.pinned, props.readOnly, props.onCopy, props.onForward, props.onPin, props.onCreateTask, props.onDownloadAttachment, props.extraMenuItems, myReaction, editable, removable, removeLabel, replyPerAttachment]);
  const openMenu = (event: MouseEvent<HTMLElement>) => {
    if (!hasMenu || recalled || pending) return;
    // Nơi dùng tự vẽ menu (Connect): mở đúng chỗ, không qua menu chung; chữ đang bôi đen thì để trình duyệt hiện menu sao chép.
    if (props.onOpenMenu) {
      if (event.type === 'contextmenu' && window.getSelection()?.toString()) return;
      event.preventDefault();
      const keyboard = event.type === 'contextmenu' && event.clientX === 0 && event.clientY === 0;
      const rect = event.type === 'contextmenu' && !keyboard ? null : event.currentTarget.getBoundingClientRect();
      props.onOpenMenu(message, rect ? { x: rect.left + (keyboard ? 24 : 0), y: rect.bottom + 4 } : { x: event.clientX, y: event.clientY, attachmentId: attachmentIdAt(event.target) });
      return;
    }
    // Có menu chung của ứng dụng: góp mục của tin vào đó; chữ đang bôi đen thì menu chung tự có "Sao chép" đứng đầu.
    if (event.type === 'contextmenu' && isContextMenuRootActive()) {
      addContextMenuSection(event, () => ({ id: 'message', title: 'Tin nhắn', items: menuItemsFor(attachmentIdAt(event.target)) }));
      return;
    }
    // Đang bôi đen chữ thì để trình duyệt hiện menu sao chép của nó.
    if (event.type === 'contextmenu' && window.getSelection()?.toString()) return;
    event.preventDefault();
    // Nút "…" và phím Menu / Shift+F10 (sự kiện không có toạ độ chuột) mở ngay dưới tin; chuột phải mở tại con trỏ.
    const keyboard = event.type === 'contextmenu' && event.clientX === 0 && event.clientY === 0;
    const rect = event.type === 'contextmenu' && !keyboard ? null : event.currentTarget.getBoundingClientRect();
    setMenu(rect ? { x: rect.left + (keyboard ? 24 : 0), y: rect.bottom + 4 } : { x: event.clientX, y: event.clientY, attachmentId: attachmentIdAt(event.target) });
  };

  return (
    <div
      className={[styles.row, first ? styles.rowFirst : '', mine ? styles.rowMine : ''].filter(Boolean).join(' ')}
      data-message-id={message.id}
      onContextMenu={hasMenu ? openMenu : undefined}
    >
      {mine ? null : (
        <div className={styles.avatarSlot}>
          {last ? (
            props.onOpenDirect ? (
              <button
                type="button"
                className={styles.avatarButton}
                title={`Nhắn tin riêng với ${nameOf(message.senderId)}`}
                aria-label={`Nhắn tin riêng với ${nameOf(message.senderId)}`}
                onClick={() => props.onOpenDirect?.(message.senderId)}
              >
                {props.renderAvatar?.(message.senderId) ?? <UserAvatar userId={message.senderId} size={30} />}
              </button>
            ) : (
              (props.renderAvatar?.(message.senderId) ?? <UserAvatar userId={message.senderId} size={30} />)
            )
          ) : null}
        </div>
      )}
      <div className={styles.stack}>
        {showSender && first && !mine ? (
          props.onOpenDirect ? (
            <button
              type="button"
              className={`${styles.senderName} ${styles.senderNameButton}`}
              title={`Nhắn tin riêng với ${nameOf(message.senderId)}`}
              onClick={() => props.onOpenDirect?.(message.senderId)}
            >
              {nameOf(message.senderId)}
            </button>
          ) : (
            <span className={styles.senderName}>{nameOf(message.senderId)}</span>
          )
        ) : null}
        {props.pinned && !recalled ? (
          <span className={styles.pinnedMark}>
            <Pin aria-hidden="true" /> Đã ghim
          </span>
        ) : null}
        <div
          className={[
            styles.bubble,
            mine && !recalled ? styles.bubbleMine : '',
            recalled ? styles.bubbleRecalled : '',
            imagesOnly ? styles.bubbleImagesOnly : '',
            sticker ? styles2.stickerBubble : '',
          ]
            .filter(Boolean)
            .join(' ')}
          title={clockTime(message.createdAt)}
          onDoubleClick={(event) => {
            if (!canReact) return;
            event.preventDefault();
            window.getSelection()?.removeAllRanges();
            quickReact();
          }}
        >
          {recalled ? (
            mine ? (props.recalledText?.mine ?? 'Bạn đã thu hồi một tin nhắn') : (props.recalledText?.theirs ?? 'Tin nhắn đã được thu hồi')
          ) : (
            <>
              {message.replyTo ? <ReplyQuote reply={message.replyTo} nameOf={nameOf} onJump={props.onJump} thumbUrl={props.replyThumbUrl} /> : null}
              {sticker ? (
                <StickerMessage stickerId={sticker} mine={mine} createdAt={message.createdAt} />
              ) : message.location ? (
                <>
                  {typedTextOfLocationMessage(message.body) ? <div>{typedTextOfLocationMessage(message.body)}</div> : null}
                  <LocationCard message={message} mine={mine} />
                </>
              ) : message.body ? (
                <Body message={message} me={me} nameOf={props.mentionNameOf ?? nameOf} />
              ) : null}
              {message.isEdited ? <span className={styles.edited}>(đã sửa)</span> : null}
              {props.renderAttachments ? (
                props.renderAttachments(message, Boolean(pending))
              ) : (
                <MessageAttachments
                  attachments={message.attachments}
                  {...(pending ? {} : { source: { conversationId: message.conversationId, messageId: message.id, senderId: message.senderId, createdAt: message.createdAt, nameOf } })}
                  onSetGroupAvatar={pending ? undefined : props.onSetGroupAvatar}
                  {...(pending || props.readOnly ? {} : { onReply: (attachment?: ChatAttachmentView) => props.onReply(message, attachment?.id) })}
                  {...(!pending && props.onForward ? { onForward: () => props.onForward?.(message) } : {})}
                  {...(!pending && props.onJump ? { onShowMessage: props.onJump } : {})}
                />
              )}
              {props.receipt ? (
                <span className={styles.receipt} title={props.receipt.title} data-receipt={props.receipt.state}>
                  {props.receipt.text}
                </span>
              ) : null}
            </>
          )}
        </div>
        {!recalled && message.reactions.length > 0 ? (
          <div className={styles.reactions}>
            {message.reactions.map((group) => {
              const Icon = REACTION_ICONS[group.reaction];
              const minePicked = group.reaction === myReaction;
              return (
                <button
                  key={group.reaction}
                  type="button"
                  className={minePicked ? `${styles.reactionChip} ${styles.reactionChipMine}` : styles.reactionChip}
                  title={`${CHAT_REACTION_LABELS[group.reaction]}: ${group.userIds.map(nameOf).join(', ')}`}
                  disabled={props.readOnly}
                  onClick={() => props.onReact(message, minePicked ? null : group.reaction)}
                >
                  <Icon aria-hidden="true" className={iconClass(group.reaction)} />
                  {group.userIds.length}
                </button>
              );
            })}
          </div>
        ) : null}
        {status ? <StatusLine status={status} nameOf={nameOf} onRetry={props.onRetry} renderReader={props.renderReaderAvatar} /> : null}
      </div>

      {!recalled && !pending ? (
        <div className={`${styles.tools} ${mine ? styles.toolsMine : styles.toolsTheirs}`}>
          {props.readOnly ? null : (
            <>
              <button
                type="button"
                className={myReaction === QUICK_REACTION ? `${styles.iconButton} ${styles.quickReactOn}` : styles.iconButton}
                aria-label={myReaction === QUICK_REACTION ? 'Bỏ thả tim' : 'Thả tim'}
                title={myReaction === QUICK_REACTION ? 'Bỏ thả tim' : 'Thả tim'}
                onClick={quickReact}
              >
                {myReaction === QUICK_REACTION ? <QuickReactionIcon aria-hidden="true" /> : <Heart aria-hidden="true" />}
              </button>
              <button type="button" className={styles.iconButton} aria-label="Thả cảm xúc" title="Thả cảm xúc khác" onClick={() => setPicking((value) => !value)}>
                <SmilePlus aria-hidden="true" />
              </button>
              <button type="button" className={styles.iconButton} aria-label="Trả lời" title="Trả lời" onClick={() => props.onReply(message)}>
                <CornerUpLeft aria-hidden="true" />
              </button>
              {editable ? (
                <button type="button" className={styles.iconButton} aria-label="Sửa tin" title="Sửa tin" onClick={() => props.onEdit(message)}>
                  <Pencil aria-hidden="true" />
                </button>
              ) : null}
              {removable ? (
                <Popconfirm
                  title={deleteMode === 'delete' ? 'Xoá tin nhắn này?' : 'Thu hồi tin nhắn?'}
                  description={
                    deleteMode === 'delete'
                      ? 'Tin sẽ biến mất với mọi người.'
                      : 'Mọi người trong cuộc trò chuyện sẽ không còn thấy nội dung và tệp của tin này.'
                  }
                  okText={deleteMode === 'delete' ? 'Xoá' : 'Thu hồi'}
                  okType="danger"
                  placement="top"
                  onConfirm={() => props.onRecall(message)}
                >
                  <button
                    type="button"
                    className={styles.iconButton}
                    aria-label={deleteMode === 'delete' ? 'Xoá tin' : 'Thu hồi'}
                    title={deleteMode === 'delete' ? 'Xoá tin' : 'Thu hồi'}
                  >
                    <Trash2 aria-hidden="true" />
                  </button>
                </Popconfirm>
              ) : null}
            </>
          )}
          {hasMenu ? (
            <button type="button" className={styles.iconButton} aria-label="Thêm" title="Thêm" aria-haspopup="menu" onClick={openMenu}>
              <MoreHorizontal aria-hidden="true" />
            </button>
          ) : null}
        </div>
      ) : null}

      {menu ? <ConversationMenu x={menu.x} y={menu.y} items={menuItemsFor(menu.attachmentId)} label="Thao tác với tin nhắn" onClose={() => setMenu(null)} /> : null}
      {confirming ? (
        <DeleteConversationDialog
          title={deleteMode === 'delete' ? 'Xoá tin nhắn này?' : 'Thu hồi tin nhắn?'}
          name={message.body ? message.body.slice(0, 120) : 'Tin nhắn có tệp đính kèm'}
          description={
            deleteMode === 'delete'
              ? 'Tin sẽ biến mất với mọi người.'
              : 'Mọi người trong cuộc trò chuyện sẽ không còn thấy nội dung và tệp của tin này.'
          }
          confirmLabel={deleteMode === 'delete' ? 'Xoá' : 'Thu hồi'}
          busyLabel={deleteMode === 'delete' ? 'Đang xoá…' : 'Đang thu hồi…'}
          errorFallback={deleteMode === 'delete' ? 'Không xoá được tin nhắn.' : 'Không thu hồi được tin nhắn.'}
          onConfirm={async () => {
            await props.onRecall(message);
          }}
          onClose={() => setConfirming(false)}
        />
      ) : null}

      {picking ? (
        <div className={styles.reactionPicker} style={mine ? { right: 4 } : { left: 44 }} role="menu" aria-label="Chọn cảm xúc" onMouseLeave={() => setPicking(false)}>
          {CHAT_REACTIONS.map((reaction) => {
            const Icon = REACTION_ICONS[reaction];
            return (
              <button
                key={reaction}
                type="button"
                role="menuitem"
                className={styles.reactionOption}
                aria-label={CHAT_REACTION_LABELS[reaction]}
                title={CHAT_REACTION_LABELS[reaction]}
                onClick={() => {
                  setPicking(false);
                  props.onReact(message, reaction === myReaction ? null : reaction);
                }}
              >
                <Icon aria-hidden="true" className={iconClass(reaction)} />
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

/** Mục menu còn lại khi bong bóng chỉ xem (`readOnly`). */
const READ_ONLY_MENU_ITEMS = new Set(['copy', 'forward', 'download', 'download-all']);

/** Props là hàm xử lý/vẽ thêm: so theo "có hay không" (xem {@link bubblePropsEqual}). */
const HANDLER_PROPS = new Set<keyof BubbleProps>([
  'onReply', 'onEdit', 'onRecall', 'onReact', 'onRetry', 'onJump', 'onSetGroupAvatar', 'onCopy', 'onForward', 'onPin', 'onCreateTask',
  'onDownloadAttachment', 'onOpenDirect', 'extraMenuItems', 'renderAttachments', 'renderReaderAvatar', 'replyThumbUrl', 'onOpenMenu',
]);

/**
 * So sánh props để `memo` thật sự có tác dụng. Nơi dùng thường truyền hàm mới ở mỗi lần vẽ (`onReply={(t) => ...}`) nên so theo
 * tham chiếu thì mọi bong bóng vẽ lại mỗi lần có tin mới, đang nhập hay đổi trạng thái gửi; với dải tin dài là hàng trăm lần vẽ.
 * Quy ước: các hàm xử lý chỉ được dùng trạng thái ổn định (setState, API, ref), nên hai lần vẽ cùng "có hàm" là như nhau.
 * `nameOf` (phụ thuộc danh bạ, đổi khi danh bạ tải xong) so theo tham chiếu; `status` so theo nội dung.
 */
export function bubblePropsEqual(prev: BubbleProps, next: BubbleProps): boolean {
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]) as Set<keyof BubbleProps>;
  for (const key of keys) {
    const a = prev[key];
    const b = next[key];
    if (HANDLER_PROPS.has(key)) {
      if ((a === undefined) !== (b === undefined)) return false;
      continue;
    }
    if (key === 'status' || key === 'receipt' || key === 'recalledText') {
      if (JSON.stringify(a) !== JSON.stringify(b)) return false;
      continue;
    }
    if (!Object.is(a, b)) return false;
  }
  return true;
}

export const MessageBubble = memo(BubbleImpl, bubblePropsEqual);
