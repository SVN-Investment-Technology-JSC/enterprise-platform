import { applyConnectActivity, CONNECT_CRM_ACTIVITY_EVENT, parseConnectActivityRequest } from './crm-connect-activities.js';
import { CRM_INTEGRATION_BINDINGS } from './crm-events.js';
import type { CrmDatabase } from './crm.database.js';

/** Cuộc gọi / cuộc họp SVN Connect → hoạt động "Gọi điện"/"Gặp mặt" đã xong trên dòng thời gian khách hàng CRM (mẫu màn 13). */

const CUSTOMER = 'ffffffff-0000-4000-8000-0000000000c1';
const STAFF = 'aaaaaaaa-0000-4000-8000-000000000001';
const CALL = 'dddddddd-0000-4000-8000-000000000001';
const valid = { kind: 'call', sourceId: CALL, crmCustomerIds: [CUSTOMER.toUpperCase(), CUSTOMER], assigneeUserId: STAFF, subject: 'Gọi thoại SVN Connect (gọi đi) · 05:12', description: 'Người trong cuộc: Lan, Chị Lan (khách)', occurredAt: '2026-12-24T03:05:12Z' };

describe('CRM nhận hoạt động từ SVN Connect', () => {
  it('đăng ký đúng sự kiện ở hàng đợi CRM', () => {
    expect(CRM_INTEGRATION_BINDINGS).toContain(CONNECT_CRM_ACTIVITY_EVENT);
  });

  it('đọc yêu cầu: chuẩn hoá id, bỏ trùng; thiếu nhân viên/khách/tiêu đề thì bỏ qua', () => {
    expect(parseConnectActivityRequest(valid)).toMatchObject({ kind: 'call', crmCustomerIds: [CUSTOMER], assigneeUserId: STAFF, occurredAt: '2026-12-24T03:05:12.000Z' });
    expect(parseConnectActivityRequest({ ...valid, kind: 'meeting', sourceId: `${CALL}:${CALL}` })?.kind).toBe('meeting');
    expect(parseConnectActivityRequest({ ...valid, assigneeUserId: 'x' })).toBeNull();
    expect(parseConnectActivityRequest({ ...valid, crmCustomerIds: [] })).toBeNull();
    expect(parseConnectActivityRequest({ ...valid, subject: ' ' })).toBeNull();
    expect(parseConnectActivityRequest({ ...valid, sourceId: "'; DROP TABLE" })).toBeNull();
  });

  it('ghi hoạt động ĐÃ XONG cho khách hàng còn tồn tại, có dấu nguồn để không ghi trùng', async () => {
    const queries: { text: string; values: unknown[] }[] = [];
    const database = {
      transaction: async <T,>(_tenant: string, work: (client: { query: (text: string, values: unknown[]) => Promise<{ rowCount: number }> }) => Promise<T>) =>
        work({ query: async (text, values) => (queries.push({ text, values }), { rowCount: 1 }) }),
    } as unknown as CrmDatabase;
    expect(await applyConnectActivity(database, 'tenant', valid)).toBe(1);
    const [insert] = queries;
    expect(insert?.text).toContain('INSERT INTO crm_schema.activities');
    expect(insert?.text).toContain("'DONE'");
    expect(insert?.values[0]).toBe('CALL');
    expect(String(insert?.values[2])).toContain(`[SVN Connect: ${CALL}]`);
    expect(insert?.values[5]).toEqual([CUSTOMER]);
    expect(await applyConnectActivity(database, 'tenant', { kind: 'lạ' })).toBe(0);
  });
});
