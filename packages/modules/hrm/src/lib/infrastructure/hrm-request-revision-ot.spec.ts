import { BadRequestException, ConflictException } from '@nestjs/common';
import type { PoolClient } from 'pg';

// Chỉ kiểm hành vi của phần sửa đơn làm thêm giờ ("Ngày hôm sau", nhiều khoảng). Quy tắc kiểm tra giờ, hạn mức, trùng đơn
// thuộc prepareOvertime / quota / quy tắc thời gian và đã có test riêng nên được thay bằng bản giả cố định.
const prepareOvertime = jest.fn();
jest.mock('./hrm-overtime.js', () => ({ prepareOvertime: (...args: unknown[]) => prepareOvertime(...args) }));
jest.mock('./hrm-request-quota.js', () => ({ assertQuotaOnCreate: jest.fn(async () => undefined) }));
jest.mock('./hrm-request-time-rules.js', () => ({
  loadRequestTimeRule: jest.fn(async () => null),
  timingViolation: jest.fn(() => null),
}));

import { reviseRequest } from './hrm-request-revision.js';

const TENANT = '00000000-0000-4000-8000-000000000001';
const ID = {
  a: '00000000-0000-4000-8000-0000000000a1',
  b: '00000000-0000-4000-8000-0000000000b2',
  c: '00000000-0000-4000-8000-0000000000c3',
};

type Row = Record<string, unknown>;

/** Dòng đơn làm thêm 17:30 - 20:30 (giờ Việt Nam) của một ngày. */
function member(id: string, day: string, extra: Row = {}): Row {
  return {
    id,
    tenant_id: TENANT,
    employee_id: '00000000-0000-4000-8000-0000000000e1',
    work_date: day,
    start_time: '17:30:00',
    end_time: '20:30:00',
    planned_minutes: 180,
    from_at: `${day}T10:30:00.000Z`,
    to_at: `${day}T13:30:00.000Z`,
    next_day_rest: 'NONE',
    status: 'PENDING',
    reason: 'ád',
    reason_id: null,
    reason_name: null,
    paid: true,
    ...extra,
  };
}

/** `db` giả: trả các dòng của nhóm và dựng lại dòng sau UPDATE từ tham số đã gửi. */
function fakeDb(members: Row[]) {
  const updates: { id: unknown; sql: string; params: unknown[] }[] = [];
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    if (/^\s*SELECT \* FROM hrm_schema\.ot_requests/.test(sql)) return { rows: members, rowCount: members.length };
    if (/UPDATE hrm_schema\.ot_requests/.test(sql)) {
      updates.push({ id: params[1], sql, params });
      const current = members.find((m) => m.id === params[1]) as Row;
      const restParam = /next_day_rest=\$(\d+)/.exec(sql);
      const fromParam = /from_at=\$(\d+)/.exec(sql);
      const toParam = /to_at=\$(\d+)/.exec(sql);
      const row = {
        ...current,
        work_date: params[2],
        start_time: params[3],
        end_time: params[4],
        planned_minutes: params[5],
        reason: params[8],
        ...(restParam ? { next_day_rest: params[Number(restParam[1]) - 1] } : {}),
        ...(fromParam && toParam ? { from_at: params[Number(fromParam[1]) - 1], to_at: params[Number(toParam[1]) - 1] } : {}),
      };
      return { rows: [row], rowCount: 1 };
    }
    throw new Error(`Câu lệnh ngoài dự kiến: ${sql.slice(0, 60)}`);
  });
  return { db: { query } as unknown as PoolClient, updates };
}

/** prepareOvertime giả: giữ đúng mốc đã gửi, quy ra ngày và giờ theo giờ Việt Nam. */
function stubResult(input: { fromAt: string; toAt: string; nextDayRest?: string }) {
  const local = (iso: string) => new Date(Date.parse(iso) + 7 * 3600000).toISOString();
  const from = local(input.fromAt);
  const to = local(input.toAt);
  return {
    schedule: { workDate: from.slice(0, 10), startTime: from.slice(11, 16), endTime: to.slice(11, 16) },
    fromAt: new Date(input.fromAt).toISOString(),
    toAt: new Date(input.toAt).toISOString(),
    rule: { duration: (Date.parse(input.toAt) - Date.parse(input.fromAt)) / 60000, kind: 'WEEKDAY', rate: 1.5, policyId: 'p1' },
    nextDayRest: input.nextDayRest ?? 'NONE',
  };
}

function stubPrepare() {
  prepareOvertime.mockImplementation(async (_db: unknown, _tenant: string, input: { fromAt: string; toAt: string; nextDayRest?: string }) =>
    stubResult(input),
  );
}

const input = (row: Row, body: Row, extra: Row = {}) => ({
  tenantId: TENANT,
  kind: 'ot' as const,
  row,
  body,
  procedureLinked: false,
  ...extra,
});

beforeEach(() => {
  prepareOvertime.mockReset();
  stubPrepare();
});

describe('sửa đơn làm thêm một khoảng: Ngày hôm sau', () => {
  it('đổi Ngày hôm sau thì ghi cột next_day_rest và báo cũ → mới', async () => {
    const row = member(ID.a, '2026-12-10');
    const { db, updates } = fakeDb([row]);
    const result = await reviseRequest(db, input(row, { nextDayRest: 'FULL' }));
    expect(updates).toHaveLength(1);
    expect(updates[0].sql).toContain('next_day_rest=$15');
    expect(updates[0].params[14]).toBe('FULL');
    expect(result.changes).toEqual([
      { field: 'nextDayRest', label: 'Ngày hôm sau', before: 'Làm việc bình thường', after: 'Nghỉ cả ngày' },
    ]);
    // Máy chủ kiểm lại thời gian với giá trị Ngày hôm sau mới.
    expect(prepareOvertime.mock.calls[0][2]).toMatchObject({ nextDayRest: 'FULL' });
  });

  it('không gửi Ngày hôm sau thì không đụng cột next_day_rest (tenant cũ chưa có cột vẫn sửa được)', async () => {
    const row = member(ID.a, '2026-12-10');
    const { db, updates } = fakeDb([row]);
    await reviseRequest(db, input(row, { description: 'mô tả mới' }));
    expect(updates[0].sql).not.toContain('next_day_rest');
  });

  it('giá trị lạ bị từ chối bằng thông báo tiếng Việt', async () => {
    const row = member(ID.a, '2026-12-10');
    const { db } = fakeDb([row]);
    await expect(reviseRequest(db, input(row, { nextDayRest: 'KHAC' }))).rejects.toThrow(/Ngày hôm sau chỉ nhận/);
  });
});

describe('sửa đơn làm thêm nhiều khoảng đang chờ duyệt', () => {
  const group = () => {
    const leader = member(ID.a, '2026-12-10', { group_id: ID.a });
    return [leader, member(ID.b, '2026-12-11', { group_id: ID.a }), member(ID.c, '2026-12-12', { group_id: ID.a })];
  };

  it('sửa từng khoảng (giờ và Ngày hôm sau) trong một lần, mỗi dòng thay đổi ghi rõ khoảng nào', async () => {
    const rows = group();
    const { db, updates } = fakeDb(rows);
    const result = await reviseRequest(
      db,
      input(rows[0], {
        ranges: [
          { id: ID.b, nextDayRest: 'FULL' },
          { id: ID.c, fromAt: '2026-12-12T11:00:00.000Z', toAt: '2026-12-12T14:00:00.000Z', nextDayRest: 'HALF' },
        ],
      }),
    );
    // Mọi khoảng đều được kiểm lại và ghi, đúng thứ tự thời gian.
    expect(updates.map((u) => u.id)).toEqual([ID.a, ID.b, ID.c]);
    expect(prepareOvertime).toHaveBeenCalledTimes(3);
    // Chỉ khoảng có gửi Ngày hôm sau mới ghi cột next_day_rest.
    expect(updates[0].sql).not.toContain('next_day_rest');
    expect(updates[1].params[14]).toBe('FULL');
    expect(updates[2].params[14]).toBe('HALF');
    expect(result.changes.map((c) => `${c.label}: ${c.before} → ${c.after}`)).toEqual([
      'Khoảng 2 - Ngày hôm sau: Làm việc bình thường → Nghỉ cả ngày',
      'Khoảng 3 - Thời gian: 12/12/2026 17:30 - 12/12/2026 20:30 → 12/12/2026 18:00 - 12/12/2026 21:00',
      'Khoảng 3 - Ngày hôm sau: Làm việc bình thường → Nghỉ nửa ngày',
    ]);
    expect(result.row.id).toBe(ID.a);
  });

  it('lý do và mô tả dùng chung: ghi một lần, áp cho mọi khoảng', async () => {
    const rows = group();
    const { db, updates } = fakeDb(rows);
    const result = await reviseRequest(db, input(rows[0], { description: 'mô tả mới' }));
    expect(updates).toHaveLength(3);
    for (const update of updates) expect(update.params[8]).toBe('mô tả mới');
    expect(result.changes).toEqual([{ field: 'description', label: 'Mô tả', before: 'ád', after: 'mô tả mới' }]);
  });

  it('khoảng không thuộc đơn bị từ chối', async () => {
    const rows = group();
    const { db } = fakeDb(rows);
    await expect(
      reviseRequest(db, input(rows[0], { ranges: [{ id: '00000000-0000-4000-8000-0000000000ff', nextDayRest: 'FULL' }] })),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('gửi một khoảng hai lần hoặc thiếu mốc đến bị từ chối', async () => {
    const rows = group();
    const { db } = fakeDb(rows);
    await expect(
      reviseRequest(db, input(rows[0], { ranges: [{ id: ID.b, nextDayRest: 'FULL' }, { id: ID.b, nextDayRest: 'HALF' }] })),
    ).rejects.toThrow(/chỉ được gửi một lần/);
    await expect(
      reviseRequest(db, input(rows[0], { ranges: [{ id: ID.b, fromAt: '2026-12-11T10:00:00.000Z' }] })),
    ).rejects.toThrow(/Cần nhập đủ từ ngày giờ và đến ngày giờ/);
  });

  it('gửi thời gian hoặc Ngày hôm sau ở cấp đơn (kiểu đơn một khoảng) bị từ chối, phải gửi theo từng khoảng', async () => {
    const rows = group();
    const { db } = fakeDb(rows);
    await expect(reviseRequest(db, input(rows[0], { fromAt: 'x', toAt: 'y' }))).rejects.toThrow(/"ranges"/);
    await expect(reviseRequest(db, input(rows[0], { nextDayRest: 'FULL' }))).rejects.toThrow(/"ranges"/);
  });

  it('có khoảng đã duyệt hoặc đã kết thúc thì không sửa và không ghi gì', async () => {
    const rows = group();
    rows[2] = { ...rows[2], status: 'APPROVED' };
    const { db, updates } = fakeDb(rows);
    await expect(reviseRequest(db, input(rows[0], { ranges: [{ id: ID.b, nextDayRest: 'FULL' }] }))).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(updates).toHaveLength(0);
  });

  it('một khoảng không hợp lệ thì báo rõ khoảng nào (giữ nguyên mã lỗi), các khoảng sau không được xử lý', async () => {
    const rows = group();
    const { db } = fakeDb(rows);
    prepareOvertime.mockImplementation(async (_db: unknown, _tenant: string, in2: { fromAt: string }) => {
      if (in2.fromAt.startsWith('2026-12-11')) throw new ConflictException({ code: 'HRM_OT_OVERLAP', message: 'Trùng giờ với đơn khác' });
      return stubResult(in2);
    });
    const error = await reviseRequest(db, input(rows[0], { ranges: [{ id: ID.b, nextDayRest: 'FULL' }] })).catch((e) => e);
    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toMatchObject({ code: 'HRM_OT_OVERLAP', message: 'Khoảng làm thêm 2: Trùng giờ với đơn khác' });
    expect(prepareOvertime).toHaveBeenCalledTimes(2);
  });

  it('sửa sau duyệt vẫn sửa từng khoản riêng, không kéo theo cả nhóm', async () => {
    const rows = group();
    const { db, updates } = fakeDb([rows[1]]);
    await reviseRequest(db, input(rows[1], { nextDayRest: 'FULL' }, { allowGroupMember: true, postApproval: true }));
    expect(updates.map((u) => u.id)).toEqual([ID.b]);
  });
});
