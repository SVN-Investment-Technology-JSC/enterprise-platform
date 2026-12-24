import {
  incidentPriorityLabel,
  maintenanceReportCard,
  maintenanceTicketCard,
  maintenanceTicketLine,
  workStatusLabel,
  type ConnectMaintenanceTicket,
} from '@enterprise-platform/contracts-connect';
import { MAINTENANCE_INCIDENT_CHANGED, type MaintenanceIncidentChange } from '@enterprise-platform/contracts-integration';
import {
  addTicketMember,
  erpCardReady,
  insertErpCardMessage,
  insertSystemLine,
  setWorkLinkMessages,
  signalConversation,
  updateErpCardMessage,
  updateWorkLinkStatus,
  workLinkByRecord,
  workLinksReady,
  type WorkDb,
} from './connect-work-store.js';

/** Pool của DB tenant (worker truyền vào); có `connect()` thì chạy trong một giao dịch. */
export interface WorkSyncPool extends WorkDb {
  connect?(): Promise<WorkDb & { release(): void }>;
}

export { MAINTENANCE_INCIDENT_CHANGED as CONNECT_WORK_MAINTENANCE_EVENT };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHANGES: readonly MaintenanceIncidentChange[] = ['created', 'assigned', 'checked_in', 'status', 'completed', 'accepted', 'acceptance_rejected', 'reopened'];

export interface ParsedIncidentChange extends ConnectMaintenanceTicket {
  readonly change: MaintenanceIncidentChange;
  readonly assigneeId: string | null;
  readonly checkInNote: string | null;
  readonly connectConversationId: string;
}

const text = (value: unknown, max = 500): string | null => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);
const iso = (value: unknown): string | null => (typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(Date.parse(value)).toISOString() : null);

/** Đọc sự kiện `maintenance.incident.changed` (sai dạng → null, hàng đợi bỏ). Không tin payload: cắt độ dài, kiểm uuid. */
export function parseIncidentChange(raw: unknown): ParsedIncidentChange | null {
  const p = (typeof raw === 'object' && raw !== null ? raw : null) as Record<string, unknown> | null;
  if (!p) return null;
  const change = CHANGES.find((c) => c === p['change']);
  const occurrenceId = typeof p['occurrenceId'] === 'string' && UUID.test(p['occurrenceId']) ? p['occurrenceId'].toLowerCase() : null;
  const conversationId = typeof p['connectConversationId'] === 'string' && UUID.test(p['connectConversationId']) ? p['connectConversationId'].toLowerCase() : null;
  if (!change || !occurrenceId || !conversationId) return null;
  const acceptance = (typeof p['acceptance'] === 'object' && p['acceptance'] !== null ? p['acceptance'] : null) as Record<string, unknown> | null;
  const decision = acceptance?.['decision'] === 'accepted' || acceptance?.['decision'] === 'rejected' ? acceptance['decision'] : null;
  const assigneeId = typeof p['assigneeId'] === 'string' && UUID.test(p['assigneeId']) ? p['assigneeId'].toLowerCase() : null;
  return {
    change,
    occurrenceId,
    code: text(p['code'], 100) ?? '',
    title: text(p['title'], 255) ?? 'Sự cố',
    assetCode: text(p['assetCode'], 80) ?? '',
    priority: text(p['priority'], 20) ?? 'Normal',
    status: text(p['status'], 30) ?? '',
    assigneeId,
    assigneeName: text(p['assigneeName'], 180),
    slaResolveDueAt: iso(p['slaResolveDueAt']),
    checkedInAt: iso(p['checkedInAt']),
    checkInNote: text(p['checkInNote'], 200),
    completedAt: iso(p['completedAt']),
    completionNote: text(p['completionNote'], 1000),
    acceptance: decision ? { decision, note: text(acceptance?.['note'], 1000), byName: text(acceptance?.['byName'], 180), at: iso(acceptance?.['at']) ?? new Date().toISOString() } : null,
    connectConversationId: conversationId,
  };
}

/** Nhãn trạng thái ở Hub cho sự cố: chờ nghiệm thu / đã nghiệm thu thay cho "Hoàn thành". */
export function incidentHubStatus(ticket: Pick<ConnectMaintenanceTicket, 'status' | 'acceptance'>): string {
  if (ticket.status === 'completed') return ticket.acceptance?.decision === 'accepted' ? 'Đã nghiệm thu' : 'Chờ nghiệm thu';
  return workStatusLabel('maintenance', ticket.status) ?? ticket.status;
}

export type WorkSyncResult = 'applied' | 'skipped';

/**
 * Worker (hàng đợi `connect.work.v1`): phiếu sự cố gắn chat vừa đổi ở Bảo trì → làm mới thẻ phiếu (cùng message id), cập nhật bản đệm ở Hub,
 * "bot báo vào chat" một dòng hệ thống, khi hoàn thành gửi thẻ "📎 Báo cáo xử lý [Nghiệm thu] [Chưa đạt]", khi khách đã bấm thì chốt thẻ đó;
 * người mới được giao vào chat phiếu. Mọi thứ trong MỘT giao dịch cùng tín hiệu `connect.conversation.changed`. Chưa có liên kết (sự cố không
 * tạo từ chat, hoặc DB chưa chạy 0077) → bỏ qua. Hàng đợi đã chống trùng bằng IdempotentInbox.
 */
export async function applyMaintenanceIncidentChange(pool: WorkSyncPool, tenantId: string, change: ParsedIncidentChange, tenantName: string, now: Date = new Date()): Promise<WorkSyncResult> {
  if (!(await workLinksReady(pool))) return 'skipped';
  const client = pool.connect ? await pool.connect() : null;
  const db: WorkDb = client ?? pool;
  try {
    await db.query('BEGIN');
    const link = await workLinkByRecord(db, 'maintenance', change.occurrenceId);
    if (!link) {
      await db.query('ROLLBACK');
      return 'skipped';
    }
    const chatId = link.ticket_conversation_id ?? link.conversation_id;
    const cards = await erpCardReady(db);
    if (cards && link.card_message_id) await updateErpCardMessage(db, link.card_message_id, maintenanceTicketCard(change, now));
    await updateWorkLinkStatus(db, 'maintenance', change.occurrenceId, {
      status: change.status,
      statusLabel: incidentHubStatus(change),
      ownerName: change.assigneeName,
      urgent: change.priority === 'Emergency' || change.priority === 'High',
      dueAt: change.status === 'completed' ? null : change.slaResolveDueAt,
      code: change.code || null,
    });
    // Người mới được giao vào chat phiếu để trao đổi với khách (người cũ vẫn ở lại, ai rời thì tự rời).
    if (change.change === 'assigned' && change.assigneeId && link.ticket_conversation_id) await addTicketMember(db, link.ticket_conversation_id, change.assigneeId);
    const line = maintenanceTicketLine(change.change, change, tenantName);
    if (line) await insertSystemLine(db, chatId, line, tenantName, { type: 'work.maintenance', change: change.change, recordId: change.occurrenceId, priority: incidentPriorityLabel(change.priority) });
    if (cards && change.change === 'completed') {
      const report = await insertErpCardMessage(db, { conversationId: chatId, senderType: 'system', senderId: null, senderName: tenantName, card: maintenanceReportCard(change, now) });
      await setWorkLinkMessages(db, link.id, { reportMessageId: report.id });
    } else if (cards && link.report_message_id && (change.change === 'accepted' || change.change === 'acceptance_rejected')) {
      await updateErpCardMessage(db, link.report_message_id, maintenanceReportCard(change, now));
    }
    await signalConversation(db, tenantId, chatId, { type: 'system', id: null });
    await db.query('COMMIT');
    return 'applied';
  } catch (error) {
    await db.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client?.release();
  }
}
