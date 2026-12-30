import { CHAT_LOCATION_MAX_POINTS, type ChatLocationMeta, type ChatLocationPoint, type ChatLocationTrailResponse, type SendChatLocation, type UpdateChatLocationRequest } from '@enterprise-platform/contracts-chat';
import type { ConnectMessageView } from '@enterprise-platform/contracts-connect';
import {
  applyLocationUpdate,
  buildStoredLocation,
  cleanAccuracy,
  cleanCoordinates,
  isLiveNow,
  locationFallbackBody,
  locationView,
  shouldRecordPoint,
  type StoredLocation,
} from '@enterprise-platform/platform-chat/location';
import { schemaReady } from '@enterprise-platform/adapter-database';
import { MESSAGE_FIELDS, messageCipher, openLocationMeta, openPoint, sealLocationMeta, sealPoint } from '@enterprise-platform/platform-chat/message-crypto';
import { ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { ConnectDatabases } from './connect-deps.js';
import { writeChanged } from './connect-events.js';
import { requireUuid } from './connect-messaging.js';
import * as store from './connect-store.js';
import type { Access, Viewer } from './connect-chat.service.js';

/**
 * Chia sẻ vị trí (tĩnh và TRỰC TIẾP) trong chat với khách, mirror chat nội bộ (`platform-chat/chat-location.ts`): tin vẫn là tin 'text',
 * `connect_schema.messages.location_meta` mang toạ độ + thời hạn, `connect_schema.location_points` (migration core 0088) giữ hành trình.
 *
 * Quyền: chỉ người vào được hội thoại (khách: thành viên; nhân viên: thành viên nhóm / phạm vi hộp thư như mọi đường đọc) mới xem tin và hành trình; chỉ
 * NGƯỜI GỬI (cùng loại + mã) cập nhật / dừng. Hết hạn tự tính theo `liveUntil` khi đọc (không cần job quét), cập nhật sau hạn trả `live: false`.
 */

/** Phần `ConnectChat` mà mô-đun vị trí cần (tránh vòng phụ thuộc kiểu). */
export interface LocationChatPort {
  access(tenantId: string, viewer: Viewer, conversationId: unknown, db?: store.Db): Promise<Access>;
  assertActive(access: Pick<Access, 'conversation'>): void;
  messageViews(tenantId: string, viewer: Viewer, rows: readonly store.MessageRow[]): Promise<ConnectMessageView[]>;
  readonly privacy: { expired(tenantId: string, db: store.Db, messageId: string): Promise<boolean> };
}

/** Dữ liệu `location_meta` của tin Connect: tin tĩnh cũ (trước 0088) chỉ có toạ độ + nhãn. */
export type StoredConnectLocation = Pick<StoredLocation, 'lat' | 'lng' | 'accuracy' | 'label'> & Partial<Omit<StoredLocation, 'lat' | 'lng' | 'accuracy' | 'label'>>;

const NOT_FOUND = 'Không tìm thấy tin chia sẻ vị trí.';

function notReady(): ServiceUnavailableException {
  return new ServiceUnavailableException('Chia sẻ vị trí trực tiếp chưa sẵn sàng cho doanh nghiệp này, vui lòng thử lại sau khi hệ thống được cập nhật.');
}

/** Lỗi `undefined_table` của Postgres (DB chưa chạy migration core 0088). */
export function isMissingPointsTable(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === '42P01';
}

/** Đủ dữ liệu như chat nội bộ (có `startedAt`): tin gửi từ bản có vị trí trực tiếp. */
function isFull(meta: StoredConnectLocation): meta is StoredLocation {
  return typeof meta.startedAt === 'string' && typeof meta.updatedAt === 'string';
}

/** Dạng gửi cho giao diện; tin tĩnh cũ lấy giờ tạo tin làm giờ chia sẻ. */
export function connectLocationView(meta: StoredConnectLocation, createdAt: Date | string, now: Date): ChatLocationMeta {
  if (isFull(meta)) return locationView(meta, now);
  const at = new Date(createdAt).toISOString();
  return { lat: meta.lat, lng: meta.lng, accuracy: meta.accuracy ?? null, label: meta.label ?? null, startedAt: at, updatedAt: at, liveUntil: null, endedAt: null, live: false, distanceMeters: 0 };
}

/**
 * Kiểm vị trí gửi kèm tin và dựng dữ liệu lưu + chữ dự phòng (bản app cũ chỉ hiện chữ). Dùng chung luật của chat nội bộ: toạ độ hợp lệ, nhãn ≤ 120 ký tự,
 * trực tiếp chỉ 15 / 60 / 480 phút.
 */
export function prepareConnectLocation(input: SendChatLocation | undefined, typedBody: string, now: Date): { stored: StoredLocation; live: boolean; body: string } {
  const { stored, live } = buildStoredLocation(input, now);
  const fallback = locationFallbackBody({ lat: stored.lat, lng: stored.lng, label: stored.label, live });
  return { stored, live, body: [typedBody, fallback].filter(Boolean).join('\n') };
}

/* ------------------------------------ Kho ------------------------------------ */

interface LockedRow {
  readonly conversation_id: string;
  readonly sender_type: string;
  readonly sender_id: string | null;
  readonly deleted_at: Date | null;
  readonly location_meta: StoredConnectLocation | null;
  readonly created_at: Date;
}

const META = MESSAGE_FIELDS.connectLocationMeta;
const POINT = MESSAGE_FIELDS.connectLocationPoint;
const POINT_SELECT = `lat, lng, accuracy, to_jsonb(p)->>'coords' AS coords, recorded_at`;

/** `location_meta` để GHI (toạ độ + nhãn thành bản mã khi tenant bật mã hoá). Mọi chỗ ghi `connect_schema.messages.location_meta` đi qua đây. */
export function sealConnectLocation(cipher: Awaited<ReturnType<typeof messageCipher>>, stored: StoredConnectLocation): Record<string, unknown> {
  return sealLocationMeta(cipher, META, stored);
}

/** Đọc `location_meta` vừa lấy từ DB (bản rõ cũ hoặc bản mã); không đọc được thì null. */
export function openConnectLocation(cipher: Awaited<ReturnType<typeof messageCipher>>, value: unknown): StoredConnectLocation | null {
  return openLocationMeta<StoredConnectLocation>(cipher, META, value);
}

export async function lockLocationMessage(db: store.Db, messageId: string): Promise<LockedRow | null> {
  const result = await db.query<Omit<LockedRow, 'location_meta'> & { location_meta: Record<string, unknown> | null }>(
    `SELECT conversation_id, sender_type, sender_id, deleted_at, location_meta, created_at FROM connect_schema.messages WHERE id = $1 FOR UPDATE`,
    [messageId],
  );
  const row = result.rows[0];
  if (!row) return null;
  return { ...row, location_meta: row.location_meta ? openConnectLocation(await messageCipher(db), row.location_meta) : null };
}

export async function saveLocation(db: store.Db, messageId: string, stored: StoredLocation): Promise<void> {
  await db.query(`UPDATE connect_schema.messages SET location_meta = $2::jsonb WHERE id = $1`, [
    messageId,
    JSON.stringify(sealConnectLocation(await messageCipher(db), stored)),
  ]);
}

/** Bảng hành trình (0088) đã có chưa. Nhớ theo DB (`schemaReady`): có rồi thì nhớ mãi, chưa có thì hỏi lại sau ít giây. */
export function pointsReady(db: store.Db): Promise<boolean> {
  return schemaReady(db, `SELECT to_regclass('connect_schema.location_points') IS NOT NULL AS ready`);
}

interface PointRow {
  readonly seq: number;
  readonly lat: number | null;
  readonly lng: number | null;
  readonly accuracy: number | null;
  readonly coords: string | null;
  readonly recorded_at: Date;
}

/** Ghi một điểm hành trình: khi mã hoá, toạ độ nằm ở `coords` (bản mã, migration core 0091), `lat`/`lng` để NULL. */
async function insertPoint(db: store.Db, messageId: string, seq: number, point: { lat: number; lng: number; accuracy: number | null }, at: string): Promise<void> {
  const cipher = await messageCipher(db);
  const sealed = sealPoint(cipher, POINT, point);
  await db.query(
    cipher.encrypting
      ? `INSERT INTO connect_schema.location_points (message_id, seq, lat, lng, accuracy, recorded_at, coords) VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7) ON CONFLICT DO NOTHING`
      : `INSERT INTO connect_schema.location_points (message_id, seq, lat, lng, accuracy, recorded_at) VALUES ($1, $2, $3, $4, $5, $6::timestamptz) ON CONFLICT DO NOTHING`,
    [messageId, seq, sealed.lat, sealed.lng, sealed.accuracy, at, ...(cipher.encrypting ? [sealed.coords] : [])],
  );
}

export async function insertFirstPoint(db: store.Db, messageId: string, stored: StoredLocation): Promise<void> {
  await insertPoint(db, messageId, 0, stored, stored.startedAt);
}

async function lastPoint(db: store.Db, messageId: string): Promise<{ seq: number; lat: number; lng: number; at: string } | null> {
  const result = await db.query<PointRow>(
    `SELECT seq, ${POINT_SELECT} FROM connect_schema.location_points p WHERE message_id = $1 ORDER BY seq DESC LIMIT 1`,
    [messageId],
  );
  const row = result.rows[0];
  if (!row) return null;
  // Điểm không đọc được (thiếu khoá): vẫn trả số thứ tự để ghi tiếp, coi như đã lâu kể từ điểm trước.
  const point = openPoint(await messageCipher(db), POINT, row);
  return { seq: Number(row.seq), lat: point?.lat ?? Number.NaN, lng: point?.lng ?? Number.NaN, at: point ? new Date(row.recorded_at).toISOString() : new Date(0).toISOString() };
}

async function appendPoint(db: store.Db, messageId: string, seq: number, point: { lat: number; lng: number; accuracy: number | null }, now: Date): Promise<void> {
  if (seq >= CHAT_LOCATION_MAX_POINTS) return;
  await insertPoint(db, messageId, seq, point, now.toISOString());
}

async function listPoints(db: store.Db, messageId: string): Promise<ChatLocationPoint[]> {
  const result = await db.query<PointRow>(
    `SELECT seq, ${POINT_SELECT} FROM connect_schema.location_points p WHERE message_id = $1 ORDER BY seq LIMIT ${CHAT_LOCATION_MAX_POINTS}`,
    [messageId],
  );
  const cipher = await messageCipher(db);
  return result.rows.flatMap((row) => {
    const point = openPoint(cipher, POINT, row);
    return point ? [{ lat: point.lat, lng: point.lng, at: new Date(row.recorded_at).toISOString() }] : [];
  });
}

/* ----------------------------------- Dịch vụ ----------------------------------- */

export class ConnectLocations {
  constructor(
    private readonly databases: ConnectDatabases,
    private readonly chat: LocationChatPort,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Tin vị trí của hội thoại mà người xem vào được (khoá dòng). Thu hồi, tự xoá, không phải tin vị trí, khác hội thoại: 404. */
  private async load(tenantId: string, viewer: Viewer, conversationId: string, messageId: string, db: store.Db) {
    const cid = requireUuid(conversationId, 'Mã hội thoại');
    const mid = requireUuid(messageId, 'Mã tin');
    const access = await this.chat.access(tenantId, viewer, cid, db);
    const row = await lockLocationMessage(db, mid);
    if (!row || row.conversation_id !== access.conversation.id || !row.location_meta || row.deleted_at) throw new NotFoundException(NOT_FOUND);
    if (await this.chat.privacy.expired(tenantId, db, mid)) throw new NotFoundException(NOT_FOUND);
    return { access, row, mid, meta: row.location_meta };
  }

  private requireSender(viewer: Viewer, row: LockedRow, text: string): void {
    if (row.sender_type !== viewer.type || (row.sender_id ?? '').toLowerCase() !== viewer.id.toLowerCase()) throw new ForbiddenException(text);
  }

  /** Báo các bên tải lại tin (tín hiệu chỉ mang id hội thoại, như mọi thay đổi khác của Connect). */
  private async signal(db: store.Db, tenantId: string, viewer: Viewer, conversationId: string): Promise<void> {
    const customers = (await store.activeParticipants(db, conversationId)).filter((m) => m.participant_type === 'customer').map((m) => m.participant_id);
    await writeChanged(db, tenantId, { conversationId, change: 'message', actorType: viewer.type, actorId: viewer.id, customerRecipientIds: customers });
  }

  /**
   * Người gửi báo vị trí mới khi đang chia sẻ trực tiếp: chỉ người gửi, chỉ khi còn hạn và chưa dừng; đến quá dày (< 5 giây) thì bỏ qua êm. Ghi thêm điểm
   * hành trình khi đã đi đủ xa hoặc đã lâu. Nhóm đã giải tán: 403 (máy khách thôi gửi).
   */
  async update(tenantId: string, viewer: Viewer, conversationId: string, messageId: string, input: UpdateChatLocationRequest): Promise<{ readonly live: boolean }> {
    const { lat, lng } = cleanCoordinates(input?.lat, input?.lng);
    const accuracy = cleanAccuracy(input?.accuracy);
    try {
      return await this.databases.transaction(tenantId, async (db) => {
        const { access, row, mid, meta } = await this.load(tenantId, viewer, conversationId, messageId, db);
        this.requireSender(viewer, row, 'Chỉ người chia sẻ mới cập nhật được vị trí.');
        this.chat.assertActive(access);
        const now = this.now();
        if (!isFull(meta)) return { live: false };
        const outcome = applyLocationUpdate(meta, { lat, lng, accuracy }, now);
        if (outcome.kind !== 'updated') return { live: isLiveNow(outcome.stored, now) };
        await saveLocation(db, mid, outcome.stored);
        const last = await lastPoint(db, mid);
        if (shouldRecordPoint(last, { lat, lng }, now)) await appendPoint(db, mid, (last?.seq ?? -1) + 1, { lat, lng, accuracy }, now);
        await this.signal(db, tenantId, viewer, access.conversation.id);
        return { live: true };
      });
    } catch (error) {
      if (isMissingPointsTable(error)) throw notReady();
      throw error;
    }
  }

  /** Người gửi dừng chia sẻ trực tiếp (gọi lại khi đã dừng / tin tĩnh thì không làm gì). Trả tin sau khi dừng. Nhóm đã giải tán vẫn dừng được. */
  async stop(tenantId: string, viewer: Viewer, conversationId: string, messageId: string): Promise<{ message: ConnectMessageView }> {
    const mid = await this.databases.transaction(tenantId, async (db) => {
      const { access, row, mid, meta } = await this.load(tenantId, viewer, conversationId, messageId, db);
      this.requireSender(viewer, row, 'Chỉ người chia sẻ mới dừng được.');
      if (!isFull(meta) || meta.endedAt || !meta.liveUntil) return mid;
      await saveLocation(db, mid, { ...meta, endedAt: this.now().toISOString() });
      await this.signal(db, tenantId, viewer, access.conversation.id);
      return mid;
    });
    const db = await this.databases.pool(tenantId);
    const row = (await store.openMessageRow(db, (await db.query<store.MessageRow>(`SELECT ${store.MESSAGE_COLUMNS} FROM connect_schema.messages WHERE id = $1`, [mid])).rows[0])) as store.MessageRow;
    const [message] = await this.chat.messageViews(tenantId, viewer, [row]);
    return { message };
  }

  /** Hành trình (các điểm theo thứ tự) kèm vị trí hiện tại. Mọi người vào được hội thoại xem được; tin tĩnh: không có điểm. */
  async trail(tenantId: string, viewer: Viewer, conversationId: string, messageId: string): Promise<ChatLocationTrailResponse> {
    return this.databases.transaction(tenantId, async (db) => {
      const { row, mid, meta } = await this.load(tenantId, viewer, conversationId, messageId, db);
      const points = isFull(meta) && meta.liveUntil && (await pointsReady(db)) ? await listPoints(db, mid) : [];
      return { points, location: connectLocationView(meta, row.created_at, this.now()) };
    });
  }
}
