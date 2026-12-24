import { randomUUID } from 'node:crypto';
import { createIntegrationEvent, type IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import {
  CORE_CALL_ENDED_EVENT,
  CORE_CALL_PUSH_CANCELLED_EVENT,
  CORE_CALL_PUSH_INCOMING_EVENT,
  CONNECT_CALL_ENDED_EVENT,
  CONNECT_CALL_PUSH_CANCELLED_EVENT,
  CONNECT_CALL_PUSH_INCOMING_EVENT,
  CONNECT_MEETING_ROOM_ENDED_EVENT,
  type CallEndedPayload,
  type ConnectMeetingRoomEndedPayload,
  type ConnectCallEndedPayload,
  type ConnectCallPushCancelledPayload,
  type ConnectCallPushIncomingPayload,
  type CallPushCancelledPayload,
  type CallPushIncomingPayload,
} from '@enterprise-platform/contracts-realtime';
import type { CallEndedPort, CallPushPort, ConnectCallEventsPort } from './realtime-call-ports';

/** Phần của `RabbitMqPublisher` mà bộ báo push cần (tách ra để thử nghiệm không cần RabbitMQ). */
export interface CallPushPublisher {
  publish(event: IntegrationEventEnvelope): Promise<void>;
}

export interface RabbitCallPushOptions {
  /** Tối đa chừng này sự kiện chờ phát; quá thì bỏ sự kiện mới (RabbitMQ chết lâu không được làm đầy bộ nhớ). */
  readonly maxPending?: number;
  /** Một lần phát quá chừng này thì bỏ cuộc (không treo hàng chờ). */
  readonly timeoutMs?: number;
  readonly log?: (message: string, error?: unknown) => void;
  /** `false` (CALL_PUSH_ENABLED=false) thì không phát `core.call.push.*`; thẻ cuộc gọi (`core.call.ended`) không phụ thuộc cờ này. Mặc định bật. */
  readonly pushEnabled?: boolean;
}

const DEFAULT_MAX_PENDING = 200;
const DEFAULT_TIMEOUT_MS = 4_000;

/**
 * Phát `core.call.push.*` (đổ chuông/tắt chuông FCM) và `core.call.ended` (tạo thẻ cuộc gọi + báo cuộc gọi nhỡ) lên RabbitMQ cho worker. Phát bất đồng bộ, tuần tự (một kết nối, không tạo nhiều kết nối song song khi
 * broker vừa sập), thử lại đúng một lần, lỗi chỉ ghi log. Người gọi `incoming`/`cancelled` quay lại ngay.
 */
export class RabbitCallPush implements CallPushPort, CallEndedPort {
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;
  private readonly maxPending: number;
  private readonly timeoutMs: number;
  private readonly pushEnabled: boolean;
  private readonly log: (message: string, error?: unknown) => void;

  constructor(
    private readonly publisher: CallPushPublisher,
    options: RabbitCallPushOptions = {},
  ) {
    this.maxPending = options.maxPending ?? DEFAULT_MAX_PENDING;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.pushEnabled = options.pushEnabled ?? true;
    this.log = options.log ?? ((message, error) => console.warn(`[call-push] ${message}: ${error instanceof Error ? error.message : String(error ?? '')}`));
  }

  incoming(tenantId: string, payload: CallPushIncomingPayload): void {
    if (!this.pushEnabled || payload.recipientUserIds.length === 0) return;
    this.enqueue(tenantId, CORE_CALL_PUSH_INCOMING_EVENT, payload.callId, payload);
  }

  cancelled(tenantId: string, payload: CallPushCancelledPayload): void {
    if (!this.pushEnabled || payload.recipientUserIds.length === 0) return;
    this.enqueue(tenantId, CORE_CALL_PUSH_CANCELLED_EVENT, payload.callId, payload);
  }

  ended(tenantId: string, payload: CallEndedPayload): void {
    this.enqueue(tenantId, CORE_CALL_ENDED_EVENT, payload.callId, payload);
  }

  /**
   * Cuộc gọi ERP Connect (khách ↔ nhân viên): chuông/huỷ chuông tới thiết bị của KHÁCH (`connect.call.push.*`, tôn trọng CALL_PUSH_ENABLED) và thẻ cuộc gọi
   * (`connect.call.ended`, luôn bật). Cùng hàng chờ, cùng cách phát với cuộc gọi nội bộ.
   */
  get connect(): ConnectCallEventsPort {
    return {
      incoming: (tenantId: string, payload: ConnectCallPushIncomingPayload) => {
        if (this.pushEnabled) this.enqueue(tenantId, CONNECT_CALL_PUSH_INCOMING_EVENT, payload.callId, payload);
      },
      cancelled: (tenantId: string, payload: ConnectCallPushCancelledPayload) => {
        if (this.pushEnabled) this.enqueue(tenantId, CONNECT_CALL_PUSH_CANCELLED_EVENT, payload.callId, payload);
      },
      ended: (tenantId: string, payload: ConnectCallEndedPayload) => this.enqueue(tenantId, CONNECT_CALL_ENDED_EVENT, payload.callId, payload),
      // Phòng họp bằng link đóng: worker ghi biên bản nếu cuộc họp gắn hội thoại Connect (cùng hàng đợi `connect.call.ended.v1`).
      meetingEnded: (tenantId: string, payload: ConnectMeetingRoomEndedPayload) => this.enqueue(tenantId, CONNECT_MEETING_ROOM_ENDED_EVENT, payload.callId, payload),
    };
  }

  private enqueue(tenantId: string, type: string, callId: string, payload: unknown): void {
    if (this.pending >= this.maxPending) {
      this.log(`Hàng chờ đầy, bỏ ${type} của cuộc gọi ${callId}`);
      return;
    }
    const event = createIntegrationEvent({ id: randomUUID(), type, tenantId, source: 'realtime-api', correlationId: callId, payload });
    this.pending += 1;
    this.tail = this.tail
      .then(() => this.publishWithRetry(event))
      .catch((error: unknown) => this.log(`Không phát được ${type} của cuộc gọi ${callId}`, error))
      .finally(() => {
        this.pending -= 1;
      });
  }

  private async publishWithRetry(event: IntegrationEventEnvelope): Promise<void> {
    try {
      await this.withTimeout(this.publisher.publish(event));
    } catch {
      // Kết nối hỏng thì publisher tự bỏ kênh cũ; lần sau mở kết nối mới.
      await this.withTimeout(this.publisher.publish(event));
    }
  }

  private withTimeout(work: Promise<void>): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Quá thời gian phát sự kiện')), this.timeoutMs);
      timer.unref?.();
      work.then(
        () => {
          clearTimeout(timer);
          resolve();
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }
}

/** Tắt/bật bằng `CALL_PUSH_ENABLED` (mặc định bật; `false` để tắt). */
export function callPushEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env['CALL_PUSH_ENABLED'] ?? '').trim().toLowerCase() !== 'false';
}
