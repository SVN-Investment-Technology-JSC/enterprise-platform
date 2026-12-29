'use client';

import { CHAT_EDIT_WINDOW_MINUTES, type ChatAttachmentView, type ChatPerson, type ChatReaction, type ChatReplyAttachment } from '@enterprise-platform/contracts-chat';
import { CONNECT_AUTO_DELETED_TEXT, CONNECT_MODERATED_TEXT, CONNECT_RECALLED_TEXT, connectMeetingCardOf, isErpCardMessage, type ConnectConversationView, type ConnectMeetingConfig, type ConnectMessagePage, type ConnectMessageView, type ConnectPerson, type ConnectPortalPermission, type UpdateConnectConversationRequest } from '@enterprise-platform/contracts-connect';
import {
  ChatDateDivider,
  ChatFileChips,
  ChatIconButton,
  ChatImageGrid,
  ChatInfoScrim,
  ChatJumpLatest,
  ChatMessageList,
  ChatPostLocked,
  ChatSystemLine,
  ChatThreadArea,
  ConversationAvatar,
  ChatThreadEmpty,
  ChatThreadFrame,
  ChatThreadHeader,
  ChatThreadNotice,
  ChatThreadStatus,
  ChatReminders,
  Composer,
  flashMessage,
  ImageLightbox,
  LocationBackendProvider,
  MessageBubble,
  PinnedBar,
  ThreadSearch,
  showOriginalPreviewAction,
  useChatFilePreview,
  reminderTitleFromMessage,
  type ComposerHandle,
  type ComposerSubmit,
  type ImageGallery,
  type MenuItemSpec,
  type ReminderDraft,
  type SearchPage,
} from '@enterprise-platform/feature-chat';
import { Bell, BellOff, CalendarDays, Check, Lock, MessageCircle, Mic, MoreHorizontal, PanelRight, Phone, Presentation, Search, Square, Video } from 'lucide-react';
import { sentPreview } from './list-bump';
import { useStickToBottom } from '@enterprise-platform/feature-chat/stick-to-bottom';
import { ConnectIcon } from './connect-icon';
import { HEADER_MORE_LABEL, useHeaderMenu, useTightFrame } from './header-more';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Attachment, downloadConnectFile } from './attachment';
import { ConnectCallCard } from './call/connect-call-card';
import { customerMeetingsApi } from './meetings/connect-meetings-api';
import { ConnectMeetingCard } from './meetings/meeting-card';
import type { ConnectCallMode } from './call-slot';
import type { ConnectBackend } from './connect-api';
import { customerApi } from './connect-api';
import { CUSTOMER_TYPING_TTL_MS, sendCustomerTyping, useConnectRealtime, useCustomerTyping, type TypingActor } from './connect-realtime';
import { PeerAvatar, useGroupAvatar, useStaffAvatar } from './customer-avatars';
import cx from './customer-chat.module.css';
import { isDissolved, shownTitle, useMutePicker } from './customer-conversation-actions';
import { CustomerInfoPanel } from './customer-info';
import { erpCardApi } from './crm-api';
import { ConnectErpCard, ErpCardRow } from './erp-card';
import { ErpRefButton, ErpRefZone } from './erp-ref-picker';
import { connectSystemText } from './display-name';
import { closeConversationNotifications } from './customer-notify';
import { brandInitials, Dialog } from './ui-parts';
import { GroupCalendarSheet, GroupEventCard, groupEventIdOf } from './group-events';
import ui from './ui.module.css';
import { ComposerTriggerZone } from './composer-trigger';
import mx from './message-actions.module.css';
import { useConnectMessageMenu, useLongPress } from './message-menu';
import { connectReminderAdapter } from './connect-reminders';
import { connectBubbleReceipt } from './message-receipt';
import { useConnectLocation } from './connect-location';
import { PresenceBadge, presenceOf, presenceText, useConnectPresence } from './connect-presence';

const REFRESH_FALLBACK_MS = 20_000;
/** Nhịp báo "đang xem hội thoại" (máy chủ coi là đang xem trong 30 giây). */
const VIEWING_BEAT_MS = 15_000;
/** Hai tin cùng người gửi cách nhau không quá chừng này thì gộp chung một cụm (một ảnh, một tên). */
const GROUP_GAP_MS = 5 * 60_000;
/** Cách đáy chừng này (px) vẫn coi là "đang ở cuối": có tin mới thì tự cuộn xuống. */
const BOTTOM_SLACK_PX = 80;
/** Nạp tin cũ khi cuộn gần đầu. */
const TOP_LOAD_PX = 60;
const MAX_JUMP_PAGES = 10;
/** Cột thông tin thành ngăn kéo phủ lên khi cửa sổ hẹp hơn mức này. */
const INFO_DRAWER_WINDOW_PX = 1060;
const noop = () => undefined;
/** Tin đã thu hồi (mẫu màn 12): cùng một câu cho tin của mình và của người khác. */
const RECALLED = { mine: CONNECT_RECALLED_TEXT, theirs: CONNECT_RECALLED_TEXT } as const;
/** Tin quá hạn tự xoá của khách (W1, chỉ nhân viên còn thấy dòng này): vẽ như tin thu hồi (chữ nghiêng, không thao tác) với câu "Tin đã tự xoá". */
const AUTO_DELETED = { mine: CONNECT_AUTO_DELETED_TEXT, theirs: CONNECT_AUTO_DELETED_TEXT } as const;
/** Tin bị quản trị gỡ (kiểm duyệt). */
const MODERATED = { mine: CONNECT_MODERATED_TEXT, theirs: CONNECT_MODERATED_TEXT } as const;
const asShown = (m: ConnectMessageView): ConnectMessageView => (m.autoDeleted ? { ...m, isDeleted: true } : m);
/** 1-1 không có nhắc tên (@): ô soạn không gợi ý ai. */
const NO_MENTIONS: readonly ChatPerson[] = [];

/**
 * Người nhắc được (@) trong NHÓM: chỉ thành viên đang ở trong nhóm (theo `members` của trang tin; chưa có thì mọi người trong hội thoại), trừ chính mình.
 * Dòng phụ trong gợi ý: nhân viên là tên doanh nghiệp, khách là "Khách hàng" (không lộ số điện thoại hay email).
 */
export function mentionablePeople(people: readonly ConnectPerson[], memberIds: readonly string[] | undefined, meId: string, tenantName: string): ChatPerson[] {
  const members = memberIds && memberIds.length > 0 ? new Set(memberIds.map((id) => id.toLowerCase())) : null;
  const seen = new Set<string>();
  const out: ChatPerson[] = [];
  for (const person of people) {
    const key = person.id.toLowerCase();
    if (key === meId.toLowerCase() || seen.has(key) || (members && !members.has(key))) continue;
    seen.add(key);
    out.push({ id: person.id, fullName: person.displayName, email: person.type === 'staff' ? tenantName : 'Khách hàng', avatarVersion: null });
  }
  return out;
}

/**
 * "Anh Nam đang nhập…", "Anh Nam, Chị Lan và 2 người khác đang nhập…" (như chat nội bộ). `unnamed`: người đang nhập không có tên (nhân viên khách chưa được biết):
 * chỉ có họ thì "Đang soạn tin…", có cả người có tên thì tính vào "người khác".
 */
export function typingText(names: readonly string[], unnamed = 0): string {
  if (names.length === 0) return unnamed > 0 ? 'Đang soạn tin…' : '';
  const shown = names.slice(0, 2);
  const others = names.length - shown.length + unnamed;
  return `${shown.join(', ')}${others > 0 ? ` và ${others} người khác` : ''} đang nhập…`;
}

const NO_PRESENCE_IDS: readonly string[] = [];

/** Nhân viên đang chat với khách: người gửi tin nhân viên gần nhất (khách chỉ thấy nhân viên đã nhắn). */
export interface ThreadAgent {
  readonly id: string | null;
  readonly name: string;
}

interface Props {
  readonly backend: ConnectBackend;
  readonly conversation: ConnectConversationView;
  /** Mã của khách đang dùng để nhận ra tin của mình. */
  readonly meId: string;
  readonly tenantName: string;
  /** Hội thoại khác của khách (để chuyển tiếp tin); vắng hoặc rỗng thì không có "Chuyển tiếp". */
  readonly forwardTargets?: readonly ConnectConversationView[];
  readonly onBack?: () => void;
  /** Gọi thoại/video với doanh nghiệp (1-1 hoặc gọi nhóm trong nhóm); vắng thì ẩn nút gọi. */
  readonly onCall?: (mode: ConnectCallMode, peerName: string) => void;
  /** Nút "Họp online" ở đầu khung (mở trang Họp online của hội thoại, mẫu màn 14); vắng thì ẩn. */
  readonly onMeetings?: () => void;
  /** Bấm "Tham gia" trên thẻ cuộc họp; vắng thì chuyển trang tới `/<mã-dn>/hop/<id>`. */
  readonly onOpenMeeting?: (meetingId: string) => void;
  /** Danh sách cần tải lại (đã đọc, đổi tuỳ chọn, gửi tin...). */
  readonly onChanged?: () => void;
  /** Mình vừa gửi một tin (dòng phụ tạm "Bạn: …"): nơi nhúng đẩy cuộc này lên đầu danh sách ngay (khung phía khách trong ERP). */
  readonly onSent?: (preview: string) => void;
  /** Khách rời nhóm hoặc xoá hội thoại: nơi dùng đóng hội thoại này. */
  readonly onLeft?: () => void;
  /** Mở hội thoại tại một tin (từ "Tin nhắn đã lưu" / kết quả tìm): tải xong thì cuộn tới và làm nổi tin đó. */
  readonly focusMessageId?: string;
  /** Mở màn "Tin nhắn đã lưu" (mục trong cột thông tin hội thoại); vắng thì không có mục. */
  readonly onOpenSaved?: () => void;
  /** Mở đường dẫn của thẻ ERP ("Xem chi tiết · Theo dõi" → `/<mã-dn>/don-hang/<id>`); vắng thì chuyển trang. */
  readonly onOpenErpPath?: (path: string) => void;
  /** Quyền cổng của khách (nút "Xác nhận" trên thẻ cần `documents.approve`); vắng thì máy chủ tự kiểm. */
  readonly portalPermissions?: readonly ConnectPortalPermission[];
  /**
   * Khung chat của VÙNG CÁ NHÂN (khách ↔ khách): nút gọi bật theo cài đặt vùng cá nhân (không theo `meetings/config` của doanh nghiệp — route đó không dùng được với
   * thẻ cá nhân), và không có "Họp online". Hiện nút gọi cho cả nhóm cá nhân.
   */
  readonly personalCalls?: boolean;
  /** Mục thêm ở menu "⋯" của đầu khung (vd. khung phía khách mở trong ERP: "Tạo nhóm", "Mời đồng nghiệp"); vắng thì như cũ. */
  readonly extraMenuItems?: readonly MenuItemSpec[];
}

const sameDay = (a: string, b: string) => new Date(a).toDateString() === new Date(b).toDateString();

export function dayLabel(iso: string, now = new Date()): string {
  const at = new Date(iso);
  const key = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((key(now) - key(at)) / 86_400_000);
  if (diff <= 0) return 'Hôm nay';
  if (diff === 1) return 'Hôm qua';
  const weekday = at.getDay() === 0 ? 'Chủ nhật' : `Thứ ${at.getDay() + 1}`;
  return `${weekday}, ${at.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' })}`;
}

/** Nhân viên đang chat: người gửi tin nhân viên gần nhất, không có thì nhân viên đầu tiên trong hội thoại. */
export function currentAgent(messages: readonly ConnectMessageView[], people: readonly ConnectPerson[] | undefined): ThreadAgent | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m.senderType === 'staff') return { id: m.senderId || null, name: m.senderName || people?.find((p) => p.id === m.senderId)?.displayName || 'Nhân viên' };
  }
  const staff = people?.find((p) => p.type === 'staff');
  return staff ? { id: staff.id, name: staff.displayName } : null;
}

/** Ảnh người gửi trong bong bóng: nhân viên có ảnh thật (qua API khách), khách khác trong nhóm là chữ viết tắt. */
function SenderAvatar({ conversationId, id, name, staff, size }: { conversationId: string; id: string; name: string; staff: boolean; size: number }) {
  const src = useStaffAvatar(conversationId, staff ? id : null);
  return <PeerAvatar seed={id} name={name} src={src} size={size} />;
}

/** Ảnh của cuộc ở đầu khung: nhóm dùng ảnh nhóm, 1-1 dùng ảnh nhân viên đang chat (chưa có thì logo chữ của doanh nghiệp). */
export function ConversationPicture({ conversation, agent, tenantName, size }: { conversation: ConnectConversationView; agent: ThreadAgent | null; tenantName: string; size: number }) {
  const group = conversation.kind === 'group';
  const groupSrc = useGroupAvatar(conversation.id, group && conversation.avatarVersion !== null, conversation.avatarVersion);
  const staffSrc = useStaffAvatar(conversation.id, group ? null : agent?.id);
  // Nhóm chưa có ảnh: biểu tượng nhóm như dòng ở danh sách (và chat nội bộ), không phải chữ viết tắt của tên nhóm.
  if (group) return groupSrc ? <PeerAvatar seed={conversation.id} name={conversation.title ?? 'Nhóm'} src={groupSrc} size={size} /> : <ConversationAvatar conversation={{ id: conversation.id, kind: 'group', peerUserId: null, avatarVersion: null }} size={size} />;
  if (agent) return <PeerAvatar seed={agent.id ?? conversation.id} name={agent.name} src={staffSrc} size={size} />;
  return <PeerAvatar seed={conversation.id} name={tenantName} text={brandInitials(tenantName)} size={size} />;
}

/** Ghi âm: bấm để bắt đầu, bấm lại để dừng và gửi (tệp âm thanh gửi như tệp đính kèm). */
function useVoiceRecorder(onDone: (file: File) => Promise<void>, onError: (message: string) => void) {
  const [recorder, setRecorder] = useState<MediaRecorder>();
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!recorder) return undefined;
    setSeconds(0);
    const timer = setInterval(() => setSeconds((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [recorder]);
  const toggle = async () => {
    if (recorder) {
      recorder.stop();
      return;
    }
    try {
      if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices) throw new Error('Trình duyệt này không hỗ trợ ghi âm.');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const next = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      next.ondataavailable = (event) => chunks.push(event.data);
      next.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        setRecorder(undefined);
        const type = (next.mimeType || 'audio/webm').split(';')[0];
        void onDone(new File(chunks, `ghi-am-${Date.now()}.${type.includes('mp4') ? 'm4a' : 'webm'}`, { type })).catch((cause: unknown) => onError(cause instanceof Error ? cause.message : 'Không gửi được ghi âm.'));
      };
      next.start();
      setRecorder(next);
    } catch (cause) {
      onError(cause instanceof Error && cause.message ? (cause.name === 'NotAllowedError' ? 'Chưa có quyền dùng micro.' : cause.message) : 'Không bật được micro.');
    }
  };
  return { recording: Boolean(recorder), seconds, toggle };
}

/** Hộp chuyển tiếp: chọn các hội thoại khác của chính khách. */
function ForwardDialog({ targets, tenantName, onClose, onSend }: { targets: readonly ConnectConversationView[]; tenantName: string; onClose: () => void; onSend: (ids: string[]) => Promise<void> }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <Dialog label="Chuyển tiếp tin nhắn" onClose={onClose}>
      <div className={cx.dialogBody}>
        <div className={cx.pickList} role="group" aria-label="Chọn cuộc trò chuyện">
          {targets.map((target) => {
            const on = picked.includes(target.id);
            const name = shownTitle(target, target.title ?? tenantName);
            return (
              <button key={target.id} type="button" className={cx.pick} aria-pressed={on} onClick={() => setPicked((current) => (on ? current.filter((id) => id !== target.id) : [...current, target.id]))}>
                <PeerAvatar seed={target.id} name={name} size={32} text={target.kind === 'group' ? undefined : brandInitials(name)} />
                <span className={cx.pickName}>{name}</span>
                <span className={cx.pickCheck} aria-hidden="true">{on ? <Check /> : null}</span>
              </button>
            );
          })}
        </div>
        {error ? <p role="alert" style={{ margin: 0, color: 'var(--ept-danger-600, #b91c1c)', fontSize: 13 }}>{error}</p> : null}
        <div className={cx.actions}>
          <button type="button" className={`${ui.btn}`} onClick={onClose}>Huỷ</button>
          <button
            type="button"
            className={`${ui.btn} ${ui.primary}`}
            disabled={busy || picked.length === 0}
            onClick={() => {
              setBusy(true);
              setError(undefined);
              void onSend(picked)
                .then(onClose)
                .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không chuyển tiếp được.'))
                .finally(() => setBusy(false));
            }}
          >
            {busy ? 'Đang gửi…' : picked.length > 1 ? `Gửi (${picked.length})` : 'Gửi'}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

/** Cửa sổ hẹp: cột thông tin phủ lên khung chat như ngăn kéo (như chat nội bộ). */
function useNarrowWindow(): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const measure = () => setNarrow(window.innerWidth < INFO_DRAWER_WINDOW_PX);
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  return narrow;
}

/**
 * Khung chat của KHÁCH (cổng khách trên trình duyệt), dựng bằng chính bộ phận của chat nội bộ: `MessageBubble`, `Composer` (emoji, nhãn dán,
 * dán/kéo thả ảnh, ô soạn tự giãn), thanh tin ghim, ô tìm, màn xem ảnh, cột "Thông tin hội thoại" (ChatInfo*). Dữ liệu đi qua `ConnectBackend`
 * của khách nên không gọi API chat nội bộ. Nội dung tin luôn hiện bằng text (React tự escape).
 */
export function ConnectThread({ backend, conversation, meId, tenantName, forwardTargets, onBack, onCall, onMeetings, onOpenMeeting, onChanged, onSent, onLeft, focusMessageId, onOpenSaved, onOpenErpPath, portalPermissions, personalCalls, extraMenuItems }: Props) {
  const conversationId = conversation.id;
  const sharing = useConnectLocation(backend);
  const [meetingConfig, setMeetingConfig] = useState<ConnectMeetingConfig | null>(null);
  // Vùng cá nhân không có `meetings/config` của doanh nghiệp (thẻ cá nhân không vào được route đó); nút gọi bật theo khe `onCall` do khu Cá nhân truyền vào.
  const wantsMeetingConfig = backend.kind === 'customer' && !personalCalls && Boolean(onCall || onMeetings);
  useEffect(() => {
    if (!wantsMeetingConfig) return undefined;
    let alive = true;
    void customerMeetingsApi.config().then((value) => alive && setMeetingConfig(value)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [wantsMeetingConfig]);
  const [data, setData] = useState<ConnectMessagePage>();
  const [older, setOlder] = useState<ConnectMessageView[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [loadError, setLoadError] = useState<string>();
  const [error, setError] = useState<string | null>(null);
  const [replyTo, setReplyTo] = useState<ConnectMessageView | null>(null);
  /** Ảnh/tệp cụ thể của `replyTo` đang được trả lời (một ảnh trong album); null là cả tin. */
  const [replyAttachment, setReplyAttachment] = useState<string | null>(null);
  const [editing, setEditing] = useState<ConnectMessageView | null>(null);
  const [searching, setSearching] = useState(false);
  const [remindersOpen, setRemindersOpen] = useState(false);
  const [reminderDraft, setReminderDraft] = useState<ReminderDraft | null>(null);
  const reminderAdapter = useMemo(() => connectReminderAdapter(backend, conversation.id), [backend, conversation.id]);
  const [infoOpen, setInfoOpen] = useState(false);
  const [forwarding, setForwarding] = useState<ConnectMessageView | null>(null);
  /** 📅 Lịch nhóm (phần W3). */
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [viewer, setViewer] = useState<{ attachment: ChatAttachmentView; url: string; messageId: string } | null>(null);
  const [unseenBelow, setUnseenBelow] = useState(false);
  /** Người khác đang nhập (`TypingActor.key` → người gõ và lúc nhận tín hiệu cuối). */
  const [typers, setTypers] = useState<ReadonlyMap<string, { readonly actor: TypingActor; readonly at: number }>>(() => new Map());
  const narrow = useNarrowWindow();
  const scroller = useRef<HTMLDivElement>(null);
  const composer = useRef<ComposerHandle>(null);
  const atBottom = useRef(true);
  const prepend = useRef<{ height: number; top: number } | null>(null);
  // Ảnh tải xong, khung soạn cao lên, khung nhúng đổi cỡ: đang ở cuối thì giữ tin mới nhất trong tầm nhìn.
  const stick = useStickToBottom(scroller, atBottom);
  /** Mình vừa bấm gửi: xuống cuối ngay (khung phía khách chưa có bong bóng "đang gửi", tin hiện khi máy chủ nhận), giữ ở cuối khi tin tới. */
  const toBottom = useCallback(() => {
    atBottom.current = true;
    const element = scroller.current;
    if (element) element.scrollTop = element.scrollHeight;
    setUnseenBelow(false);
  }, []);
  const lastSeenId = useRef('');
  // Tin cuối đã "đánh dấu đã đọc": chỉ gọi lại khi có tin mới hoặc đổi hội thoại (tải lại do sự kiện realtime không được tự gọi lại, tránh vòng lặp).
  const markedRead = useRef('');
  const urls = useRef(new Map<string, { url: string; at: number }>());
  const olderLoaded = useRef(false);

  const load = useCallback(async () => {
    try {
      const page = await backend.page(conversationId);
      setData(page);
      // Đã nạp lùi tin cũ thì "còn tin cũ" theo lần nạp lùi, không theo trang mới nhất.
      if (!olderLoaded.current) setHasMore(page.hasMore);
      setLoadError(undefined);
      const lastId = `${conversationId}:${page.messages[page.messages.length - 1]?.id ?? ''}`;
      if (markedRead.current !== lastId) {
        markedRead.current = lastId;
        void backend.markRead(conversationId).then(() => onChanged?.()).catch(() => {
          markedRead.current = '';
        });
      }
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : 'Không tải được hội thoại.');
    }
  }, [backend, conversationId, onChanged]);

  useEffect(() => {
    setData(undefined);
    setOlder([]);
    olderLoaded.current = false;
    setReplyTo(null);
    setReplyAttachment(null);
    setEditing(null);
    atBottom.current = true;
    void load();
  }, [load]);
  useConnectRealtime(backend.kind, () => void load(), REFRESH_FALLBACK_MS, conversationId);
  // "Đang nhập" của người khác trong hội thoại (khách khác trong nhóm); tự tắt sau vài giây không có tín hiệu.
  // Tín hiệu `ConnectTypingSignal`: khách khác (`actorType: 'customer'`) hoặc nhân viên (`'staff'`, có thể không mã/tên khi khách chưa được biết nhân viên đó).
  useCustomerTyping(backend.kind, conversationId, (actor) => {
    if (actor.actorType === 'customer' && actor.actorId === meId.toLowerCase()) return;
    setTypers((current) => new Map(current).set(actor.key, { actor, at: Date.now() }));
  });
  useEffect(() => {
    if (typers.size === 0) return undefined;
    const due = Math.min(...[...typers.values()].map((t) => t.at)) + CUSTOMER_TYPING_TTL_MS - Date.now();
    const timer = setTimeout(() => {
      const now = Date.now();
      setTypers((current) => new Map([...current].filter(([, t]) => now - t.at < CUSTOMER_TYPING_TTL_MS)));
    }, Math.max(50, due));
    return () => clearTimeout(timer);
  }, [typers]);
  // Khách đang MỞ hội thoại này: nhịp "đang xem" (máy chủ không đẩy thông báo cho hội thoại đang mở) và đóng thông báo cũ của hội thoại trên máy.
  useEffect(() => {
    if (backend.kind !== 'customer') return undefined;
    const beat = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      try {
        void customerApi.viewing(conversationId).catch(() => undefined);
        void closeConversationNotifications(conversationId).catch(() => undefined);
      } catch {
        /* không có mạng/trình duyệt hỗ trợ: bỏ qua */
      }
    };
    beat();
    const timer = setInterval(beat, VIEWING_BEAT_MS);
    return () => clearInterval(timer);
  }, [backend.kind, conversationId]);

  const messages = useMemo(() => [...older, ...(data?.messages ?? [])], [older, data]);
  const lastId = messages[messages.length - 1]?.id ?? '';
  const lastSender = messages[messages.length - 1]?.senderId ?? '';
  // Tin của người đang nhập vừa tới: bỏ dòng "đang nhập" của người đó ngay.
  useEffect(() => {
    if (!lastSender) return;
    const sender = lastSender.toLowerCase();
    setTypers((current) => {
      const keys = [...current].filter(([, t]) => t.actor.actorId === sender).map(([key]) => key);
      if (keys.length === 0) return current;
      const next = new Map(current);
      for (const key of keys) next.delete(key);
      return next;
    });
  }, [lastId, lastSender]);

  // Tin mới ở cuối: đang ở cuối (hoặc tin của chính mình) thì cuộn xuống; đang đọc tin cũ thì hiện nút "Tin mới".
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || !lastId) return;
    if (lastSeenId.current === lastId) return;
    const first = lastSeenId.current === '';
    lastSeenId.current = lastId;
    const mine = messages[messages.length - 1]?.senderId === meId;
    if (first || atBottom.current || mine) {
      element.scrollTop = element.scrollHeight;
      atBottom.current = true;
      setUnseenBelow(false);
    } else setUnseenBelow(true);
  }, [lastId, messages, meId]);
  // Nạp tin cũ: giữ nguyên chỗ đang đọc.
  useLayoutEffect(() => {
    const element = scroller.current;
    const saved = prepend.current;
    if (!element || !saved) return;
    prepend.current = null;
    element.scrollTop = element.scrollHeight - saved.height + saved.top;
  }, [older]);

  const loadOlder = useCallback(async (): Promise<readonly ConnectMessageView[]> => {
    const first = messages[0];
    if (!first || loadingOlder) return [];
    setLoadingOlder(true);
    try {
      const page = await backend.page(conversationId, first.id);
      const element = scroller.current;
      if (element) prepend.current = { height: element.scrollHeight, top: element.scrollTop };
      olderLoaded.current = true;
      setOlder((current) => [...page.messages, ...current]);
      setHasMore(page.hasMore);
      return page.messages;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được tin cũ.');
      return [];
    } finally {
      setLoadingOlder(false);
    }
  }, [backend, conversationId, loadingOlder, messages]);

  const people = useMemo(() => new Map<string, ConnectPerson>((data?.people ?? conversation.people).map((p) => [p.id, p])), [data, conversation.people]);
  const senderNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const m of messages) if (m.senderName) names.set(m.senderId, m.senderName);
    return names;
  }, [messages]);
  const nameOf = useCallback((id: string) => (id === meId ? 'Bạn' : (people.get(id)?.displayName ?? senderNames.get(id) ?? 'Người dùng')), [meId, people, senderNames]);
  const isStaff = useCallback((id: string) => people.get(id)?.type === 'staff' || messages.some((m) => m.senderId === id && m.senderType === 'staff'), [people, messages]);
  const agent = useMemo(() => currentAgent(messages, data?.people ?? conversation.people), [messages, data, conversation.people]);
  const isGroup = conversation.kind === 'group';
  const dissolved = isDissolved(conversation);
  const pins = data?.pins ?? [];
  const pinned = useMemo(() => new Set(pins.map((p) => p.message.id)), [pins]);
  const manager = conversation.myRole === 'owner' || conversation.myRole === 'deputy';
  const canPost = !dissolved && (!isGroup || manager || conversation.groupSettings?.membersPost !== false);
  const canPin = !dissolved && (!isGroup || manager || conversation.groupSettings?.membersPin !== false);
  const mentionable = useMemo(
    () => (isGroup ? mentionablePeople(data?.people ?? conversation.people, data?.members?.map((m) => m.userId), meId, tenantName) : NO_MENTIONS),
    [isGroup, data, conversation.people, meId, tenantName],
  );
  // Tên người đang nhập: tên máy chủ gửi kèm, không có thì tra theo mã trong hội thoại; không có cả hai (nhân viên khách chưa được biết) thì chỉ "Đang soạn tin…".
  const typingLabels = [...typers.values()].map(({ actor }) => {
    if (actor.name) return actor.name;
    if (!actor.actorId) return '';
    const known = (id: string) => id.toLowerCase() === actor.actorId;
    return [...people.values()].find((p) => known(p.id))?.displayName ?? conversation.people.find((p) => known(p.id))?.displayName ?? [...senderNames].find(([id]) => known(id))?.[1] ?? '';
  });
  const typingNames = typingLabels.filter(Boolean);
  const typingUnnamed = typingLabels.length - typingNames.length;
  // 1-1 có từ hai nhân viên trả lời thì hiện tên người gửi để khách biết ai đang nhắn.
  const showSenders = isGroup || new Set(messages.filter((m) => m.senderId !== meId && m.kind !== 'system').map((m) => m.senderId)).size > 1;
  // 1-1: tên gợi nhớ khách tự đặt (chỉ khách thấy) đứng trước; dòng phụ khi đó nói rõ đang chat với ai.
  const realTitle = isGroup ? (conversation.title ?? 'Nhóm') : (agent?.name ?? conversation.title ?? tenantName);
  const title = isGroup ? realTitle : shownTitle(conversation, realTitle);
  const subtitle = isGroup
    ? dissolved
      ? 'Nhóm đã giải tán'
      : `${conversation.memberCount} thành viên`
    : title !== realTitle
      ? realTitle === tenantName
        ? tenantName
        : `${realTitle} · ${tenantName}`
      : agent && agent.name !== tenantName
        ? tenantName
        : 'Trò chuyện với doanh nghiệp';
  // Nhân viên đang trao đổi trực tuyến / hoạt động lúc… (chỉ 1-1, chỉ đúng người đang hiện ở đầu khung).
  const presenceMap = useConnectPresence('customer', !isGroup && backend.kind === 'customer' ? [conversation.id] : NO_PRESENCE_IDS);
  const agentPresence = !isGroup && agent?.id ? presenceOf(presenceMap.get(conversation.id.toLowerCase())?.filter((item) => item.participantId.toLowerCase() === agent.id?.toLowerCase())) : null;
  const presenceLine = presenceText(agentPresence);
  const headerSubtitle = presenceLine ? (subtitle === 'Trò chuyện với doanh nghiệp' ? presenceLine : `${presenceLine} · ${subtitle}`) : subtitle;

  const run = useCallback(
    async (work: () => Promise<unknown>, reload = true) => {
      setError(null);
      try {
        await work();
        if (reload) await load();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Thao tác không thành công.');
      }
    },
    [load],
  );

  const resolveUrl = useCallback(
    async (attachment: ChatAttachmentView, fresh?: boolean) => {
      const cached = urls.current.get(attachment.id);
      if (cached && !fresh && Date.now() - cached.at < 4 * 60_000) return cached.url;
      const { url } = await backend.attachmentUrl(attachment.id);
      urls.current.set(attachment.id, { url, at: Date.now() });
      return url;
    },
    [backend],
  );
  const download = useCallback((attachment: ChatAttachmentView) => downloadConnectFile(backend, attachment.id, attachment.fileName), [backend]);
  // Bấm tệp: xem ngay trong trang như phía nhân viên (URL xin tươi mỗi lần mở); "Xem tin nhắn gốc" gọi qua ref vì hàm tới tin dựng sau.
  const fileSource = useMemo(
    () => ({ resolveUrl: async (file: { id: string }) => (await backend.attachmentUrl(file.id)).url, download: (file: { id: string; fileName: string }) => downloadConnectFile(backend, file.id, file.fileName) }),
    [backend],
  );
  const showOriginalRef = useRef<(messageId: string, attachmentId?: string) => void>(() => undefined);
  const fileActions = useMemo(() => [showOriginalPreviewAction((messageId, attachmentId) => showOriginalRef.current(messageId, attachmentId))], []);
  const filePreview = useChatFilePreview(fileActions, fileSource);
  /** Ảnh thu nhỏ trong trích dẫn và khung "Đang trả lời": đúng đường lấy tệp của Connect (kiểm người xem ở trong hội thoại). */
  const thumbUrl = useCallback((attachment: ChatReplyAttachment) => resolveUrl({ ...attachment, sizeBytes: 0 }), [resolveUrl]);
  const startReply = useCallback((message: ConnectMessageView, attachmentId?: string | null) => {
    setEditing(null);
    setReplyTo(message);
    setReplyAttachment(attachmentId ?? null);
  }, []);

  const jumpTo = useCallback(
    async (messageId: string, attachmentId?: string | null) => {
      // Đang nhảy tới tin cũ: tạm không tự kéo về cuối (ảnh của trang tin cũ tải xong không giật về đáy).
      stick.hold();
      if (flashMessage(scroller.current, messageId, attachmentId)) return;
      let more = hasMore;
      for (let page = 0; page < MAX_JUMP_PAGES && more; page += 1) {
        const loaded = await loadOlder();
        more = loaded.length > 0;
        if (loaded.some((m) => m.id === messageId)) break;
      }
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      if (!flashMessage(scroller.current, messageId, attachmentId)) throw new Error('Không mở được tin nhắn này (tin đã thu hồi hoặc quá cũ).');
    },
    [hasMore, loadOlder, stick],
  );
  const showOriginal = useCallback(
    (messageId: string, attachmentId?: string) => void jumpTo(messageId, attachmentId).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không mở được tin nhắn này.')),
    [jumpTo],
  );
  showOriginalRef.current = showOriginal;

  const gallery = useMemo<ImageGallery>(
    () => ({
      items: messages.flatMap((m) =>
        m.isDeleted ? [] : m.attachments.flatMap((a, index) => (a.isImage ? [{ key: `${m.id}:${index}`, attachment: a, messageId: m.id, senderId: m.senderId, createdAt: m.createdAt }] : [])),
      ),
      hasOlder: false,
      hasNewer: false,
      loadingOlder: false,
      loadingNewer: false,
      loadOlder: noop,
      loadNewer: noop,
      resolveUrl,
      nameOf,
      download,
      originMessageId: viewer?.messageId,
    }),
    [messages, resolveUrl, nameOf, download, viewer?.messageId],
  );

  const voice = useVoiceRecorder(
    async (file) => {
      const id = await backend.upload(conversationId, file);
      await backend.send(conversationId, { body: '', attachmentIds: [id], clientId: crypto.randomUUID() });
      atBottom.current = true;
      onSent?.(sentPreview({ attachments: [id] }));
      await load();
      onChanged?.();
    },
    (message) => setError(message),
  );

  const submit = async (value: ComposerSubmit) => {
    toBottom();
    await backend.send(conversationId, {
      body: value.body,
      ...(isGroup && value.mentions.length > 0 ? { mentions: value.mentions } : {}),
      attachmentIds: value.attachments.map((a) => a.id),
      replyToId: value.replyTo?.id ?? null,
      ...(value.replyTo && value.replyAttachmentId ? { replyToAttachmentId: value.replyAttachmentId } : {}),
      clientId: crypto.randomUUID(),
    });
    setReplyTo(null);
    setReplyAttachment(null);
    atBottom.current = true;
    onSent?.(sentPreview(value));
    await load();
    onChanged?.();
  };
  const upload = async (file: File): Promise<ChatAttachmentView> => {
    const id = await backend.upload(conversationId, file);
    return { id, fileName: file.name, contentType: file.type || 'application/octet-stream', sizeBytes: file.size, isImage: file.type.startsWith('image/') };
  };
  const search = useCallback(
    async (query: string, before: string | null): Promise<SearchPage> => {
      const result = await backend.search(conversationId, query, before ?? undefined);
      return { hits: result.messages.map((m) => ({ id: m.id, senderId: m.senderId, body: m.body, createdAt: m.createdAt, hasAttachments: m.attachments.length > 0 })), hasMore: result.hasMore };
    },
    [backend, conversationId],
  );
  const setPrefs = useCallback(
    (patch: UpdateConnectConversationRequest) =>
      void run(async () => {
        await customerApi.updateConversation(conversationId, patch);
        onChanged?.();
      }, false),
    [conversationId, onChanged, run],
  );
  // Tắt thông báo có hạn (1 giờ / 4 giờ / 8:00 sáng mai / đến khi mở lại) như chat nội bộ; đang tắt thì bấm là bật lại.
  const mute = useMutePicker(conversation, setPrefs);
  const muteButton = useRef<HTMLSpanElement>(null);
  const moreButton = useRef<HTMLSpanElement>(null);
  const headerMore = useHeaderMenu();
  const [headerRef, tightHeader] = useTightFrame<HTMLElement>();

  const otherTargets = (forwardTargets ?? []).filter((c) => c.id !== conversationId);
  // Menu nhấn giữ theo mẫu màn 12 (chuột phải / nút "…" / nhấn giữ): lưu, ghim, chuyển tiếp, chưa đọc, xoá với tôi, thu hồi có hạn.
  const menu = useConnectMessageMenu({
    kind: backend.kind,
    meId,
    readOnly: dissolved,
    canPost,
    canPin,
    canForward: otherTargets.length > 0,
    pinnedIds: pinned,
    editWindowMinutes: CHAT_EDIT_WINDOW_MINUTES,
    onReply: (message, attachmentId) => startReply(message, attachmentId),
    onEdit: (message) => {
      setReplyTo(null);
      setReplyAttachment(null);
      setEditing(message);
    },
    onForward: (message) => setForwarding(message),
    onPin: (message, pin) => void run(() => backend.pin(message.id, pin)),
    onReact: (message, reaction) => void run(() => backend.react(message.id, reaction)),
    onRecall: async (message) => {
      await backend.recall(message.id);
      await load();
    },
    onChanged: () => {
      void load();
      onChanged?.();
    },
    onMarkedUnread: () => {
      // Như "Đánh dấu chưa đọc" ở danh sách: đóng khung để dấu chưa đọc còn đó (mở lại là đọc).
      onChanged?.();
      onBack?.();
    },
    onError: (text) => setError(text),
    onDownloadAttachment: download,
    extraItems: (message) =>
      reminderAdapter && !dissolved && !message.isDeleted && !message.autoDeleted && message.kind !== 'system'
        ? [{ id: 'remind', label: 'Nhắc về tin này', onSelect: () => setReminderDraft({ title: reminderTitleFromMessage(message.body || 'Tin nhắn'), messageId: message.id }) }]
        : [],
  });
  const longPress = useLongPress((id, anchor) => {
    const target = messages.find((m) => m.id === id);
    if (target) menu.open(asShown(target), anchor);
  });
  // Mở từ "Tin nhắn đã lưu" / kết quả tìm: tải xong trang đầu thì cuộn tới tin (tải lùi nếu cần).
  const focused = useRef('');
  useEffect(() => {
    if (!focusMessageId || !data || focused.current === `${conversationId}:${focusMessageId}`) return;
    focused.current = `${conversationId}:${focusMessageId}`;
    requestAnimationFrame(() => void jumpTo(focusMessageId).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không mở được tin nhắn này.')));
  }, [conversationId, data, focusMessageId, jumpTo]);

  const rows: ReactNode[] = [];
  messages.forEach((m, index) => {
    const prev = messages[index - 1];
    const next = messages[index + 1];
    if (!prev || !sameDay(prev.createdAt, m.createdAt)) rows.push(<ChatDateDivider key={`d-${m.id}`}>{dayLabel(m.createdAt)}</ChatDateDivider>);
    if (m.kind === 'system') {
      // Thẻ cuộc họp online (W6: mời / nhắc giờ / huỷ / biên bản) và thẻ sự kiện nhóm (W3: `group.event`, có RSVP); tin hệ thống khác là một dòng giữa khung.
      const eventId = groupEventIdOf(m);
      rows.push(
        connectMeetingCardOf(m.systemEvent) ? (
          <ConnectMeetingCard key={m.id} message={m} side="customer" {...(onOpenMeeting ? { onOpenRoom: onOpenMeeting } : {})} />
        ) : eventId ? (
          <GroupEventCard key={m.id} side={backend.kind} conversationId={conversationId} eventId={eventId} fallback={m.body} />
        ) : (
          <ChatSystemLine key={m.id}>{connectSystemText(m, nameOf)}</ChatSystemLine>
        ),
      );
      return;
    }
    if (m.kind === 'call') {
      rows.push(
        <div key={m.id} className={m.senderId === meId ? `${cx.callRow} ${cx.callRowMine}` : cx.callRow} data-message-id={m.id}>
          <ConnectCallCard message={m} side="customer" />
        </div>,
      );
      return;
    }
    // Thẻ nghiệp vụ ERP (đơn hàng, hoá đơn, hợp đồng, công nợ, khuyến mãi...): khuôn thẻ chung, nút trên thẻ gọi `card-action`.
    if (isErpCardMessage(m) && !m.isDeleted) {
      rows.push(
        <ErpCardRow key={m.id} messageId={m.id} mine={m.senderId === meId}>
          <ConnectErpCard
            card={m.erpCard}
            side={backend.kind}
            portalPermissions={portalPermissions}
            onAction={async (actionId, note) => {
              await erpCardApi(backend.kind).action(conversationId, m.id, actionId, note);
              await load();
              onChanged?.();
            }}
            onOpen={onOpenErpPath ?? ((path) => window.location.assign(path))}
          />
        </ErpCardRow>,
      );
      return;
    }
    const mine = m.senderId === meId;
    const joins = (a: ConnectMessageView | undefined, b: ConnectMessageView) =>
      Boolean(a) && a?.senderId === b.senderId && a.kind !== 'system' && a.kind !== 'call' && !isErpCardMessage(a) && sameDay(a.createdAt, b.createdAt) && Math.abs(Date.parse(b.createdAt) - Date.parse(a.createdAt)) <= GROUP_GAP_MS;
    rows.push(
      <MessageBubble
        key={m.id}
        message={asShown(m)}
        me={meId}
        mine={mine}
        first={!joins(prev, m)}
        last={!next || !joins(m, next)}
        showSender={!mine && showSenders}
        nameOf={nameOf}
        receipt={mine ? connectBubbleReceipt(m, data?.members ?? [], meId, nameOf) : undefined}
        recalledText={m.moderated ? MODERATED : m.autoDeleted ? AUTO_DELETED : RECALLED}
        canRemove={false}
        onOpenMenu={(message, anchor) => menu.open(message as ConnectMessageView, anchor)}
        pinned={pinned.has(m.id)}
        onReply={(message, attachmentId) => startReply(message as ConnectMessageView, attachmentId)}
        onEdit={(message) => {
          setReplyTo(null);
          setReplyAttachment(null);
          setEditing(message as ConnectMessageView);
        }}
        onRecall={(message) => void run(() => backend.recall(message.id))}
        onReact={(message, reaction: ChatReaction | null) => void run(() => backend.react(message.id, reaction))}
        onPin={canPin ? (message, pin) => void run(() => backend.pin(message.id, pin)) : undefined}
        onCopy={(message) => void navigator.clipboard?.writeText(message.body).catch(() => undefined)}
        onForward={otherTargets.length > 0 ? (message) => setForwarding(message as ConnectMessageView) : undefined}
        onJump={(id, attachmentId) => void jumpTo(id, attachmentId).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không mở được tin nhắn này.'))}
        onDownloadAttachment={download}
        replyThumbUrl={thumbUrl}
        replyPerAttachment
        editWindowMinutes={CHAT_EDIT_WINDOW_MINUTES}
        renderAvatar={(id) => <SenderAvatar conversationId={conversationId} id={id} name={nameOf(id)} staff={isStaff(id)} size={30} />}
        renderReaderAvatar={(id) => <SenderAvatar conversationId={conversationId} id={id} name={nameOf(id)} staff={isStaff(id)} size={16} />}
        renderAttachments={(message, pending) => {
          const images = message.attachments.filter((a) => a.isImage);
          const media = message.attachments.filter((a) => !a.isImage && (a.contentType.startsWith('audio/') || a.contentType.startsWith('video/')));
          const files = message.attachments.filter((a) => !a.isImage && !media.includes(a));
          return (
            <>
              <ChatImageGrid
                attachments={images}
                resolveUrl={resolveUrl}
                onOpen={(attachment, url) => setViewer({ attachment, url, messageId: message.id })}
                onReplyImage={(attachment) => startReply(message as ConnectMessageView, attachment.id)}
              />
              {media.length > 0 ? (
                <div className={cx.players}>
                  {media.map((a) => <Attachment key={a.id} backend={backend} id={a.id} name={a.fileName} isImage={false} contentType={a.contentType} />)}
                </div>
              ) : null}
              <ChatFileChips attachments={files} onOpen={(attachment) => filePreview.open(attachment, files, pending ? undefined : () => message.id)} />
            </>
          );
        }}
      />,
    );
  });

  // Gọi nhóm / họp online theo cài đặt "Cuộc gọi & họp online" của công ty (W6, `GET meetings/config`): công ty tắt thì ẩn nút (máy chủ vẫn chặn).
  // Vùng cá nhân (`personalCalls`): không theo cài đặt công ty — hiện nút gọi cho cả nhóm.
  const groupCallsOff = !personalCalls && backend.kind === 'customer' && conversation.kind === 'group' && meetingConfig?.groupCallsEnabled !== true;
  const meetingsOff = backend.kind === 'customer' && meetingConfig?.enabled !== true;
  const showCalls = Boolean(onCall && !dissolved && !groupCallsOff);
  const showMeetings = Boolean(onMeetings && !dissolved && !meetingsOff);
  // Khung hẹp (≤ TIGHT_HEADER_PX, đo theo bề rộng thanh đầu): chỉ giữ Gọi thoại + "⋯"; video, họp, lịch, tìm, tắt thông báo, thông tin vào menu để tên không bị cắt.
  const tightItems = (): MenuItemSpec[] => {
    const items: MenuItemSpec[] = [];
    if (showCalls) items.push({ id: 'video', label: 'Gọi video', icon: <ConnectIcon slot="connect.portal.video" icon={Video} size={16} />, onSelect: () => onCall?.('video', title) });
    if (showMeetings) items.push({ id: 'meeting', label: 'Họp online', icon: <Presentation size={16} />, onSelect: () => onMeetings?.() });
    if (isGroup) items.push({ id: 'calendar', label: 'Lịch nhóm', icon: <CalendarDays size={16} />, onSelect: () => setCalendarOpen(true) });
    items.push({ id: 'search', label: searching ? 'Đóng tìm tin nhắn' : 'Tìm tin nhắn', icon: <Search size={16} />, onSelect: () => setSearching((value) => !value) });
    items.push(mute.item);
    items.push({ id: 'info', label: infoOpen ? 'Ẩn thông tin hội thoại' : 'Thông tin hội thoại', icon: <PanelRight size={16} />, separatorBefore: true, onSelect: () => setInfoOpen((value) => !value) });
    (extraMenuItems ?? []).forEach((item, index) => items.push(index === 0 ? { ...item, separatorBefore: true } : item));
    return items;
  };
  const remindersNode = reminderAdapter ? (
    <ChatReminders
      adapter={reminderAdapter}
      open={remindersOpen}
      onOpenChange={setRemindersOpen}
      draft={reminderDraft}
      onDraftHandled={() => setReminderDraft(null)}
      onJumpToMessage={(messageId) => showOriginal(messageId)}
    />
  ) : null;
  const headerActions = tightHeader ? (
    <>
      {showCalls ? (
        <ChatIconButton label="Gọi thoại" onClick={() => onCall?.('voice', title)}>
          <ConnectIcon slot="connect.portal.call" icon={Phone} size={18} />
        </ChatIconButton>
      ) : null}
      {remindersNode}
      <span ref={moreButton} style={{ display: 'contents' }}>
        <ChatIconButton label={HEADER_MORE_LABEL} title="Thêm" expanded={headerMore.open} onClick={() => headerMore.toggle(moreButton.current?.firstElementChild, tightItems())}>
          <MoreHorizontal aria-hidden="true" />
        </ChatIconButton>
      </span>
      {headerMore.menu}
    </>
  ) : (
    <>
      {showCalls ? (
        <>
          <ChatIconButton label="Gọi thoại" onClick={() => onCall?.('voice', title)}>
            <ConnectIcon slot="connect.portal.call" icon={Phone} size={18} />
          </ChatIconButton>
          <ChatIconButton label="Gọi video" onClick={() => onCall?.('video', title)}>
            <ConnectIcon slot="connect.portal.video" icon={Video} size={18} />
          </ChatIconButton>
        </>
      ) : null}
      {showMeetings ? (
        <ChatIconButton label="Họp online" title="Họp online" onClick={() => onMeetings?.()}>
          <Presentation aria-hidden="true" />
        </ChatIconButton>
      ) : null}
      {isGroup ? (
        <ChatIconButton label="Lịch nhóm" title="Lịch nhóm và sự kiện" onClick={() => setCalendarOpen(true)}>
          <CalendarDays aria-hidden="true" />
        </ChatIconButton>
      ) : null}
      <ChatIconButton label="Tìm tin nhắn" title="Tìm tin nhắn trong cuộc trò chuyện" className={cx.hideNarrow} active={searching} pressed={searching} onClick={() => setSearching((value) => !value)}>
        <Search aria-hidden="true" />
      </ChatIconButton>
      {remindersNode}
      {/* Vỏ không chiếm chỗ (display: contents) chỉ để lấy vị trí nút mà mở menu thời hạn ngay dưới nút. */}
      <span ref={muteButton} style={{ display: 'contents' }}>
        <ChatIconButton
          label={mute.muted ? 'Bật thông báo cuộc này' : 'Tắt thông báo cuộc này'}
          title={mute.muted ? `Đang tắt thông báo ${mute.note}. Bấm để bật lại.` : 'Tắt thông báo cuộc này'}
          className={cx.hideNarrow}
          expanded={mute.muted ? undefined : mute.open}
          onClick={() => mute.toggle(muteButton.current?.firstElementChild as HTMLElement | null)}
        >
          {mute.muted ? <BellOff aria-hidden="true" /> : <Bell aria-hidden="true" />}
        </ChatIconButton>
      </span>
      <ChatIconButton label="Thông tin hội thoại" title={infoOpen ? 'Ẩn thông tin hội thoại' : 'Hiện thông tin hội thoại'} active={infoOpen} pressed={infoOpen} onClick={() => setInfoOpen((value) => !value)}>
        <PanelRight aria-hidden="true" />
      </ChatIconButton>
      {extraMenuItems && extraMenuItems.length > 0 ? (
        <>
          <span ref={moreButton} style={{ display: 'contents' }}>
            <ChatIconButton label={HEADER_MORE_LABEL} title="Thêm" expanded={headerMore.open} onClick={() => headerMore.toggle(moreButton.current?.firstElementChild, [...extraMenuItems])}>
              <MoreHorizontal aria-hidden="true" />
            </ChatIconButton>
          </span>
          {headerMore.menu}
        </>
      ) : null}
    </>
  );
  const picture = <PresenceBadge view={agentPresence}><ConversationPicture conversation={conversation} agent={agent} tenantName={tenantName} size={36} /></PresenceBadge>;

  return (
    <LocationBackendProvider value={sharing.backend}>
    <ChatThreadArea narrow={infoOpen && narrow}>
      <ChatThreadFrame label={`Hội thoại ${title}`} onDropFiles={(files) => composer.current?.addFiles(files)} dropDisabled={!canPost || Boolean(editing)}>
        <ChatThreadHeader headerRef={headerRef} avatar={picture} title={title} subtitle={headerSubtitle} infoOpen={infoOpen} onToggleInfo={() => setInfoOpen((value) => !value)} onBack={onBack} actions={headerActions} />
        {searching ? <ThreadSearch search={search} nameOf={nameOf} onJump={jumpTo} onClose={() => setSearching(false)} /> : null}
        <PinnedBar
          pins={pins.map((pin) => ({ id: pin.message.id, senderId: pin.message.senderId, body: pin.message.body, hasAttachments: pin.message.attachments.length > 0, pinnedBy: pin.pinnedBy }))}
          nameOf={nameOf}
          onJump={(id) => void jumpTo(id).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không mở được tin nhắn này.'))}
          onUnpin={canPin ? (id) => void run(() => backend.pin(id, false)) : undefined}
        />
        <ChatMessageList
          ref={scroller}
          onScroll={(event) => {
            const element = event.currentTarget;
            atBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < BOTTOM_SLACK_PX;
            if (atBottom.current) setUnseenBelow(false);
            if (element.scrollTop < TOP_LOAD_PX && hasMore && !loadingOlder && messages.length > 0) void loadOlder();
          }}
        >
          {loadingOlder ? <ChatThreadNotice>Đang tải tin cũ hơn…</ChatThreadNotice> : null}
          {!data && !loadError ? <ChatThreadNotice>Đang tải tin nhắn…</ChatThreadNotice> : null}
          {!data && loadError ? (
            <ChatThreadEmpty icon={<MessageCircle aria-hidden="true" />} title="Không tải được tin nhắn">
              {loadError}
              <button type="button" className={ui.link} onClick={() => void load()}>Thử lại</button>
            </ChatThreadEmpty>
          ) : null}
          {data && messages.length === 0 ? (
            <ChatThreadEmpty icon={<MessageCircle aria-hidden="true" />} title="Chưa có tin nhắn">
              Gửi lời chào để bắt đầu trò chuyện với {tenantName || 'doanh nghiệp'}.
            </ChatThreadEmpty>
          ) : null}
          <div className={mx.pressZone} {...longPress}>{rows}</div>
        </ChatMessageList>
        {unseenBelow ? (
          <ChatJumpLatest
            onClick={() => {
              const element = scroller.current;
              if (element) element.scrollTop = element.scrollHeight;
              atBottom.current = true;
              setUnseenBelow(false);
            }}
          />
        ) : null}
        <ChatThreadStatus error={error} onDismiss={() => setError(null)}>
          {voice.recording ? (
            <span className={cx.recording} role="status">
              <span className={cx.recordDot} aria-hidden="true" /> Đang ghi âm {Math.floor(voice.seconds / 60)}:{String(voice.seconds % 60).padStart(2, '0')}. Bấm nút vuông để gửi.
            </span>
          ) : typingLabels.length > 0 ? (
            <span>{typingText(typingNames, typingUnnamed)}</span>
          ) : null}
        </ChatThreadStatus>
        {canPost ? (
          // "#" gắn đơn (mẫu màn 4) là bảng của phần CRM (`ErpRefZone`); `ComposerTriggerZone` là chỗ cắm ký tự gợi mở khác (`registerConnectComposerTrigger('customer', …)`).
          <ErpRefZone
            kind={backend.kind}
            conversationId={conversationId}
            onSent={() => {
              atBottom.current = true;
              onSent?.(sentPreview({ attachments: [null] }));
              void load();
              onChanged?.();
            }}
          >
          <ComposerTriggerZone side="customer" composer={composer}>
          <Composer
            ref={composer}
            conversationId={conversationId}
            me={meId}
            people={mentionable}
            nameOf={nameOf}
            allowMentionAll={false}
            renderMentionAvatar={(person) => <SenderAvatar conversationId={conversationId} id={person.id} name={person.fullName} staff={isStaff(person.id)} size={26} />}
            draftKind="chat"
            onRestoreContext={(context) => {
              if (context.editing) {
                setReplyTo(null);
                setReplyAttachment(null);
                setEditing(context.editing as ConnectMessageView);
              } else {
                setReplyTo(context.replyTo as ConnectMessageView | null);
                setReplyAttachment(context.replyAttachmentId ?? null);
              }
            }}
            replyTo={replyTo}
            replyAttachmentId={replyAttachment}
            replyThumbUrl={thumbUrl}
            editing={editing}
            onCancelContext={() => {
              setReplyTo(null);
              setReplyAttachment(null);
              setEditing(null);
            }}
            onSubmit={submit}
            onSaveEdit={async (message, body, mentions) => {
              // Nhóm: gửi kèm danh sách nhắc tên mới (bỏ nhắc ai thì máy chủ bỏ theo); 1-1 không có nhắc tên.
              if (isGroup && backend.kind === 'customer') await customerApi.editMessage(message.id, body, mentions);
              else await backend.edit(message.id, body);
              setEditing(null);
              await load();
            }}
            onTyping={(typing) => {
              if (typing && backend.kind === 'customer') sendCustomerTyping(conversationId);
            }}
            onSendSticker={async (stickerId, reply, attachmentId) => {
              toBottom();
              await backend.send(conversationId, {
                body: '',
                sticker: stickerId,
                replyToId: reply?.id ?? null,
                ...(reply && attachmentId ? { replyToAttachmentId: attachmentId } : {}),
                clientId: crypto.randomUUID(),
              });
              setReplyTo(null);
              setReplyAttachment(null);
              atBottom.current = true;
              onSent?.(sentPreview({ sticker: stickerId }));
              await load();
              onChanged?.();
            }}
            onSendLocation={async (shared) => {
              toBottom();
              const { warning } = await sharing.send(conversationId, shared);
              if (warning) setError(warning);
              atBottom.current = true;
              onSent?.(sentPreview({ location: shared }));
              await load();
              onChanged?.();
            }}
            allowLiveLocation={sharing.allowLive}
            uploadFile={upload}
            imageAccept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,video/quicktime"
            extraTools={<ErpRefButton />}
            /* Ghi âm cạnh nút Gửi (như bản mẫu): ở màn hẹp các công cụ khác gom vào nút "+", ghi âm vẫn bấm/dừng được ngay. */
            trailingTools={
                <ChatIconButton
                  label={voice.recording ? 'Dừng và gửi ghi âm' : 'Ghi âm'}
                  active={voice.recording}
                  pressed={voice.recording}
                  disabled={Boolean(editing)}
                  onClick={() => void voice.toggle()}
                >
                  {voice.recording ? <Square aria-hidden="true" /> : <Mic aria-hidden="true" />}
                </ChatIconButton>
            }
            placeholder="Nhắn tin…"
            ariaLabel="Nhập tin nhắn"
          />
          </ComposerTriggerZone>
          </ErpRefZone>
        ) : (
          <ChatPostLocked icon={<Lock aria-hidden="true" />}>
            {dissolved ? 'Nhóm đã giải tán. Bạn vẫn xem được tin nhắn cũ nhưng không gửi tin được nữa.' : 'Chỉ trưởng nhóm và phó nhóm được gửi tin.'}
          </ChatPostLocked>
        )}
      </ChatThreadFrame>

      {infoOpen ? (
        <>
          {narrow ? <ChatInfoScrim onClose={() => setInfoOpen(false)} /> : null}
          <CustomerInfoPanel
            backend={backend}
            conversation={conversation}
            meId={meId}
            tenantName={tenantName}
            title={title}
            subtitle={subtitle}
            picture={<ConversationPicture conversation={conversation} agent={agent} tenantName={tenantName} size={64} />}
            onClose={() => setInfoOpen(false)}
            onSearch={() => {
              setSearching(true);
              if (narrow) setInfoOpen(false);
            }}
            onPrefs={setPrefs}
            onChanged={() => {
              void load();
              onChanged?.();
            }}
            onLeft={onLeft}
            onOpenSaved={onOpenSaved}
            {...(reminderAdapter ? { onOpenReminders: () => { if (narrow) setInfoOpen(false); setRemindersOpen(true); } } : {})}
            onJumpToMessage={(messageId, attachmentId) => {
              if (narrow) setInfoOpen(false);
              showOriginal(messageId, attachmentId);
            }}
          />
        </>
      ) : null}

      {mute.menu}
      {menu.element}
      {calendarOpen ? <GroupCalendarSheet side={backend.kind} conversationId={conversationId} groupTitle={title} canCreate={!dissolved && (manager || conversation.groupSettings?.membersPin !== false)} onClose={() => setCalendarOpen(false)} /> : null}
      {viewer ? <ImageLightbox url={viewer.url} attachment={viewer.attachment} download={download} gallery={gallery} onReply={(attachment) => {
        // "Trả lời" trong màn xem ảnh: trả lời đúng ảnh đang xem.
        const target = messages.find((m) => m.id === viewer.messageId);
        if (target) startReply(target, attachment.id);
      }} onShowMessage={showOriginal} onClose={() => setViewer(null)} /> : null}
      {filePreview.preview}
      {forwarding ? (
        <ForwardDialog
          targets={otherTargets}
          tenantName={tenantName}
          onClose={() => setForwarding(null)}
          onSend={async (ids) => {
            await customerApi.forward(forwarding.id, ids);
            onChanged?.();
          }}
        />
      ) : null}
    </ChatThreadArea>
    </LocationBackendProvider>
  );
}
