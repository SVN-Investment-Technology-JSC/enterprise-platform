import {
  PermanentMessageError,
  RabbitMqConsumer,
} from '@enterprise-platform/adapter-events';
import type { RealtimePresence } from './realtime-presence';
import { CORE_CHAT_CHANGED_EVENT, CORE_PRESENCE_PRIVACY_CHANGED_EVENT, type CorePresencePrivacyChangedPayload, isCoreChatChange } from '@enterprise-platform/contracts-chat';
import type { IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import {
  SOCIAL_FEED_SOURCE_EVENT_TYPES,
  isSocialFeedSourceEvent,
  parseRealtimeEventEnvelope,
  REALTIME_TENANT_BROADCAST_USER_ID,
  socialFeedDeliveryFromEvent,
  socialGroupRoom,
  type AuthorizationChangedSignal,
  type CoreChatSignal,
  type ProcedureCommentSignal,
  type ProcedureInstanceSignal,
  type WorkspaceChatSignal,
} from '@enterprise-platform/contracts-realtime';
import { ASSISTANT_SOURCE_EVENTS, CONNECT_MESSAGE_EVENT, RealtimeAssistantDelivery } from './realtime-assistant';
import { RealtimeGateway, tenantRoom, userRoom } from './realtime.gateway';
import { ConnectAudienceMemory, connectDeliveries, isStructuralConnectChange, staffSignalEnvelopes, type ConnectDeliveries } from './realtime-connect';
import { CONNECT_EVENT_TYPES } from '@enterprise-platform/contracts-connect';
import { procedureRoom } from './realtime-procedure-rooms';

/** Số người nhận gửi song song cho một tín hiệu chat (mỗi lần gửi là một vòng tới Redis/cluster; nhóm 200 người gửi nối đuôi nhau mất cả trăm mili giây). */
const FANOUT_CONCURRENCY = 25;

/** Chạy `work` cho từng phần tử với tối đa `limit` việc cùng lúc; lỗi đầu tiên được ném sau khi các việc đang chạy xong. */
export async function forEachBounded<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  let failure: unknown;
  const worker = async (): Promise<void> => {
    while (next < items.length && failure === undefined) {
      const item = items[next];
      next += 1;
      try {
        await work(item);
      } catch (error) {
        failure ??= error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failure !== undefined) throw failure;
}

export class RealtimeDeliveryHandler {
  constructor(
    private readonly gateway: Pick<
      RealtimeGateway,
      'emitUserEvent' | 'emitRoomEvent' | 'disconnectSession'
    >,
    private readonly withActiveTenant: (tenantId: string, operation: () => Promise<void>) => Promise<void>,
    /** Trợ lý máy tính: nhận THÊM một bản của thông báo/chat; mọi lỗi của nó bị nuốt, không ảnh hưởng việc giao cho web. */
    private readonly assistant?: RealtimeAssistantDelivery,
    /**
     * ERP Connect: nhân viên THẤY ĐƯỢC một hội thoại khách (`platform-connect/staff-audience`). Có thì tín hiệu `connect.staff.changed` kèm mã hội thoại chỉ đi tới
     * những người này; vắng / lỗi / null thì quay về bản không mã tới cả công ty như cũ.
     */
    private readonly connectAudience?: (tenantId: string, conversationId: string) => Promise<readonly string[] | null>,
    /**
     * ERP Connect: nhân viên ĐƯỢC BÁO một tin (`connect.message.sent`, cùng người nhận với thông báo đẩy). Có thì tín hiệu tới họ mang `alert` để web báo cả tin
     * không làm tăng số "Của tôi" (Chờ nhận, cuộc gọi nhỡ). Lỗi: không ai có `alert` (tín hiệu vẫn đi như thường).
     */
    private readonly connectAlerted?: (tenantId: string, payload: unknown) => Promise<readonly string[]>,
    private readonly audienceMemory = new ConnectAudienceMemory(),
    /** "Ẩn trạng thái hoạt động": sự kiện `core.presence.privacy-changed` làm mới danh sách ẩn và báo đồng nghiệp. */
    private readonly presence?: Pick<RealtimePresence, 'privacyChanged'>,
  ) {}

  /** Tín hiệu Connect tới nhân viên: theo từng người thấy được hội thoại; không tính được thì bản không mã tới phòng công ty. */
  private async deliverConnectStaff(event: IntegrationEventEnvelope, deliveries: ConnectDeliveries): Promise<void> {
    const signal = deliveries.staffSignal;
    if (!signal || !deliveries.staff) return;
    let audience: readonly string[] | null = null;
    try {
      audience = this.connectAudience ? await this.connectAudience(event.tenantId, signal.conversationId) : null;
    } catch {
      audience = null;
    }
    if (!audience) {
      await this.gateway.emitRoomEvent(tenantRoom(event.tenantId), deliveries.staff);
      return;
    }
    const structural = isStructuralConnectChange(signal.change);
    const previous = this.audienceMemory.swap(event.tenantId, signal.conversationId, audience);
    // Tin mới, đã đọc: chỉ người đang thấy. Đổi thành viên/phụ trách: thêm người thấy ở lần trước (họ đã biết mã) để danh sách của họ bỏ dòng.
    const recipients = [...audience, ...deliveries.extraStaff, ...(structural ? (previous ?? []) : [])];
    let alerted: readonly string[] = [];
    if (deliveries.alert && this.connectAlerted) {
      try {
        // Chỉ người vừa thấy được hội thoại (người được báo luôn nằm trong số đó; lệch dữ liệu thì không lộ mã hội thoại cho ai khác).
        const seen = new Set(audience.map((id) => id.toLowerCase()));
        alerted = (await this.connectAlerted(event.tenantId, event.payload)).filter((id) => seen.has(id.toLowerCase()));
      } catch {
        alerted = [];
      }
    }
    const alert = deliveries.alert && alerted.length > 0 ? { kind: deliveries.alert, userIds: alerted } : null;
    await forEachBounded(staffSignalEnvelopes(event, signal, recipients, deliveries.mentioned, alert), FANOUT_CONCURRENCY, (envelope) =>
      this.gateway.emitRoomEvent(userRoom(event.tenantId, envelope.userId), envelope),
    );
    // Chưa biết ai thấy ở lần trước (tiến trình mới chạy): người vừa mất quyền chỉ còn bản không mã của cả công ty để tải lại.
    if (structural && previous === undefined) await this.gateway.emitRoomEvent(tenantRoom(event.tenantId), deliveries.staff);
  }

  async handle(event: IntegrationEventEnvelope): Promise<void> {
    if (event.version !== 1) {
      throw new PermanentMessageError(`Unsupported event version for ${event.type}.`);
    }
    if (event.type === 'notification.delivery.v1') {
      let realtime;
      try {
        realtime = parseRealtimeEventEnvelope(event.payload);
      } catch (error) {
        throw new PermanentMessageError(
          error instanceof Error ? `Invalid realtime delivery: ${error.message}` : 'Invalid realtime delivery.',
        );
      }
      if (realtime.tenantId !== event.tenantId) {
        throw new PermanentMessageError('Realtime delivery tenant does not match envelope tenant.');
      }
      await this.withActiveTenant(event.tenantId, () => this.gateway.emitUserEvent(realtime));
      // Thông báo trên chuông cũng báo cho trợ lý (nếu người đó có máy liên kết); không bao giờ làm hỏng việc giao cho web.
      await this.assistant?.handle(event);
      return;
    }
    if (this.assistant && RealtimeAssistantDelivery.handles(event.type)) {
      // Chat nội bộ, chat công việc, nhắc tên: chỉ trợ lý quan tâm (web nhận tín hiệu làm mới qua `*.chat.changed`).
      await this.assistant.handle(event);
      return;
    }
    if (event.type === 'procedure.comment.posted') {
      const signal = procedureComment(event.payload);
      // Vào PHÒNG của hồ sơ (người đang mở hồ sơ đó), không gửi từng người: người tham gia hồ sơ suy ra
      // động nên không có danh sách người nhận lúc ghi. Bao thư mang người gửi ở `userId`.
      await this.withActiveTenant(event.tenantId, () =>
        this.gateway.emitRoomEvent(procedureRoom(event.tenantId, signal.instanceId), {
          id: event.id,
          event: 'procedure.comment.changed',
          version: 1,
          tenantId: event.tenantId,
          userId: signal.actorUserId,
          sequence: 1,
          occurredAt: event.occurredAt,
          data: signal,
        }),
      );
      return;
    }
    if (event.type === 'procedure.instance.changed') {
      const signal = procedureInstance(event.payload);
      // Cùng phòng với trao đổi: chỉ người đang mở hồ sơ (đã được kiểm quyền lúc vào phòng) nhận.
      await this.withActiveTenant(event.tenantId, () =>
        this.gateway.emitRoomEvent(procedureRoom(event.tenantId, signal.instanceId), {
          id: event.id,
          event: 'procedure.instance.changed',
          version: 1,
          tenantId: event.tenantId,
          userId: signal.actorUserId,
          sequence: 1,
          occurredAt: event.occurredAt,
          data: signal,
        }),
      );
      return;
    }
    if (event.type === 'workspace.chat.changed') {
      const { recipients, signal } = chatSignal(event.payload);
      // Mỗi người nhận một bao thư riêng vào phòng cá nhân của họ: dùng lại đúng
      // đường xác thực và thu hồi phiên của thông báo, không thêm phòng mới.
      await this.withActiveTenant(event.tenantId, async () => {
        await forEachBounded(recipients, FANOUT_CONCURRENCY, (userId) =>
          this.gateway.emitUserEvent({
            id: `${event.id}:${userId}`,
            event: 'workspace.chat.changed',
            version: 1,
            tenantId: event.tenantId,
            userId,
            // Tín hiệu chỉ để làm mới, không nằm trong chuỗi thông báo có thứ tự;
            // khôi phục sau khi mất kết nối đã có tải lại qua API.
            sequence: 1,
            occurredAt: event.occurredAt,
            data: signal,
          }),
        );
      });
      return;
    }
    if (event.type === CORE_PRESENCE_PRIVACY_CHANGED_EVENT) {
      const payload = event.payload as Partial<CorePresencePrivacyChangedPayload> | null;
      if (typeof payload?.userId !== 'string' || typeof payload.hidden !== 'boolean') throw new PermanentMessageError('Presence privacy payload is incomplete.');
      const { userId, hidden } = payload;
      await this.withActiveTenant(event.tenantId, async () => {
        await this.presence?.privacyChanged(event.tenantId, userId.toLowerCase(), hidden);
      });
      return;
    }
    if (event.type === CORE_CHAT_CHANGED_EVENT) {
      const { audience, recipients, signal } = coreChatSignal(event.payload);
      await this.withActiveTenant(event.tenantId, async () => {
        const envelope = (userId: string) => ({
          id: `${event.id}:${userId}`,
          event: 'core.chat.changed' as const,
          version: 1 as const,
          tenantId: event.tenantId,
          userId,
          // Tín hiệu chỉ để làm mới, không nằm trong chuỗi thông báo có thứ tự.
          sequence: 1,
          occurredAt: event.occurredAt,
          data: signal,
        });
        // Cuộc chung toàn công ty: mọi phiên của công ty (ai cũng đọc được, tín hiệu chỉ mang id).
        // Cuộc 1-1 và nhóm: phòng cá nhân của từng thành viên, người ngoài không biết có tin.
        if (audience === 'company') {
          await this.gateway.emitRoomEvent(tenantRoom(event.tenantId), { ...envelope(signal.actorUserId), id: event.id });
          return;
        }
        await forEachBounded(recipients, FANOUT_CONCURRENCY, (userId) => this.gateway.emitUserEvent(envelope(userId)));
      });
      return;
    }
    if (isSocialFeedSourceEvent(event.type)) {
      const delivery = socialFeedDeliveryFromEvent(event.type, event.payload);
      if (!delivery) throw new PermanentMessageError(`Social feed payload is incomplete for ${event.type}.`);
      // Bài Tường công ty: mọi phiên của công ty. Bài nhóm: chỉ phòng của nhóm (thành viên mới vào được),
      // nên nhóm riêng tư không lộ cho người ngoài. Tín hiệu chỉ mang id; người nhận gọi lại API có kiểm quyền.
      const room =
        delivery.audience.kind === 'group'
          ? socialGroupRoom(event.tenantId, delivery.audience.groupId)
          : tenantRoom(event.tenantId);
      await this.withActiveTenant(event.tenantId, () =>
        this.gateway.emitRoomEvent(room, {
          id: event.id,
          event: 'social.feed.changed',
          version: 1,
          tenantId: event.tenantId,
          userId: delivery.signal.actorUserId,
          sequence: 1,
          occurredAt: event.occurredAt,
          data: delivery.signal,
        }),
      );
      return;
    }
    if (event.type === 'core.authorization.changed') {
      // Trigger trong DB của công ty phát mỗi lần vai trò, quyền, người dùng đổi; báo mọi phiên của công ty tự hỏi lại
      // quyền của chính mình (hàng phím Trợ lý, ô chuyển phân hệ).
      const signal = authorizationChanged(event.payload);
      await this.withActiveTenant(event.tenantId, () =>
        this.gateway.emitRoomEvent(tenantRoom(event.tenantId), {
          id: event.id,
          event: 'authorization.changed',
          version: 1,
          tenantId: event.tenantId,
          userId: REALTIME_TENANT_BROADCAST_USER_ID,
          sequence: 1,
          occurredAt: event.occurredAt,
          data: signal,
        }),
      );
      return;
    }
    if ((CONNECT_EVENT_TYPES as readonly string[]).includes(event.type)) {
      // ERP Connect: khách nhận qua phòng RIÊNG của từng người (không bao giờ phòng tenant); nhân viên thấy được hội thoại nhận qua phòng riêng, kèm mã hội thoại.
      const deliveries = connectDeliveries(event);
      await this.withActiveTenant(event.tenantId, async () => {
        await forEachBounded(deliveries.customers, FANOUT_CONCURRENCY, (delivery) => this.gateway.emitRoomEvent(delivery.room, delivery.event));
        await this.deliverConnectStaff(event, deliveries);
      });
      // Tin khách nhắn cũng báo trợ lý máy tính của nhân viên được nhận (tin khách không lên chuông). Không bao giờ ném lỗi.
      if (event.type === CONNECT_MESSAGE_EVENT) await this.assistant?.handle(event);
      return;
    }
    if (event.type === 'identity.session.revoked') {
      const payload = sessionRevocation(event.payload);
      await this.gateway.disconnectSession(payload.sessionId, {
        tenantId: event.tenantId,
        userId: payload.userId,
        reason: payload.reason,
      });
      return;
    }
    throw new PermanentMessageError(`Unsupported realtime event type ${event.type}.`);
  }
}

export class RealtimeDeliveryConsumer {
  private readonly consumer: RabbitMqConsumer;
  private started = false;

  constructor(
    rabbitUrl: string,
    private readonly handler: RealtimeDeliveryHandler,
    consumer?: RabbitMqConsumer,
    private readonly enabled = true,
  ) {
    this.consumer =
      consumer ??
      new RabbitMqConsumer(rabbitUrl, {
        queue: 'realtime-api.delivery.v1',
        bindings: [
          'notification.delivery.v1',
          'identity.session.revoked',
          'workspace.chat.changed',
          'procedure.comment.posted',
          'procedure.instance.changed',
          'core.authorization.changed',
          CORE_CHAT_CHANGED_EVENT,
          CORE_PRESENCE_PRIVACY_CHANGED_EVENT,
          ...CONNECT_EVENT_TYPES,
          ...SOCIAL_FEED_SOURCE_EVENT_TYPES,
          // Trợ lý máy tính: nội dung tin chat để báo (chat nội bộ, chat công việc, nhắc tên).
          ...ASSISTANT_SOURCE_EVENTS,
        ],
        prefetch: 64,
      });
  }

  async start(): Promise<void> {
    if (!this.enabled) return;
    await this.consumer.start((event) => this.handler.handle(event));
    this.started = true;
  }

  ready(): boolean {
    if (!this.enabled) return true;
    const readiness = (this.consumer as RabbitMqConsumer & {
      isReady?: () => boolean;
    }).isReady;
    return this.started && (readiness ? readiness.call(this.consumer) : true);
  }

  async close(): Promise<void> {
    if (this.enabled) await this.consumer.close();
    this.started = false;
  }
}

const MAX_CHAT_RECIPIENTS = 1_000;

function procedureComment(value: unknown): ProcedureCommentSignal {
  if (!isRecord(value)) throw new PermanentMessageError('Procedure comment payload must be an object.');
  const instanceId = text(value.instanceId);
  const activityId = text(value.activityId);
  const actorUserId = text(value.actorUserId);
  if (!instanceId || !activityId || !actorUserId) {
    throw new PermanentMessageError('Procedure comment payload is incomplete.');
  }
  return { instanceId, activityId, actorUserId };
}

function procedureInstance(value: unknown): ProcedureInstanceSignal {
  if (!isRecord(value)) throw new PermanentMessageError('Procedure instance payload must be an object.');
  const instanceId = text(value.instanceId);
  const actorUserId = text(value.actorUserId);
  if (!instanceId || !actorUserId) {
    throw new PermanentMessageError('Procedure instance payload is incomplete.');
  }
  // Dựng lại thay vì chuyển nguyên payload: trường lạ (nếu có) không bao giờ ra tới trình duyệt.
  return { instanceId, actorUserId };
}
/** Phải khớp `WorkspaceChatSignal['change']`: thiếu một giá trị là sự kiện đó bị đẩy vào DLQ. */
const CHAT_CHANGES: ReadonlySet<string> = new Set(['created', 'edited', 'deleted', 'read', 'prefs']);

function isChatChange(value: unknown): value is WorkspaceChatSignal['change'] {
  return typeof value === 'string' && CHAT_CHANGES.has(value);
}

function chatSignal(value: unknown): {
  readonly recipients: readonly string[];
  readonly signal: WorkspaceChatSignal;
} {
  if (!isRecord(value)) throw new PermanentMessageError('Chat signal payload must be an object.');
  const channelId = text(value.channelId);
  const entityId = text(value.entityId);
  const projectId = text(value.projectId);
  const actorUserId = text(value.actorUserId);
  const entityType = value.entityType;
  const change = value.change;
  // `prefs` (tuỳ chọn riêng của một người) không gắn với tin nào nên không cần `messageId`.
  const messageId = text(value.messageId) ?? (change === 'prefs' ? '' : undefined);
  if (
    !channelId || !entityId || !projectId || messageId === undefined || !actorUserId ||
    (entityType !== 'project' && entityType !== 'work_item') ||
    !isChatChange(change) ||
    !Array.isArray(value.recipientUserIds)
  ) {
    throw new PermanentMessageError('Chat signal payload is incomplete.');
  }
  // `prefs` đi tới chính người đổi (thiết bị khác của họ); các tín hiệu khác bỏ người làm.
  const recipients = [...new Set(value.recipientUserIds.map(text).filter((id): id is string => Boolean(id)))]
    .filter((id) => change === 'prefs' || id !== actorUserId)
    .slice(0, MAX_CHAT_RECIPIENTS);
  return {
    recipients,
    signal: { channelId, entityType, entityId, projectId, messageId, change, actorUserId },
  };
}

function coreChatSignal(value: unknown): {
  readonly audience: 'members' | 'company';
  readonly recipients: readonly string[];
  readonly signal: CoreChatSignal;
} {
  if (!isRecord(value)) throw new PermanentMessageError('Core chat payload must be an object.');
  const conversationId = text(value.conversationId);
  const actorUserId = text(value.actorUserId);
  const messageId = value.messageId === null || value.messageId === undefined ? null : text(value.messageId);
  const audience = value.audience;
  if (
    !conversationId || !actorUserId || messageId === undefined || !isCoreChatChange(value.change) ||
    (audience !== 'members' && audience !== 'company') ||
    !Array.isArray(value.recipientUserIds)
  ) {
    throw new PermanentMessageError('Core chat payload is incomplete.');
  }
  const recipients = [...new Set(value.recipientUserIds.map(text).filter((id): id is string => Boolean(id)))]
    // `prefs.changed` đi tới chính người làm (thiết bị khác của họ); các tín hiệu khác bỏ người làm.
    .filter((id) => value.change === 'prefs.changed' || id !== actorUserId)
    .slice(0, MAX_CHAT_RECIPIENTS);
  return { audience, recipients, signal: { conversationId, messageId, change: value.change, actorUserId } };
}

function sessionRevocation(value: unknown): {
  readonly userId: string;
  readonly sessionId: string;
  readonly reason: string;
} {
  if (!isRecord(value)) throw new PermanentMessageError('Session revocation payload must be an object.');
  const userId = text(value.userId);
  const sessionId = text(value.sessionId);
  const reason = text(value.reason);
  if (!userId || !sessionId || !reason) {
    throw new PermanentMessageError('Session revocation payload is incomplete.');
  }
  return { userId, sessionId, reason };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function authorizationChanged(payload: unknown): AuthorizationChangedSignal {
  const revision = (payload as { revision?: unknown } | null)?.revision;
  if (typeof revision !== 'number' && typeof revision !== 'string') {
    throw new PermanentMessageError('core.authorization.changed thiếu revision.');
  }
  return { revision: String(revision) };
}
