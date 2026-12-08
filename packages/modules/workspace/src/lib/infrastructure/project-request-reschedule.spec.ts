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
