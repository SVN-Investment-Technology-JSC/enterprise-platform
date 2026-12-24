import { MAINTENANCE_INCIDENT_CHANGED } from '@enterprise-platform/contracts-integration';
import { connectChangeOfNotification, incidentChangedPayload, resetConnectColumnsCache, writeIncidentConnectSync } from './maintenance-connect-sync.js';
import { writeMaintenanceOutbox } from './maintenance-outbox.js';
import { maintenanceOccurrenceEvent } from './maintenance-notification-events.js';

const OCC = '11111111-1111-4111-8111-111111111111';
const CHAT = '22222222-2222-4222-8222-222222222222';

const row = (over: Record<string, unknown> = {}) => ({
  id: OCC, code: 'INC-2026-0381', title: 'Máy ép #3 lỗi E42', asset_code: 'MAC-0103', priority: 'Emergency', status: 'in_progress',
  assignee_id: '33333333-3333-4333-8333-333333333333', assignee_name: 'KS. Dũng', sla_response_due_at: new Date('2026-12-23T08:30:00Z'), sla_resolve_due_at: new Date('2026-12-23T12:00:00Z'),
  checked_in_at: null, check_in_note: null, completed_at: null, completion_note: null, acceptance_decision: null, acceptance_note: null, acceptance_by_name: null, acceptance_at: null,
  connect_conversation_id: CHAT, connect_message_id: null, crm_customer_id: null, ...over,
});

/** Kiểu tham số DB mà các hàm đồng bộ nhận (pg có nhiều overload cho `query`; mock đơn giản nên ép kiểu qua đây cho khớp cả hai). */
type SyncDb = Parameters<typeof writeIncidentConnectSync>[0] & Parameters<typeof writeMaintenanceOutbox>[0];

/** DB giả: trả cột đã có / chưa có, dòng phiếu gắn chat hay không, ghi lại outbox. */
function fakeDb(options: { ready: boolean; linked: boolean }) {
  const log: Array<{ sql: string; params: unknown[] }> = [];
  const db = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      log.push({ sql, params });
      if (sql.includes('information_schema.columns')) return { rows: [{ ok: options.ready }] };
      if (sql.includes('connect_conversation_id IS NOT NULL')) return { rows: options.linked ? [row()] : [] };
      return { rows: [], rowCount: 1 };
    }),
  };
  const outbox = () => log.filter((e) => e.sql.includes('outbox_events')).map((e) => ({ type: e.params[2] ?? e.params[3], payload: JSON.parse(String(e.params[3] ?? e.params[5])) }));
  return { db: db as unknown as SyncDb, log, outbox };
}

describe('Đồng bộ phiếu gắn chat khách (maintenance.incident.changed)', () => {
  beforeEach(() => resetConnectColumnsCache());

  it('phiếu gắn chat: ghi đúng một sự kiện, payload là ảnh chụp đủ để dựng thẻ', async () => {
    const { db, log } = fakeDb({ ready: true, linked: true });
    await expect(writeIncidentConnectSync(db, 'tenant-a', OCC, 'checked_in', { actorName: 'KS. Dũng' })).resolves.toBe(true);
    const insert = log.find((e) => e.sql.includes('outbox_events'));
    expect(insert?.params[2]).toBe(MAINTENANCE_INCIDENT_CHANGED);
    const event = JSON.parse(String(insert?.params[3]));
    expect(event.payload).toMatchObject({ change: 'checked_in', occurrenceId: OCC, code: 'INC-2026-0381', priority: 'Emergency', assigneeName: 'KS. Dũng', connectConversationId: CHAT, slaResolveDueAt: '2026-12-23T12:00:00.000Z', actorName: 'KS. Dũng' });
  });

  it('phiếu không gắn chat, hoặc DB chưa chạy 0013: không ghi gì', async () => {
    const plain = fakeDb({ ready: true, linked: false });
    await expect(writeIncidentConnectSync(plain.db, 'tenant-b', OCC, 'assigned')).resolves.toBe(false);
    expect(plain.log.some((e) => e.sql.includes('outbox_events'))).toBe(false);
    const old = fakeDb({ ready: false, linked: true });
    await expect(writeIncidentConnectSync(old.db, 'tenant-c', OCC, 'assigned')).resolves.toBe(false);
    expect(old.log.some((e) => e.sql.includes('connect_conversation_id IS NOT NULL'))).toBe(false);
  });

  it('thông báo thường của Bảo trì kéo theo đồng bộ (giao người, hoàn thành, mở lại); connectSync:false thì không', async () => {
    expect(connectChangeOfNotification('maintenance.occurrence.completed')).toBe('completed');
    expect(connectChangeOfNotification('maintenance.occurrence.reopened')).toBe('reopened');
    expect(connectChangeOfNotification('procedure.instance.completed')).toBeNull();
    const synced = fakeDb({ ready: true, linked: true });
    await writeMaintenanceOutbox(synced.db, 'tenant-d', maintenanceOccurrenceEvent('completed', { occurrenceId: OCC, title: 'x' }));
    expect(synced.log.filter((e) => e.sql.includes('outbox_events'))).toHaveLength(2);
    const skipped = fakeDb({ ready: true, linked: true });
    await writeMaintenanceOutbox(skipped.db, 'tenant-e', maintenanceOccurrenceEvent('assigned', { occurrenceId: OCC, title: 'x' }), { connectSync: false });
    expect(skipped.log.filter((e) => e.sql.includes('outbox_events'))).toHaveLength(1);
  });

  it('nghiệm thu đi kèm payload: quyết định, ghi chú, người bấm', () => {
    const payload = incidentChangedPayload(row({ status: 'completed', acceptance_decision: 'rejected', acceptance_note: 'còn rò', acceptance_by_name: 'Chị Lan', acceptance_at: new Date('2026-12-23T10:00:00Z') }), 'acceptance_rejected');
    expect(payload.acceptance).toEqual({ decision: 'rejected', note: 'còn rò', byName: 'Chị Lan', at: '2026-12-23T10:00:00.000Z' });
  });
});
