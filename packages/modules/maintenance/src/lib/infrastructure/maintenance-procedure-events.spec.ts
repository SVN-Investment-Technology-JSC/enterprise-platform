import type { Pool } from 'pg';
import { applyProcedureEvent, isMaintenanceProcedureEvent } from './maintenance-procedure-events.js';

const OCC = '11111111-1111-4111-8111-111111111111';
const INST = '33333333-3333-4333-8333-333333333333';
const OLD_INST = '44444444-4444-4444-8444-444444444444';
const ASSIGNEE = '55555555-5555-4555-8555-555555555555';
const ACTOR = '66666666-6666-4666-8666-666666666666';

type Row = Record<string, unknown>;

/**
 * Pool giả có trạng thái đủ dùng: giữ một dòng phiếu, nhận các câu INSERT lịch sử (trùng dedupe_key thì rowCount 0, như
 * ON CONFLICT DO NOTHING) và ghi lại UPDATE/outbox để kiểm tra.
 */
function setup(row: Row | null, options: { ready?: boolean; updateRows?: number } = {}) {
  const log: { sql: string; params: unknown[] }[] = [];
  const seen = new Set<string>();
  const run = async (sql: string, params: unknown[] = []) => {
    log.push({ sql, params });
    if (sql.includes('to_regclass')) return { rows: [{ relation: options.ready === false ? null : 'maintenance_schema.occurrence_events' }], rowCount: 1 };
    if (sql.includes('FOR UPDATE OF o')) return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    if (sql.includes('INSERT INTO maintenance_schema.occurrence_events') && !sql.includes('WITH updated')) {
      const key = params[8] as string | null;
      if (key && seen.has(key)) return { rows: [], rowCount: 0 };
      if (key) seen.add(key);
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: options.updateRows ?? 1 };
  };
  const client = { query: jest.fn(run), release: jest.fn() };
  const pool = { query: jest.fn(run), connect: jest.fn(async () => client) } as unknown as Pool;
  const eventTypes = () => log.filter((e) => e.sql.includes('INSERT INTO maintenance_schema.occurrence_events') && !e.sql.includes('WITH')).map((e) => e.params[3]);
  const summaries = () => log.filter((e) => e.sql.includes('INSERT INTO maintenance_schema.occurrence_events') && !e.sql.includes('WITH')).map((e) => String(e.params[6]));
  const outbox = () => log.filter((e) => e.sql.includes('outbox_events')).map((e) => e.params[3]);
  const find = (text: string) => log.find((e) => e.sql.includes(text));
  return { pool, log, eventTypes, summaries, outbox, find };
}

const occ = (overrides: Row = {}): Row => ({
  id: OCC, code: 'INC-1', status: 'generated', assignee_id: ASSIGNEE, created_by: ACTOR, procedure_instance_id: INST,
  procedure_instance_code: 'PR-0007', procedure_status: 'running', procedure_attempt: 1, procedure_last_sequence: 0,
  completion_mode: null, title: 'Máy bơm rung', ...overrides,
});
const ours = { sourceType: 'maintenance_occurrence', sourceId: OCC, instanceId: INST, instanceCode: 'PR-0007' };

describe('lọc sự kiện của Quy trình', () => {
  it('nhận đúng bốn loại', () => {
    expect(isMaintenanceProcedureEvent('procedure.instance.step_changed')).toBe(true);
    expect(isMaintenanceProcedureEvent('procedure.instance.completed')).toBe(true);
    expect(isMaintenanceProcedureEvent('procedure.instance.reversed')).toBe(true);
    expect(isMaintenanceProcedureEvent('procedure.instance.started')).toBe(true);
    expect(isMaintenanceProcedureEvent('procedure.definition.published')).toBe(false);
  });

  it('hồ sơ của module khác, sourceId không phải uuid, thiếu instanceId: bỏ qua, không chạm DB', async () => {
    for (const payload of [
      { ...ours, sourceType: 'hrm_request' },
      { ...ours, sourceId: 'abc' },
      { ...ours, instanceId: undefined },
      { instanceId: INST, status: 'completed' },
    ]) {
      const { pool, log } = setup(occ());
      await expect(applyProcedureEvent(pool, 'tenant', 'procedure.instance.completed', payload)).resolves.toBe('ignored');
      expect(log).toHaveLength(0);
    }
  });

  it('chưa có migration 0012: not_ready (started vẫn gắn hồ sơ theo cách cũ)', async () => {
    const stepped = setup(occ(), { ready: false });
    await expect(applyProcedureEvent(stepped.pool, 'tenant', 'procedure.instance.step_changed', { ...ours, stepName: 'B', sequence: 1 })).resolves.toBe('not_ready');
    const started = setup(occ(), { ready: false });
    await expect(applyProcedureEvent(started.pool, 'tenant', 'procedure.instance.started', ours)).resolves.toBe('applied');
    expect(started.log[1].sql).toContain("status='generated'");
    expect(started.log[1].sql).not.toContain('occurrence_events');
  });
});

describe('started: mở hồ sơ', () => {
  it('một câu lệnh gắn hồ sơ, đặt bản chiếu running và ghi dispatched; chặn hồ sơ của lần gửi trước đến muộn', async () => {
    const { pool, find } = setup(null);
    await applyProcedureEvent(pool, 'tenant', 'procedure.instance.started', ours);
    const update = find('WITH updated');
    expect(update?.params).toEqual([OCC, INST, 'PR-0007']);
    expect(update?.sql).toContain("procedure_status = 'running'");
    expect(update?.sql).toContain("'dispatched'");
    expect(update?.sql).toContain("e.type = 'resubmitted'");
    expect(update?.sql).toContain("e.detail ->> 'previousInstanceId'");
  });

  it('đường cũ chỉ có occurrenceId (không sourceType) vẫn nhận', async () => {
    const { pool, find } = setup(null);
    await applyProcedureEvent(pool, 'tenant', 'procedure.instance.started', { occurrenceId: OCC, instanceId: INST, instanceCode: 'PR-1' });
    expect(find('WITH updated')?.params[0]).toBe(OCC);
  });
});

describe('step_changed: cập nhật bản chiếu', () => {
  const payload = { ...ours, stepId: 's2', stepName: 'Quản lý xác nhận', assignees: ['Trưởng phòng KT'], sequence: 3, status: 'active', occurredAt: '2026-11-29T05:00:00.000Z' };

  it('ghi bước, nhãn người chờ, running và sequence; sự kiện lịch sử có câu mô tả', async () => {
    const { pool, find, eventTypes, summaries } = setup(occ());
    await expect(applyProcedureEvent(pool, 'tenant', 'procedure.instance.step_changed', payload)).resolves.toBe('applied');
    expect(eventTypes()).toEqual(['procedure_step_changed']);
    expect(summaries()).toEqual(['Hồ sơ PR-0007 sang bước “Quản lý xác nhận”, chờ Trưởng phòng KT']);
    const update = find('procedure_last_sequence = GREATEST');
    expect(update?.params).toEqual([OCC, 'Quản lý xác nhận', 'Trưởng phòng KT', 'running', 3]);
  });

  it('assigneeLabels được ưu tiên; assignees là id thô thì bỏ', async () => {
    const { pool, summaries } = setup(occ());
    await applyProcedureEvent(pool, 'tenant', 'procedure.instance.step_changed', { ...payload, assigneeLabels: ['Tổ điện'], assignees: [ASSIGNEE] });
    expect(summaries()[0]).toContain('chờ Tổ điện');
    const raw = setup(occ());
    await applyProcedureEvent(raw.pool, 'tenant', 'procedure.instance.step_changed', { ...payload, assignees: [ASSIGNEE] });
    expect(raw.summaries()[0]).toBe('Hồ sơ PR-0007 sang bước “Quản lý xác nhận”');
  });

  it('sự kiện cũ hơn (sequence <= đã áp) bị bỏ qua, không ghi gì', async () => {
    const { pool, eventTypes, find } = setup(occ({ procedure_last_sequence: 3 }));
    await expect(applyProcedureEvent(pool, 'tenant', 'procedure.instance.step_changed', payload)).resolves.toBe('ignored');
    expect(eventTypes()).toEqual([]);
    expect(find('procedure_last_sequence = GREATEST')).toBeUndefined();
  });

  it('giao lại cùng sự kiện: dòng lịch sử không nhân đôi và bản chiếu không ghi lại', async () => {
    const { pool, eventTypes, log } = setup(occ());
    await applyProcedureEvent(pool, 'tenant', 'procedure.instance.step_changed', payload);
    await applyProcedureEvent(pool, 'tenant', 'procedure.instance.step_changed', payload);
    expect(eventTypes()).toHaveLength(2); // hai lần thử INSERT...
    expect(log.filter((e) => e.sql.includes('procedure_last_sequence = GREATEST'))).toHaveLength(1); // ...nhưng chỉ lần đầu cập nhật
  });

  it('hồ sơ không phải hồ sơ hiện tại của phiếu (lần gửi cũ) hoặc phiếu đã đóng: bỏ qua', async () => {
    const other = setup(occ({ procedure_instance_id: OLD_INST }));
    await expect(applyProcedureEvent(other.pool, 'tenant', 'procedure.instance.step_changed', payload)).resolves.toBe('ignored');
    const closed = setup(occ({ status: 'completed' }));
    await expect(applyProcedureEvent(closed.pool, 'tenant', 'procedure.instance.step_changed', payload)).resolves.toBe('ignored');
    expect(other.eventTypes().concat(closed.eventTypes())).toEqual([]);
  });

  it('hồ sơ đang bị từ chối: bước kết thúc không kéo bản chiếu về running; bước chạy tiếp thì có', async () => {
    const stays = setup(occ({ procedure_status: 'rejected' }));
    await applyProcedureEvent(stays.pool, 'tenant', 'procedure.instance.step_changed', { ...payload, status: 'rejected' });
    expect(stays.find('procedure_last_sequence = GREATEST')?.params[3]).toBe('rejected');
    const resumes = setup(occ({ procedure_status: 'rejected' }));
    await applyProcedureEvent(resumes.pool, 'tenant', 'procedure.instance.step_changed', { ...payload, status: 'active' });
    expect(resumes.find('procedure_last_sequence = GREATEST')?.params[3]).toBe('running');
  });
});

describe('completed: hồ sơ hoàn thành', () => {
  const payload = { ...ours, status: 'completed', completedAt: '2026-11-29T06:00:00.000Z', actorId: ACTOR, actorName: 'Quản lý Nguyễn A', finalStepName: 'Quản lý xác nhận' };

  it('phiếu tự hoàn thành theo hồ sơ: người xác nhận, ghi chú, mode procedure, hai dòng lịch sử và thông báo hoàn thành', async () => {
    const { pool, find, eventTypes, outbox } = setup(occ());
    await expect(applyProcedureEvent(pool, 'tenant', 'procedure.instance.completed', payload)).resolves.toBe('applied');
    const update = find("SET status = 'completed'");
    expect(update?.params).toEqual([OCC, new Date('2026-11-29T06:00:00.000Z'), ACTOR, 'Quản lý Nguyễn A', 'Hoàn thành theo hồ sơ Quy trình PR-0007', 'Quản lý xác nhận']);
    expect(update?.sql).toContain("completion_mode = 'procedure'");
    expect(update?.sql).toContain("procedure_status = 'completed'");
    expect(eventTypes()).toEqual(['procedure_completed', 'completed']);
    expect(outbox()).toEqual(['maintenance.occurrence.completed']);
  });

  it('giao lại: không đóng và không thông báo lần hai', async () => {
    const { pool, eventTypes, outbox } = setup(occ());
    await applyProcedureEvent(pool, 'tenant', 'procedure.instance.completed', payload);
    await expect(applyProcedureEvent(pool, 'tenant', 'procedure.instance.completed', payload)).resolves.toBe('ignored');
    expect(eventTypes().filter((type) => type === 'completed')).toHaveLength(1);
    expect(outbox()).toHaveLength(1);
  });

  it('phiếu đã được quản trị đóng tay trước đó: chỉ cập nhật bản chiếu, không đóng lại, không thông báo', async () => {
    const { pool, eventTypes, outbox, find } = setup(occ({ status: 'completed', completion_mode: 'override' }), { updateRows: 0 });
    await applyProcedureEvent(pool, 'tenant', 'procedure.instance.completed', payload);
    expect(eventTypes()).toEqual(['procedure_completed']);
    expect(outbox()).toEqual([]);
    expect(find("SET procedure_status = 'completed'")).toBeDefined();
  });

  it('thiếu thông tin người xác nhận: vẫn đóng, người đóng để trống', async () => {
    const { pool, find } = setup(occ());
    await applyProcedureEvent(pool, 'tenant', 'procedure.instance.completed', { ...ours, status: 'completed' });
    const params = find("SET status = 'completed'")?.params;
    expect(params?.[2]).toBeNull();
    expect(params?.[3]).toBeNull();
  });
});

describe('completed: hồ sơ bị từ chối hoặc huỷ', () => {
  const rejected = { ...ours, status: 'rejected', reason: 'Thiếu biên bản đo', actorName: 'Quản lý A', finalStepName: 'Quản lý xác nhận' };

  it('phiếu quay lại mở: bản chiếu rejected kèm lý do, sự kiện procedure_rejected + reopened, báo người được giao và người ghi nhận', async () => {
    const { pool, find, eventTypes, summaries, log } = setup(occ());
    await applyProcedureEvent(pool, 'tenant', 'procedure.instance.completed', rejected);
    expect(eventTypes()).toEqual(['procedure_rejected', 'reopened']);
    expect(summaries()[0]).toBe('Hồ sơ PR-0007 bị từ chối bởi Quản lý A ở bước “Quản lý xác nhận”: Thiếu biên bản đo');
    const update = find('procedure_rejection_reason = $3');
    expect(update?.params).toEqual([OCC, 'rejected', 'Thiếu biên bản đo', 'Quản lý xác nhận']);
    // Không đụng trạng thái phiếu: vẫn 'generated' (đang xử lý), không đóng.
    expect(log.some((e) => e.sql.includes("SET status = 'completed'"))).toBe(false);
    const outbox = log.find((e) => e.sql.includes('outbox_events'));
    expect(outbox?.params[3]).toBe('maintenance.occurrence.reopened');
    const payload = JSON.parse(String(outbox?.params[5])).payload;
    expect(payload).toMatchObject({ occurrenceId: OCC, assigneeUserId: ASSIGNEE, recipientUserIds: [ACTOR], summary: expect.stringContaining('Thiếu biên bản đo') });
  });

  it('huỷ: procedure_cancelled; Quy trình tự thay hồ sơ (replacedByInstanceId) thì bỏ qua', async () => {
    const cancelled = setup(occ());
    await applyProcedureEvent(cancelled.pool, 'tenant', 'procedure.instance.completed', { ...ours, status: 'cancelled', reason: 'Nhập nhầm' });
    expect(cancelled.eventTypes()).toEqual(['procedure_cancelled', 'reopened']);
    const replaced = setup(occ());
    await expect(applyProcedureEvent(replaced.pool, 'tenant', 'procedure.instance.completed', { ...ours, status: 'cancelled', replacedByInstanceId: OLD_INST })).resolves.toBe('ignored');
    expect(replaced.eventTypes()).toEqual([]);
  });

  it('giao lại không nhân đôi lịch sử hay thông báo', async () => {
    const { pool, outbox } = setup(occ());
    await applyProcedureEvent(pool, 'tenant', 'procedure.instance.completed', rejected);
    await expect(applyProcedureEvent(pool, 'tenant', 'procedure.instance.completed', rejected)).resolves.toBe('ignored');
    expect(outbox()).toHaveLength(1);
  });

  it('phiếu đã đóng (quản trị đóng tay): ghi nhận hồ sơ bị từ chối nhưng không mở lại', async () => {
    const { pool, eventTypes, outbox } = setup(occ({ status: 'completed', completion_mode: 'override' }));
    await applyProcedureEvent(pool, 'tenant', 'procedure.instance.completed', rejected);
    expect(eventTypes()).toEqual(['procedure_rejected']);
    expect(outbox()).toEqual([]);
  });

  it('hồ sơ của lần gửi trước (đã gửi lại sang hồ sơ khác) bị từ chối muộn: bỏ qua, phiếu mới không bị mở lại', async () => {
    const { pool, eventTypes } = setup(occ({ procedure_instance_id: OLD_INST, procedure_attempt: 2 }));
    await expect(applyProcedureEvent(pool, 'tenant', 'procedure.instance.completed', rejected)).resolves.toBe('ignored');
    expect(eventTypes()).toEqual([]);
  });
});

describe('reversed: hồ sơ bị huỷ hiệu lực', () => {
  const payload = { ...ours, reason: 'Duyệt nhầm', reversedBy: ACTOR };

  it('phiếu do hồ sơ đóng: mở lại, xoá thông tin đóng, ghi procedure_reversed + reopened và báo', async () => {
    const { pool, find, eventTypes, outbox } = setup(occ({ status: 'completed', completion_mode: 'procedure', procedure_status: 'completed' }));
    await expect(applyProcedureEvent(pool, 'tenant', 'procedure.instance.reversed', payload)).resolves.toBe('applied');
    expect(eventTypes()).toEqual(['procedure_reversed', 'reopened']);
    const reopen = find("SET status = 'generated'");
    expect(reopen?.sql).toContain('completed_at = NULL');
    expect(reopen?.sql).toContain('completion_mode = NULL');
    expect(find("procedure_status = 'reversed'")).toBeDefined();
    expect(outbox()).toEqual(['maintenance.occurrence.reopened']);
  });

  it('phiếu quản trị đóng tay: chỉ ghi nhận, không mở lại', async () => {
    const { pool, eventTypes, find } = setup(occ({ status: 'completed', completion_mode: 'override' }));
    await applyProcedureEvent(pool, 'tenant', 'procedure.instance.reversed', payload);
    expect(eventTypes()).toEqual(['procedure_reversed']);
    expect(find("SET status = 'generated'")).toBeUndefined();
  });

  it('giao lại không nhân đôi', async () => {
    const { pool, outbox } = setup(occ({ status: 'completed', completion_mode: 'procedure' }));
    await applyProcedureEvent(pool, 'tenant', 'procedure.instance.reversed', payload);
    await expect(applyProcedureEvent(pool, 'tenant', 'procedure.instance.reversed', payload)).resolves.toBe('ignored');
    expect(outbox()).toHaveLength(1);
  });
});
