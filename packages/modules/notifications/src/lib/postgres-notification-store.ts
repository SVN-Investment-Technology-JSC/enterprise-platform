import { randomUUID } from 'node:crypto';
import type {
  NotificationGroup,
  NotificationModule,
  NotificationPreference,
  NotificationPriority,
  NotificationRecord,
  NotificationSummary,
  NotificationSyncResult,
  RealtimeEventEnvelope,
  RealtimeServerEvent,
} from '@enterprise-platform/contracts-realtime';
import {
  MAX_SEARCH_LENGTH,
  normalizeNotificationPreference,
  SEARCH_TRANSLATE_FROM,
  SEARCH_TRANSLATE_TO,
  matchesSearch,
  searchTerms,
} from '@enterprise-platform/contracts-realtime';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import {
  MESSAGE_FIELDS,
  collectSearchMatches,
  messageCipher,
  openNotificationEventPayload,
  sealNotificationEventPayload,
  type MessageCipher,
} from '@enterprise-platform/contracts-integration/message-crypto';
import { PENDING_ACTION_KEYS, pendingRef } from './notification-policy.js';

/** Cột (AAD) tiêu đề/nội dung thông báo; mã hoá khi lưu (docs/ma-hoa-tin-nhan.md). */
const TITLE = MESSAGE_FIELDS.notificationTitle;
const BODY = MESSAGE_FIELDS.notificationBody;

const CONSUMER = 'notification-worker';
const DEFAULT_PAGE_SIZE = 30;
const MAX_PAGE_SIZE = 100;
const MAX_SYNC_EVENTS = 500;
/** Số id tin tối đa một thông báo gộp còn nhớ (`data.messageIds`) để gỡ nội dung khi tin bị thu hồi. */
export const MAX_AGGREGATED_MESSAGE_IDS = 50;

export interface NotificationEventInput {
  readonly id: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly type: string;
  readonly version: number;
  readonly occurredAt: string;
  readonly sourceType: string;
  readonly sourceId: string;
  readonly title: string;
  readonly body: string;
  readonly deepLink?: string;
  readonly data?: Readonly<Record<string, unknown>>;
}

export interface ResolvedNotificationPolicy {
  readonly module: NotificationModule;
  readonly category: string;
  readonly priority: NotificationPriority;
  readonly feedEnabled: boolean;
  readonly toastEnabled: boolean;
  readonly aggregationKey?: string;
  readonly aggregationWindowMinutes?: number;
}

export type ProcessResult =
  | { readonly status: 'duplicate' | 'suppressed' }
  | {
      readonly status: 'created' | 'updated';
      readonly notification: NotificationRecord;
      readonly sequence: number;
      readonly toastEnabled: boolean;
    };

/** Tin nguồn bị thu hồi: gỡ nội dung các thông báo đã lưu id tin đó (xem `NotificationWithdrawalRule`). */
export interface NotificationWithdrawalInput {
  readonly module: NotificationModule;
  readonly sourceType: string;
  readonly messageId: string;
  readonly title: string;
  readonly body: string;
  /** Tin bị xoá hẳn: xoá thông báo chỉ gắn với tin đó khỏi danh sách (xem `NotificationWithdrawalRule.remove`). */
  readonly remove?: boolean;
}

export interface NotificationWithdrawalResult {
  /** Thông báo vừa bị xoá khỏi danh sách vì mọi tin gắn với nó đã bị xoá (chỉ khi `remove`). */
  readonly removed?: number;
  /** Thông báo đang hiện nội dung tin bị thu hồi, vừa được thay bằng chữ trung tính. */
  readonly withdrawn: number;
  /** Bản ghi sự kiện cũ (để đồng bộ lại) vừa được xoá nội dung. */
  readonly redacted: number;
  /** Số người nhận có thông báo bị đổi. */
  readonly users: number;
}

/** Việc đã xong: xoá thông báo "cần xử lý" của một bản ghi (xem `NotificationResolution`). */
export interface NotificationResolveInput {
  readonly module: NotificationModule;
  readonly entity: string;
  readonly entityId: string;
  readonly kinds?: readonly string[];
  /** Giữ lại thông báo do sự kiện này tạo (`data.pendingEventId`). */
  readonly exceptEventId?: string;
  /**
   * Chỉ xoá thông báo sinh ra không muộn hơn mốc này (thời điểm sự kiện "việc xong"): sự kiện cũ được giao lại muộn không được
   * xoá thông báo của lượt việc mới hơn (vd. hồ sơ đã mở lại và giao lại).
   */
  readonly notAfter?: string;
  /** Chỉ xoá thông báo của những người này (đã làm xong phần mình); thiếu thì xoá của mọi người nhận. */
  readonly userIds?: readonly string[];
}

const RESOLVE_USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface NotificationResolveResult {
  /** Thông báo vừa bị xoá khỏi danh sách (mọi người nhận cộng lại). */
  readonly removed: number;
  /** Số người nhận có thông báo bị xoá. */
  readonly users: number;
}

export interface NotificationListOptions {
  readonly cursor?: string;
  readonly limit?: number;
  readonly unread?: boolean;
  readonly module?: NotificationModule;
  readonly category?: string;
  /** Tìm trong tiêu đề và nội dung, không phân biệt hoa thường và dấu tiếng Việt. */
  readonly query?: string;
}

export interface NotificationListResult {
  readonly items: readonly NotificationRecord[];
  readonly nextCursor?: string;
}

interface NotificationRow extends QueryResultRow {
  id: string;
  module: NotificationModule;
  category: string;
  priority: NotificationPriority;
  title: string;
  body: string;
  deep_link: string | null;
  source_type: string;
  source_id: string;
  aggregate_count: number;
  data?: unknown;
  read_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
  sequence: string | number;
}

interface UserStateRow extends QueryResultRow {
  last_sequence: string | number;
  unread_count: string | number;
}

interface EventRow extends QueryResultRow {
  id: string;
  tenant_id: string;
  user_id: string;
  sequence: string | number;
  event_name: RealtimeServerEvent;
  event_version: 1;
  payload: unknown;
  occurred_at: Date | string;
}

export class NotificationNotFoundError extends Error {
  constructor() {
    super('Notification was not found for this user.');
    this.name = 'NotificationNotFoundError';
  }
}

/** Caller-supplied input (for example a pagination cursor) that cannot be parsed. */
export class NotificationInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotificationInputError';
  }
}

/** Tỉ lệ lượt ghi dấu kiêm dọn dấu cũ (dấu chỉ cần sống qua lúc phát bù sự kiện tồn). */
const CLEANUP_RATE = 0.02;

export class PostgresNotificationStore {
  /** Đã thấy bảng `pending_resolutions` / `removed_messages` (migration core 0050) trên DB của công ty này. */
  private pendingResolutionsReady = false;
  private removedMessagesReady = false;

  constructor(private readonly pool: Pool) {}

  async process(
    event: NotificationEventInput,
    policy: ResolvedNotificationPolicy,
  ): Promise<ProcessResult> {
    validateEvent(event);
    validatePolicy(policy);
    const normalized = normalizeNotificationPreference(policy);
    const effectivePolicy: ResolvedNotificationPolicy = {
      ...policy,
      feedEnabled: normalized.feedEnabled,
      toastEnabled: normalized.toastEnabled,
    };

    // Khoá dữ liệu nạp trên pool TRƯỚC giao dịch (tiêu đề/nội dung lưu bản mã khi tenant bật mã hoá).
    const cipher = await messageCipher(this.pool);
    return this.transaction(async (client) => {
      const claimed = await client.query(
        `INSERT INTO notification_schema.inbox_messages (consumer, event_id, user_id)
         VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING
         RETURNING event_id`,
        [CONSUMER, event.id, event.userId],
      );
      if (!claimed.rowCount) return { status: 'duplicate' };
      if (!effectivePolicy.feedEnabled) return { status: 'suppressed' };
      // Thông báo "cần xử lý" của một bản ghi mà việc đã xong (lượt xoá chạy trước, kể cả khi hai sự kiện tới gần như cùng lúc): không tạo.
      if (await this.alreadyResolved(client, event, effectivePolicy.module)) return { status: 'suppressed' };
      // Tin đã bị thu hồi/xoá (lượt gỡ chạy trước, hoặc cùng lúc): không tạo, không gộp thông báo mang nội dung tin đó.
      if (await this.messageRemoved(client, event, effectivePolicy.module)) return { status: 'suppressed' };

      await this.lockState(client, event.userId);
      const aggregate = effectivePolicy.aggregationKey
        ? await this.findAggregate(client, event, effectivePolicy)
        : undefined;

      if (aggregate) {
        const unreadDelta = aggregate.read_at ? 1 : 0;
        const sequence = await this.nextSequence(client, event.userId, unreadDelta);
        const updated = await client.query<NotificationRow>(
          `UPDATE notification_schema.notifications
              SET title = $3,
                  body = $4,
                  deep_link = $5,
                  source_type = $6,
                  source_id = $7,
                  data = $8::jsonb,
                  aggregate_count = aggregate_count + 1,
                  read_at = NULL,
                  sequence = $9,
                  updated_at = now(),
                  expires_at = now() + interval '90 days'
            WHERE id = $1 AND user_id = $2
            RETURNING *`,
          [
            aggregate.id,
            event.userId,
            cipher.seal(TITLE, event.title),
            cipher.seal(BODY, event.body),
            event.deepLink ?? null,
            event.sourceType,
            event.sourceId,
            JSON.stringify(mergeAggregateData(aggregate.data, event.data)),
            sequence,
          ],
        );
        const notification = mapNotification(updated.rows[0], cipher);
        await this.appendEvent(
          client,
          event.tenantId,
          event.userId,
          sequence,
          'notification.updated',
          notification.id,
          { notification, toastEnabled: effectivePolicy.toastEnabled },
        );
        return {
          status: 'updated',
          notification,
          sequence,
          toastEnabled: effectivePolicy.toastEnabled,
        };
      }

      const sequence = await this.nextSequence(client, event.userId, 1);
      const id = randomUUID();
      const inserted = await client.query<NotificationRow>(
        `INSERT INTO notification_schema.notifications
          (id, user_id, module, category, priority, title, body, deep_link,
           source_type, source_id, aggregation_key,
           aggregation_window_started_at, data, sequence, created_at, updated_at)
         VALUES
          ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
           $12::timestamptz, $13::jsonb, $14, $12::timestamptz, now())
         ON CONFLICT (user_id, source_type, source_id, category) DO NOTHING
         RETURNING *`,
        [
          id,
          event.userId,
          effectivePolicy.module,
          effectivePolicy.category,
          effectivePolicy.priority,
          cipher.seal(TITLE, event.title),
          cipher.seal(BODY, event.body),
          event.deepLink ?? null,
          event.sourceType,
          event.sourceId,
          effectivePolicy.aggregationKey ?? null,
          event.occurredAt,
          JSON.stringify(event.data ?? {}),
          sequence,
        ],
      );
      if (!inserted.rows[0]) {
        throw new Error('Notification source already exists under a different event id.');
      }
      const notification = mapNotification(inserted.rows[0], cipher);
      await this.appendEvent(
        client,
        event.tenantId,
        event.userId,
        sequence,
        'notification.created',
        notification.id,
        { notification, toastEnabled: effectivePolicy.toastEnabled },
      );
      return {
        status: 'created',
        notification,
        sequence,
        toastEnabled: effectivePolicy.toastEnabled,
      };
    });
  }

  /**
   * Gỡ nội dung khỏi mọi thông báo đã lưu id tin bị thu hồi (`data.messageId` là tin đang hiện, `data.messageIds` là
   * mọi tin đã gộp). Thông báo đang hiện đúng tin đó: thay tiêu đề, nội dung bằng chữ trung tính, đánh dấu đã đọc (số
   * chưa đọc giảm), phát `notification.updated` (không bật toast) rồi `notification.summary-updated` cho từng người.
   * Thông báo gộp mà tin hiện tại là tin khác thì nội dung không đổi. Với mọi thông báo khớp, các bản ghi sự kiện cũ
   * (đồng bộ lại khi mất kết nối, giữ 7 ngày) cũng bị xoá nội dung, chỉ giữ sự kiện nội dung mới nhất.
   * Gọi lại bao nhiêu lần cũng được: đã gỡ rồi thì không đổi gì, không phát thêm sự kiện.
   */
  async withdrawByMessage(
    tenantId: string,
    input: NotificationWithdrawalInput,
  ): Promise<NotificationWithdrawalResult> {
    for (const [field, value] of Object.entries({
      tenantId,
      module: input.module,
      sourceType: input.sourceType,
      messageId: input.messageId,
      title: input.title,
      body: input.body,
    })) {
      if (typeof value !== 'string' || value.trim() === '') {
        throw new TypeError(`${field} must be a non-empty string`);
      }
    }
    const match = `module = $1 AND source_type = $2 AND expires_at > now()
          AND (data->>'messageId' = $3
               OR (jsonb_typeof(data->'messageIds') = 'array' AND data->'messageIds' ? $3))`;
    const params = [input.module, input.sourceType, input.messageId];
    // Chữ trung tính cũng ghi bản mã như mọi nội dung thông báo (đọc ra như nhau).
    const cipher = await messageCipher(this.pool);
    const neutralTitle = cipher.seal(TITLE, input.title);
    const neutralBody = cipher.seal(BODY, input.body);

    return this.transaction(async (client) => {
      // Tin bị xoá hẳn: khoá theo tin và ghi dấu TRƯỚC khi tìm thông báo để gỡ; thông báo của tin này đang được ghi song song phải
      // chờ khoá, rồi thấy dấu và không tạo (xem `messageRemoved`). Thu hồi chỉ đổi chữ (không `remove`) thì không cần dấu.
      if (input.remove) {
        await this.lockMessage(client, input.module, input.sourceType, input.messageId);
        if (await this.hasRemovedMessages(client)) {
          await client.query(
            `INSERT INTO notification_schema.removed_messages (module, source_type, message_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
            [input.module, input.sourceType, input.messageId],
          );
          if (Math.random() < CLEANUP_RATE) {
            await client.query(`DELETE FROM notification_schema.removed_messages WHERE created_at < now() - interval '30 days'`);
          }
        }
      }
      const users = await client.query<{ user_id: string }>(
        `SELECT DISTINCT user_id FROM notification_schema.notifications
          WHERE ${match}
          ORDER BY user_id`,
        params,
      );
      let withdrawn = 0;
      let redacted = 0;
      let removed = 0;
      let changedUsers = 0;
      // Khoá theo thứ tự user_state rồi mới tới dòng thông báo, cùng thứ tự với process() để không tự khoá chéo.
      for (const { user_id: userId } of users.rows) {
        await this.lockState(client, userId);
        const rows = await client.query<NotificationRow>(
          `SELECT * FROM notification_schema.notifications
            WHERE user_id = $4 AND ${match}
            ORDER BY id
            FOR UPDATE`,
          [...params, userId],
        );
        let changed = false;
        let removedUnread = 0;
        for (const row of rows.rows) {
          const data = isRecord(row.data) ? row.data : {};
          const showing = data.messageId === input.messageId;
          if (input.remove) {
            const ids = Array.isArray(data.messageIds)
              ? data.messageIds.filter((item): item is string => typeof item === 'string' && item.length > 0)
              : typeof data.messageId === 'string'
                ? [data.messageId]
                : [];
            const remaining = ids.filter((item) => item !== input.messageId);
            if (remaining.length === 0) {
              // Chỉ còn tin bị xoá: bỏ cả thông báo lẫn mọi bản ghi sự kiện đã chép tiêu đề, nội dung của nó.
              await client.query(`DELETE FROM notification_schema.notification_events WHERE notification_id = $1`, [row.id]);
              await client.query(`DELETE FROM notification_schema.notifications WHERE id = $1 AND user_id = $2`, [row.id, userId]);
              if (!row.read_at) removedUnread += 1;
              removed += 1;
              changed = true;
              continue;
            }
            // Thông báo gộp còn tin khác: bỏ id tin này. Tin bị xoá không phải tin đang hiện thì nội dung hiện không đổi.
            if (!showing) {
              await client.query(
                `UPDATE notification_schema.notifications
                    SET data = data || jsonb_build_object('messageIds', $3::jsonb)
                  WHERE id = $1 AND user_id = $2`,
                [row.id, userId, JSON.stringify(remaining)],
              );
              // Sự kiện cũ của thông báo gộp còn chép chữ của tin bị xoá (đoạn trích lúc tin đó đang hiện).
              redacted += await this.scrubEvents(client, row.id, input.title, input.body);
              continue;
            }
            // Đang hiện đúng tin bị xoá: lùi về chữ trung tính (không có bản gốc của tin trước để dựng lại), giữ nguyên
            // trạng thái đã/chưa đọc.
            const sequence = await this.nextSequence(client, userId, 0);
            const updated = await client.query<NotificationRow>(
              `UPDATE notification_schema.notifications
                  SET title = CASE WHEN $6::boolean THEN $3 ELSE title END,
                      body = CASE WHEN $6::boolean THEN $4 ELSE body END,
                      data = CASE WHEN $6::boolean
                                  THEN ((data - 'excerpt') || jsonb_build_object('messageIds', $7::jsonb, 'messageId', $8::text))
                                  ELSE (data || jsonb_build_object('messageIds', $7::jsonb)) END,
                      sequence = $5,
                      updated_at = now()
                WHERE id = $1 AND user_id = $2
                RETURNING *`,
              [row.id, userId, neutralTitle, neutralBody, sequence, showing, JSON.stringify(remaining), remaining[remaining.length - 1]],
            );
            const notification = mapNotification(updated.rows[0], cipher);
            await this.appendEvent(client, tenantId, userId, sequence, 'notification.updated', notification.id, {
              notification,
              toastEnabled: false,
            });
            redacted += await this.scrubEvents(client, row.id, input.title, input.body);
            withdrawn += 1;
            changed = true;
            continue;
          }
          if (showing && data.withdrawnMessageId !== input.messageId) {
            const sequence = await this.nextSequence(client, userId, row.read_at ? 0 : -1);
            const updated = await client.query<NotificationRow>(
              `UPDATE notification_schema.notifications
                  SET title = $3,
                      body = $4,
                      data = (data - 'excerpt') || jsonb_build_object('withdrawnMessageId', $5::text),
                      read_at = coalesce(read_at, now()),
                      sequence = $6,
                      updated_at = now()
                WHERE id = $1 AND user_id = $2
                RETURNING *`,
              [row.id, userId, neutralTitle, neutralBody, input.messageId, sequence],
            );
            const notification = mapNotification(updated.rows[0], cipher);
            await this.appendEvent(
              client,
              tenantId,
              userId,
              sequence,
              'notification.updated',
              notification.id,
              { notification, toastEnabled: false },
            );
            withdrawn += 1;
            changed = true;
          }
          // Sự kiện cũ của thông báo này (trừ sự kiện nội dung mới nhất) còn chép tiêu đề, nội dung từng tin đã gộp.
          redacted += await this.scrubEvents(client, row.id, input.title, input.body);
        }
        if (!changed) continue;
        changedUsers += 1;
        // Thông báo chưa đọc bị xoá thì số chưa đọc giảm đúng bấy nhiêu (chấm đỏ của chuông).
        const sequence = await this.nextSequence(client, userId, -removedUnread);
        const state = await client.query<UserStateRow>(
          `SELECT last_sequence, unread_count
             FROM notification_schema.user_state
            WHERE user_id = $1`,
          [userId],
        );
        await this.appendEvent(
          client,
          tenantId,
          userId,
          sequence,
          'notification.summary-updated',
          null,
          { summary: mapSummary(state.rows[0]) },
        );
      }
      return { withdrawn, redacted, ...(input.remove ? { removed } : {}), users: changedUsers };
    });
  }

  /**
   * Việc đã xong (đơn đã duyệt, hồ sơ kết thúc, công việc hoàn thành...): XOÁ khỏi danh sách của mọi người nhận các thông báo
   * "cần xử lý" mang dấu `pendingAction` của bản ghi đó (`data.pendingRef`), cùng các bản ghi sự kiện đã chép tiêu đề, nội
   * dung của chúng. Số chưa đọc giảm đúng số thông báo chưa đọc bị xoá; mỗi người nhận một sự kiện `notification.summary-updated`
   * kèm `removedNotificationIds` để web và trợ lý máy tính gỡ đúng dòng. Gọi lại bao nhiêu lần cũng được: không còn gì khớp
   * thì không đổi gì, không phát sự kiện.
   */
  async resolveByEntity(
    tenantId: string,
    input: NotificationResolveInput,
  ): Promise<NotificationResolveResult> {
    for (const [field, value] of Object.entries({
      tenantId,
      module: input.module,
      entity: input.entity,
      entityId: input.entityId,
    })) {
      if (typeof value !== 'string' || value.trim() === '') {
        throw new TypeError(`${field} must be a non-empty string`);
      }
    }
    const params: unknown[] = [input.module, pendingRef(input.entity, input.entityId)];
    const conditions = [
      `module = $1`,
      `data->>'${PENDING_ACTION_KEYS.ref}' = $2`,
      `expires_at > now()`,
    ];
    if (input.kinds && input.kinds.length > 0) {
      params.push([...input.kinds]);
      conditions.push(`data->>'${PENDING_ACTION_KEYS.kind}' = ANY($${params.length}::text[])`);
    }
    if (input.notAfter) {
      params.push(input.notAfter);
      conditions.push(`created_at <= $${params.length}::timestamptz`);
    }
    if (input.exceptEventId) {
      params.push(input.exceptEventId);
      conditions.push(`data->>'${PENDING_ACTION_KEYS.eventId}' IS DISTINCT FROM $${params.length}::text`);
    }
    if (input.userIds) {
      const userIds = input.userIds.filter((id) => RESOLVE_USER_ID.test(id));
      // Danh sách người rỗng (hoặc toàn id hỏng): không có gì của ai để xoá.
      if (userIds.length === 0) return { removed: 0, users: 0 };
      params.push(userIds);
      conditions.push(`user_id = ANY($${params.length}::uuid[])`);
    }
    const match = conditions.join(' AND ');

    return this.transaction(async (client) => {
      // Khoá theo bản ghi và ghi dấu "việc đã xong" TRƯỚC khi tìm thông báo để xoá: thông báo cần xử lý của cùng bản ghi đang được
      // ghi song song phải chờ khoá này, rồi thấy dấu và không tạo nữa (xem `alreadyResolved`).
      const ref = pendingRef(input.entity, input.entityId);
      await this.lockPendingRef(client, input.module, ref);
      if (await this.hasPendingResolutions(client)) {
        await client.query(
          `INSERT INTO notification_schema.pending_resolutions (module, ref, kinds, user_ids, except_event_id, not_after)
           VALUES ($1, $2, $3::text[], $4::uuid[], $5, COALESCE($6::timestamptz, now()))`,
          [
            input.module,
            ref,
            input.kinds && input.kinds.length > 0 ? [...input.kinds] : null,
            input.userIds ? input.userIds.filter((id) => RESOLVE_USER_ID.test(id)) : null,
            input.exceptEventId ?? null,
            input.notAfter ?? null,
          ],
        );
        // Dấu chỉ cần sống qua lúc sự kiện tồn được phát bù; thỉnh thoảng dọn dấu cũ hơn 30 ngày (rẻ nhờ chỉ mục).
        if (Math.random() < CLEANUP_RATE) {
          await client.query(`DELETE FROM notification_schema.pending_resolutions WHERE created_at < now() - interval '30 days'`);
        }
      }
      const users = await client.query<{ user_id: string }>(
        `SELECT DISTINCT user_id FROM notification_schema.notifications
          WHERE ${match}
          ORDER BY user_id`,
        params,
      );
      let removed = 0;
      let changedUsers = 0;
      // Khoá theo thứ tự user_state rồi mới tới dòng thông báo, cùng thứ tự với process() để không tự khoá chéo.
      for (const { user_id: userId } of users.rows) {
        await this.lockState(client, userId);
        const rows = await client.query<{ id: string; read_at: Date | string | null }>(
          `SELECT id, read_at FROM notification_schema.notifications
            WHERE user_id = $${params.length + 1} AND ${match}
            ORDER BY id
            FOR UPDATE`,
          [...params, userId],
        );
        if (rows.rows.length === 0) continue;
        const ids = rows.rows.map((row) => row.id);
        // Bản ghi sự kiện chép tiêu đề, nội dung; chưa kịp phát thì máy khách cũng không còn thấy thông báo.
        await client.query(`DELETE FROM notification_schema.notification_events WHERE notification_id = ANY($1::uuid[])`, [ids]);
        await client.query(`DELETE FROM notification_schema.notifications WHERE user_id = $1 AND id = ANY($2::uuid[])`, [userId, ids]);
        const removedUnread = rows.rows.filter((row) => !row.read_at).length;
        removed += ids.length;
        changedUsers += 1;
        const sequence = await this.nextSequence(client, userId, -removedUnread);
        const state = await client.query<UserStateRow>(
          `SELECT last_sequence, unread_count
             FROM notification_schema.user_state
            WHERE user_id = $1`,
          [userId],
        );
        await this.appendEvent(client, tenantId, userId, sequence, 'notification.summary-updated', null, {
          summary: mapSummary(state.rows[0]),
          removedNotificationIds: ids,
        });
      }
      return { removed, users: changedUsers };
    });
  }

  /** Xoá nội dung khỏi các sự kiện cũ (không phải sự kiện nội dung mới nhất) của một thông báo; trả số bản ghi đã đổi. */
  private async scrubEvents(client: PoolClient, notificationId: string, title: string, body: string): Promise<number> {
    const scrubbed = await client.query(
      `UPDATE notification_schema.notification_events event
          SET payload = jsonb_set(
                jsonb_set(event.payload, '{notification,title}', to_jsonb($2::text)),
                '{notification,body}', to_jsonb($3::text))
        WHERE event.notification_id = $1
          AND event.event_name IN ('notification.created', 'notification.updated')
          AND jsonb_typeof(event.payload->'notification') = 'object'
          AND event.sequence < (
                SELECT max(latest.sequence) FROM notification_schema.notification_events latest
                 WHERE latest.notification_id = $1
                   AND latest.event_name IN ('notification.created', 'notification.updated'))
          AND (event.payload->'notification'->>'title' IS DISTINCT FROM $2
               OR event.payload->'notification'->>'body' IS DISTINCT FROM $3)`,
      [notificationId, title, body],
    );
    return scrubbed.rowCount ?? 0;
  }

  async setRead(
    tenantId: string,
    userId: string,
    notificationId: string,
    read: boolean,
  ): Promise<NotificationRecord> {
    const cipher = await messageCipher(this.pool);
    return this.transaction(async (client) => {
      await this.lockState(client, userId);
      const existing = await client.query<NotificationRow>(
        `SELECT * FROM notification_schema.notifications
          WHERE id = $1 AND user_id = $2 AND expires_at > now()
          FOR UPDATE`,
        [notificationId, userId],
      );
      const row = existing.rows[0];
      if (!row) throw new NotificationNotFoundError();
      const alreadyRead = row.read_at !== null;
      if (alreadyRead === read) return mapNotification(row, cipher);

      const sequence = await this.nextSequence(client, userId, read ? -1 : 1);
      const changed = await client.query<NotificationRow>(
        `UPDATE notification_schema.notifications
            SET read_at = CASE WHEN $3 THEN now() ELSE NULL END,
                sequence = $4,
                updated_at = now()
          WHERE id = $1 AND user_id = $2
          RETURNING *`,
        [notificationId, userId, read, sequence],
      );
      const notification = mapNotification(changed.rows[0], cipher);
      await this.appendEvent(
        client,
        tenantId,
        userId,
        sequence,
        'notification.read',
        notificationId,
        { notificationId, read, readAt: notification.readAt ?? null },
      );
      return notification;
    });
  }

  async readAll(tenantId: string, userId: string): Promise<NotificationSummary> {
    return this.transaction(async (client) => {
      const state = await this.lockState(client, userId);
      const changed = await client.query(
        `UPDATE notification_schema.notifications
            SET read_at = now(), updated_at = now()
          WHERE user_id = $1 AND read_at IS NULL AND expires_at > now()
          RETURNING id`,
        [userId],
      );
      if (!changed.rowCount) return mapSummary(state);

      const sequence = await this.nextSequence(client, userId, -Number(state.unread_count));
      const summary = { unreadCount: 0, lastSequence: sequence };
      await this.appendEvent(
        client,
        tenantId,
        userId,
        sequence,
        'notification.summary-updated',
        null,
        { summary },
      );
      return summary;
    });
  }

  async list(
    userId: string,
    options: NotificationListOptions = {},
  ): Promise<NotificationListResult> {
    const limit = Math.max(1, Math.min(options.limit ?? DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE));
    const cursor = options.cursor ? decodeCursor(options.cursor) : undefined;
    const values: unknown[] = [userId];
    const clauses = ['user_id = $1', 'expires_at > now()'];
    if (options.unread) clauses.push('read_at IS NULL');
    if (options.module) {
      values.push(options.module);
      clauses.push(`module = $${values.length}`);
    }
    if (options.category) {
      values.push(options.category);
      clauses.push(`category = $${values.length}`);
    }
    const cipher = await messageCipher(this.pool);
    const query = options.query?.slice(0, MAX_SEARCH_LENGTH);
    const terms = searchTerms(query);
    // Tenant có khoá mã hoá (tiêu đề/nội dung có thể là bản mã): không tìm được trong SQL, nên đọc theo lô, giải mã rồi lọc ở ứng dụng
    // (cùng cách chuẩn hoá: không dấu, chữ thường, đủ mọi từ), có trần số dòng quét như tìm tin.
    if (terms.length > 0 && cipher.hasKeys) return this.listDecrypted(cipher, values, clauses, cursor, limit, query as string);
    // Chuỗi từ khoá đã được chuẩn hoá (không dấu, chữ thường); cột được chuyển cùng bảng ký tự
    // bằng translate() nên không cần extension `unaccent` (cần quyền superuser để cài).
    for (const term of terms) {
      values.push(`%${escapeLike(term)}%`);
      clauses.push(
        `lower(translate(title || ' ' || body, '${SEARCH_TRANSLATE_FROM}', '${SEARCH_TRANSLATE_TO}')) LIKE $${values.length} ESCAPE '\\'`,
      );
    }
    if (cursor) {
      values.push(cursor.createdAt, cursor.id);
      clauses.push(`(created_at, id) < ($${values.length - 1}::timestamptz, $${values.length}::uuid)`);
    }
    values.push(limit + 1);
    const result = await this.pool.query<NotificationRow>(
      `SELECT * FROM notification_schema.notifications
        WHERE ${clauses.join(' AND ')}
        ORDER BY created_at DESC, id DESC
        LIMIT $${values.length}`,
      values,
    );
    const hasMore = result.rows.length > limit;
    const visible = result.rows.slice(0, limit);
    const last = visible.at(-1);
    return {
      items: visible.map((row) => mapNotification(row, cipher)),
      nextCursor:
        hasMore && last
          ? encodeCursor(toIso(last.created_at), last.id)
          : undefined,
    };
  }

  /** Tìm trên thông báo có thể đã mã hoá: đọc ứng viên theo lô (mới → cũ), giải mã, lọc bằng `matchesSearch`. */
  private async listDecrypted(
    cipher: MessageCipher,
    baseValues: readonly unknown[],
    baseClauses: readonly string[],
    cursor: { createdAt: string; id: string } | undefined,
    limit: number,
    query: string,
  ): Promise<NotificationListResult> {
    const found = await collectSearchMatches<NotificationRow>(
      async (after, size) => {
        const values = [...baseValues];
        const clauses = [...baseClauses];
        const from = after ? { createdAt: toIso(after.created_at), id: after.id } : cursor;
        if (from) {
          values.push(from.createdAt, from.id);
          clauses.push(`(created_at, id) < ($${values.length - 1}::timestamptz, $${values.length}::uuid)`);
        }
        values.push(size);
        return (
          await this.pool.query<NotificationRow>(
            `SELECT * FROM notification_schema.notifications
              WHERE ${clauses.join(' AND ')}
              ORDER BY created_at DESC, id DESC
              LIMIT $${values.length}`,
            values,
          )
        ).rows;
      },
      (row) => matchesSearch({ title: cipher.open(TITLE, row.title), body: cipher.open(BODY, row.body) }, query),
      limit,
    );
    const last = found.rows.at(-1);
    return {
      items: found.rows.map((row) => mapNotification(row, cipher)),
      nextCursor: found.hasMore && last ? encodeCursor(toIso(last.created_at), last.id) : undefined,
    };
  }

  /** Các nhóm (module + loại) người dùng đang có thông báo, để dựng bộ lọc theo nhóm. */
  async groups(userId: string): Promise<readonly NotificationGroup[]> {
    const result = await this.pool.query<{ module: NotificationModule; category: string }>(
      `SELECT DISTINCT module, category
         FROM notification_schema.notifications
        WHERE user_id = $1 AND expires_at > now()
        ORDER BY module, category`,
      [userId],
    );
    return result.rows.map((row) => ({ module: row.module, category: row.category }));
  }

  async summary(userId: string): Promise<NotificationSummary> {
    const result = await this.pool.query<UserStateRow>(
      `SELECT last_sequence, unread_count
         FROM notification_schema.user_state
        WHERE user_id = $1`,
      [userId],
    );
    return result.rows[0]
      ? mapSummary(result.rows[0])
      : { unreadCount: 0, lastSequence: 0 };
  }

  async sync(userId: string, afterSequence: number): Promise<NotificationSyncResult> {
    if (!Number.isSafeInteger(afterSequence) || afterSequence < 0) {
      return {
        resetRequired: true,
        events: [],
        summary: await this.summary(userId),
      };
    }
    const summary = await this.summary(userId);
    if (afterSequence > summary.lastSequence) {
      return { resetRequired: true, events: [], summary };
    }
    if (afterSequence === summary.lastSequence) {
      return { resetRequired: false, events: [], summary };
    }
    const bounds = await this.pool.query<{ first_sequence: string | number | null }>(
      `SELECT min(sequence) AS first_sequence
         FROM notification_schema.notification_events
        WHERE user_id = $1 AND expires_at > now()`,
      [userId],
    );
    const first = bounds.rows[0]?.first_sequence;
    if (first === null || first === undefined || afterSequence < Number(first) - 1) {
      return { resetRequired: true, events: [], summary };
    }
    const result = await this.pool.query<EventRow>(
      `SELECT id, tenant_id, user_id, sequence, event_name, event_version,
              payload, occurred_at
         FROM notification_schema.notification_events
        WHERE user_id = $1 AND sequence > $2 AND expires_at > now()
        ORDER BY sequence
        LIMIT $3`,
      [userId, afterSequence, MAX_SYNC_EVENTS],
    );
    const cipher = await messageCipher(this.pool);
    return {
      resetRequired: false,
      events: result.rows.map((row) => mapEvent(row, cipher)),
      summary,
    };
  }

  async preferences(userId: string): Promise<readonly NotificationPreference[]> {
    const result = await this.pool.query<
      QueryResultRow & {
        module: NotificationModule;
        category: string;
        priority: NotificationPriority;
        feed_enabled: boolean;
        toast_enabled: boolean;
      }
    >(
      `SELECT module, category, priority, feed_enabled, toast_enabled
         FROM notification_schema.preferences
        WHERE user_id = $1
        ORDER BY module, category`,
      [userId],
    );
    return result.rows.map((row) => ({
      module: row.module,
      category: row.category,
      priority: row.priority,
      feedEnabled: row.feed_enabled,
      toastEnabled: row.toast_enabled,
    }));
  }

  async setPreferences(
    userId: string,
    preferences: readonly NotificationPreference[],
  ): Promise<readonly NotificationPreference[]> {
    await this.transaction(async (client) => {
      for (const candidate of preferences) {
        const preference = normalizeNotificationPreference(candidate);
        await client.query(
          `INSERT INTO notification_schema.preferences
            (user_id, module, category, priority, feed_enabled, toast_enabled)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (user_id, module, category) DO UPDATE
             SET priority = EXCLUDED.priority,
                 feed_enabled = EXCLUDED.feed_enabled,
                 toast_enabled = EXCLUDED.toast_enabled,
                 updated_at = now()`,
          [
            userId,
            preference.module,
            preference.category,
            preference.priority,
            preference.feedEnabled,
            preference.toastEnabled,
          ],
        );
      }
    });
    return this.preferences(userId);
  }

  async removeExpired(
    tenantId: string,
  ): Promise<{ notifications: number; events: number }> {
    return this.transaction(async (client) => {
      const events = await client.query(
        `DELETE FROM notification_schema.notification_events
          WHERE expires_at <= now()`,
      );
      const notifications = await client.query<{ user_id: string; read_at: Date | null }>(
        `DELETE FROM notification_schema.notifications
          WHERE expires_at <= now()
          RETURNING user_id, read_at`,
      );
      const expiredUnreadByUser = new Map<string, number>();
      for (const row of notifications.rows) {
        if (row.read_at) continue;
        expiredUnreadByUser.set(
          row.user_id,
          (expiredUnreadByUser.get(row.user_id) ?? 0) + 1,
        );
      }
      for (const [userId, count] of expiredUnreadByUser) {
        await this.lockState(client, userId);
        const sequence = await this.nextSequence(client, userId, -count);
        const state = await client.query<UserStateRow>(
          `SELECT last_sequence, unread_count
             FROM notification_schema.user_state
            WHERE user_id = $1`,
          [userId],
        );
        await this.appendEvent(
          client,
          tenantId,
          userId,
          sequence,
          'notification.summary-updated',
          null,
          { summary: mapSummary(state.rows[0]) },
        );
      }
      await client.query(
        `DELETE FROM notification_schema.inbox_messages
          WHERE received_at <= now() - interval '90 days'`,
      );
      await client.query(
        `DELETE FROM notification_schema.schedule_emissions
          WHERE emitted_at <= now() - interval '90 days'`,
      );
      return {
        notifications: notifications.rowCount ?? 0,
        events: events.rowCount ?? 0,
      };
    });
  }

  private async transaction<T>(operation: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await operation(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /** Khoá giao dịch theo bản ghi của thông báo cần xử lý (cùng khoá ở lượt ghi và lượt xoá). Luôn lấy TRƯỚC khoá `user_state`. */
  private async lockPendingRef(client: PoolClient, module: string, ref: string): Promise<void> {
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`notification-pending:${module}:${ref}`]);
  }

  /** Khoá giao dịch theo một tin (cùng khoá ở lượt ghi thông báo và lượt gỡ tin). Lấy sau khoá bản ghi, trước khoá `user_state`. */
  private async lockMessage(client: PoolClient, module: string, sourceType: string, messageId: string): Promise<void> {
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`notification-message:${module}:${sourceType}:${messageId}`]);
  }

  private async hasRemovedMessages(client: PoolClient): Promise<boolean> {
    if (this.removedMessagesReady) return true;
    const result = await client.query<{ ready: boolean }>(`SELECT to_regclass('notification_schema.removed_messages') IS NOT NULL AS ready`);
    this.removedMessagesReady = result.rows[0]?.ready === true;
    return this.removedMessagesReady;
  }

  /** Thông báo của một tin (`data.messageId`) mà tin đó đã bị gỡ hẳn (dấu `removed_messages` cùng phân hệ, cùng loại nguồn). */
  private async messageRemoved(client: PoolClient, event: NotificationEventInput, module: string): Promise<boolean> {
    const data = (event.data ?? {}) as Record<string, unknown>;
    const messageId = typeof data['messageId'] === 'string' ? data['messageId'].trim() : '';
    if (!messageId) return false;
    await this.lockMessage(client, module, event.sourceType, messageId);
    if (!(await this.hasRemovedMessages(client))) return false;
    const found = await client.query(
      `SELECT 1 FROM notification_schema.removed_messages WHERE module = $1 AND source_type = $2 AND message_id = $3`,
      [module, event.sourceType, messageId],
    );
    return (found.rowCount ?? 0) > 0;
  }

  /** Công ty đã có bảng dấu "việc đã xong" (migration core 0050) chưa; có rồi thì nhớ, khỏi hỏi lại. */
  private async hasPendingResolutions(client: PoolClient): Promise<boolean> {
    if (this.pendingResolutionsReady) return true;
    const result = await client.query<{ ready: boolean }>(`SELECT to_regclass('notification_schema.pending_resolutions') IS NOT NULL AS ready`);
    this.pendingResolutionsReady = result.rows[0]?.ready === true;
    return this.pendingResolutionsReady;
  }

  /**
   * Thông báo cần xử lý (`data.pendingRef`) mà bản ghi đã có dấu "việc đã xong" sinh không sớm hơn thông báo này (cùng loại, cùng người
   * nếu dấu chỉ cho vài người, không phải chính lượt được giữ lại) thì coi như đã xử lý. Giữ khoá theo bản ghi tới hết giao dịch.
   */
  private async alreadyResolved(client: PoolClient, event: NotificationEventInput, module: string): Promise<boolean> {
    const data = (event.data ?? {}) as Record<string, unknown>;
    const ref = data[PENDING_ACTION_KEYS.ref];
    if (typeof ref !== 'string' || !ref) return false;
    await this.lockPendingRef(client, module, ref);
    if (!(await this.hasPendingResolutions(client))) return false;
    const kind = typeof data[PENDING_ACTION_KEYS.kind] === 'string' ? (data[PENDING_ACTION_KEYS.kind] as string) : null;
    const eventId = typeof data[PENDING_ACTION_KEYS.eventId] === 'string' ? (data[PENDING_ACTION_KEYS.eventId] as string) : event.id;
    const found = await client.query(
      `SELECT 1 FROM notification_schema.pending_resolutions
        WHERE module = $1 AND ref = $2 AND not_after >= $3::timestamptz
          AND (kinds IS NULL OR $4::text = ANY(kinds))
          AND (user_ids IS NULL OR $5::uuid = ANY(user_ids))
          AND (except_event_id IS NULL OR except_event_id <> $6)
        LIMIT 1`,
      [module, ref, event.occurredAt, kind, event.userId, eventId],
    );
    return (found.rowCount ?? 0) > 0;
  }

  private async lockState(client: PoolClient, userId: string): Promise<UserStateRow> {
    await client.query(
      `INSERT INTO notification_schema.user_state (user_id)
       VALUES ($1)
       ON CONFLICT DO NOTHING`,
      [userId],
    );
    const state = await client.query<UserStateRow>(
      `SELECT last_sequence, unread_count
         FROM notification_schema.user_state
        WHERE user_id = $1
        FOR UPDATE`,
      [userId],
    );
    if (!state.rows[0]) throw new Error('Notification user state could not be locked.');
    return state.rows[0];
  }

  private async nextSequence(
    client: PoolClient,
    userId: string,
    unreadDelta: number,
  ): Promise<number> {
    const result = await client.query<UserStateRow>(
      `UPDATE notification_schema.user_state
          SET last_sequence = last_sequence + 1,
              unread_count = greatest(0, unread_count + $2),
              updated_at = now()
        WHERE user_id = $1
        RETURNING last_sequence, unread_count`,
      [userId, unreadDelta],
    );
    return Number(result.rows[0]?.last_sequence);
  }

  private async findAggregate(
    client: PoolClient,
    event: NotificationEventInput,
    policy: ResolvedNotificationPolicy,
  ): Promise<NotificationRow | undefined> {
    const windowMinutes = policy.aggregationWindowMinutes ?? 15;
    const result = await client.query<NotificationRow>(
      `SELECT * FROM notification_schema.notifications
        WHERE user_id = $1
          AND aggregation_key = $2
          AND $3::timestamptz >= aggregation_window_started_at
          AND $3::timestamptz < aggregation_window_started_at
              + ($4 * interval '1 minute')
          AND expires_at > now()
        ORDER BY aggregation_window_started_at DESC
        LIMIT 1
        FOR UPDATE`,
      [event.userId, policy.aggregationKey, event.occurredAt, windowMinutes],
    );
    return result.rows[0];
  }

  private async appendEvent(
    client: PoolClient,
    tenantId: string,
    userId: string,
    sequence: number,
    eventName: RealtimeServerEvent,
    notificationId: string | null,
    payload: unknown,
  ): Promise<void> {
    // Bản sao tiêu đề/nội dung trong sự kiện đồng bộ cũng là bản mã (relay giao realtime và `sync` giải mã lại).
    const sealed = sealNotificationEventPayload(await messageCipher(this.pool), payload);
    await client.query(
      `INSERT INTO notification_schema.notification_events
        (id, tenant_id, user_id, sequence, event_name, notification_id, payload)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [
        randomUUID(),
        tenantId,
        userId,
        sequence,
        eventName,
        notificationId,
        JSON.stringify(sealed),
      ],
    );
  }
}

function validateEvent(event: NotificationEventInput): void {
  for (const [field, value] of Object.entries({
    id: event.id,
    tenantId: event.tenantId,
    userId: event.userId,
    type: event.type,
    sourceType: event.sourceType,
    sourceId: event.sourceId,
    title: event.title,
    body: event.body,
  })) {
    if (typeof value !== 'string' || value.trim() === '') {
      throw new TypeError(`${field} must be a non-empty string`);
    }
  }
  if (event.version < 1 || !Number.isSafeInteger(event.version)) {
    throw new TypeError('version must be a positive integer');
  }
  if (Number.isNaN(Date.parse(event.occurredAt))) {
    throw new TypeError('occurredAt must be an ISO date');
  }
  if (event.deepLink && (!event.deepLink.startsWith('/') || event.deepLink.startsWith('//'))) {
    throw new TypeError('deepLink must be a same-origin path');
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * `data` khi gộp thông báo: lấy theo sự kiện mới nhất (khớp với nội dung đang hiện), riêng `messageIds` thì cộng dồn
 * (bỏ trùng, giữ {@link MAX_AGGREGATED_MESSAGE_IDS} id mới nhất) để thu hồi tin nào trong nhóm gộp cũng tìm ra.
 */
export function mergeAggregateData(
  previous: unknown,
  next: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...(next ?? {}) };
  const ids = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.length > 0) : [];
  const before = isRecord(previous) ? ids(previous.messageIds) : [];
  const after = ids(next?.messageIds);
  if (before.length === 0 && after.length === 0) return merged;
  const combined = [...before.filter((item) => !after.includes(item)), ...after];
  merged.messageIds = [...new Set(combined)].slice(-MAX_AGGREGATED_MESSAGE_IDS);
  return merged;
}

function validatePolicy(policy: ResolvedNotificationPolicy): void {
  if (!['required', 'actionable', 'informational'].includes(policy.priority)) {
    throw new TypeError('priority is not supported');
  }
  if (!policy.category.trim()) throw new TypeError('category is required');
  if (
    policy.aggregationWindowMinutes !== undefined &&
    (!Number.isFinite(policy.aggregationWindowMinutes) ||
      policy.aggregationWindowMinutes <= 0)
  ) {
    throw new TypeError('aggregationWindowMinutes must be positive');
  }
}

function mapNotification(row: NotificationRow | undefined, cipher: MessageCipher): NotificationRecord {
  if (!row) throw new Error('Notification mutation returned no row.');
  return {
    id: row.id,
    module: row.module,
    category: row.category,
    priority: row.priority,
    title: cipher.open(TITLE, row.title),
    body: cipher.open(BODY, row.body),
    ...(row.deep_link ? { deepLink: row.deep_link } : {}),
    sourceType: row.source_type,
    sourceId: row.source_id,
    aggregateCount: Number(row.aggregate_count),
    ...(row.read_at ? { readAt: toIso(row.read_at) } : {}),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    sequence: Number(row.sequence),
  };
}

function mapSummary(row: UserStateRow): NotificationSummary {
  return {
    unreadCount: Number(row.unread_count),
    lastSequence: Number(row.last_sequence),
  };
}

function mapEvent(row: EventRow, cipher: MessageCipher): RealtimeEventEnvelope {
  return {
    id: row.id,
    event: row.event_name,
    version: row.event_version,
    tenantId: row.tenant_id,
    userId: row.user_id,
    sequence: Number(row.sequence),
    occurredAt: toIso(row.occurred_at),
    data: openNotificationEventPayload(cipher, row.payload),
  };
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function encodeCursor(createdAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ createdAt, id }), 'utf8').toString('base64url');
}

function decodeCursor(value: string): { createdAt: string; id: string } {
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as {
      createdAt?: unknown;
      id?: unknown;
    };
    if (
      typeof parsed.createdAt !== 'string' ||
      Number.isNaN(Date.parse(parsed.createdAt)) ||
      typeof parsed.id !== 'string' ||
      !UUID_PATTERN.test(parsed.id)
    ) {
      throw new Error();
    }
    return { createdAt: parsed.createdAt, id: parsed.id };
  } catch {
    throw new NotificationInputError('cursor is invalid');
  }
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}
