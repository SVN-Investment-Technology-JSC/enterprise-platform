import { BadRequestException, ConflictException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  MAX_ABSENCE_GROUP_RANGES,
  approveAbsenceGroup,
  cascadeAbsenceGroupStatus,
  createAbsenceGroup,
  mapAbsence,
  parseAbsenceGroupRanges,
} from './hrm-absence.js';

const mockResolveRequestRange = jest.fn();
const mockLoadShiftDays = jest.fn();
const mockAssertNoOverlap = jest.fn();
const mockQuotaOnCreate = jest.fn();
const mockQuotaOnApprove = jest.fn();
const mockTiming = jest.fn();
const mockAttachTrips = jest.fn();

jest.mock('./hrm-request-time.js', () => ({
  resolveRequestRange: (...args: unknown[]) => mockResolveRequestRange(...args),
  loadRequestShiftDays: (...args: unknown[]) => mockLoadShiftDays(...args),
  localDateOf: (ms: number) => new Date(ms).toISOString().slice(0, 10),
  localTimeOf: (ms: number) => new Date(ms).toISOString().slice(11, 16),
}));
jest.mock('./hrm-request-overlap.js', () => ({
  assertNoRequestOverlap: (...args: unknown[]) => mockAssertNoOverlap(...args),
  employeeShiftWindowOf: () => async () => null,
}));
jest.mock('./hrm-request-quota.js', () => ({
  assertQuotaOnCreate: (...args: unknown[]) => mockQuotaOnCreate(...args),
  assertQuotaOnApprove: (...args: unknown[]) => mockQuotaOnApprove(...args),
}));
jest.mock('./hrm-request-time-rules.js', () => ({ assertRequestTiming: (...args: unknown[]) => mockTiming(...args) }));
jest.mock('./hrm-request-project-links.js', () => ({ attachRequestToOverlappingTrips: (...args: unknown[]) => mockAttachTrips(...args) }));
jest.mock('./hrm-request-proxy.js', () => ({ onBehalfView: () => ({}) }));
jest.mock('./hrm-request-reason-input.js', () => ({
  descriptionColumn: (d: string | null) => d ?? '',
  requestReasonView: () => ({}),
}));
jest.mock('./hrm-time.js', () => ({
  assertOpenDate: jest.fn(async () => undefined),
  isoDate: (v: unknown) => String(v).slice(0, 10),
  lockEmployee: jest.fn(async () => undefined),
}));

const TENANT = 't';
const ACTOR = 'actor';
const EMPLOYEE = 'emp';
const REASON = { id: 'r1', name: 'Việc riêng', paid: false };

/** Mỗi khoảng `YYYY-MM-DDTHH:mm` được coi là giờ UTC; ca của ngày là 00:00 - 23:59 nên luôn hợp lệ trừ khi test ép lỗi. */
function windowFor(from: unknown, to: unknown) {
  const fromMs = Date.parse(`${String(from)}:00Z`);
  const toMs = Date.parse(`${String(to)}:00Z`);
  return { fromMs, toMs, timezone: 'UTC' };
}

type Row = Record<string, unknown>;

/** Bảng `absence_requests` giả trong bộ nhớ: đủ cho các câu SQL của nhóm (chọn theo id, group_id, cập nhật trạng thái). */
function fakeDb(seed: Row[] = []) {
  const rows: Row[] = seed.map((r) => ({ ...r }));
  const log: string[] = [];
  let next = 0;
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    const text = sql.replace(/\s+/g, ' ').trim();
    log.push(text);
    if (text.startsWith('INSERT INTO hrm_schema.absence_requests')) {
      const row: Row = {
        id: `id-${++next}`,
        tenant_id: params[0],
        employee_id: params[1],
        work_date: params[2],
        from_at: params[3],
        to_at: params[4],
        duration_minutes: params[5],
        status: 'PENDING',
        group_id: null,
      };
      rows.push(row);
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (text.startsWith('UPDATE hrm_schema.absence_requests SET group_id=id')) {
      const row = rows.find((r) => r.id === params[1]) as Row;
      row.group_id = row.id;
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('UPDATE hrm_schema.absence_requests SET group_id=$3')) {
      const row = rows.find((r) => r.id === params[1]) as Row;
      row.group_id = params[2];
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('SELECT group_id FROM')) {
      return { rows: rows.filter((r) => r.id === params[1]).map((r) => ({ group_id: r.group_id ?? null })), rowCount: 1 };
    }
    if (text.startsWith('SELECT id,status FROM') && text.includes('group_id=$2')) {
      const found = rows.filter((r) => r.group_id === params[1]).sort((a, b) => String(a.id).localeCompare(String(b.id)));
      return { rows: found.map((r) => ({ id: r.id, status: r.status })), rowCount: found.length };
    }
    if (text.startsWith('SELECT * FROM hrm_schema.absence_requests')) {
      const found = rows.filter((r) => r.id === params[1]);
      return { rows: found.map((r) => ({ ...r })), rowCount: found.length };
    }
    if (text.includes("SET status='APPROVED'")) {
      const row = rows.find((r) => r.id === params[1]) as Row;
      row.status = 'APPROVED';
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (text.includes('SET status=$3::text')) {
      const ids = params[1] as string[];
      for (const row of rows.filter((r) => ids.includes(r.id as string))) {
        row.status = params[2];
        if (params[2] === 'REJECTED') {
          row.approved_by = params[3];
          row.rejection_reason = params[4];
        }
      }
      return { rows: [], rowCount: ids.length };
    }
    throw new Error(`Câu SQL chưa giả lập: ${text}`);
  });
  return { db: { query } as unknown as PoolClient, rows, log };
}

const input = (fromAt: string, toAt: string) => ({ employeeId: EMPLOYEE, fromAt, toAt, reason: REASON, description: null });
const create = (db: PoolClient, extra: readonly { fromAt?: string; toAt?: string }[], afterCreate?: (row: Row) => Promise<Row>) =>
  createAbsenceGroup(db, TENANT, ACTOR, input('2026-11-03T01:00', '2026-11-03T02:00'), extra, { requestTypeLabel: 'Đơn vắng mặt', afterCreate });

beforeEach(() => {
  jest.clearAllMocks();
  mockResolveRequestRange.mockImplementation(async (_db, _t, _e, from, to) => windowFor(from, to));
  // Ca của ngày: cả ngày 00:00 - 23:59 UTC.
  mockLoadShiftDays.mockImplementation(async (_db, _t, _e, fromMs: number) => {
    const day = new Date(fromMs).toISOString().slice(0, 10);
    return [
      {
        kind: 'WORK',
        date: day,
        startMs: Date.parse(`${day}T00:00:00Z`),
        endMs: Date.parse(`${day}T23:59:00Z`),
        breakStartMs: null,
        breakEndMs: null,
      },
    ];
  });
});

describe('parseAbsenceGroupRanges', () => {
  it('không gửi khoảng bổ sung thì trả danh sách rỗng', () => {
    expect(parseAbsenceGroupRanges(undefined)).toEqual([]);
    expect(parseAbsenceGroupRanges(null)).toEqual([]);
    expect(parseAbsenceGroupRanges([])).toEqual([]);
  });

  it('chỉ nhận mảng các đối tượng; giá trị thời gian sai kiểu hoặc quá dài bị bỏ để máy chủ báo thiếu', () => {
    expect(parseAbsenceGroupRanges([{ fromAt: '2026-11-04T09:00', toAt: '2026-11-04T10:00' }])).toEqual([
      { fromAt: '2026-11-04T09:00', toAt: '2026-11-04T10:00' },
    ]);
    expect(parseAbsenceGroupRanges([{ fromAt: 5, toAt: 'x'.repeat(41) }])).toEqual([{ fromAt: undefined, toAt: undefined }]);
    expect(() => parseAbsenceGroupRanges('2026-11-04')).toThrow(BadRequestException);
    expect(() => parseAbsenceGroupRanges([null])).toThrow(/Khoảng vắng 2 không hợp lệ/);
    expect(() => parseAbsenceGroupRanges([[]])).toThrow(BadRequestException);
  });

  it(`một đơn có tối đa ${MAX_ABSENCE_GROUP_RANGES} khoảng (kể cả khoảng chính)`, () => {
    const one = { fromAt: '2026-11-04T09:00', toAt: '2026-11-04T10:00' };
    expect(parseAbsenceGroupRanges(Array.from({ length: MAX_ABSENCE_GROUP_RANGES - 1 }, () => one))).toHaveLength(MAX_ABSENCE_GROUP_RANGES - 1);
    expect(() => parseAbsenceGroupRanges(Array.from({ length: MAX_ABSENCE_GROUP_RANGES }, () => one))).toThrow(/tối đa/);
  });
});

describe('createAbsenceGroup', () => {
  it('đơn một khoảng: không gán group_id, hành vi như trước', async () => {
    const { db, rows } = fakeDb();
    const leader = await create(db, []);
    expect(rows).toHaveLength(1);
    expect(leader.group_id).toBeNull();
    expect(rows[0].group_id).toBeNull();
    expect(mockQuotaOnCreate).not.toHaveBeenCalled();
  });

  it('nhiều khoảng: khoảng chính có group_id bằng id của nó, các khoảng bổ sung trỏ về khoảng chính', async () => {
    const { db, rows } = fakeDb();
    const leader = await create(db, [
      { fromAt: '2026-11-04T01:00', toAt: '2026-11-04T02:00' },
      { fromAt: '2026-11-05T03:00', toAt: '2026-11-05T04:00' },
    ]);
    expect(rows).toHaveLength(3);
    expect(leader.group_id).toBe(leader.id);
    expect(rows.map((r) => r.group_id)).toEqual([leader.id, leader.id, leader.id]);
    expect(rows.map((r) => r.work_date)).toEqual(['2026-11-03', '2026-11-04', '2026-11-05']);
    // Khoảng chính do submitHrmRequest kiểm quota và hạn nộp; các khoảng bổ sung kiểm ở đây, mỗi khoảng một lần.
    expect(mockQuotaOnCreate).toHaveBeenCalledTimes(2);
    expect(mockTiming).toHaveBeenCalledTimes(2);
    expect(mockAttachTrips).toHaveBeenCalledTimes(2);
    // Kiểm trùng giờ chạy cho từng khoảng sau khi các khoảng trước đã ghi (cùng giao dịch).
    expect(mockAssertNoOverlap).toHaveBeenCalledTimes(3);
  });

  it('afterCreate (tạo hộ) chạy cho mọi khoảng, khoảng chính đã mang group_id', async () => {
    const { db } = fakeDb();
    const seen: Row[] = [];
    await create(db, [{ fromAt: '2026-11-04T01:00', toAt: '2026-11-04T02:00' }], async (row) => {
      seen.push(row);
      return { ...row, on_behalf: true };
    });
    expect(seen).toHaveLength(2);
    expect(seen[0].group_id).toBe(seen[0].id);
    expect(seen[1].group_id).toBe(seen[0].id);
  });

  it('một khoảng bổ sung sai: lỗi mang tên khoảng (Khoảng vắng 3) để người dùng sửa đúng chỗ', async () => {
    const { db } = fakeDb();
    mockAssertNoOverlap
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new ConflictException('Trùng với đơn nghỉ đã gửi'));
    await expect(
      create(db, [
        { fromAt: '2026-11-04T01:00', toAt: '2026-11-04T02:00' },
        { fromAt: '2026-11-05T01:00', toAt: '2026-11-05T02:00' },
      ]),
    ).rejects.toMatchObject({ status: 409, response: { message: 'Khoảng vắng 3: Trùng với đơn nghỉ đã gửi' } });
  });

  it('lỗi của khoảng chính trong đơn nhiều khoảng cũng mang tên khoảng; đơn một khoảng giữ nguyên lỗi gốc', async () => {
    const { db } = fakeDb();
    mockResolveRequestRange.mockRejectedValue(new BadRequestException('Giờ về phải sau giờ đi.'));
    await expect(create(db, [{ fromAt: '2026-11-04T01:00', toAt: '2026-11-04T02:00' }])).rejects.toThrow('Khoảng vắng 1: Giờ về phải sau giờ đi.');
    await expect(create(db, [])).rejects.toThrow(/^Giờ về phải sau giờ đi\.$/);
  });

  it('lỗi hệ thống (không phải lỗi HTTP) được ném nguyên vẹn, không bọc tên khoảng', async () => {
    const { db } = fakeDb();
    mockQuotaOnCreate.mockRejectedValueOnce(new Error('connection reset'));
    await expect(create(db, [{ fromAt: '2026-11-04T01:00', toAt: '2026-11-04T02:00' }])).rejects.toThrow(/^connection reset$/);
  });
});

describe('duyệt, từ chối, hủy cả nhóm', () => {
  const seed = (statuses: string[]) =>
    statuses.map((status, i) => ({
      id: `a${i + 1}`,
      tenant_id: TENANT,
      employee_id: EMPLOYEE,
      work_date: '2026-11-03',
      status,
      group_id: 'a1',
    }));

  it('duyệt khoảng chính là duyệt mọi khoảng đang chờ; khoảng đã hủy hoặc từ chối trước đó giữ nguyên', async () => {
    const { db, rows } = fakeDb(seed(['PENDING', 'PENDING', 'CANCELLED', 'REJECTED']));
    const approved = await approveAbsenceGroup(db, TENANT, 'boss', 'a1');
    expect(approved.status).toBe('APPROVED');
    expect(rows.map((r) => r.status)).toEqual(['APPROVED', 'APPROVED', 'CANCELLED', 'REJECTED']);
    // Quota kiểm khi duyệt cho từng khoảng được duyệt.
    expect(mockQuotaOnApprove).toHaveBeenCalledTimes(2);
  });

  it('một khoảng không duyệt được thì lỗi lan ra để giao dịch hủy cả nhóm', async () => {
    const { db } = fakeDb(seed(['PENDING', 'PENDING']));
    mockQuotaOnApprove.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new ConflictException('Vượt hạn mức'));
    await expect(approveAbsenceGroup(db, TENANT, 'boss', 'a1')).rejects.toThrow('Vượt hạn mức');
  });

  it('đơn không thuộc nhóm: chỉ duyệt chính nó', async () => {
    const { db, rows } = fakeDb([{ id: 'solo', tenant_id: TENANT, employee_id: EMPLOYEE, work_date: '2026-11-03', status: 'PENDING', group_id: null }]);
    await approveAbsenceGroup(db, TENANT, 'boss', 'solo');
    expect(rows[0].status).toBe('APPROVED');
    expect(mockQuotaOnApprove).toHaveBeenCalledTimes(1);
  });

  it('từ chối khoảng chính: khoảng còn chờ bị từ chối kèm lý do; khoảng đã duyệt trước đó không bị đụng', async () => {
    const { db, rows } = fakeDb(seed(['REJECTED', 'PENDING', 'PENDING', 'APPROVED']));
    await cascadeAbsenceGroupStatus(db, TENANT, 'boss', 'a1', 'REJECTED', 'Không hợp lệ');
    expect(rows.map((r) => r.status)).toEqual(['REJECTED', 'REJECTED', 'REJECTED', 'APPROVED']);
    expect(rows[1]).toMatchObject({ approved_by: 'boss', rejection_reason: 'Không hợp lệ' });
    expect(rows[3]).not.toHaveProperty('rejection_reason');
  });

  it('hủy khoảng chính: khoảng còn chờ bị hủy, không ghi người duyệt hay lý do từ chối', async () => {
    const { db, rows } = fakeDb(seed(['CANCELLED', 'PENDING']));
    await cascadeAbsenceGroupStatus(db, TENANT, 'boss', 'a1', 'CANCELLED');
    expect(rows[1].status).toBe('CANCELLED');
    expect(rows[1]).not.toHaveProperty('approved_by');
    expect(rows[1]).not.toHaveProperty('rejection_reason');
  });

  it('không còn khoảng nào chờ: không chạy câu cập nhật nào', async () => {
    const { db, log } = fakeDb(seed(['REJECTED', 'APPROVED']));
    await cascadeAbsenceGroupStatus(db, TENANT, 'boss', 'a1', 'REJECTED', 'x');
    expect(log.some((sql) => sql.includes('SET status=$3::text'))).toBe(false);
  });
});

describe('mapAbsence: nhóm nhiều khoảng', () => {
  const base = {
    id: 'a1',
    tenant_id: TENANT,
    employee_id: EMPLOYEE,
    work_date: '2026-11-03',
    from_at: '2026-11-03T01:00:00.000Z',
    to_at: '2026-11-03T02:00:00.000Z',
    duration_minutes: 60,
    paid: false,
    status: 'PENDING',
    created_at: '2026-11-01T00:00:00.000Z',
    updated_at: '2026-11-01T00:00:00.000Z',
  };

  it('đơn một khoảng: groupId null và không có groupRanges', () => {
    const view = mapAbsence(base);
    expect(view.groupId).toBeNull();
    expect(view).not.toHaveProperty('groupRanges');
  });

  it('khoảng chính có groupRanges theo thứ tự cột; khoảng bổ sung chỉ có groupId', () => {
    const ranges = [
      { id: 'a1', workDate: '2026-11-03', fromAt: '2026-11-03T01:00:00+00:00', toAt: '2026-11-03T02:00:00+00:00', durationMinutes: 60, status: 'PENDING' },
      { id: 'a2', workDate: '2026-11-04', fromAt: '2026-11-04T01:00:00+00:00', toAt: '2026-11-04T01:30:00+00:00', durationMinutes: 30, status: 'PENDING' },
    ];
    expect(mapAbsence({ ...base, group_id: 'a1', group_ranges: ranges }).groupRanges).toEqual([
      { id: 'a1', workDate: '2026-11-03', fromAt: '2026-11-03T01:00:00.000Z', toAt: '2026-11-03T02:00:00.000Z', durationMinutes: 60, status: 'PENDING' },
      { id: 'a2', workDate: '2026-11-04', fromAt: '2026-11-04T01:00:00.000Z', toAt: '2026-11-04T01:30:00.000Z', durationMinutes: 30, status: 'PENDING' },
    ]);
    const follower = mapAbsence({ ...base, id: 'a2', group_id: 'a1', group_ranges: null });
    expect(follower.groupId).toBe('a1');
    expect(follower).not.toHaveProperty('groupRanges');
  });
});
