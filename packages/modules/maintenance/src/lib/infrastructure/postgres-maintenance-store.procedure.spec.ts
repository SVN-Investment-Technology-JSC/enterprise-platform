import type { PostgresPoolRegistry, TenantDatabaseRegistry } from '@enterprise-platform/adapter-database';
import { PostgresMaintenanceStore, dispatchIdempotencyKey, mapProcedureSummary } from './postgres-maintenance-store.js';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';
const actor = { tenantId: 'tenant', userId: UUID_B, displayName: 'Kỹ thuật viên', canManage: false, canHandleOccurrences: true };
const manager = { ...actor, displayName: 'Quản trị', canManage: true };

type Handler = (sql: string, params: unknown[]) => { rows?: Record<string, unknown>[]; rowCount?: number } | undefined;

function setup(handler: Handler = () => undefined) {
  const log: { sql: string; params: unknown[] }[] = [];
  const run = async (sql: string, params: unknown[] = []) => {
    log.push({ sql, params });
    const answer = handler(sql, params);
    return { rows: answer?.rows ?? [], rowCount: answer?.rowCount ?? answer?.rows?.length ?? 0 };
  };
  const client = { query: jest.fn(run), release: jest.fn() };
  const pool = { query: jest.fn(run), connect: jest.fn(async () => client) };
  const store = new PostgresMaintenanceStore(
    { require: () => ({ tenantId: 'tenant' }) } as unknown as TenantDatabaseRegistry,
    { forTenant: async () => pool } as unknown as PostgresPoolRegistry,
    'http://procedure.test',
  );
  const events = () => log.filter((entry) => entry.sql.includes('INSERT INTO maintenance_schema.occurrence_events'));
  const eventTypes = () => events().map((entry) => entry.params[3]);
  const summaries = () => events().map((entry) => String(entry.params[6]));
  return { store, pool, client, log, events, eventTypes, summaries };
}

const lockedRow = (overrides: Record<string, unknown> = {}) => ({
  id: UUID_A, status: 'generated', procedure_instance_id: UUID_B, procedure_instance_code: 'PR-0007', procedure_status: 'running',
  procedure_attempt: 1, procedure_step_name: 'Quản lý xác nhận', ...overrides,
});
const occurrenceRow = (overrides: Record<string, unknown> = {}) => ({
  id: UUID_A, kind: 'incident', display_title: 'Sự cố', asset_code: 'MBA-T1', priority: 'High', status: 'generated',
  due_at: new Date('2026-11-29T01:00:00.000Z'), created_at: new Date('2026-11-29T01:00:00.000Z'), ...overrides,
});

describe('đóng phiếu gắn hồ sơ Quy trình', () => {
  const closing = (locked: Record<string, unknown>) =>
    setup((sql) => {
      if (sql.includes('FOR UPDATE OF o')) return { rows: [lockedRow(locked)] };
      if (sql.includes("SET status = 'completed'")) return { rows: [{ id: UUID_A, code: 'INC-1', title: 'Sự cố', assignee_id: null, created_by: null }], rowCount: 1 };
      if (sql.includes('WHERE o.id = $1')) return { rows: [occurrenceRow({ status: 'completed' })] };
      return undefined;
    });

  it('hồ sơ đang chạy: 409 PROCEDURE_NOT_COMPLETED, nêu mã hồ sơ và bước, ghi completion_blocked, không đóng', async () => {
    const { store, log, eventTypes, summaries } = closing({});
    const error = await store.completeOccurrence('tenant', actor, UUID_A, 'xong').catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      code: 'conflict', detailCode: 'PROCEDURE_NOT_COMPLETED',
      message: 'Phiếu gắn hồ sơ Quy trình PR-0007 nên chỉ hoàn thành khi hồ sơ hoàn thành (hiện đang ở bước “Quản lý xác nhận”). Hoàn thành các đầu việc và chờ người duyệt xác nhận.',
    });
    expect(log.some((entry) => entry.sql.includes("SET status = 'completed'"))).toBe(false);
    expect(eventTypes()).toEqual(['completion_blocked']);
    expect(summaries()[0]).toContain('Kỹ thuật viên');
    // Dòng lịch sử bị chặn phải được lưu (COMMIT), không bị huỷ cùng lỗi.
    expect(log.some((entry) => entry.sql === 'COMMIT')).toBe(true);
    expect(log.some((entry) => entry.sql === 'ROLLBACK')).toBe(false);
  });

  it('phiếu có từ trước chưa có bản chiếu nhưng đã có hồ sơ: cũng bị chặn', async () => {
    const { store } = closing({ procedure_status: null });
    await expect(store.completeOccurrence('tenant', actor, UUID_A, 'xong')).rejects.toMatchObject({ detailCode: 'PROCEDURE_NOT_COMPLETED' });
  });

  it('đang gửi lại (hồ sơ mới chưa mở, lần > 1): vẫn bị chặn', async () => {
    const { store } = closing({ procedure_instance_id: null, procedure_status: null, procedure_attempt: 2 });
    await expect(store.completeOccurrence('tenant', actor, UUID_A, 'xong')).rejects.toMatchObject({ detailCode: 'PROCEDURE_NOT_COMPLETED' });
  });

  it('override của quản trị: đóng với completion_mode override, lịch sử ghi rõ lý do', async () => {
    const { store, log, summaries, eventTypes } = closing({});
    await store.completeOccurrence('tenant', manager, UUID_A, 'Quy trình hỏng', { override: true });
    const update = log.find((entry) => entry.sql.includes("SET status = 'completed'"));
    expect(update?.params[4]).toBe('override');
    expect(eventTypes()).toEqual(['completed']);
    expect(summaries()[0]).toBe('Quản trị đóng tay khi hồ sơ chưa hoàn thành: Quy trình hỏng');
  });

  it('hồ sơ đã hoàn thành: đóng được, mode manual', async () => {
    const { store, log } = closing({ procedure_status: 'completed' });
    await store.completeOccurrence('tenant', actor, UUID_A, 'xong');
    expect(log.find((entry) => entry.sql.includes("SET status = 'completed'"))?.params[4]).toBe('manual');
  });

  it('phiếu không gắn hồ sơ (sự cố chỉ ghi nhận): đóng tay có nội dung, mode manual, có sự kiện completed và thông báo', async () => {
    const { store, log, eventTypes, summaries } = closing({ procedure_instance_id: null, procedure_status: null });
    await store.completeOccurrence('tenant', actor, UUID_A, 'Đã thay dầu');
    expect(log.find((entry) => entry.sql.includes("SET status = 'completed'"))?.params).toEqual([UUID_A, 'Đã thay dầu', UUID_B, 'Kỹ thuật viên', 'manual']);
    expect(eventTypes()).toEqual(['completed']);
    expect(summaries()[0]).toBe('Kỹ thuật viên hoàn thành phiếu: Đã thay dầu');
    expect(log.some((entry) => entry.sql.includes('outbox_events'))).toBe(true);
  });

  it('đã đóng rồi thì 409 như cũ, không ghi gì', async () => {
    const { store, eventTypes } = closing({ status: 'completed' });
    await expect(store.completeOccurrence('tenant', actor, UUID_A, 'x')).rejects.toMatchObject({ code: 'conflict', message: 'Phiếu này đã được đánh dấu hoàn thành.' });
    expect(eventTypes()).toEqual([]);
  });
});

describe('gửi lại Quy trình', () => {
  const resubmittable = (locked: Record<string, unknown> = {}) =>
    setup((sql) => {
      if (sql.includes('FOR UPDATE OF o')) {
        return {
          rows: [{
            ...lockedRow({ procedure_status: 'rejected', procedure_rejection_reason: 'Thiếu biên bản' }), idempotency_key: 'maintenance:sch:2026-11-10',
            title: 'Bảo trì MBA', procedure_definition_id: 'def-1', asset_code: 'MBA-T1', assignee_id: UUID_B, assignee_name: 'Tài', ...locked,
          }],
        };
      }
      if (sql.includes('dispatch_attempts = dispatch_attempts + 1')) return { rows: [{ dispatch_attempts: 1 }], rowCount: 1 };
      if (sql.includes('WHERE o.id = $1')) return { rows: [occurrenceRow()] };
      return undefined;
    });
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; });
  const respondOk = () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 201, json: async () => ({ id: UUID_A, code: 'PR-0008' }) });
  };

  it('hồ sơ bị từ chối: tăng lần gửi, xoá bản chiếu, ghi resubmitted (giữ lý do cũ) rồi mở hồ sơ mới bằng khoá attempt-2', async () => {
    const { store, log, events } = resubmittable();
    respondOk();
    await store.resubmitOccurrence('tenant', actor, UUID_A, 'Đã bổ sung biên bản');
    const reset = log.find((entry) => entry.sql.includes('procedure_attempt = $2'));
    expect(reset?.params).toEqual([UUID_A, 2]);
    expect(reset?.sql).toContain("status = 'dispatch_pending'");
    expect(reset?.sql).toContain('procedure_rejection_reason = NULL');
    const resubmitted = events()[0];
    expect(resubmitted.params[3]).toBe('resubmitted');
    expect(String(resubmitted.params[6])).toBe('Kỹ thuật viên gửi lại Quy trình (lần 2): Đã bổ sung biên bản');
    expect(JSON.parse(String(resubmitted.params[7]))).toMatchObject({
      attempt: 2, note: 'Đã bổ sung biên bản', previousInstanceCode: 'PR-0007', previousStatus: 'rejected', previousReason: 'Thiếu biên bản',
    });
    const body = JSON.parse(String((global.fetch as jest.Mock).mock.calls[0][1].body));
    expect(body).toMatchObject({
      sourceType: 'maintenance_occurrence', sourceId: UUID_A, idempotencyKey: 'maintenance:sch:2026-11-10:attempt-2',
      initiatedBy: UUID_B, initiatedByName: 'Tài',
    });
  });

  it.each(['running', 'completed', null])('hồ sơ ở trạng thái %s: 409 NOT_RESUBMITTABLE, không ghi gì', async (status) => {
    const { store, log } = resubmittable({ procedure_status: status });
    await expect(store.resubmitOccurrence('tenant', actor, UUID_A, 'x')).rejects.toMatchObject({ code: 'conflict', detailCode: 'NOT_RESUBMITTABLE' });
    expect(log.some((entry) => entry.sql.includes('procedure_attempt = $2'))).toBe(false);
  });

  it('phiếu đã đóng: 409 NOT_RESUBMITTABLE', async () => {
    const { store } = resubmittable({ status: 'completed' });
    await expect(store.resubmitOccurrence('tenant', actor, UUID_A, 'x')).rejects.toMatchObject({ detailCode: 'NOT_RESUBMITTABLE' });
  });

  it('không có phiếu hoặc id lạ: 404', async () => {
    const missing = setup();
    await expect(missing.store.resubmitOccurrence('tenant', actor, UUID_A, 'x')).rejects.toMatchObject({ code: 'not_found' });
    const bad = setup();
    await expect(bad.store.resubmitOccurrence('tenant', actor, 'abc', 'x')).rejects.toMatchObject({ code: 'not_found' });
    expect(bad.log).toHaveLength(0);
  });

  it('khoá idempotency: lần đầu giữ khoá gốc, các lần sau thêm hậu tố', () => {
    expect(dispatchIdempotencyKey('k', 1)).toBe('k');
    expect(dispatchIdempotencyKey('k', 3)).toBe('k:attempt-3');
  });
});

describe('lịch sử phiếu', () => {
  it('trả đúng thứ tự cũ trước; phiếu cũ chưa có dòng nào được thêm một dòng created tổng hợp', async () => {
    const { store } = setup((sql) => {
      if (sql.includes('FROM maintenance_schema.occurrences o')) {
        return { rows: [{ id: UUID_A, kind: 'incident', code: 'INC-1', title: 'Rò dầu', created_at: new Date('2026-11-01T00:00:00Z'), created_by: UUID_B, created_by_name: 'Tài' }] };
      }
      return { rows: [] };
    });
    const events = await store.listOccurrenceEvents('tenant', UUID_A);
    expect(events).toHaveLength(1);
    expect(events?.[0]).toMatchObject({ type: 'created', actorName: 'Tài', at: '2026-11-01T00:00:00.000Z', summary: 'Ghi nhận sự cố INC-1: Rò dầu' });
    expect(events?.[0].id.startsWith('synthetic:')).toBe(true);
  });

  it('đã có dòng created thật thì không thêm dòng tổng hợp; sắp theo at rồi thứ tự ghi', async () => {
    const { store, log } = setup((sql) => {
      if (sql.includes('FROM maintenance_schema.occurrences o')) {
        return { rows: [{ id: UUID_A, kind: 'preventive', title: 'T', created_at: new Date('2026-11-01T00:00:00Z') }] };
      }
      return { rows: [{ id: 'e1', occurrence_id: UUID_A, at: new Date('2026-11-02T00:00:00Z'), type: 'created', summary: 'Hệ thống sinh phiếu', detail: { a: 1 } }] };
    });
    const events = await store.listOccurrenceEvents('tenant', UUID_A);
    expect(events?.map((event) => event.id)).toEqual(['e1']);
    expect(events?.[0].detail).toEqual({ a: 1 });
    expect(log.find((entry) => entry.sql.includes('FROM maintenance_schema.occurrence_events'))?.sql).toContain('ORDER BY at, seq');
  });

  it('không có phiếu hoặc id lạ: undefined; id lạ không chạm DB', async () => {
    expect(await setup().store.listOccurrenceEvents('tenant', UUID_A)).toBeUndefined();
    const bad = setup();
    expect(await bad.store.listOccurrenceEvents('tenant', 'abc')).toBeUndefined();
    expect(bad.log).toHaveLength(0);
  });
});

describe('ghi lịch sử ở các thao tác', () => {
  it('tạo sự cố có người: created + assigned cùng transaction', async () => {
    const { store, client } = setup((sql) => (sql.includes('WHERE o.id = $1') ? { rows: [occurrenceRow()] } : undefined));
    await store.createIncident('tenant', actor, { assetCode: 'MBA-T1', title: 'Rò dầu', assigneeId: UUID_A, assigneeName: 'Tài' });
    const types = client.query.mock.calls.filter(([sql]) => String(sql).includes('occurrence_events')).map(([, params]) => (params as unknown[])[3]);
    expect(types).toEqual(['created', 'assigned']);
  });

  it('đổi người: summary nêu người cũ và mới', async () => {
    const { store, summaries } = setup((sql) => {
      if (sql.includes('FOR UPDATE OF o')) return { rows: [{ id: UUID_A, code: 'INC-1', title: 'T', status: 'generated', assignee_id: UUID_B, assignee_name: 'An' }] };
      if (sql.includes('WHERE o.id = $1')) return { rows: [occurrenceRow()] };
      return undefined;
    });
    await store.assignOccurrence('tenant', actor, UUID_A, { assigneeId: UUID_A, assigneeName: 'Bình' });
    expect(summaries()).toEqual(['Kỹ thuật viên đổi người phụ trách từ An sang Bình']);
  });

  it('giao lại đúng người và đúng tên: không ghi dòng lịch sử thừa', async () => {
    const { store, eventTypes } = setup((sql) => {
      if (sql.includes('FOR UPDATE OF o')) return { rows: [{ id: UUID_A, code: 'INC-1', title: 'T', status: 'generated', assignee_id: UUID_B, assignee_name: 'An' }] };
      if (sql.includes('WHERE o.id = $1')) return { rows: [occurrenceRow()] };
      return undefined;
    });
    await store.assignOccurrence('tenant', actor, UUID_A, { assigneeId: UUID_B, assigneeName: 'An' });
    expect(eventTypes()).toEqual([]);
  });

  it('gửi thành công ghi dispatched nguyên tử trong câu cập nhật, kèm bản chiếu running', async () => {
    const { store, pool } = setup((sql) => (sql.includes('dispatch_attempts = dispatch_attempts + 1') ? { rows: [{ dispatch_attempts: 1 }], rowCount: 1 } : undefined));
    global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 201, json: async () => ({ id: UUID_A, code: 'PR-1' }) });
    (pool.query as jest.Mock).mockImplementationOnce(async () => ({ rows: [{ id: UUID_A, idempotency_key: 'k', title: 'T', procedure_definition_id: 'd', asset_code: 'A' }], rowCount: 1 }));
    await store.reconcileStuckDispatches('tenant', new Date());
    const update = (pool.query as jest.Mock).mock.calls.find(([sql]) => String(sql).includes("procedure_status='running'"));
    expect(String(update?.[0])).toContain("'dispatched'");
    expect(String(update?.[0])).toContain("status='dispatch_pending'");
  });

  it('gửi lỗi hết lượt: ghi dispatch_failed cùng transaction với việc chuyển failed', async () => {
    const { store, eventTypes } = setup((sql) => {
      if (sql.includes('dispatch_attempts = dispatch_attempts + 1')) return { rows: [{ dispatch_attempts: 5 }], rowCount: 1 };
      if (sql.includes("SET status='failed'")) return { rows: [{ id: UUID_A, code: null, title: 'T', assignee_id: null, created_by: null }], rowCount: 1 };
      return undefined;
    });
    // Danh sách kẹt: một phiếu.
    const pool = (store as unknown as { pools: { forTenant: () => Promise<{ query: jest.Mock }> } }).pools;
    const real = await pool.forTenant();
    const original = real.query.getMockImplementation() as (sql: string, params: unknown[]) => Promise<unknown>;
    real.query.mockImplementation(async (sql: string, params: unknown[]) =>
      sql.includes("o.status = 'dispatch_pending'")
        ? { rows: [{ id: UUID_A, idempotency_key: 'k', title: 'T', procedure_definition_id: 'd', asset_code: 'A' }], rowCount: 1 }
        : original(sql, params),
    );
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 422, json: async () => ({ message: 'Định nghĩa không hợp lệ' }) });
    await store.reconcileStuckDispatches('tenant', new Date());
    expect(eventTypes()).toEqual(['dispatch_failed']);
  });
});

describe('tóm tắt hồ sơ trên phiếu', () => {
  const base = { id: UUID_A, created_at: new Date('2026-11-01T00:00:00Z'), status: 'generated' };

  it('không có hồ sơ thì không có tóm tắt', () => {
    expect(mapProcedureSummary(base)).toBeUndefined();
  });

  it('đọc từ bản chiếu', () => {
    expect(
      mapProcedureSummary({
        ...base, procedure_instance_id: UUID_B, procedure_instance_code: 'PR-7', procedure_status: 'rejected', procedure_attempt: 2,
        procedure_step_name: 'Duyệt', procedure_steps_done: 1, procedure_steps_total: '3', procedure_rejection_reason: 'Thiếu ảnh',
        procedure_updated_at: new Date('2026-11-05T00:00:00Z'),
      }),
    ).toEqual({
      attempt: 2, instanceId: UUID_B, instanceCode: 'PR-7', status: 'rejected', currentStepName: 'Duyệt', currentAssigneeLabel: undefined,
      stepsDone: 1, stepsTotal: 3, checklistDone: undefined, checklistTotal: undefined, rejectionReason: 'Thiếu ảnh', updatedAt: '2026-11-05T00:00:00.000Z',
    });
  });

  it('phiếu có từ trước chưa có bản chiếu: suy từ trạng thái phiếu', () => {
    expect(mapProcedureSummary({ ...base, procedure_instance_id: UUID_B })?.status).toBe('running');
    expect(mapProcedureSummary({ ...base, status: 'completed', procedure_instance_id: UUID_B })?.status).toBe('completed');
  });
});
