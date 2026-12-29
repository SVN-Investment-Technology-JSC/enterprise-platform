import { randomUUID } from 'node:crypto';
import {
  CONNECT_CONVERSATION_CHANGED_EVENT,
  CONNECT_SOURCE,
  CONNECT_WORK_KIND_INFO,
  CONNECT_WORK_KINDS,
  DEFAULT_CONNECT_WORK_SETTINGS,
  isConnectWorkKind,
  normalizeWorkKeywords,
  workStatusDone,
  type ConnectErpCard,
  type ConnectErpCardTone,
  type ConnectWorkKind,
  type ConnectWorkLinkView,
  type ConnectWorkSettings,
} from '@enterprise-platform/contracts-connect';
import { messageCipher } from '@enterprise-platform/platform-chat/message-crypto';
import { previewSet, sealMessageBody } from './connect-crypto.js';
import { createIntegrationEvent } from '@enterprise-platform/contracts-integration';

/** Phần của `pg` dùng ở đây (pool, client trong giao dịch, hoặc pool của worker). */
export interface WorkDb {
  query<R = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: R[]; rowCount?: number | null }>;
}

/** DB tenant đã chạy migration core 0077 chưa (bảng liên kết). Đọc danh mục nên không làm hỏng giao dịch. */
export async function workLinksReady(db: WorkDb): Promise<boolean> {
  const result = await db.query<{ relation: string | null }>(`SELECT to_regclass('connect_schema.work_links')::text AS relation`);
  return Boolean(result.rows[0]?.relation);
}

/** Cột `messages.erp_card` (0071) có chưa: chưa có thì không gửi được thẻ (vẫn tạo bản ghi + liên kết). */
export async function erpCardReady(db: WorkDb): Promise<boolean> {
  const result = await db.query<{ ready: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'connect_schema' AND table_name = 'messages' AND column_name = 'erp_card') AS ready`,
  );
  return Boolean(result.rows[0]?.ready);
}

/* ------------------------------------------------------------------- Cài đặt ------------------------------------------------------------------- */

export function parseWorkSettings(raw: unknown): ConnectWorkSettings {
  const value = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const text = (input: unknown, max: number): string | null => (typeof input === 'string' && input.trim() ? input.trim().slice(0, max) : null);
  return {
    taskProjectId: text(value['taskProjectId'], 64),
    taskProjectName: text(value['taskProjectName'], 300),
    suggestEnabled: value['suggestEnabled'] !== false,
    keywords: value['keywords'] === undefined ? DEFAULT_CONNECT_WORK_SETTINGS.keywords : normalizeWorkKeywords(value['keywords']),
    ticketChat: value['ticketChat'] !== false,
  };
}

/** Đọc bằng `to_jsonb` để DB chưa chạy 0077 (thiếu cột) vẫn trả mặc định. */
export async function readWorkSettings(db: WorkDb): Promise<ConnectWorkSettings> {
  const row = (await db.query<{ row: Record<string, unknown> | null }>(`SELECT to_jsonb(s) AS row FROM connect_schema.settings s WHERE id = 1`)).rows[0]?.row;
  return parseWorkSettings(row?.['work_settings']);
}

export async function saveWorkSettings(db: WorkDb, settings: ConnectWorkSettings, userId: string): Promise<void> {
  await db.query(
    `INSERT INTO connect_schema.settings (id, work_settings, updated_by, updated_at) VALUES (1, $1::jsonb, $2, now())
     ON CONFLICT (id) DO UPDATE SET work_settings = EXCLUDED.work_settings, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [JSON.stringify(settings), userId],
  );
}

/* ------------------------------------------------------------------- Liên kết ------------------------------------------------------------------- */

export interface WorkLinkRow {
  readonly id: string;
  readonly kind: string;
  readonly record_id: string;
  readonly record_code: string | null;
  readonly title: string;
  readonly status: string | null;
  readonly status_label: string | null;
  readonly owner_name: string | null;
  readonly urgent: boolean;
  readonly due_at: Date | null;
  readonly done: boolean;
  readonly status_synced_at: Date;
  readonly conversation_id: string;
  readonly message_id: string | null;
  readonly ticket_conversation_id: string | null;
  readonly card_message_id: string | null;
  readonly report_message_id: string | null;
  readonly customer_id: string | null;
  readonly crm_customer_id: string | null;
  readonly staff_path: string | null;
  readonly created_by: string;
  readonly created_by_name: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly customer_name?: string | null;
}

export const WORK_LINK_COLUMNS = `l.id, l.kind, l.record_id, l.record_code, l.title, l.status, l.status_label, l.owner_name, l.urgent, l.due_at, l.done, l.status_synced_at,
  l.conversation_id, l.message_id, l.ticket_conversation_id, l.card_message_id, l.report_message_id, l.customer_id, l.crm_customer_id, l.staff_path,
  l.created_by, l.created_by_name, l.created_at, l.updated_at`;

export interface WorkLinkInput {
  readonly kind: ConnectWorkKind;
  readonly recordId: string;
  readonly code: string | null;
  readonly title: string;
  readonly status: string | null;
  readonly statusLabel: string | null;
  readonly ownerName: string | null;
  readonly urgent: boolean;
  readonly dueAt: string | null;
  readonly conversationId: string;
  readonly messageId: string | null;
  readonly ticketConversationId?: string | null;
  readonly customerId: string | null;
  readonly crmCustomerId: string | null;
  readonly staffPath: string | null;
  readonly createdBy: string;
  readonly createdByName: string;
}

/** Ghi liên kết; bản ghi đã có liên kết (tạo lại từ tin khác) thì giữ liên kết cũ, chỉ cập nhật bản đệm. */
export async function upsertWorkLink(db: WorkDb, input: WorkLinkInput): Promise<WorkLinkRow> {
  const result = await db.query<WorkLinkRow>(
    `INSERT INTO connect_schema.work_links AS l (kind, record_id, record_code, title, status, status_label, owner_name, urgent, due_at, done,
        conversation_id, message_id, ticket_conversation_id, customer_id, crm_customer_id, staff_path, created_by, created_by_name)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, $10, $11, $12, $13, $14, $15, $16, $17, $18)
     ON CONFLICT (kind, record_id) DO UPDATE SET record_code = EXCLUDED.record_code, title = EXCLUDED.title, status = EXCLUDED.status,
        status_label = EXCLUDED.status_label, owner_name = EXCLUDED.owner_name, urgent = EXCLUDED.urgent, due_at = EXCLUDED.due_at, done = EXCLUDED.done,
        status_synced_at = now(), updated_at = now()
     RETURNING ${WORK_LINK_COLUMNS}`,
    [
      input.kind, input.recordId.slice(0, 160), input.code?.slice(0, 120) ?? null, input.title.slice(0, 300) || CONNECT_WORK_KIND_INFO[input.kind].chip,
      input.status?.slice(0, 40) ?? null, input.statusLabel?.slice(0, 120) ?? null, input.ownerName?.slice(0, 180) ?? null, input.urgent, input.dueAt,
      workStatusDone(input.kind, input.status), input.conversationId, input.messageId, input.ticketConversationId ?? null, input.customerId, input.crmCustomerId,
      input.staffPath?.slice(0, 400) ?? null, input.createdBy, input.createdByName.slice(0, 180),
    ],
  );
  return result.rows[0];
}

export async function setWorkLinkMessages(db: WorkDb, id: string, patch: { cardMessageId?: string | null; reportMessageId?: string | null; ticketConversationId?: string | null }): Promise<void> {
  await db.query(
    `UPDATE connect_schema.work_links SET card_message_id = COALESCE($2, card_message_id), report_message_id = COALESCE($3, report_message_id),
        ticket_conversation_id = COALESCE($4, ticket_conversation_id), updated_at = now() WHERE id = $1`,
    [id, patch.cardMessageId ?? null, patch.reportMessageId ?? null, patch.ticketConversationId ?? null],
  );
}

/** Cập nhật bản đệm trạng thái (theo sự kiện của phân hệ gốc, hoặc khi Hub đọc lại). */
export async function updateWorkLinkStatus(
  db: WorkDb,
  kind: ConnectWorkKind,
  recordId: string,
  patch: { status: string | null; statusLabel: string | null; ownerName?: string | null; urgent?: boolean; dueAt?: string | null; code?: string | null; title?: string | null },
): Promise<WorkLinkRow | null> {
  const result = await db.query<WorkLinkRow>(
    `UPDATE connect_schema.work_links l SET status = $3, status_label = $4, owner_name = CASE WHEN $5::boolean THEN $6 ELSE owner_name END,
        urgent = COALESCE($7, urgent), due_at = CASE WHEN $8::boolean THEN $9::timestamptz ELSE due_at END, done = $10,
        record_code = COALESCE($11, record_code), title = COALESCE($12, title), status_synced_at = now(), updated_at = now()
      WHERE kind = $1 AND record_id = $2
      RETURNING ${WORK_LINK_COLUMNS}`,
    [
      kind, recordId, patch.status?.slice(0, 40) ?? null, patch.statusLabel?.slice(0, 120) ?? null, patch.ownerName !== undefined, patch.ownerName?.slice(0, 180) ?? null,
      patch.urgent ?? null, patch.dueAt !== undefined, patch.dueAt ?? null, workStatusDone(kind, patch.status), patch.code?.slice(0, 120) ?? null, patch.title?.slice(0, 300) ?? null,
    ],
  );
  return result.rows[0] ?? null;
}

export async function workLinkByRecord(db: WorkDb, kind: ConnectWorkKind, recordId: string): Promise<WorkLinkRow | null> {
  return (await db.query<WorkLinkRow>(`SELECT ${WORK_LINK_COLUMNS} FROM connect_schema.work_links l WHERE l.kind = $1 AND l.record_id = $2`, [kind, recordId])).rows[0] ?? null;
}

const TONES: ReadonlySet<string> = new Set(['neutral', 'info', 'success', 'warning', 'danger']);

/** DTO nhân viên (Hub, chip dưới tin). `overdue` tính lúc đọc. */
export function workLinkView(row: WorkLinkRow, now: Date = new Date(), tone?: ConnectErpCardTone): ConnectWorkLinkView {
  const kind: ConnectWorkKind = isConnectWorkKind(row.kind) ? row.kind : 'task';
  const due = row.due_at ? new Date(row.due_at) : null;
  const statusTone = tone && TONES.has(tone) ? tone : row.done ? 'success' : row.urgent ? 'danger' : 'info';
  return {
    id: row.id,
    kind,
    icon: CONNECT_WORK_KIND_INFO[kind].icon,
    recordId: row.record_id,
    code: row.record_code,
    title: row.title,
    statusLabel: row.status_label,
    statusTone,
    ownerName: row.owner_name,
    urgent: row.urgent && !row.done,
    overdue: Boolean(due && !row.done && due.getTime() < now.getTime()),
    dueAt: due ? due.toISOString() : null,
    done: row.done,
    conversationId: row.conversation_id,
    messageId: row.message_id,
    ticketConversationId: row.ticket_conversation_id,
    customerName: row.customer_name ?? null,
    staffPath: row.staff_path,
    createdByName: row.created_by_name,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export function emptyWorkCounts(): Record<ConnectWorkKind, number> {
  return Object.fromEntries(CONNECT_WORK_KINDS.map((kind) => [kind, 0])) as Record<ConnectWorkKind, number>;
}

/* ------------------------------------------------------------ Tin thẻ, tin hệ thống, chat phiếu ------------------------------------------------------------ */

async function outbox(db: WorkDb, tenantId: string, type: string, conversationId: string, payload: unknown): Promise<void> {
  const event = createIntegrationEvent({ id: randomUUID(), type, tenantId, source: CONNECT_SOURCE, correlationId: conversationId, payload });
  await db.query(
    `INSERT INTO integration_schema.outbox_events (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
     VALUES ($1, 'connect-conversation', $2, $3, 1, $4::jsonb, $5)`,
    [event.id, conversationId, event.type, JSON.stringify(event), event.occurredAt],
  );
}

/** Báo hai phía tải lại hội thoại (không nội dung): khách trong hội thoại nhận qua phòng riêng, nhân viên qua `connect.staff.changed`. */
export async function signalConversation(db: WorkDb, tenantId: string, conversationId: string, actor: { type: 'staff' | 'customer' | 'system'; id: string | null }): Promise<void> {
  const customers = (
    await db.query<{ participant_id: string }>(
      `SELECT participant_id FROM connect_schema.participants WHERE conversation_id = $1 AND participant_type = 'customer' AND left_at IS NULL`,
      [conversationId],
    )
  ).rows.map((row) => row.participant_id);
  await outbox(db, tenantId, CONNECT_CONVERSATION_CHANGED_EVENT, conversationId, { conversationId, change: 'message', actorType: actor.type, actorId: actor.id, customerRecipientIds: customers });
}

/** Chữ dự phòng của thẻ (bản app cũ, xem trước dòng cuối, tìm kiếm). */
export function erpCardFallback(card: ConnectErpCard): string {
  return [`${card.icon} ${card.code}`.trim(), card.title, card.status?.label].filter(Boolean).join(' · ').slice(0, 500);
}

/**
 * Gửi một thẻ nghiệp vụ (tin `kind = 'erp_card'`, cột `erp_card` của 0071) vào hội thoại. CHỖ NỐI cho W4: khi tích hợp, có thể thay bằng bộ gửi
 * thẻ chung của W4 (`SendConnectErpCardBody`) — hình dạng bản ghi giống hệt (kind, erp_card, body dự phòng). Không tính "chưa đọc" (chỉ tin chữ).
 */
export async function insertErpCardMessage(
  db: WorkDb,
  input: { conversationId: string; senderType: 'staff' | 'system'; senderId: string | null; senderName: string; card: ConnectErpCard; replyToId?: string | null },
): Promise<{ id: string; createdAt: Date }> {
  const body = erpCardFallback(input.card);
  const cipher = await messageCipher(db);
  const row = (
    await db.query<{ id: string; created_at: Date }>(
      `INSERT INTO connect_schema.messages (conversation_id, sender_type, sender_id, sender_name, body, kind, erp_card, reply_to_id)
       VALUES ($1, $2, $3, $4, $5, 'erp_card', $6::jsonb, $7) RETURNING id, created_at`,
      [input.conversationId, input.senderType, input.senderId, input.senderName.slice(0, 80), sealMessageBody(cipher, body, 'erp_card').body, JSON.stringify(input.card), input.replyToId ?? null],
    )
  ).rows[0];
  const preview = previewSet(cipher, body, 3);
  await db.query(
    `UPDATE connect_schema.conversations SET last_message_at = $2, ${preview.sql}, updated_at = now() WHERE id = $1`,
    [input.conversationId, row.created_at, ...preview.values],
  );
  return { id: row.id, createdAt: row.created_at };
}

/** Làm mới thẻ đã gửi (cùng message id): "trạng thái ERP đổi → thẻ cũ được cập nhật". */
export async function updateErpCardMessage(db: WorkDb, messageId: string, card: ConnectErpCard): Promise<boolean> {
  const result = await db.query(
    `UPDATE connect_schema.messages SET erp_card = $2::jsonb, body = $3, updated_at = now() WHERE id = $1 AND kind = 'erp_card'`,
    [messageId, JSON.stringify(card), sealMessageBody(await messageCipher(db), erpCardFallback(card), 'erp_card').body],
  );
  return (result.rowCount ?? 0) > 0;
}

/** Tin hệ thống ("bot báo vào chat"): người gửi là hệ thống, tên là tên công ty. */
export async function insertSystemLine(db: WorkDb, conversationId: string, text: string, senderName: string, event: Record<string, unknown>): Promise<{ id: string }> {
  const body = text.slice(0, 1000);
  const cipher = await messageCipher(db);
  const row = (
    await db.query<{ id: string; created_at: Date }>(
      `INSERT INTO connect_schema.messages (conversation_id, sender_type, sender_id, sender_name, body, kind, system_event)
       VALUES ($1, 'system', NULL, $2, $3, 'system', $4::jsonb) RETURNING id, created_at`,
      [conversationId, senderName.slice(0, 80), sealMessageBody(cipher, body, 'system').body, JSON.stringify(event)],
    )
  ).rows[0];
  const preview = previewSet(cipher, body, 3);
  await db.query(
    `UPDATE connect_schema.conversations SET last_message_at = $2, ${preview.sql}, updated_at = now() WHERE id = $1`,
    [conversationId, row.created_at, ...preview.values],
  );
  return { id: row.id };
}

/** Thiết lập nhóm của chat phiếu: khách không đổi tên/ảnh phiếu; vẫn gửi tin, ghim được. */
export const TICKET_GROUP_SETTINGS = { membersEditInfo: false, membersPin: true, membersPost: true, joinApproval: true } as const;

/** Mở chat phiếu (nhóm Connect, id cho trước để Bảo trì đã ghi sẵn `connect_conversation_id`). */
export async function createTicketGroup(
  db: WorkDb,
  input: { id: string; title: string; createdBy: string; staffIds: readonly string[]; customerIds: readonly string[] },
): Promise<void> {
  await db.query(
    `INSERT INTO connect_schema.conversations (id, kind, title, created_by_type, created_by, group_settings) VALUES ($1, 'group', $2, 'staff', $3, $4::jsonb)`,
    [input.id, input.title.slice(0, 120), input.createdBy, JSON.stringify(TICKET_GROUP_SETTINGS)],
  );
  const add = (type: 'staff' | 'customer', id: string, role: 'owner' | 'member') =>
    db.query(
      `INSERT INTO connect_schema.participants (conversation_id, participant_type, participant_id, role) VALUES ($1, $2, $3, $4)
       ON CONFLICT (conversation_id, participant_type, participant_id) DO UPDATE SET left_at = NULL`,
      [input.id, type, id, role],
    );
  for (const sid of [...new Set(input.staffIds)]) await add('staff', sid, sid === input.createdBy ? 'owner' : 'member');
  for (const cid of [...new Set(input.customerIds)]) await add('customer', cid, 'member');
}

export async function addTicketMember(db: WorkDb, conversationId: string, staffId: string): Promise<void> {
  await db.query(
    `INSERT INTO connect_schema.participants (conversation_id, participant_type, participant_id, role) VALUES ($1, 'staff', $2, 'member')
     ON CONFLICT (conversation_id, participant_type, participant_id) DO UPDATE SET left_at = NULL`,
    [conversationId, staffId],
  );
}

export { outbox as writeWorkOutbox };
