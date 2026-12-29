import { randomUUID } from 'node:crypto';
import { CONNECT_CONVERSATION_CHANGED_EVENT, CONNECT_MESSAGE_SENT_EVENT, CONNECT_SOURCE, type ConnectMessageSentPayload } from '@enterprise-platform/contracts-connect';
import { createIntegrationEvent } from '@enterprise-platform/contracts-integration';
import type { CallEndReason, CallMedia, CallParticipantStatus, ConnectCallCardMeta, ConnectCallEndedPayload } from '@enterprise-platform/contracts-realtime';
import { messageCipher } from '@enterprise-platform/platform-chat/message-crypto';
import { previewSet, sealMessageBody } from './connect-crypto.js';
import { recordConnectCallLog } from './connect-call-log.js';
import { schemaFlags } from '@enterprise-platform/adapter-database';

/** Phần của `pg` mà worker truyền vào (pool của DB đúng tenant). */
export interface ConnectCallDb {
  query<R = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: R[]; rowCount?: number | null }>;
}

/** Pool của DB tenant: có `connect()` thì giao dịch chạy trên một kết nối riêng. */
export interface ConnectCallPool extends ConnectCallDb {
  connect?(): Promise<ConnectCallDb & { release(): void }>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const END_REASONS: readonly CallEndReason[] = ['hangup', 'cancelled', 'declined', 'timeout', 'busy', 'host_ended', 'join_timeout'];
const STATUSES: readonly CallParticipantStatus[] = ['invited', 'joined', 'declined', 'missed', 'left', 'busy'];

const text = (value: unknown, max = 200): string => (typeof value === 'string' ? value.slice(0, max) : '');
const uuid = (value: unknown): string | null => (typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : null);
const iso = (value: unknown): string | null => (typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(Date.parse(value)).toISOString() : null);

/** Đọc sự kiện `connect.call.ended` (sai dạng → null, hàng đợi bỏ). */
export function parseConnectCallEnded(raw: unknown): ConnectCallEndedPayload | null {
  const p = (typeof raw === 'object' && raw !== null ? raw : null) as Record<string, unknown> | null;
  if (!p) return null;
  const callId = uuid(p['callId']);
  const conversationId = uuid(p['conversationId']);
  const customerId = uuid(p['customerId']);
  const initiatorId = uuid(p['initiatorId']);
  const media: CallMedia | null = p['media'] === 'audio' || p['media'] === 'video' ? p['media'] : null;
  const callerType = p['callerType'] === 'customer' ? 'customer' : p['callerType'] === 'staff' ? 'staff' : null;
  const startedAt = iso(p['startedAt']);
  const endedAt = iso(p['endedAt']);
  const endReason = END_REASONS.find((r) => r === p['endReason']);
  if (!callId || !conversationId || !customerId || !initiatorId || !media || !callerType || !startedAt || !endedAt || !endReason) return null;
  const participants = (Array.isArray(p['participants']) ? p['participants'] : [])
    .map((raw) => {
      const item = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
      const id = uuid(item['id']);
      const status = STATUSES.find((s) => s === item['status']);
      const type = item['type'] === 'customer' ? 'customer' : item['type'] === 'staff' ? 'staff' : null;
      return id && status && type ? { id, status, type } : null;
    })
    .filter((x): x is { id: string; status: CallParticipantStatus; type: 'staff' | 'customer' } => x !== null)
    .slice(0, p['group'] === true ? 50 : 2);
  const answeredAt = iso(p['answeredAt']);
  const connectedAt = answeredAt ? iso(p['connectedAt']) : null;
  const ids = (raw: unknown, max: number) => (Array.isArray(raw) ? raw : []).map(uuid).filter((id): id is string => id !== null).slice(0, max);
  const names = typeof p['names'] === 'object' && p['names'] !== null ? (p['names'] as Record<string, unknown>) : null;
  // Cuộc gọi NHÓM (đợt 23/12): mọi khách của cuộc, khách nhỡ, tên người trong thẻ. Bản realtime-api cũ không gửi: 1-1 như trước.
  const group =
    p['group'] === true
      ? {
          group: true as const,
          mode: p['mode'] === 'room' ? ('room' as const) : ('pair' as const),
          customerIds: ids(p['customerIds'], 50),
          missedCustomerIds: ids(p['missedCustomerIds'], 50),
          ...(names
            ? { names: Object.fromEntries(Object.entries(names).filter(([id, name]) => UUID.test(id) && typeof name === 'string').map(([id, name]) => [id.toLowerCase(), (name as string).slice(0, 80)])) }
            : {}),
        }
      : {};
  return {
    callId,
    conversationId,
    customerId,
    callerType,
    initiatorId,
    staffId: uuid(p['staffId']),
    staffName: text(p['staffName'], 80) || null,
    customerName: text(p['customerName'], 80) || 'Khách',
    media,
    startedAt,
    ...(answeredAt ? { answeredAt } : {}),
    ...(connectedAt ? { connectedAt } : {}),
    endedAt,
    endReason,
    participants,
    missedStaffIds: ids(p['missedStaffIds'], 50),
    ...group,
  };
}

/** Thời lượng (giây): từ lúc hai bên có tiếng (`connectedAt`) nếu có, không thì từ lúc nhận máy như trước; không ai nhận hoặc `join_timeout` thì 0. */
export function connectCallDurationSeconds(
  call: Pick<ConnectCallEndedPayload, 'answeredAt' | 'endedAt'> & Partial<Pick<ConnectCallEndedPayload, 'connectedAt' | 'endReason'>>,
): number {
  if (!call.answeredAt || call.endReason === 'join_timeout') return 0;
  const ms = Date.parse(call.endedAt) - Date.parse(call.connectedAt ?? call.answeredAt);
  return Number.isFinite(ms) && ms > 0 ? Math.round(ms / 1000) : 0;
}

function duration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const two = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  return h > 0 ? `${h}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${two(Math.floor(s / 60))}:${two(s % 60)}`;
}

/** Meta của thẻ: CHỈ khách và nhân viên đã gọi/đã nghe; người được mời mà rời khi chưa vào cuộc thì là "đã từ chối". */
export function connectCallMetaOf(call: ConnectCallEndedPayload): ConnectCallCardMeta {
  return {
    callId: call.callId,
    media: call.media,
    mode: call.mode === 'room' ? 'room' : 'pair',
    initiatorId: call.initiatorId,
    startedAt: call.startedAt,
    answeredAt: call.answeredAt ?? null,
    endedAt: call.endedAt,
    durationSeconds: connectCallDurationSeconds(call),
    endReason: call.endReason,
    participants: call.participants.map((p) => ({
      userId: p.id,
      status: p.status === 'left' && !call.answeredAt && p.id !== call.initiatorId ? 'declined' : p.status,
    })),
    callerType: call.callerType,
    staffName: call.staffName,
    ...(call.group
      ? { group: true, joinedCount: call.participants.filter((p) => p.status === 'left' || p.status === 'joined').length, ...(call.names ? { names: call.names } : {}) }
      : {}),
  };
}

/**
 * Chữ dự phòng của thẻ (bản app cũ, xem trước dòng cuối): trung tính, không lộ việc nhân viên nào từ chối. "Cuộc gọi video · 05:12", "Cuộc gọi thoại nhỡ",
 * "Cuộc gọi thoại bị từ chối" (khách từ chối nhân viên), "Cuộc gọi thoại · máy bận".
 */
export function connectCallFallbackBody(call: ConnectCallEndedPayload): string {
  const base = `Cuộc gọi ${call.group ? 'nhóm ' : ''}${call.media === 'video' ? 'video' : 'thoại'}`;
  if (call.endReason === 'join_timeout') return `${base} · không kết nối được`;
  if (call.answeredAt) return `${base} · ${duration(connectCallDurationSeconds(call))}`;
  if (call.endReason === 'busy') return `${base} · máy bận`;
  if (call.endReason === 'declined' && call.callerType === 'staff') return `${base} bị từ chối`;
  return `${base} nhỡ`;
}

/** Khách nhỡ cuộc nhân viên gọi (không nghe, hết chuông, nhân viên huỷ khi đang đổ chuông, đang bận) → đẩy "Cuộc gọi nhỡ" tới khách. */
export function customerMissed(call: ConnectCallEndedPayload): boolean {
  if (call.group) return (call.missedCustomerIds ?? []).length > 0;
  if (call.callerType !== 'staff' || call.answeredAt) return false;
  const status = call.participants.find((p) => p.type === 'customer')?.status;
  return status === 'missed' || status === 'busy';
}

async function outbox(db: ConnectCallDb, tenantId: string, type: string, conversationId: string, payload: unknown): Promise<void> {
  const event = createIntegrationEvent({ id: randomUUID(), type, tenantId, source: CONNECT_SOURCE, correlationId: conversationId, payload });
  await db.query(
    `INSERT INTO integration_schema.outbox_events (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
     VALUES ($1, 'connect-conversation', $2, $3, 1, $4::jsonb, $5)`,
    [event.id, conversationId, event.type, JSON.stringify(event), event.occurredAt],
  );
}

export type ConnectCallRecordResult = 'created' | 'duplicate' | 'skipped';

/**
 * Ghi thẻ cuộc gọi Connect (worker, hàng đợi `connect.call.ended.v1`): MỘT tin `kind = 'call'` cho mỗi cuộc gọi (chỉ mục duy nhất theo callId), sau đó cùng giao
 * dịch ghi outbox: tín hiệu thay đổi cho hai phía (`connect.conversation.changed`), và nếu NHỠ: `connect.message.sent` (khách nhỡ → đẩy tới khách; nhân viên nhỡ
 * cuộc khách gọi → thông báo hộp thư khách cho đúng những người đã đổ chuông). Hội thoại không còn thì bỏ.
 */
export async function recordConnectCallMessage(pool: ConnectCallPool, tenantId: string, call: ConnectCallEndedPayload): Promise<ConnectCallRecordResult> {
  const ready = await schemaFlags<{ relation: string | null; column: boolean }>(
    pool,
    `SELECT to_regclass('connect_schema.messages')::text AS relation,
            EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'connect_schema' AND table_name = 'messages' AND column_name = 'call_meta') AS column`,
  );
  if (!ready.relation || !ready.column) return 'skipped';
  const client = pool.connect ? await pool.connect() : null;
  const db: ConnectCallDb = client ?? pool;
  try {
    await db.query('BEGIN');
    const conversation = (
      await db.query<{ id: string; kind: string; customer_id: string | null; dissolved_at: Date | null; title: string | null; assigned_user_id: string | null }>(
        `SELECT id, kind, customer_id, dissolved_at, title, assigned_user_id FROM connect_schema.conversations WHERE id = $1 FOR UPDATE`,
        [call.conversationId],
      )
    ).rows[0];
    // Hội thoại riêng: đúng khách của hội thoại. Cuộc gọi nhóm (hội thoại nhóm, hoặc 1-1 đã thêm người): hội thoại vẫn của cuộc gọi.
    const matches = conversation && (conversation.customer_id === call.customerId || (call.group === true && conversation.kind === 'group'));
    if (!conversation || conversation.dissolved_at || !matches) {
      await db.query('ROLLBACK');
      return 'skipped';
    }
    const meta = connectCallMetaOf(call);
    const body = connectCallFallbackBody(call);
    const cipher = await messageCipher(db);
    const senderType = call.callerType;
    // Cuộc nhóm: tên người bấm gọi lấy theo `names` (khách gọi nhóm: `customerName` là tên nhóm).
    const senderName = call.names?.[call.initiatorId.toLowerCase()] ?? (call.callerType === 'customer' ? call.customerName : (call.staffName ?? 'Nhân viên'));
    const inserted = await db.query<{ id: string; seq: string; created_at: Date }>(
      `INSERT INTO connect_schema.messages (conversation_id, sender_type, sender_id, sender_name, body, kind, call_meta)
       VALUES ($1, $2, $3, $4, $5, 'call', $6::jsonb)
       ON CONFLICT ((call_meta ->> 'callId')) WHERE kind = 'call' DO NOTHING
       RETURNING id, seq::text, created_at`,
      [call.conversationId, senderType, call.initiatorId, senderName.slice(0, 80), sealMessageBody(cipher, body, 'call').body, JSON.stringify(meta)],
    );
    const row = inserted.rows[0];
    if (!row) {
      await db.query('ROLLBACK');
      return 'duplicate';
    }
    const preview = previewSet(cipher, body, 3);
    await db.query(
      `UPDATE connect_schema.conversations SET last_message_at = $2, ${preview.sql}, updated_at = now() WHERE id = $1`,
      [call.conversationId, row.created_at, ...preview.values],
    );
    // Thẻ cuộc gọi không tính "chưa đọc" (như tin hệ thống; số chưa đọc chỉ đếm tin chữ), nên không đụng mốc đã đọc của ai: cuộc nhỡ được báo bằng thông báo riêng.
    // Mọi khách đang ở hội thoại làm mới (nhóm: cả nhóm; 1-1 đã thêm người: khách của hội thoại + khách được thêm).
    const members = (
      await db.query<{ participant_id: string }>(
        `SELECT participant_id::text AS participant_id FROM connect_schema.participants WHERE conversation_id = $1 AND participant_type = 'customer' AND left_at IS NULL`,
        [call.conversationId],
      )
    ).rows.map((r) => r.participant_id.toLowerCase());
    const customerRecipients = [...new Set([call.customerId, ...members])];
    await outbox(db, tenantId, CONNECT_CONVERSATION_CHANGED_EVENT, call.conversationId, {
      conversationId: call.conversationId,
      change: 'message',
      actorType: call.callerType,
      actorId: call.initiatorId,
      customerRecipientIds: customerRecipients,
    });
    // Lịch sử gọi vào hồ sơ khách (bảng 0078) + yêu cầu CRM ghi hoạt động "Gọi điện", cùng giao dịch.
    await recordConnectCallLog(db, tenantId, call, { messageId: row.id, durationSeconds: meta.durationSeconds, assignedUserId: conversation.assigned_user_id });
    const missedByCustomer = customerMissed(call);
    // Khách gọi mà không ai nghe (kể cả khách tự huỷ khi đang đổ chuông): báo đúng những nhân viên đã đổ chuông, như Zalo báo cuộc gọi nhỡ. Cuộc nhóm: nhân viên được mời
    // mà không nghe máy (người khác vẫn nói chuyện) cũng là cuộc gọi nhỡ của họ, như cuộc gọi nhóm nội bộ.
    const staffToNotify = call.group ? call.missedStaffIds : call.callerType === 'customer' && !call.answeredAt ? call.missedStaffIds : [];
    const customersToNotify = call.group ? (call.missedCustomerIds ?? []) : missedByCustomer ? [call.customerId] : [];
    if (customersToNotify.length > 0 || staffToNotify.length > 0) {
      const payload: ConnectMessageSentPayload = {
        conversationId: call.conversationId,
        messageId: row.id,
        conversationKind: conversation.kind === 'group' ? 'group' : 'direct',
        conversationTitle: conversation.kind === 'group' ? conversation.title : null,
        senderType,
        senderId: call.initiatorId,
        senderName,
        excerpt: body,
        hasAttachments: false,
        customerRecipientIds: customersToNotify,
        mentionedIds: [],
        staffRecipientIds: staffToNotify,
        recipientPermissions: [],
        deepLink: `/connect/${call.conversationId}`,
        messageKind: 'call',
      };
      await outbox(db, tenantId, CONNECT_MESSAGE_SENT_EVENT, call.conversationId, payload);
    }
    await db.query('COMMIT');
    return 'created';
  } catch (error) {
    await db.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client?.release();
  }
}
