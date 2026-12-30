'use client';

import {
  CHAT_MENTION_ALL_ID,
  CHAT_REACTIONS,
  CHAT_REACTION_LABELS,
  type ChatAttachmentView,
  type ChatMessageView,
  type ChatReaction,
  type ChatReplyAttachment,
  type ChatReplyPreview,
} from '@enterprise-platform/contracts-chat';
import { AlertCircle, Check, Clock, CornerUpLeft, Forward, Heart, MoreHorizontal, Pin, SmilePlus } from 'lucide-react';
import { Fragment, memo, useState, type MouseEvent, type ReactNode } from 'react';
import { MessageAttachments, ReplyThumb, type SetGroupAvatar } from './attachments';
import styles2 from './emoji-sticker.module.scss';
import { LocationCard } from './location/location-card';
import { NasLinkCard } from './nas-link-card';
import { parseNasLink } from './nas-link';
import { typedTextOfLocationMessage } from './location/location-model';
import { useMeetingOpener } from './call/call-button';
import { meetingCodeFromHref } from './call/meeting-link';
import { clockTime, replyQuoteLine, splitBody, type DeliveryStatus, type NameOf } from './chat-model';
import styles from './chat.module.scss';
import type { MessageMenuAnchor } from './message-action-menu';
import { FILLED_REACTIONS, QUICK_REACTION, REACTION_ICONS } from './reaction-icons';
import { StickerMessage } from './stickers/sticker-message';
import { UserAvatar } from './user-avatar';

/** Biểu tượng tim đầy của nút thả tim nhanh (đặt tên PascalCase để dùng như thành phần JSX). */
const QuickReactionIcon = REACTION_ICONS[QUICK_REACTION];

/** Lý do tin không còn nội dung: thu hồi (mặc định), bị quản trị gỡ (kiểm duyệt), tự xoá (quá hạn tự xoá của chat khách). */
export type RemovedKind = 'recalled' | 'moderated' | 'autoDeleted';

/** Chữ thay cho tin không còn nội dung (chuẩn thao tác chat, mục 3): cùng một câu ở mọi khung chat. */
export function removedMessageText(kind: RemovedKind, mine: boolean): string {
  if (kind === 'moderated') return 'Tin nhắn đã bị gỡ';
  if (kind === 'autoDeleted') return 'Tin nhắn đã tự xoá';
  return mine ? 'Bạn đã thu hồi một tin nhắn' : 'Tin nhắn đã được thu hồi';
}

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
  /** Trạng thái tin của mình (chỉ truyền cho tin cuối của mình và tin đang gửi / gửi lỗi): dòng "Đang gửi / Gửi lỗi · Gửi lại / Đã gửi / Đã nhận / Đã xem". */
  readonly status?: DeliveryStatus;
  /** Chỉ xem (nhóm đã giải tán, bị khoá): không thả cảm xúc, trả lời, chuyển tiếp ở thanh nút; thanh nút chỉ còn "⋯". */
  readonly readOnly?: boolean;
  /** Trả lời tin; `attachmentId` là ảnh/tệp cụ thể được chọn (một ảnh trong album), vắng là cả tin. Vắng hàm (không được gửi tin): không có nút Trả lời. */
  readonly onReply?: (message: ChatMessageView, attachmentId?: string) => void;
  readonly onReact: (message: ChatMessageView, reaction: ChatReaction | null) => void;
  /** Chuyển tiếp (nút ↪ ở thanh nút, nút trong khung xem ảnh). */
  readonly onForward?: (message: ChatMessageView) => void;
  readonly onRetry?: () => void;
  /** Bấm trích dẫn: tới tin gốc; `attachmentId` là ảnh được trả lời (để làm nổi đúng ảnh đó trong album). */
  readonly onJump?: (messageId: string, attachmentId?: string) => void;
  /**
   * URL ảnh thu nhỏ trong trích dẫn (ảnh được trả lời). Mặc định tệp chat nội bộ; Connect truyền đường lấy tệp của mình. Trao đổi công việc
   * không có ảnh trong trích dẫn nên không cần.
   */
  readonly replyThumbUrl?: (attachment: ChatReplyAttachment) => Promise<string>;
  /** Chỉ có ở nhóm: "Đặt làm ảnh nhóm" khi xem ảnh lớn. */
  readonly onSetGroupAvatar?: SetGroupAvatar;
  /** Thay cách hiện tệp đính kèm (trao đổi công việc: tệp là tài liệu của Workspace, không phải tệp chat). */
  readonly renderAttachments?: (message: ChatMessageView, pending: boolean) => ReactNode;
  /** Bấm avatar hoặc tên người gửi (người khác) để nhắn riêng 1-1 với họ; vắng thì avatar không bấm được. */
  readonly onOpenDirect?: (userId: string) => void;
  /** Tin đang được ghim ở đầu cuộc. */
  readonly pinned?: boolean;
  /** Ảnh người gửi do nơi dùng tự dựng (vd. khách của ERP Connect không có trong danh bạ nhân viên); trả `undefined` hoặc bỏ trống: ảnh đại diện nhân viên như cũ. */
  readonly renderAvatar?: (senderId: string) => ReactNode;
  /** Ảnh nhỏ của người đã xem ở dòng "Đã xem" do nơi dùng tự dựng (cổng khách không có danh bạ nhân viên); vắng: ảnh đại diện nhân viên như cũ. */
  readonly renderReaderAvatar?: (userId: string) => ReactNode;
  /**
   * Mở menu thao tác của tin (menu dùng chung `useMessageActionMenu` của khung chat): chuột phải, nút "⋯", phím Menu / Shift+F10 gọi hàm này với chỗ mở menu.
   * Tin không bao giờ góp mục vào menu chuột phải chung của ERP. Vắng: tin không có menu (không có nút "⋯").
   */
  readonly onOpenMenu?: (message: ChatMessageView, anchor: MessageMenuAnchor) => void;
  /** Tin không còn nội dung vì bị gỡ / tự xoá (vắng: thu hồi). */
  readonly removedKind?: RemovedKind;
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

/**
 * Dòng trạng thái dưới tin CUỐI của mình (như Zalo): "Đang gửi" · "Gửi lỗi · Gửi lại" · "✓ Đã gửi" · "✓ Đã nhận" · "✓ Đã xem" + tối đa 4 ảnh
 * người xem, "+N". Chỉ MỘT dấu ✓ (không ✓✓), không có dấu ✓ trong từng bong bóng.
 */
export function StatusLine({ status, nameOf, onRetry, renderReader }: { status: DeliveryStatus; nameOf: NameOf; onRetry?: () => void; renderReader?: (userId: string) => ReactNode }) {
  if (status.kind === 'sending')
    return (
      <span className={styles.status} data-status="sending">
        <Clock aria-hidden="true" /> Đang gửi
      </span>
    );
  if (status.kind === 'failed')
    return (
      <span className={`${styles.status} ${styles.statusFailed}`} data-status="failed">
        <AlertCircle aria-hidden="true" /> Gửi lỗi
        {onRetry ? (
          <>
            {' · '}
            <button type="button" className={styles.linkButton} onClick={onRetry}>
              Gửi lại
            </button>
          </>
        ) : null}
      </span>
    );
  if (status.kind === 'sent')
    return (
      <span className={styles.status} data-status="sent">
        <Check aria-hidden="true" /> Đã gửi
      </span>
    );
  if (status.kind === 'delivered')
    return (
      <span className={styles.status} data-status="delivered">
        <Check aria-hidden="true" /> Đã nhận
      </span>
    );
  const names = status.readers.map(nameOf);
  return (
    <span className={styles.status} data-status="seen" title={`Đã xem: ${names.join(', ')}`}>
      <Check aria-hidden="true" /> Đã xem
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
  const recalled = message.isDeleted;
  const myReaction = message.reactions.find((group) => group.userIds.some((id) => id.toLowerCase() === me.toLowerCase()))?.reaction;
  const imagesOnly = !recalled && !message.body && message.attachments.length > 0 && message.attachments.every((a) => a.isImage) && !message.replyTo;
  const sticker = recalled ? undefined : message.sticker;
  const pending = status?.kind === 'sending' || status?.kind === 'failed';
  const canReact = !recalled && !pending && !props.readOnly;
  const canReply = canReact && Boolean(props.onReply);
  const canForward = canReact && Boolean(props.onForward);
  // Thả nhanh (nút tim, bấm đúp): đang thả đúng cảm xúc đó thì bỏ, không thì đổi sang nó.
  const quickReact = () => props.onReact(message, myReaction === QUICK_REACTION ? null : QUICK_REACTION);
  const iconClass = (reaction: ChatReaction) =>
    [styles[`reaction-${reaction}`], FILLED_REACTIONS.has(reaction) ? styles.reactionFilled : ''].filter(Boolean).join(' ');
  const hasMenu = Boolean(props.onOpenMenu) && !pending;

  /**
   * Chuột phải, nút "⋯", phím Menu / Shift+F10: mở menu dùng chung của khung chat. Chuột phải mở tại con trỏ (kèm ảnh/tệp đang trỏ); nút "⋯" và bàn phím (sự
   * kiện không có toạ độ chuột) mở ngay dưới tin. Đang bôi đen chữ thì để trình duyệt hiện menu sao chép.
   */
  const openMenu = (event: MouseEvent<HTMLElement>) => {
    if (!hasMenu) return;
    if (event.type === 'contextmenu' && window.getSelection()?.toString()) return;
    event.preventDefault();
    event.stopPropagation();
    const keyboard = event.type === 'contextmenu' && event.clientX === 0 && event.clientY === 0;
    const rect = event.type === 'contextmenu' && !keyboard ? null : event.currentTarget.getBoundingClientRect();
    const attachmentId = attachmentIdAt(event.target);
    props.onOpenMenu?.(
      message,
      rect
        ? { x: rect.left + (keyboard ? 24 : 0), y: rect.bottom + 4, ...(keyboard && attachmentId ? { attachmentId } : {}) }
        : { x: event.clientX, y: event.clientY, ...(attachmentId ? { attachmentId } : {}) },
    );
  };

  return (
    <div
      className={[styles.row, first ? styles.rowFirst : '', mine ? styles.rowMine : ''].filter(Boolean).join(' ')}
      data-message-id={message.id}
      // Tin không góp mục vào menu chuột phải chung của ERP: chuột phải là menu của tin (hoặc menu sao chép của trình duyệt khi đang bôi đen chữ).
      data-native-context-menu=""
      onContextMenu={openMenu}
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
          data-bubble=""
          onDoubleClick={(event) => {
            if (!canReact) return;
            event.preventDefault();
            window.getSelection()?.removeAllRanges();
            quickReact();
          }}
        >
          {recalled ? (
            removedMessageText(props.removedKind ?? 'recalled', mine)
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
                  {...(canReply ? { onReply: (attachment?: ChatAttachmentView) => props.onReply?.(message, attachment?.id) } : {})}
                  {...(!pending && props.onForward ? { onForward: () => props.onForward?.(message) } : {})}
                  {...(!pending && props.onJump ? { onShowMessage: props.onJump } : {})}
                />
              )}
            </>
          )}
          {/* Giờ gửi trong bong bóng, góc dưới (nhãn dán tự có giờ dưới hình). */}
          {sticker ? null : (
            <time className={styles.bubbleTime} dateTime={message.createdAt}>
              {clockTime(message.createdAt)}
            </time>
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
        {/* Thanh nút khi rê chuột (chuẩn mục 1), đứng CẠNH bong bóng (tin mình: bên trái, người khác: bên phải), không đè chữ: Thả tim · Thả cảm xúc · Trả lời · Chuyển tiếp · Thêm. Chỉ đọc / đã thu hồi: chỉ còn "Thêm". */}
        {!pending && (canReact || hasMenu) ? (
          <div className={`${styles.tools} ${mine ? styles.toolsMine : styles.toolsTheirs}`}>
            {canReact ? (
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
                <button type="button" className={styles.iconButton} aria-label="Thả cảm xúc" title="Thả cảm xúc" aria-expanded={picking} onClick={() => setPicking((value) => !value)}>
                  <SmilePlus aria-hidden="true" />
                </button>
              </>
            ) : null}
            {canReply ? (
              <button type="button" className={styles.iconButton} aria-label="Trả lời" title="Trả lời" onClick={() => props.onReply?.(message)}>
                <CornerUpLeft aria-hidden="true" />
              </button>
            ) : null}
            {canForward ? (
              <button type="button" className={styles.iconButton} aria-label="Chuyển tiếp" title="Chuyển tiếp" onClick={() => props.onForward?.(message)}>
                <Forward aria-hidden="true" />
              </button>
            ) : null}
            {hasMenu ? (
              <button type="button" className={styles.iconButton} aria-label="Thêm" title="Thêm" aria-haspopup="menu" onClick={openMenu}>
                <MoreHorizontal aria-hidden="true" />
              </button>
            ) : null}
          </div>
        ) : null}
      </div>


      {picking && canReact ? (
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

/** Props là hàm xử lý/vẽ thêm: so theo "có hay không" (xem {@link bubblePropsEqual}). */
const HANDLER_PROPS = new Set<keyof BubbleProps>([
  'onReply', 'onReact', 'onRetry', 'onJump', 'onSetGroupAvatar', 'onForward', 'onOpenDirect', 'renderAttachments', 'renderReaderAvatar', 'replyThumbUrl', 'onOpenMenu',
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
    if (key === 'status') {
      if (JSON.stringify(a) !== JSON.stringify(b)) return false;
      continue;
    }
    if (!Object.is(a, b)) return false;
  }
  return true;
}

export const MessageBubble = memo(BubbleImpl, bubblePropsEqual);
