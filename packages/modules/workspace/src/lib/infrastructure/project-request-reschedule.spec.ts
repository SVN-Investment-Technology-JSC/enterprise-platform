import { receiveWorkspaceIntegrationEvent, HRM_PROJECT_REQUEST_RESCHEDULED, WORKSPACE_INTEGRATION_BINDINGS } from './project-request-events.js';

const REQUEST = '11111111-1111-4111-8111-111111111111';

function fakePool(existingDetails: unknown) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const client = {
    query: jest.fn(async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      if (sql.includes('inbox_messages')) return { rowCount: 1, rows: [{ event_id: 'e' }] };
      if (sql.includes('SELECT id, details')) return { rows: [{ id: 'pr1', details: existingDetails }] };
      return { rowCount: 1, rows: [] };
    }),
    release: jest.fn(),
  };
  return { pool: { connect: async () => client } as never, calls };
}

const event = (payload: Record<string, unknown>) =>
  ({ id: 'ev1', type: HRM_PROJECT_REQUEST_RESCHEDULED, version: 1, tenantId: 't', source: 'hrm', payload, occurredAt: new Date().toISOString() }) as never;

describe('Workspace nhận đơn công tác đổi thời gian', () => {
  it('sự kiện nằm trong danh sách Workspace lắng nghe', () => {
    expect(WORKSPACE_INTEGRATION_BINDINGS).toContain(HRM_PROJECT_REQUEST_RESCHEDULED);
  });

  it('sửa ngày của dòng yêu cầu và chỉ thay các dòng chi tiết cùng nhãn, giữ phần còn lại', async () => {
    const { pool, calls } = fakePool([
      { label: 'Từ', value: '01/12/2026' },
      { label: 'Đến', value: '02/12/2026' },
      { label: 'Lý do', value: 'Công tác theo kế hoạch' },
    ]);
    await receiveWorkspaceIntegrationEvent(
      pool,
      't',
      event({ requestKind: 'business_trip', requestId: REQUEST, fromDate: '2026-12-09', toDate: '2026-12-10', detailsPatch: [{ label: 'Từ', value: '09/12/2026' }, { label: 'Đến', value: '10/12/2026' }] }),
    );
    const update = calls.find((c) => c.sql.includes('SET from_date'));
    expect(update?.values.slice(1, 3)).toEqual(['2026-12-09', '2026-12-10']);
    const details = JSON.parse(String(update?.values[3])) as { label: string; value: string }[];
    expect(details.find((d) => d.label === 'Từ')?.value).toBe('09/12/2026');
    expect(details.find((d) => d.label === 'Lý do')?.value).toBe('Công tác theo kế hoạch');
  });

  it('thiếu ngày hay mã đơn sai dạng: bỏ qua, không sửa gì', async () => {
    const { pool, calls } = fakePool(null);
    await receiveWorkspaceIntegrationEvent(pool, 't', event({ requestKind: 'business_trip', requestId: 'x', fromDate: '2026-12-09', toDate: null }));
    expect(calls.some((c) => c.sql.includes('SET from_date'))).toBe(false);
  });
});

describe('Workspace gỡ đơn khỏi dự án khi không còn thuộc đơn công tác', () => {
  const TRIP = '22222222-2222-4222-8222-222222222222';
  const unlinked = (payload: Record<string, unknown>) =>
    ({ id: 'ev2', type: 'hrm.project_request.unlinked', version: 1, tenantId: 't', source: 'hrm', payload, occurredAt: new Date().toISOString() }) as never;

  it('không có đơn công tác khác: xoá đúng dòng được kéo theo đơn công tác đó (không đụng đơn gắn trực tiếp)', async () => {
    const { pool, calls } = fakePool(null);
    await receiveWorkspaceIntegrationEvent(pool, 't', unlinked({ requestKind: 'leave', requestId: REQUEST, tripId: TRIP, newViaRequestId: null }));
    const del = calls.find((c) => c.sql.includes('DELETE FROM workspace_schema.project_requests'));
    expect(del?.sql).toContain('linked_via_kind IS NOT NULL');
    expect(del?.sql).toContain('linked_via_source_id');
    expect(del?.values).toEqual(['hrm', 'leave', REQUEST, TRIP]);
  });

  it('có đơn công tác khác phủ: chỉ đổi nguồn kéo theo, không xoá', async () => {
    const OTHER = '33333333-3333-4333-8333-333333333333';
    const { pool, calls } = fakePool(null);
    await receiveWorkspaceIntegrationEvent(pool, 't', unlinked({ requestKind: 'leave', requestId: REQUEST, tripId: TRIP, newViaRequestId: OTHER }));
    expect(calls.some((c) => c.sql.includes('DELETE FROM workspace_schema.project_requests'))).toBe(false);
    expect(calls.find((c) => c.sql.includes('SET linked_via_source_id'))?.values[4]).toBe(OTHER);
  });

  it('mã đơn sai dạng thì bỏ qua', async () => {
    const { pool, calls } = fakePool(null);
    await receiveWorkspaceIntegrationEvent(pool, 't', unlinked({ requestKind: 'leave', requestId: 'x', tripId: TRIP }));
    expect(calls.some((c) => c.sql.includes('DELETE'))).toBe(false);
  });
});
