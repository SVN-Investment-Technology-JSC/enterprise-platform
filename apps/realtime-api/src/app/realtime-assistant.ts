import { MESSAGE_FIELDS, messageCipher, type MessageCipher } from '@enterprise-platform/contracts-integration/message-crypto';
import {
  CORE_CHAT_MESSAGE_EVENT,
  WORKSPACE_CHAT_MESSAGE_CREATED,
  WORKSPACE_MENTION_CREATED,
  parseMessagePayload,
  parseWorkspacePushPayload,
  pushMessageFor,
  withProjectAdmins,
  workspacePushMessageFor,
} from '@enterprise-platform/contracts-chat';
import type { IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import { notificationDeepLink, type NotificationRecord } from '@enterprise-platform/contracts-realtime';
import { CONNECT_MESSAGE_SENT_EVENT, CONNECT_PARTNER_NOTICE_EVENT, parsePartnerNotice, partnerNoticeLink } from '@enterprise-platform/contracts-connect';
import { connectStaffNotifies, connectStaffPushText, parseConnectMessage } from '@enterprise-platform/platform-connect/staff-notify';
import { createHash } from 'node:crypto';
import type { Pool } from 'pg';

/**
 * Giao thông báo cho TRỢ LÝ MÁY TÍNH (Windows) của người dùng: chương trình nhỏ ở khay hệ thống, liên kết với tài khoản,
 * báo khi người dùng KHÔNG mở web. Thiết kế (xem docs/desktop-assistant.md):
 *  · mọi thứ của trợ lý nằm ở phòng riêng (`assistant`), không động tới phòng của web, trạng thái trực tuyến hay Web Push;
 *  · chỉ giao cho người đã liên kết ít nhất một máy;
 *  · `alert` = người đó KHÔNG đang nhìn trang ERP lúc thông báo phát sinh (trợ lý chỉ im khi tab web đang hiện và cửa sổ đang được chọn; có tab mở
 *    ở nền thì vẫn báo; luôn ghi danh sách);
 *  · mọi thông báo được lưu vào hộp 14 ngày để máy tắt/mất mạng nối lại là bù được;
 *  · lỗi ở đây không bao giờ làm hỏng việc giao cho web (mọi lỗi bị nuốt, ghi nhật ký).
 */

export type AssistantCategory = 'notification' | 'chat' | 'work_chat';

export interface AssistantNotice {
  readonly id: string;
  readonly category: AssistantCategory;
  readonly title: string;
  readonly body: string;
  /** Đường dẫn tương đối của ERP, luôn bắt đầu bằng `/`. */
  readonly link: string;
  readonly occurredAt: string;
  readonly alert: boolean;
  /** Đã đọc (trên chuông của web, hoặc đã đọc lúc bù thông báo cũ). Vắng = chưa biết, coi như chưa đọc. */
  readonly read?: boolean;
}

export type DraftNotice = Omit<AssistantNotice, 'alert' | 'read'> & {
  /** Mã thông báo chuông gốc (`notification_schema.notifications.id`), chỉ có ở mục loại `notification`. */
  readonly sourceId?: string;
};

/** Bù thông báo chuông CŨ vào hộp trợ lý: trong chừng này ngày gần đây, tối đa chừng này mục. */
export const BACKFILL_DAYS = 14;
export const BACKFILL_LIMIT = 200;

/** Bản ghi chuông (dạng của module Thông báo) → thông báo trợ lý; dùng chung cho thông báo mới và bù thông báo cũ. */
export function bellNotice(record: Partial<NotificationRecord>, occurredAt: string): DraftNotice | undefined {
  if (typeof record.id !== 'string' || !record.id) return undefined;
  const title = clip(record.title, TITLE_MAX);
  if (!title) return undefined;
  return {
    id: `n:${record.id}`,
    sourceId: UUID.test(record.id) ? record.id : undefined,
    category: 'notification',
    title,
    body: clip(record.body, BODY_MAX),
    link: safeLink(notificationDeepLink(typeof record.deepLink === 'string' ? record.deepLink : undefined)) ?? FALLBACK_LINK,
    occurredAt,
  };
}

export const ASSISTANT_NOTICE_EVENT = 'assistant.notice';
export const ASSISTANT_REVOKED_EVENT = 'assistant.revoked';
/**
 * Thông báo chuông bị XOÁ vì việc đã xong (đơn đã duyệt, hồ sơ kết thúc, công việc hoàn thành...): app gỡ các mục có `id` này khỏi
 * danh sách và kho cục bộ. Dữ liệu: `{ ids: string[], occurredAt }`, `ids` là `Notice.id` (cùng id đã giao bằng `assistant.notice`).
 */
export const ASSISTANT_NOTICE_REMOVED_EVENT = 'assistant.notice.removed';

export interface AssistantNoticeRemoval {
  readonly ids: readonly string[];
  readonly occurredAt: string;
}

/** Mọi socket trợ lý của một người (nhận thông báo). Tách hẳn khỏi phòng của web. */
export function assistantRoom(tenantId: string, userId: string): string {
  return `tenant:${tenantId}:assistant:${userId}`;
}

/** Các socket của một máy (để ngắt đúng máy khi gỡ liên kết). */
export function assistantDeviceRoom(tenantId: string, deviceId: string): string {
  return `tenant:${tenantId}:assistant-device:${deviceId}`;
}

/** Loại sự kiện (hàng đợi của realtime phải đăng ký) mà trợ lý cần ngoài `notification.delivery.v1`. */
export const ASSISTANT_SOURCE_EVENTS = [CORE_CHAT_MESSAGE_EVENT, WORKSPACE_CHAT_MESSAGE_CREATED, WORKSPACE_MENTION_CREATED, CONNECT_PARTNER_NOTICE_EVENT] as const;

/** `sourceType` của thông báo chuông sinh từ tin chat Workspace (`workspace.chat.message.created`, `workspace.mention.created`). */
const WORKSPACE_CHAT_BELL_SOURCE = 'workspace_chat_message';

/**
 * Người thấy MỌI dự án (quản trị tenant hoặc giữ `workspace.project.admin`), tham số `$1` = tên quyền. Cùng cách xác định vai/quyền với
 * `PROJECT_ADMINS_SQL` của platform-chat (realtime không phụ thuộc platform-chat nên viết lại ở đây).
 */
export const PROJECT_ADMINS_SQL = `SELECT DISTINCT u.id
  FROM core_schema.users u
 WHERE u.status = 'active' AND u.is_active = true
   AND (
     EXISTS (
       SELECT 1 FROM core_schema.user_roles ur
         JOIN core_schema.roles r ON r.id = ur.role_id
         LEFT JOIN core_schema.role_permissions rp ON rp.role_id = r.id
         LEFT JOIN core_schema.permission_actions pa ON pa.permission_id = rp.permission_id
        WHERE ur.user_id = u.id AND (r.key = 'tenant-admin' OR pa.action_key = $1))
     OR EXISTS (SELECT 1 FROM core_schema.user_permission_grants g WHERE g.user_id = u.id AND g.action_key = $1)
   )`;

const TITLE_MAX = 300;
const BODY_MAX = 600;
const LINK_MAX = 500;
const FALLBACK_LINK = '/dashboard';

const clip = (value: unknown, max: number): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** Đường dẫn tương đối của chính ERP; từ chối `//`, `\`, ký tự điều khiển, giao thức lạ. */
export function safeLink(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > LINK_MAX) return undefined;
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return undefined;
  // Ký tự điều khiển (xuống dòng, NUL...) không được có trong đường dẫn.
  if ([...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return undefined;
  return value;
}

export interface DraftFor {
  readonly userId: string;
  readonly notice: DraftNotice;
}

/**
 * Thông báo trên chuông (`notification.delivery.v1`) → thông báo trợ lý. Chỉ `notification.created`: bản cập nhật gộp và
 * "đã đọc" không phải thông báo mới.
 */
export function draftsFromBell(event: IntegrationEventEnvelope): DraftFor[] {
  const envelope = event.payload as { event?: unknown; userId?: unknown; occurredAt?: unknown; data?: unknown } | null;
  if (!envelope || envelope.event !== 'notification.created' || typeof envelope.userId !== 'string' || !envelope.userId) return [];
  // Bản ghi chuông nằm trong `data.notification` (notification_events.payload của module Thông báo); chấp nhận cả dạng phẳng cũ.
  const data = envelope.data as { notification?: Partial<NotificationRecord> } & Partial<NotificationRecord> | null;
  const record = (data && typeof data.notification === 'object' && data.notification ? data.notification : data) as Partial<NotificationRecord> | null;
  if (!record) return [];
  // Tin và nhắc tên ở trao đổi CHUNG của dự án vừa có thông báo chuông vừa có tin `work_chat` (cùng một tin): chỉ giữ bản chat để không bắn hai toast.
  if (record.sourceType === WORKSPACE_CHAT_BELL_SOURCE) return [];
  const notice = bellNotice(record, typeof envelope.occurredAt === 'string' ? envelope.occurredAt : event.occurredAt);
  return notice ? [{ userId: envelope.userId.toLowerCase(), notice }] : [];
}

/** Mã thông báo chuông (`notification_schema.notifications.id`) bị xoá khỏi chuông: `notification.summary-updated` kèm `removedNotificationIds`. */
export interface BellRemoval {
  readonly userId: string;
  /** Id gốc của chuông (khớp `desktop_notices.source_id`). */
  readonly sourceIds: readonly string[];
}

export function removalsFromBell(event: IntegrationEventEnvelope): BellRemoval | undefined {
  const envelope = event.payload as { event?: unknown; userId?: unknown; data?: unknown } | null;
  if (!envelope || envelope.event !== 'notification.summary-updated' || typeof envelope.userId !== 'string' || !envelope.userId) return undefined;
  const data = envelope.data as { removedNotificationIds?: unknown } | null;
  const ids = Array.isArray(data?.removedNotificationIds)
    ? data.removedNotificationIds.filter((item): item is string => typeof item === 'string' && UUID.test(item))
    : [];
  return ids.length > 0 ? { userId: envelope.userId.toLowerCase(), sourceIds: [...new Set(ids)] } : undefined;
}

/** Tin chat nội bộ (`core.chat.message`) → một thông báo cho mỗi người nhận (trừ người gửi). */
export function draftsFromChat(event: IntegrationEventEnvelope): DraftFor[] {
  const payload = parseMessagePayload(event.payload);
  if (!payload) return [];
  const actor = payload.actorUserId.toLowerCase();
  return payload.recipientUserIds
    .filter((userId) => userId !== actor)
    .map((userId) => {
      const message = pushMessageFor(payload, userId);
      return {
        userId,
        notice: {
          id: `c:${payload.messageId}`,
          category: 'chat' as const,
          title: clip(message.title, TITLE_MAX),
          body: clip(message.body, BODY_MAX),
          link: safeLink(message.url) ?? FALLBACK_LINK,
          occurredAt: event.occurredAt,
        },
      };
    });
}

/** Cuộc gọi nhỡ (hết chuông / người gọi huỷ) cho người được mời mà không nhận, không tự từ chối. */
export interface MissedCallInput {
  readonly callId: string;
  readonly conversationId: string;
  readonly initiatorId: string;
  readonly media: 'audio' | 'video';
  readonly missedUserIds: readonly string[];
  readonly occurredAt: string;
}

/**
 * Thông báo "Cuộc gọi nhỡ" cho trợ lý máy tính (loại `chat`, bấm mở đúng hội thoại `/dashboard#chat/<id>`): cùng câu chữ với thông báo đẩy của
 * mobile (`<tên người gọi> · Thoại|Video`). Mỗi (người, cuộc gọi) một mục.
 */
export function draftsFromMissedCall(input: MissedCallInput, callerName: string): DraftFor[] {
  const link = safeLink(`/dashboard#chat/${input.conversationId}`) ?? FALLBACK_LINK;
  const body = clip(`${callerName} · ${input.media === 'video' ? 'Video' : 'Thoại'}`, BODY_MAX);
  return [...new Set(input.missedUserIds.map((id) => id.toLowerCase()))]
    .filter((userId) => userId !== input.initiatorId.toLowerCase())
    .map((userId) => ({
      userId,
      notice: { id: `m:${input.callId}`, category: 'chat' as const, title: 'Cuộc gọi nhỡ', body, link, occurredAt: input.occurredAt },
    }));
}

/** Sự kiện tin của ERP Connect (khách ↔ nhân viên); realtime-api đã nhận nó cho tín hiệu Connect. */
export const CONNECT_MESSAGE_EVENT = CONNECT_MESSAGE_SENT_EVENT;

/**
 * Tin KHÁCH nhắn (hoặc thẻ cuộc gọi nhỡ của khách), và tin của đồng nghiệp trong NHÓM khách (`connectStaffNotifies`, như nhóm chat nội bộ) → thông báo trợ lý loại
 * `chat` (tin Connect không lên chuông nên trợ lý báo ở đây, như chat nội bộ). Người nhận do bên gọi tính (cùng người nhận với thông báo đẩy điện thoại: phụ trách,
 * thành viên, được giao, Hộp thư chung; bỏ người tắt thông báo hội thoại trừ khi được @nhắc). Bấm mở `/dashboard#chat/khach/<id>`: khung chat mở đúng hội thoại khách ở
 * tab Khách hàng (kể cả hội thoại ở "Chờ nhận" không nằm trong danh sách "Của tôi"). Tin hệ thống, tin nhân viên trong hội thoại 1-1: không ai.
 */
export function draftsFromConnect(event: IntegrationEventEnvelope, recipients: readonly string[]): DraftFor[] {
  const payload = parseConnectMessage(event.payload);
  if (!payload || !connectStaffNotifies(payload)) return [];
  const content = connectStaffPushText(payload);
  const link = safeLink(`/dashboard#chat/khach/${payload.conversationId}`) ?? FALLBACK_LINK;
  const sender = payload.senderId?.toLowerCase();
  return [...new Set(recipients.map((id) => id.toLowerCase()))].filter((userId) => userId !== sender).map((userId) => ({
    userId,
    notice: {
      id: `x:${payload.messageId}`,
      category: 'chat' as const,
      title: clip(content.title, TITLE_MAX),
      body: clip(content.body, BODY_MAX),
      link,
      occurredAt: event.occurredAt,
    },
  }));
}

/**
 * Cầu nối tài khoản ERP (`connect.partner.notice`, tenant = công ty của người nhận): tin / thông báo ở hội thoại mình là KHÁCH của doanh nghiệp khác → thông báo trợ lý loại
 * `chat` (chữ do doanh nghiệp kia dựng, đúng cài đặt ẩn xem trước). Bấm mở `/dashboard#chat/khach/p~<mã>~<id>`: trang chat của trợ lý mở đúng mục ngoài (không đổi app).
 * Một mục cho mỗi (sự kiện gốc, người nhận).
 */
export function draftsFromPartnerNotice(event: IntegrationEventEnvelope): DraftFor[] {
  const notice = parsePartnerNotice(event.payload);
  if (!notice) return [];
  return [
    {
      userId: notice.userId,
      notice: {
        id: `xp:${notice.sourceEventId}`,
        category: 'chat' as const,
        title: clip(notice.title, TITLE_MAX),
        body: clip(notice.body, BODY_MAX),
        link: safeLink(partnerNoticeLink(notice.tenantCode, notice.conversationId)) ?? FALLBACK_LINK,
        occurredAt: event.occurredAt,
      },
    },
  ];
}

/** Tin chat công việc / dự án và nhắc tên (`workspace.chat.message.created`, `workspace.mention.created`). */
export async function draftsFromWorkChat(
  event: IntegrationEventEnvelope,
  actorName: (userId: string) => Promise<string>,
  /** Người thấy mọi dự án (quản trị tenant, `workspace.project.admin`): cũng nhận tin thường của mọi kênh (xem `withProjectAdmins`). */
  projectAdmins: readonly string[] = [],
): Promise<DraftFor[]> {
  const parsed = parseWorkspacePushPayload(event.type, event.payload);
  if (!parsed) return [];
  const payload = withProjectAdmins(parsed, projectAdmins);
  const actor = payload.actorUserId.toLowerCase();
  const recipients = payload.recipientUserIds.filter((userId) => userId !== actor);
  if (recipients.length === 0) return [];
  const message = workspacePushMessageFor(payload, await actorName(actor));
  return recipients.map((userId) => ({
    userId,
    notice: {
      // Cùng id cho tin thường và nhắc tên của một tin: hộp thông báo khử trùng theo (người, id).
      id: `w:${payload.messageId}`,
      category: 'work_chat' as const,
      title: clip(message.title, TITLE_MAX),
      body: clip(message.body, BODY_MAX),
      link: safeLink(message.url) ?? FALLBACK_LINK,
      occurredAt: event.occurredAt,
    },
  }));
}

/** Hộp thông báo của trợ lý (DB của công ty, `core_schema.desktop_notices`). */
export interface AssistantInbox {
  /** Ghi một thông báo; `false` khi đã có (người, id) này rồi, hoặc khi chưa có bảng (công ty chưa được nâng cấp). */
  add(tenantId: string, userId: string, notice: DraftNotice): Promise<boolean>;
  /** Xoá khỏi hộp các mục chuông có mã gốc này (chuông đã xoá chúng); trả số mục vừa xoá. Thiếu bảng/cột: 0. */
  removeBySource?(tenantId: string, userId: string, sourceIds: readonly string[]): Promise<number>;
}

/** Ngày giờ ISO an toàn từ giá trị của PostgreSQL. */
const iso = (value: Date | string | null | undefined): string | undefined => (value ? new Date(value).toISOString() : undefined);

export interface AssistantDeliveryDeps {
  /** Những người trong công ty đang có ít nhất một máy liên kết. */
  readonly deviceUsers: (tenantId: string) => Promise<ReadonlySet<string>>;
  readonly inbox: AssistantInbox;
  /** Người dùng đang THỰC SỰ nhìn trang ERP trong trình duyệt (tab hiện + cửa sổ được chọn), không phải chỉ có tab mở. */
  readonly webLooking: (tenantId: string, userId: string) => Promise<boolean>;
  readonly emit: (tenantId: string, userId: string, notice: AssistantNotice) => Promise<void>;
  /** Báo mọi máy của người dùng gỡ các mục (`assistant.notice.removed`). */
  readonly emitRemoved?: (tenantId: string, userId: string, removal: AssistantNoticeRemoval) => Promise<void>;
  readonly actorName: (tenantId: string, userId: string) => Promise<string>;
  /**
   * Nhân viên được báo một tin Connect (gói `connect.message.sent` gốc): cùng luật với thông báo đẩy điện thoại. Vắng thì trợ lý không báo tin khách.
   */
  readonly connectRecipients?: (tenantId: string, payload: unknown) => Promise<readonly string[]>;
  /** Mã (chữ thường) người thấy mọi dự án của công ty: quản trị tenant hoặc giữ `workspace.project.admin`. Vắng thì không cộng ai. */
  readonly projectAdmins?: (tenantId: string) => Promise<readonly string[]>;
  readonly log?: (message: string, error: unknown) => void;
}

const DEVICE_USERS_TTL_MS = 30_000;
const PROJECT_ADMINS_TTL_MS = 60_000;

export class RealtimeAssistantDelivery {
  private readonly cache = new Map<string, { at: number; users: ReadonlySet<string> }>();
  private readonly adminCache = new Map<string, { at: number; ids: readonly string[] }>();

  constructor(
    private readonly deps: AssistantDeliveryDeps,
    private readonly now: () => number = Date.now,
    private readonly enabled = true,
  ) {}

  /** Có phải sự kiện mà trợ lý quan tâm (để bộ giao sự kiện biết thay vì ném lỗi "loại sự kiện lạ"). */
  static handles(type: string): boolean {
    return (ASSISTANT_SOURCE_EVENTS as readonly string[]).includes(type);
  }

  /** Không bao giờ ném lỗi. */
  async handle(event: IntegrationEventEnvelope): Promise<void> {
    if (!this.enabled) return;
    try {
      const removal = event.type === 'notification.delivery.v1' ? removalsFromBell(event) : undefined;
      if (removal) {
        await this.removeFromDevices(event, removal);
        return;
      }
      const drafts = await this.drafts(event);
      if (drafts.length === 0) return;
      const users = await this.deviceUsersOf(event.tenantId);
      for (const draft of drafts) {
        if (!users.has(draft.userId)) continue;
        await this.deliverOne(event.tenantId, draft).catch((error) => this.deps.log?.('assistant delivery failed', error));
      }
    } catch (error) {
      this.deps.log?.('assistant event failed', error);
    }
  }

  /** Cuộc gọi nhỡ (do realtime-api biết ngay lúc hết chuông): chỉ người có máy trợ lý liên kết. Không bao giờ ném. */
  async missedCall(tenantId: string, input: MissedCallInput): Promise<void> {
    if (!this.enabled || input.missedUserIds.length === 0) return;
    try {
      const users = await this.deviceUsersOf(tenantId);
      const wanted = input.missedUserIds.filter((id) => users.has(id.toLowerCase()));
      if (wanted.length === 0) return;
      const callerName = await this.deps.actorName(tenantId, input.initiatorId.toLowerCase());
      for (const draft of draftsFromMissedCall({ ...input, missedUserIds: wanted }, callerName)) {
        await this.deliverOne(tenantId, draft).catch((error) => this.deps.log?.('assistant missed call failed', error));
      }
    } catch (error) {
      this.deps.log?.('assistant missed call failed', error);
    }
  }

  /**
   * Chuông đã xoá thông báo (việc xong): xoá cả bản sao trong hộp trợ lý (để lần tải danh sách sau không còn) rồi báo các máy gỡ mục.
   * Chỉ với người có máy liên kết. Xoá lại hay gửi lại đều vô hại (hộp không còn mục thì không báo thêm).
   */
  private async removeFromDevices(event: IntegrationEventEnvelope, removal: BellRemoval): Promise<void> {
    const users = await this.deviceUsersOf(event.tenantId);
    if (!users.has(removal.userId)) return;
    await this.deps.inbox.removeBySource?.(event.tenantId, removal.userId, removal.sourceIds);
    // Máy có thể còn giữ bản sao dù hộp không còn (đã dọn): luôn báo theo mã suy ra từ mã chuông, đúng như lúc giao (`stableUuid('n:' + mã chuông)`).
    const noticeIds = removal.sourceIds.map((sourceId) => stableUuid(`n:${sourceId}`));
    await this.deps.emitRemoved?.(event.tenantId, removal.userId, { ids: noticeIds, occurredAt: event.occurredAt });
  }

  private async drafts(event: IntegrationEventEnvelope): Promise<DraftFor[]> {
    if (event.type === 'notification.delivery.v1') return draftsFromBell(event);
    if (event.type === CORE_CHAT_MESSAGE_EVENT) return draftsFromChat(event);
    if (event.type === CONNECT_PARTNER_NOTICE_EVENT) return draftsFromPartnerNotice(event);
    if (event.type === CONNECT_MESSAGE_EVENT) {
      // Chỉ tin báo nhân viên (của khách; của đồng nghiệp trong nhóm khách); hỏi người nhận (truy vấn DB) sau khi đã lọc để tin không báo ai không tốn gì.
      const parsed = parseConnectMessage(event.payload);
      if (!parsed || !connectStaffNotifies(parsed) || !this.deps.connectRecipients) return [];
      return draftsFromConnect(event, await this.deps.connectRecipients(event.tenantId, event.payload));
    }
    if (event.type === WORKSPACE_CHAT_MESSAGE_CREATED || event.type === WORKSPACE_MENTION_CREATED) {
      // Mention: giữ nguyên chỉ người được nhắc, không cần tra quản trị.
      const admins = event.type === WORKSPACE_CHAT_MESSAGE_CREATED ? await this.projectAdminsOf(event.tenantId) : [];
      return draftsFromWorkChat(event, (userId) => this.deps.actorName(event.tenantId, userId), admins);
    }
    return [];
  }

  private async deliverOne(tenantId: string, draft: DraftFor): Promise<void> {
    // Mã thông báo (`n:<uuid>`, `c:<uuid>`...) đổi sang uuid ổn định MỘT lần: cùng giá trị khi lưu hộp và khi phát tới app.
    const notice: DraftNotice = { ...draft.notice, id: stableUuid(draft.notice.id) };
    // Ghi hộp trước: nếu đã giao rồi (sự kiện giao lại) thì không báo lần nữa.
    if (!(await this.deps.inbox.add(tenantId, draft.userId, notice))) return;
    const alert = !(await this.deps.webLooking(tenantId, draft.userId).catch(() => false));
    await this.deps.emit(tenantId, draft.userId, { ...notice, alert });
  }

  /** Người thấy mọi dự án, đệm 60 giây theo công ty; lỗi tra thì coi như không có (không chặn báo cho thành viên) và không đệm. */
  private async projectAdminsOf(tenantId: string): Promise<readonly string[]> {
    if (!this.deps.projectAdmins) return [];
    const now = this.now();
    const cached = this.adminCache.get(tenantId);
    if (cached && now - cached.at < PROJECT_ADMINS_TTL_MS) return cached.ids;
    try {
      const ids = (await this.deps.projectAdmins(tenantId)).map((id) => id.toLowerCase());
      this.adminCache.set(tenantId, { at: now, ids });
      return ids;
    } catch (error) {
      this.deps.log?.('assistant project admins failed', error);
      return [];
    }
  }

  private async deviceUsersOf(tenantId: string): Promise<ReadonlySet<string>> {
    const now = this.now();
    const cached = this.cache.get(tenantId);
    if (cached && now - cached.at < DEVICE_USERS_TTL_MS) return cached.users;
    const users = await this.deps.deviceUsers(tenantId);
    this.cache.set(tenantId, { at: now, users });
    return users;
  }
}

/** Hộp thông báo trên PostgreSQL của công ty. */
export class PostgresAssistantInbox implements AssistantInbox {
  /** Dọn (quá 14 ngày hoặc quá 500 mục mỗi người) mỗi chừng này lần ghi, không phải mỗi lần. */
  private writes = 0;
  /** Công ty chưa chạy migration core 0035 (chưa có cột source_id/read_at) hay chưa có bảng chuông: đọc như cũ, không có `read`. */
  private readonly legacy = new Set<string>();

  private columns(tenantId: string): string {
    return this.legacy.has(tenantId) ? 'd.id, d.category, d.title, d.body, d.link, d.occurred_at, d.seq' : NOTICE_COLUMNS;
  }

  private from(tenantId: string): string {
    return this.legacy.has(tenantId) ? 'core_schema.desktop_notices d' : NOTICE_FROM;
  }

  /** Lỗi do thiếu cột/bảng của phần "đã đọc" thì chuyển sang đọc như cũ và chạy lại MỘT lần. */
  private async withReadFallback<T>(tenantId: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      const failure = error as { code?: string; message?: string } | null;
      const readStateMissing = failure?.code === '42703' || (failure?.code === '42P01' && /notification_schema/.test(failure.message ?? ''));
      if (this.legacy.has(tenantId) || !readStateMissing) throw error;
      this.legacy.add(tenantId);
      return run();
    }
  }

  constructor(
    private readonly pool: (tenantId: string) => Promise<Pick<Pool, 'query'>>,
    private readonly sweepEvery = 25,
  ) {}

  async add(tenantId: string, userId: string, notice: DraftNotice): Promise<boolean> {
    const pool = await this.pool(tenantId);
    try {
      // Tiêu đề/nội dung ghi bản mã khi tenant bật mã hoá (docs/ma-hoa-tin-nhan.md); chuỗi đã cắt theo trần cũ trước khi mã hoá.
      const cipher = await messageCipher(pool);
      const values = [
        notice.id,
        userId,
        notice.category,
        cipher.seal(NOTICE_TITLE, notice.title),
        cipher.seal(NOTICE_BODY, notice.body),
        notice.link,
        notice.occurredAt,
      ];
      const result = await pool
        .query(
          `INSERT INTO core_schema.desktop_notices (id, user_id, category, title, body, link, occurred_at, source_id)
           VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7::timestamptz, $8::uuid)
           ON CONFLICT (user_id, id) DO NOTHING`,
          [...values, notice.sourceId ?? null],
        )
        .catch((error: unknown) => {
          // 42703: công ty chưa chạy migration core 0035 (chưa có cột source_id): ghi như cũ.
          if ((error as { code?: string } | null)?.code !== '42703') throw error;
          return pool.query(
            `INSERT INTO core_schema.desktop_notices (id, user_id, category, title, body, link, occurred_at)
             VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7::timestamptz)
             ON CONFLICT (user_id, id) DO NOTHING`,
            values,
          );
        });
      this.writes += 1;
      if (this.writes % this.sweepEvery === 0) void this.sweep(pool, userId).catch(() => undefined);
      return (result.rowCount ?? 0) > 0;
    } catch (error) {
      // 42P01: công ty chưa chạy migration core 0034: vẫn giao trực tiếp, chưa có hộp bù.
      if ((error as { code?: string } | null)?.code === '42P01') return true;
      throw error;
    }
  }

  async removeBySource(tenantId: string, userId: string, sourceIds: readonly string[]): Promise<number> {
    if (sourceIds.length === 0) return 0;
    const pool = await this.pool(tenantId);
    try {
      const result = await pool.query(
        `DELETE FROM core_schema.desktop_notices
          WHERE user_id = $1::uuid AND source_id = ANY($2::uuid[])`,
        [userId, [...sourceIds]],
      );
      return result.rowCount ?? 0;
    } catch (error) {
      // 42703/42P01: công ty chưa chạy migration core 0034/0035 (chưa có hộp hay cột source_id): không có gì để xoá.
      const code = (error as { code?: string } | null)?.code;
      if (code === '42703' || code === '42P01') return 0;
      throw error;
    }
  }

  /**
   * Thông báo chuông CŨ (trước khi liên kết máy, hoặc trước khi trợ lý nhận được chuông) cũng phải có trong trợ lý: bù từ chuông của web
   * (14 ngày gần nhất, tối đa 200 mục, mang trạng thái đã đọc). Chạy khi app đồng bộ lần đầu (không có mốc) hoặc khi hộp của người đó
   * chưa có mục chuông nào gắn nguồn. Mã mục giống hệt mã khi giao trực tiếp nên không trùng. Không bao giờ làm hỏng việc liệt kê.
   */
  async backfillBell(tenantId: string, userId: string, force: boolean): Promise<number> {
    const pool = await this.pool(tenantId);
    try {
      if (!force) {
        const has = await pool.query(`SELECT 1 FROM core_schema.desktop_notices WHERE user_id = $1::uuid AND source_id IS NOT NULL LIMIT 1`, [userId]);
        if (has.rowCount) return 0;
      }
      const bells = await pool.query<{ id: string; title: string; body: string | null; deep_link: string | null; created_at: Date | string; read_at: Date | string | null }>(
        `SELECT id::text, title, body, deep_link, created_at, read_at FROM notification_schema.notifications
          WHERE user_id = $1::uuid AND created_at > now() - make_interval(days => $2::int)
            AND (expires_at IS NULL OR expires_at > now())
          ORDER BY created_at DESC LIMIT $3`,
        [userId, BACKFILL_DAYS, BACKFILL_LIMIT],
      );
      // Cũ trước, mới sau: số thứ tự trong hộp tăng theo thời gian. Chuông có thể đã mã hoá: giải mã rồi ghi lại bản mã của hộp.
      const cipher = await messageCipher(pool);
      const rows = bells.rows
        .reverse()
        .map((row) => ({
          row,
          notice: bellNotice(
            {
              id: row.id,
              title: cipher.open(MESSAGE_FIELDS.notificationTitle, row.title),
              body: cipher.open(MESSAGE_FIELDS.notificationBody, row.body ?? ''),
              deepLink: row.deep_link ?? undefined,
            },
            iso(row.created_at) ?? new Date().toISOString(),
          ),
        }))
        .filter((entry): entry is { row: (typeof bells.rows)[number]; notice: DraftNotice } => Boolean(entry.notice));
      if (rows.length === 0) return 0;
      const result = await pool.query(
        `INSERT INTO core_schema.desktop_notices (id, user_id, category, title, body, link, occurred_at, source_id, read_at)
         SELECT x.id, $1::uuid, 'notification', x.title, x.body, x.link, x.occurred_at, x.source_id, x.read_at
           FROM unnest($2::uuid[], $3::text[], $4::text[], $5::text[], $6::timestamptz[], $7::uuid[], $8::timestamptz[])
                  WITH ORDINALITY AS x(id, title, body, link, occurred_at, source_id, read_at, ord)
          ORDER BY x.ord
         ON CONFLICT (user_id, id) DO NOTHING`,
        [
          userId,
          rows.map((entry) => stableUuid(entry.notice.id)),
          rows.map((entry) => cipher.seal(NOTICE_TITLE, entry.notice.title)),
          rows.map((entry) => cipher.seal(NOTICE_BODY, entry.notice.body)),
          rows.map((entry) => entry.notice.link),
          rows.map((entry) => entry.notice.occurredAt),
          rows.map((entry) => entry.notice.sourceId ?? null),
          rows.map((entry) => iso(entry.row.read_at) ?? null),
        ],
      );
      return result.rowCount ?? 0;
    } catch (error) {
      // Chưa có bảng/cột (công ty chưa chạy migration) hay không đọc được chuông: bỏ qua phần bù, danh sách vẫn trả bình thường.
      const code = (error as { code?: string } | null)?.code;
      if (code === '42P01' || code === '42703' || code === '3F000' || code === '42501') return 0;
      throw error;
    }
  }

  async list(tenantId: string, userId: string, afterId: string | undefined, limit: number): Promise<{ items: AssistantNotice[]; hasMore: boolean }> {
    const pool = await this.pool(tenantId);
    const size = Math.min(Math.max(Math.trunc(limit) || 100, 1), 200);
    await this.backfillBell(tenantId, userId, !afterId).catch(() => 0);
    return this.withReadFallback(tenantId, () => this.listPage(tenantId, pool, userId, afterId, size));
  }

  private async listPage(tenantId: string, pool: Pick<Pool, 'query'>, userId: string, afterId: string | undefined, size: number): Promise<{ items: AssistantNotice[]; hasMore: boolean }> {
    try {
      const after =
        afterId && UUID.test(afterId)
          ? (await pool.query<{ seq: string }>(`SELECT seq::text FROM core_schema.desktop_notices WHERE user_id = $1::uuid AND id = $2::uuid`, [userId, afterId])).rows[0]
          : undefined;
      const rows = after
        ? await pool.query<Row>(
            `SELECT ${this.columns(tenantId)} FROM ${this.from(tenantId)}
              WHERE d.user_id = $1::uuid AND d.seq > $2::bigint ORDER BY d.seq ASC LIMIT $3`,
            [userId, after.seq, size + 1],
          )
        : await pool.query<Row>(
            `SELECT * FROM (SELECT ${this.columns(tenantId)} FROM ${this.from(tenantId)}
                             WHERE d.user_id = $1::uuid ORDER BY d.seq DESC LIMIT $2) latest ORDER BY seq ASC`,
            [userId, size + 1],
          );
      // Chưa có mốc: lấy mới nhất, bỏ phần dư ở ĐẦU (cũ nhất); có mốc: bỏ phần dư ở CUỐI (còn mục mới hơn nữa).
      const hasMore = rows.rows.length > size;
      const page = hasMore ? (after ? rows.rows.slice(0, size) : rows.rows.slice(1)) : rows.rows;
      const cipher = await messageCipher(pool);
      return { items: page.map((row) => toNotice(row, cipher)), hasMore: Boolean(after) && hasMore };
    } catch (error) {
      const failure = error as { code?: string; message?: string } | null;
      // Chưa có bảng hộp (công ty chưa chạy core 0034): rỗng. Thiếu bảng chuông thì để `withReadFallback` đọc như cũ.
      if (failure?.code === '42P01' && !/notification_schema/.test(failure.message ?? '')) return { items: [], hasMore: false };
      throw error;
    }
  }

  /**
   * Trang CŨ HƠN (cho cuộn xuống tải thêm): tối đa `limit` mục ngay trước mốc `before` (mới nhất nếu không có mốc), có thể lọc theo
   * mục. Trả cũ → mới như `list`; `hasMore` = còn mục cũ hơn nữa. Mốc đã bị dọn khỏi hộp thì coi như hết (không đoán).
   */
  async listOlder(
    tenantId: string,
    userId: string,
    before: string | undefined,
    category: AssistantCategory | undefined,
    limit: number,
  ): Promise<{ items: AssistantNotice[]; hasMore: boolean }> {
    const pool = await this.pool(tenantId);
    const size = Math.min(Math.max(Math.trunc(limit) || 30, 1), 100);
    return this.withReadFallback(tenantId, () => this.olderPage(tenantId, pool, userId, before, category, size));
  }

  private async olderPage(
    tenantId: string,
    pool: Pick<Pool, 'query'>,
    userId: string,
    before: string | undefined,
    category: AssistantCategory | undefined,
    size: number,
  ): Promise<{ items: AssistantNotice[]; hasMore: boolean }> {
    try {
      let pivot: string | null = null;
      if (before) {
        const found = UUID.test(before)
          ? (await pool.query<{ seq: string }>(`SELECT seq::text FROM core_schema.desktop_notices WHERE user_id = $1::uuid AND id = $2::uuid`, [userId, before])).rows[0]
          : undefined;
        if (!found) return { items: [], hasMore: false };
        pivot = found.seq;
      }
      const rows = await pool.query<Row>(
        `SELECT ${this.columns(tenantId)} FROM ${this.from(tenantId)}
          WHERE d.user_id = $1::uuid AND ($2::bigint IS NULL OR d.seq < $2::bigint) AND ($3::text IS NULL OR d.category = $3)
          ORDER BY d.seq DESC LIMIT $4`,
        [userId, pivot, category ?? null, size + 1],
      );
      const hasMore = rows.rows.length > size;
      const cipher = await messageCipher(pool);
      return { items: rows.rows.slice(0, size).reverse().map((row) => toNotice(row, cipher)), hasMore };
    } catch (error) {
      const failure = error as { code?: string; message?: string } | null;
      // Chưa có bảng hộp (công ty chưa chạy core 0034): rỗng. Thiếu bảng chuông thì để `withReadFallback` đọc như cũ.
      if (failure?.code === '42P01' && !/notification_schema/.test(failure.message ?? '')) return { items: [], hasMore: false };
      throw error;
    }
  }

  /**
   * Trợ lý báo người dùng đã đọc: đánh dấu `read_at` trong hộp (theo mã, hoặc cả một mục). Chỉ chạm hộp riêng của trợ lý, không
   * chạm chuông của web. Trả số mục vừa đổi; công ty chưa chạy migration 0034/0035 thì 0.
   */
  async markRead(tenantId: string, userId: string, target: { ids?: readonly string[]; category?: AssistantCategory }): Promise<number> {
    const ids = [...new Set(target.ids ?? [])].filter((id) => UUID.test(id)).slice(0, STATE_LIMIT);
    if (ids.length === 0 && !target.category) return 0;
    const pool = await this.pool(tenantId);
    try {
      const result = await pool.query(
        `UPDATE core_schema.desktop_notices SET read_at = now()
          WHERE user_id = $1::uuid AND read_at IS NULL
            AND (id = ANY($2::uuid[]) OR ($3::text IS NOT NULL AND category = $3))`,
        [userId, ids, target.category ?? null],
      );
      return result.rowCount ?? 0;
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (code === '42703' || code === '42P01') return 0;
      throw error;
    }
  }

  /**
   * Máy hỏi trạng thái hiện tại của các mục đang giữ (tối đa 200 mã): `read` = server coi là đã đọc (đọc trong trợ lý hoặc trên chuông
   * của web), `removed` = không còn trong hộp (việc đã xong và chuông đã xoá, hoặc đã dọn quá hạn) nên máy gỡ khỏi danh sách.
   * Chưa có hộp (chưa chạy migration): trả rỗng, không bao giờ bảo máy gỡ.
   */
  async stateOf(tenantId: string, userId: string, ids: readonly string[]): Promise<{ read: string[]; removed: string[] }> {
    const wanted = [...new Set(ids)].filter((id) => UUID.test(id)).slice(0, STATE_LIMIT);
    if (wanted.length === 0) return { read: [], removed: [] };
    const pool = await this.pool(tenantId);
    return this.withReadFallback(tenantId, async () => {
      try {
        const readExpr = this.legacy.has(tenantId) ? 'false' : '(d.read_at IS NOT NULL OR n.read_at IS NOT NULL)';
        const rows = await pool.query<{ id: string; read: boolean }>(
          `SELECT d.id::text AS id, ${readExpr} AS read FROM ${this.from(tenantId)} WHERE d.user_id = $1::uuid AND d.id = ANY($2::uuid[])`,
          [userId, wanted],
        );
        const present = new Set(rows.rows.map((row) => row.id.toLowerCase()));
        return {
          read: rows.rows.filter((row) => row.read).map((row) => row.id),
          removed: wanted.filter((id) => !present.has(id.toLowerCase())),
        };
      } catch (error) {
        if ((error as { code?: string } | null)?.code === '42P01' && !/notification_schema/.test((error as { message?: string }).message ?? '')) {
          return { read: [], removed: [] };
        }
        throw error;
      }
    });
  }

  private async sweep(pool: Pick<Pool, 'query'>, userId: string): Promise<void> {
    await pool.query(
      `DELETE FROM core_schema.desktop_notices
        WHERE user_id = $1::uuid
          AND (occurred_at < now() - interval '14 days'
               OR seq < COALESCE((SELECT seq FROM core_schema.desktop_notices WHERE user_id = $1::uuid ORDER BY seq DESC OFFSET 499 LIMIT 1), 0))`,
      [userId],
    );
  }
}

/**
 * Cột trả cho app. `read`: đã đọc lúc bù, hoặc thông báo chuông gốc nay đã đọc trên web (đọc ở web thì trợ lý thấy đã đọc).
 * Cần migration core 0035; chưa có thì `withoutReadState` thay bằng truy vấn cũ.
 */
const NOTICE_COLUMNS = `d.id, d.category, d.title, d.body, d.link, d.occurred_at, d.seq,
  (d.read_at IS NOT NULL OR n.read_at IS NOT NULL) AS read`;
const NOTICE_FROM = `core_schema.desktop_notices d
  LEFT JOIN notification_schema.notifications n ON n.id = d.source_id AND n.user_id = d.user_id`;

interface Row {
  read?: boolean | null;
  id: string;
  category: AssistantCategory;
  title: string;
  body: string;
  link: string;
  occurred_at: Date | string;
  seq: string;
}

/** Số mã tối đa trong một lần báo đã đọc / hỏi trạng thái. */
export const STATE_LIMIT = 200;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Hộp lưu `id` dạng uuid; mã thông báo (`n:<uuid>`, `c:<uuid>`...) đổi sang uuid ổn định để khử trùng và so sánh. */
export function stableUuid(id: string): string {
  // SHA-256 cắt 128 bit: đủ để khử trùng, không cần mật mã.
  const hex = createHash('sha256').update(id).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Cột (AAD) tiêu đề/nội dung của hộp thông báo trợ lý. */
const NOTICE_TITLE = MESSAGE_FIELDS.desktopNoticeTitle;
const NOTICE_BODY = MESSAGE_FIELDS.desktopNoticeBody;

function toNotice(row: Row, cipher: MessageCipher): AssistantNotice {
  return {
    id: row.id,
    category: row.category,
    title: cipher.open(NOTICE_TITLE, row.title),
    body: cipher.open(NOTICE_BODY, row.body),
    link: row.link,
    occurredAt: new Date(row.occurred_at).toISOString(),
    alert: false,
    ...(row.read ? { read: true } : {}),
  };
}
