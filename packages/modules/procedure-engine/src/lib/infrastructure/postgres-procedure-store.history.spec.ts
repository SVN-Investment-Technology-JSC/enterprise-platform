/**
 * Kho Postgres không bao giờ nạp, so sánh hay ghi lại hồ sơ lịch sử 1Office (nguồn `oneoffice_history`) và quy trình giữ
 * chúng (nhóm `oneoffice_history`): mọi câu đọc state và mọi câu xoá của lần ghi lại toàn bộ đều mang điều kiện loại trừ.
 * Kiểm bằng pool giả ghi lại từng câu SQL (bản chạy với PostgreSQL thật nằm ở phần chạy thử trên bản sao DB).
 */
import {
  PROCEDURE_HISTORY_DEFINITION_CATEGORY,
  PROCEDURE_HISTORY_SOURCE_TYPE,
  type ProcedureDefinition,
  type ProcedureInstance,
} from '@enterprise-platform/contracts-procedure-engine';
import type { PostgresPoolRegistry, TenantDatabaseRegistry } from '@enterprise-platform/adapter-database';
import { PostgresProcedureStore } from './postgres-procedure-store.js';

interface Call {
  readonly sql: string;
  readonly params: readonly unknown[];
}

const ENGINE_DEFINITION: ProcedureDefinition = {
  id: '11111111-1111-4111-8111-111111111111',
  code: 'QT-ERP',
  name: 'Quy trình ERP',
  kind: 'process',
  category: 'finance',
  status: 'published',
  versionNumber: 1,
  steps: [{ id: '22222222-2222-4222-8222-222222222222', key: 'B1', order: 1, name: 'Bước 1', assignments: [] }],
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};

function fakeStore() {
  const calls: Call[] = [];
  const query = async (sql: string, params: readonly unknown[] = []) => {
    calls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
    if (/FROM procedure_schema\.runtime_state/.test(sql) && /^\s*SELECT/.test(sql)) {
      return { rows: [{ state: { definitions: [], instances: [], idempotency: {} } }], rowCount: 1 };
    }
    if (/SELECT v\.snapshot/.test(sql)) return { rows: [{ snapshot: ENGINE_DEFINITION }], rowCount: 1 };
    if (/SELECT id, current_version_id/.test(sql)) {
      return { rows: [{ id: ENGINE_DEFINITION.id, current_version_id: '33333333-3333-4333-8333-333333333333' }], rowCount: 1 };
    }
    if (/count\(\*\) FILTER/.test(sql)) return { rows: [{ running: '4', completed: '2', cancelled: '1', total: '7', matched: '7' }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  };
  const pool = { query, connect: async () => ({ query, release: () => undefined }) };
  const references = { require: () => ({ tenantId: 't' }) } as unknown as TenantDatabaseRegistry;
  const pools = { forTenant: async () => pool } as unknown as PostgresPoolRegistry;
  return { store: new PostgresProcedureStore(references, pools), calls };
}

const touches = (call: Call, table: string) => new RegExp(`procedure_schema\\.${table}\\b`).test(call.sql);

describe('PostgresProcedureStore — lịch sử 1Office nằm ngoài máy chạy quy trình', () => {
  it('đọc state: câu nạp quy trình và hồ sơ đều loại lịch sử', async () => {
    const { store, calls } = fakeStore();
    await store.read('t');
    const definitions = calls.find((call) => /SELECT v\.snapshot/.test(call.sql));
    const instances = calls.find((call) => /SELECT snapshot, definition_id FROM procedure_schema\.instances/.test(call.sql));
    expect(definitions?.sql).toContain('d.category IS DISTINCT FROM $1');
    expect(definitions?.params).toEqual([PROCEDURE_HISTORY_DEFINITION_CATEGORY]);
    expect(instances?.sql).toContain('source_type IS DISTINCT FROM $1');
    expect(instances?.params).toEqual([PROCEDURE_HISTORY_SOURCE_TYPE]);
  });

  it('đổi quy trình (ghi lại toàn bộ): mọi câu xoá / đặt lại chỉ đụng tới dòng của máy chạy quy trình', async () => {
    const { store, calls } = fakeStore();
    await store.transaction('t', (state) => {
      state.definitions[0] = { ...state.definitions[0], name: 'Quy trình ERP (sửa)' };
    });
    // Câu xoá / đặt lại hàng loạt (câu gắn phiên bản mới cho đúng một quy trình theo id thì không tính).
    const writes = calls.filter((call) => /^(DELETE|UPDATE)\b/.test(call.sql) && !/WHERE id=\$1$/.test(call.sql));
    const tables = ['subtasks', 'delegations', 'activity_logs', 'actions', 'step_instances', 'instances',
      'raci_assignments', 'steps', 'versions', 'definitions'];
    for (const table of tables) {
      const deletes = writes.filter((call) => call.sql.startsWith(`DELETE FROM procedure_schema.${table} `));
      expect(deletes).toHaveLength(1);
    }
    for (const call of writes) {
      expect(call.sql).toMatch(/IS DISTINCT FROM \$1/);
      expect([PROCEDURE_HISTORY_SOURCE_TYPE, PROCEDURE_HISTORY_DEFINITION_CATEGORY]).toContain(call.params[0]);
    }
    // runtime_state chỉ nhận state của máy chạy quy trình (không có hồ sơ lịch sử trong đó).
    const saved = calls.find((call) => /INSERT INTO procedure_schema\.runtime_state/.test(call.sql));
    expect(JSON.parse(String(saved?.params[0])).instances).toEqual([]);
    expect(calls.some((call) => touches(call, 'instances') && /^DELETE FROM procedure_schema\.instances$/.test(call.sql))).toBe(false);
  });

  it('ghi phần đã đổi: tập dòng để so sánh cũng chỉ là của máy chạy quy trình', async () => {
    const { store, calls } = fakeStore();
    await store.transaction('t', () => undefined);
    const compared = calls.filter((call) => /^SELECT id(, current_version_id)? FROM procedure_schema\.(instances|definitions)/.test(call.sql));
    expect(compared).toHaveLength(2);
    for (const call of compared) expect(call.sql).toContain('IS DISTINCT FROM $1');
    // Không đổi gì: không câu xoá hàng loạt nào chạy.
    expect(calls.some((call) => /^DELETE FROM procedure_schema\.(instances|definitions)\b/.test(call.sql))).toBe(false);
  });

  it('máy chạy quy trình không được ghi dòng mang dấu lịch sử', async () => {
    const { store } = fakeStore();
    const sneaky = { id: '44444444-4444-4444-8444-444444444444', code: 'X', title: 'x', definitionId: ENGINE_DEFINITION.id,
      definitionCode: 'QT-ERP', definitionName: 'Quy trình ERP', definitionVersion: 1, status: 'completed',
      initiatedBy: '55555555-5555-4555-8555-555555555555', sourceType: PROCEDURE_HISTORY_SOURCE_TYPE,
      startedAt: '2026-11-01T00:00:00.000Z', steps: [], activity: [] } as ProcedureInstance;
    await expect(store.transaction('t', (state) => { state.instances.push(sneaky); })).rejects.toThrow(/oneoffice_history/);
    await expect(
      store.transaction('t', (state) => {
        state.definitions[0] = { ...state.definitions[0], category: PROCEDURE_HISTORY_DEFINITION_CATEGORY };
      }),
    ).rejects.toThrow(/oneoffice_history/);
  });

  it('danh sách lịch sử: lọc theo người xem, có phân trang; quản trị không lọc người', async () => {
    const { store, calls } = fakeStore();
    const participant = await store.listHistory('t', { participantId: 'u-1', sort: 'newest', offset: 40, limit: 20, query: '50%_x' });
    expect(participant.counts).toEqual({ running: 4, completed: 2, cancelled: 1, total: 7 });
    expect(participant.total).toBe(3);
    const [count, page] = calls;
    expect(count.params.slice(0, 4)).toEqual([PROCEDURE_HISTORY_SOURCE_TYPE, 'u-1', null, '%50\\%\\_x%']);
    expect(page.sql).toContain('OFFSET $7 LIMIT $8');
    expect(page.params.slice(6)).toEqual([40, 20]);
    calls.length = 0;
    await store.listHistory('t', { sort: 'oldest', offset: 0, limit: 20, status: 'cancelled' });
    expect(calls[0].params.slice(0, 3)).toEqual([PROCEDURE_HISTORY_SOURCE_TYPE, null, 'cancelled']);
    expect(calls[1].sql).toContain('ORDER BY i.started_at ASC');
  });

  it('chi tiết lịch sử chỉ đọc đúng dòng lịch sử theo khoá chính; id sai dạng thì không truy vấn', async () => {
    const { store, calls } = fakeStore();
    expect(await store.readHistoryInstance('t', 'not-a-uuid')).toBeUndefined();
    expect(calls).toHaveLength(0);
    await store.readHistoryInstance('t', '66666666-6666-4666-8666-666666666666');
    expect(calls[0].sql).toContain('WHERE id = $1 AND source_type = $2');
    expect(calls[0].params).toEqual(['66666666-6666-4666-8666-666666666666', PROCEDURE_HISTORY_SOURCE_TYPE]);
  });
});
