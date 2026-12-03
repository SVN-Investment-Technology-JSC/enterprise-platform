import {
  CORE_CHAT_MESSAGE_EVENT,
  WORKSPACE_CHAT_MESSAGE_CREATED,
  WORKSPACE_MENTION_CREATED,
  parseMessagePayload,
  parseWorkspacePushPayload,
  pushMessageFor,
  workspacePushMessageFor,
} from '@enterprise-platform/contracts-chat';
import type { IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import { notificationDeepLink, type NotificationRecord } from '@enterprise-platform/contracts-realtime';
import { createHash } from 'node:crypto';
import type { Pool } from 'pg';

/**
 * Giao thông báo cho TRỢ LÝ MÁY TÍNH (Windows) của người dùng: chương trình nhỏ ở khay hệ thống, liên kết với tài khoản,
 * báo khi người dùng KHÔNG mở web. Thiết kế (xem docs/desktop-assistant.md):
 *  · mọi thứ của trợ lý nằm ở phòng riêng (`assistant`), không động tới phòng của web, trạng thái trực tuyến hay Web Push;
 *  · chỉ giao cho người đã liên kết ít nhất một máy;
 *  · `alert` = người đó không có socket web nào lúc thông báo phát sinh (trợ lý im khi web đang mở, nhưng vẫn ghi danh sách);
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
}

export type DraftNotice = Omit<AssistantNotice, 'alert'>;

export const ASSISTANT_NOTICE_EVENT = 'assistant.notice';
export const ASSISTANT_REVOKED_EVENT = 'assistant.revoked';

/** Mọi socket trợ lý của một người (nhận thông báo). Tách hẳn khỏi phòng của web. */
export function assistantRoom(tenantId: string, userId: string): string {
  return `tenant:${tenantId}:assistant:${userId}`;
}

/** Các socket của một máy (để ngắt đúng máy khi gỡ liên kết). */
export function assistantDeviceRoom(tenantId: string, deviceId: string): string {
  return `tenant:${tenantId}:assistant-device:${deviceId}`;
}

/** Loại sự kiện (hàng đợi của realtime phải đăng ký) mà trợ lý cần ngoài `notification.delivery.v1`. */
export const ASSISTANT_SOURCE_EVENTS = [CORE_CHAT_MESSAGE_EVENT, WORKSPACE_CHAT_MESSAGE_CREATED, WORKSPACE_MENTION_CREATED] as const;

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
  if (!record || typeof record.id !== 'string' || !record.id) return [];
  const title = clip(record.title, TITLE_MAX);
  if (!title) return [];
  return [
    {
      userId: envelope.userId.toLowerCase(),
      notice: {
        id: `n:${record.id}`,
        category: 'notification',
        title,
        body: clip(record.body, BODY_MAX),
        link: safeLink(notificationDeepLink(typeof record.deepLink === 'string' ? record.deepLink : undefined)) ?? FALLBACK_LINK,
        occurredAt: typeof envelope.occurredAt === 'string' ? envelope.occurredAt : event.occurredAt,
      },
    },
  ];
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

/** Tin chat công việc / dự án và nhắc tên (`workspace.chat.message.created`, `workspace.mention.created`). */
export async function draftsFromWorkChat(
  event: IntegrationEventEnvelope,
  actorName: (userId: string) => Promise<string>,
): Promise<DraftFor[]> {
  const payload = parseWorkspacePushPayload(event.type, event.payload);
  if (!payload) return [];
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
}

export interface AssistantDeliveryDeps {
  /** Những người trong công ty đang có ít nhất một máy liên kết. */
  readonly deviceUsers: (tenantId: string) => Promise<ReadonlySet<string>>;
  readonly inbox: AssistantInbox;
  /** Người dùng đang mở web (còn socket web nào). */
  readonly webOnline: (tenantId: string, userId: string) => Promise<boolean>;
  readonly emit: (tenantId: string, userId: string, notice: AssistantNotice) => Promise<void>;
  readonly actorName: (tenantId: string, userId: string) => Promise<string>;
  readonly log?: (message: string, error: unknown) => void;
}

const DEVICE_USERS_TTL_MS = 30_000;

export class RealtimeAssistantDelivery {
  private readonly cache = new Map<string, { at: number; users: ReadonlySet<string> }>();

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

  private async drafts(event: IntegrationEventEnvelope): Promise<DraftFor[]> {
    if (event.type === 'notification.delivery.v1') return draftsFromBell(event);
    if (event.type === CORE_CHAT_MESSAGE_EVENT) return draftsFromChat(event);
    if (event.type === WORKSPACE_CHAT_MESSAGE_CREATED || event.type === WORKSPACE_MENTION_CREATED) {
      return draftsFromWorkChat(event, (userId) => this.deps.actorName(event.tenantId, userId));
    }
    return [];
  }

  private async deliverOne(tenantId: string, draft: DraftFor): Promise<void> {
    // Mã thông báo (`n:<uuid>`, `c:<uuid>`...) đổi sang uuid ổn định MỘT lần: cùng giá trị khi lưu hộp và khi phát tới app.
    const notice: DraftNotice = { ...draft.notice, id: stableUuid(draft.notice.id) };
    // Ghi hộp trước: nếu đã giao rồi (sự kiện giao lại) thì không báo lần nữa.
    if (!(await this.deps.inbox.add(tenantId, draft.userId, notice))) return;
    const alert = !(await this.deps.webOnline(tenantId, draft.userId).catch(() => false));
    await this.deps.emit(tenantId, draft.userId, { ...notice, alert });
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

  constructor(
    private readonly pool: (tenantId: string) => Promise<Pick<Pool, 'query'>>,
    private readonly sweepEvery = 25,
  ) {}

  async add(tenantId: string, userId: string, notice: DraftNotice): Promise<boolean> {
    const pool = await this.pool(tenantId);
    try {
      const result = await pool.query(
        `INSERT INTO core_schema.desktop_notices (id, user_id, category, title, body, link, occurred_at)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7::timestamptz)
         ON CONFLICT (user_id, id) DO NOTHING`,
        [notice.id, userId, notice.category, notice.title, notice.body, notice.link, notice.occurredAt],
      );
      this.writes += 1;
      if (this.writes % this.sweepEvery === 0) void this.sweep(pool, userId).catch(() => undefined);
      return (result.rowCount ?? 0) > 0;
    } catch (error) {
      // 42P01: công ty chưa chạy migration core 0034: vẫn giao trực tiếp, chưa có hộp bù.
      if ((error as { code?: string } | null)?.code === '42P01') return true;
      throw error;
    }
  }

  async list(tenantId: string, userId: string, afterId: string | undefined, limit: number): Promise<{ items: AssistantNotice[]; hasMore: boolean }> {
    const pool = await this.pool(tenantId);
    const size = Math.min(Math.max(Math.trunc(limit) || 100, 1), 200);
    try {
      const after =
        afterId && UUID.test(afterId)
          ? (await pool.query<{ seq: string }>(`SELECT seq::text FROM core_schema.desktop_notices WHERE user_id = $1::uuid AND id = $2::uuid`, [userId, afterId])).rows[0]
          : undefined;
      const rows = after
        ? await pool.query<Row>(
            `SELECT id, category, title, body, link, occurred_at, seq FROM core_schema.desktop_notices
              WHERE user_id = $1::uuid AND seq > $2::bigint ORDER BY seq ASC LIMIT $3`,
            [userId, after.seq, size + 1],
          )
        : await pool.query<Row>(
            `SELECT * FROM (SELECT id, category, title, body, link, occurred_at, seq FROM core_schema.desktop_notices
                             WHERE user_id = $1::uuid ORDER BY seq DESC LIMIT $2) latest ORDER BY seq ASC`,
            [userId, size + 1],
          );
      // Chưa có mốc: lấy mới nhất, bỏ phần dư ở ĐẦU (cũ nhất); có mốc: bỏ phần dư ở CUỐI (còn mục mới hơn nữa).
      const hasMore = rows.rows.length > size;
      const page = hasMore ? (after ? rows.rows.slice(0, size) : rows.rows.slice(1)) : rows.rows;
      return { items: page.map(toNotice), hasMore: Boolean(after) && hasMore };
    } catch (error) {
      if ((error as { code?: string } | null)?.code === '42P01') return { items: [], hasMore: false };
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
        `SELECT id, category, title, body, link, occurred_at, seq FROM core_schema.desktop_notices
          WHERE user_id = $1::uuid AND ($2::bigint IS NULL OR seq < $2::bigint) AND ($3::text IS NULL OR category = $3)
          ORDER BY seq DESC LIMIT $4`,
        [userId, pivot, category ?? null, size + 1],
      );
      const hasMore = rows.rows.length > size;
      return { items: rows.rows.slice(0, size).reverse().map(toNotice), hasMore };
    } catch (error) {
      if ((error as { code?: string } | null)?.code === '42P01') return { items: [], hasMore: false };
      throw error;
    }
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

interface Row {
  id: string;
  category: AssistantCategory;
  title: string;
  body: string;
  link: string;
  occurred_at: Date | string;
  seq: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Hộp lưu `id` dạng uuid; mã thông báo (`n:<uuid>`, `c:<uuid>`...) đổi sang uuid ổn định để khử trùng và so sánh. */
export function stableUuid(id: string): string {
  // SHA-256 cắt 128 bit: đủ để khử trùng, không cần mật mã.
  const hex = createHash('sha256').update(id).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function toNotice(row: Row): AssistantNotice {
  return {
    id: row.id,
    category: row.category,
    title: row.title,
    body: row.body,
    link: row.link,
    occurredAt: new Date(row.occurred_at).toISOString(),
    alert: false,
  };
}
