jest.mock('./hrm-timesheet-board', () => ({ ...jest.requireActual('./hrm-timesheet-board'), loadBoard: jest.fn() }));
jest.mock('./hrm-chief-fallback', () => ({ ...jest.requireActual('./hrm-chief-fallback'), loadOrgFacts: jest.fn() }));

import type { HrmBoardDay, HrmBoardEmployee, HrmDayRequest } from '@enterprise-platform/contracts-hrm';
import type { Pool } from 'pg';
import { loadOrgFacts, type OrgFacts } from './hrm-chief-fallback';
import {
  approvalReminderSummary,
  daysToFix,
  fixDueSummary,
  isFirstWorkday,
  remindApprovers,
  remindTimesheetFixes,
  runHrmReminders,
  type WaitingRequest,
} from './hrm-reminders';
import { loadBoard } from './hrm-timesheet-board';

const loadBoardMock = loadBoard as jest.MockedFunction<typeof loadBoard>;
const loadOrgFactsMock = loadOrgFacts as jest.MockedFunction<typeof loadOrgFacts>;
const TENANT = '10000000-0000-4000-8000-000000000001';
/** 09:00 thứ Ba 01/12/2026 giờ Việt Nam. */
const NOW = new Date('2026-12-01T02:00:00Z');
const NOVEMBER = { id: 'p11', period_code: '2026-11', from_date: '2026-11-01', to_date: '2026-11-30', status: 'OPEN', requests_closed_at: null };

const day = (date: string, status: HrmBoardDay['status'], extra: Partial<HrmBoardDay> = {}): HrmBoardDay =>
  ({ date, status, anomalies: [], checkIn: null, checkOut: null, workdayUnits: 0, requests: [], ...extra }) as unknown as HrmBoardDay;
const present = (date: string) => day(date, 'PRESENT', { checkIn: '08:00', checkOut: '17:00', workdayUnits: 1 });
const employee = (employeeId: string, days: HrmBoardDay[]): HrmBoardEmployee =>
  ({ employeeId, days: Object.fromEntries(days.map((d) => [d.date, d])) }) as unknown as HrmBoardEmployee;

/**
 * Cơ sở dữ liệu giả: kỳ công tháng 11, nhân viên đang làm, tài khoản của nhân viên, đơn tuỳ chỉnh chờ duyệt trực tiếp
 * (`customs`: dòng đơn, `kept`: chi tiết của đơn); hàng đợi sự kiện bỏ trùng theo mã như ON CONFLICT.
 */
function fakePool({
  period = null as Record<string, unknown> | null,
  ids = ['e1'],
  users = {} as Record<string, string>,
  customs = [] as Record<string, unknown>[],
  kept = [] as Record<string, unknown>[],
} = {}) {
  const outbox = new Map<string, { type: string; payload: Record<string, unknown> }>();
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('work_calendar')) return { rows: [] };
    if (sql.includes('request_time_rules')) return { rows: [{ ok: false }] };
    if (sql.includes('request_procedure_bindings')) return { rows: [] };
    if (sql.includes('direct_approval_decisions')) return { rows: kept };
    if (sql.includes('LIMIT 500')) return { rows: params[1] === 'custom' ? customs : [] };
    if (sql.includes('timesheet_periods')) return { rows: period ? [period] : [] };
    if (sql.includes('core_schema.employees'))
      return { rows: (params[1] as string[]).filter((id) => users[id]).map((id) => ({ employee_id: id, user_id: users[id] })) };
    if (sql.includes('employee_profiles')) return { rows: ids.map((employee_id) => ({ employee_id })) };
    if (sql.includes('outbox_events')) {
      const event = JSON.parse(params[4] as string);
      if (!outbox.has(event.id)) outbox.set(event.id, { type: event.type, payload: event.payload });
      return { rows: [] };
    }
    throw new Error(`Truy vấn lạ: ${sql}`);
  });
  return { pool: { query } as unknown as Pool, outbox };
}

describe('nhắc nhân viên sửa công tháng trước', () => {
  beforeEach(() => loadBoardMock.mockReset());

  it('tháng trước đã chốt đơn từ thì không nạp bảng công, không gửi', async () => {
    const { pool, outbox } = fakePool({ period: { ...NOVEMBER, requests_closed_at: '2026-12-01T01:00:00Z' }, users: { e1: 'u1' } });
    await remindTimesheetFixes(pool, TENANT, NOW);
    expect(loadBoardMock).not.toHaveBeenCalled();
    expect(outbox.size).toBe(0);
  });

  it('mỗi người một tin; bỏ ngày đã có đơn giải trình chờ duyệt; chạy lại không gửi trùng', async () => {
    loadBoardMock.mockResolvedValue({
      calendar: [],
      employees: [
        employee('e1', [
          present('2026-11-10'),
          day('2026-11-12', 'ABNORMAL', { anomalies: ['MISSING_CHECK_OUT'], checkIn: '08:00' }),
          day('2026-11-19', 'ABNORMAL', { anomalies: ['MISSING_CHECK_OUT'], checkIn: '08:02' }),
          day('2026-11-20', 'ABNORMAL', {
            anomalies: ['MISSING_CHECK_IN'],
            checkOut: '17:00',
            requests: [{ kind: 'CORRECTION', id: 'c1', status: 'PENDING', label: null, minutes: null }],
          }),
        ]),
      ],
    });
    const { pool, outbox } = fakePool({ users: { e1: 'u1' } });
    await remindTimesheetFixes(pool, TENANT, NOW);
    await remindTimesheetFixes(pool, TENANT, NOW);
    expect(loadBoardMock).toHaveBeenCalledWith(pool, TENANT, {
      from: '2026-11-01',
      to: '2026-11-30',
      employeeIds: ['e1'],
      today: '2026-12-01',
      periodId: null,
    });
    expect([...outbox.values()]).toEqual([
      {
        type: 'hrm.timesheet.fix-due',
        payload: {
          recipientUserIds: ['u1'],
          month: '2026-11',
          title: 'Công tháng 11 cần sửa',
          summary: 'Tháng 11 còn 2 ngày công của bạn thiếu chấm ra: 12/11 và 19/11.',
          actorUserId: null,
        },
      },
    ]);
  });

  it('người không có lượt chấm nào trong tháng thì không nhắc ngày vắng; có chấm công thì nhắc', async () => {
    loadBoardMock.mockResolvedValue({
      calendar: [],
      employees: [
        employee('e1', [day('2026-11-02', 'ABSENT'), day('2026-11-03', 'ABSENT')]),
        employee('e2', [present('2026-11-02'), day('2026-11-03', 'ABSENT')]),
      ],
    });
    const { pool, outbox } = fakePool({ ids: ['e1', 'e2'], users: { e1: 'u1', e2: 'u2' } });
    await remindTimesheetFixes(pool, TENANT, NOW);
    expect([...outbox.values()].map((e) => [e.payload.recipientUserIds, e.payload.summary])).toEqual([
      [['u2'], 'Tháng 11 còn 1 ngày công của bạn không có dữ liệu chấm: 03/11.'],
    ]);
  });

  it('nạp bảng công từng lô 100 người, kèm kỳ công của tháng', async () => {
    loadBoardMock.mockResolvedValue({ calendar: [], employees: [] });
    const ids = Array.from({ length: 150 }, (_, i) => `e${i}`);
    const { pool, outbox } = fakePool({ period: NOVEMBER, ids });
    await remindTimesheetFixes(pool, TENANT, NOW);
    expect(loadBoardMock.mock.calls.map(([, , input]) => [input.employeeIds.length, input.periodId])).toEqual([
      [100, 'p11'],
      [50, 'p11'],
    ]);
    expect(outbox.size).toBe(0);
  });

  it('chỉ tính ngày thiếu chấm vào, ra (kể cả còn một phần công) hoặc vắng 0 công chưa được điều chỉnh', () => {
    expect(
      daysToFix(
        employee('e1', [
          present('2026-11-02'),
          day('2026-11-03', 'ABSENT', { workdayUnits: 1, adjusted: true }),
          day('2026-11-04', 'ABNORMAL', { anomalies: ['MISSING_CHECK_OUT'], checkIn: '08:00', workdayUnits: 0.5 }),
          day('2026-11-05', 'ABNORMAL', { anomalies: ['OTHER'], checkIn: '08:00' }),
          day('2026-11-06', 'LATE', { checkIn: '09:00', checkOut: '17:00', workdayUnits: 1 }),
          day('2026-11-09', 'ABNORMAL', { anomalies: ['MISSING_CHECK_IN'], checkOut: '17:00' }),
        ]),
      ),
    ).toEqual([
      { date: '2026-11-04', type: 'thiếu chấm ra' },
      { date: '2026-11-09', type: 'thiếu chấm vào' },
    ]);
  });

  it('bỏ ngày làm việc từ xa đã duyệt (ON), kể cả ngày không chấm hoặc chỉ chấm một lượt', () => {
    expect(
      daysToFix(
        employee('e1', [
          present('2026-11-02'),
          day('2026-11-03', 'ABSENT', { remote: true, remoteShare: 1 }),
          day('2026-11-04', 'ABNORMAL', { anomalies: ['MISSING_CHECK_OUT'], checkIn: '08:00', remote: true, remoteShare: 1 }),
          day('2026-11-05', 'ABSENT'),
        ]),
      ),
    ).toEqual([{ date: '2026-11-05', type: 'không có dữ liệu chấm' }]);
  });

  it('bỏ ngày vắng Nhân sự đã điều chỉnh công, kể cả điều chỉnh về 0 công', () => {
    expect(daysToFix(employee('e1', [present('2026-11-02'), day('2026-11-04', 'ABSENT', { adjusted: true })]))).toEqual([]);
  });

  it('chỉ bỏ ngày có đơn chờ duyệt sửa được công: giải trình, nghỉ, công tác, đổi ca, làm việc từ xa', () => {
    const pending = (kind: HrmDayRequest['kind'], extra: Partial<HrmDayRequest> = {}): HrmDayRequest => ({
      kind,
      id: kind,
      status: 'PENDING',
      label: null,
      minutes: null,
      ...extra,
    });
    const missingOut = (date: string, request: HrmDayRequest) =>
      day(date, 'ABNORMAL', { anomalies: ['MISSING_CHECK_OUT'], checkIn: '08:00', requests: [request] });
    expect(
      daysToFix(
        employee('e1', [
          missingOut('2026-11-02', pending('CORRECTION')),
          missingOut('2026-11-03', pending('LEAVE')),
          missingOut('2026-11-04', pending('TRIP')),
          missingOut('2026-11-05', pending('SHIFT_CHANGE')),
          missingOut('2026-11-06', pending('CUSTOM', { remote: true })),
          // Đơn tuỳ chỉnh không có thời gian hiện ở ngày gửi đơn; đơn làm thêm giờ không bù được lượt chấm thiếu.
          missingOut('2026-11-09', pending('CUSTOM')),
          missingOut('2026-11-10', pending('OT')),
          missingOut('2026-11-11', pending('CORRECTION', { status: 'REJECTED' })),
        ]),
      ),
    ).toEqual([
      { date: '2026-11-09', type: 'thiếu chấm ra' },
      { date: '2026-11-10', type: 'thiếu chấm ra' },
      { date: '2026-11-11', type: 'thiếu chấm ra' },
    ]);
  });

  it('ghi tối đa 5 ngày; nhiều loại lỗi thì ghi chung "cần sửa"; không ghi hạn', () => {
    expect(fixDueSummary('2027-01', [{ date: '2027-01-05', type: 'thiếu chấm vào' }])).toBe(
      'Tháng 1 còn 1 ngày công của bạn thiếu chấm vào: 05/01.',
    );
    const days = ['02', '03', '04', '05', '06', '09', '10'].map((d, i) => ({
      date: `2026-11-${d}`,
      type: i % 2 ? 'thiếu chấm ra' : 'không có dữ liệu chấm',
    }));
    expect(fixDueSummary('2026-11', days)).toBe(
      'Tháng 11 còn 7 ngày công của bạn cần sửa: 02/11, 03/11, 04/11, 05/11, 06/11 và 2 ngày khác.',
    );
  });
});

describe('ngày làm việc đầu tiên của tháng', () => {
  it('ngày 1 là ngày làm việc thì chạy ngày 1', () => {
    expect(isFirstWorkday('2026-12-01', new Set())).toBe(true);
    expect(isFirstWorkday('2026-12-02', new Set())).toBe(false);
  });

  it('ngày 1 rơi vào Chủ nhật hoặc ngày nghỉ, lễ thì dời sang ngày làm việc kế tiếp', () => {
    // 01/11/2026 là Chủ nhật.
    expect(isFirstWorkday('2026-11-02', new Set())).toBe(true);
    expect(isFirstWorkday('2026-11-03', new Set())).toBe(false);
    // 01/01/2027 là thứ Sáu, nghỉ lễ; thứ Bảy 02/01 làm việc trừ khi lịch ghi nghỉ.
    expect(isFirstWorkday('2027-01-02', new Set(['2027-01-01']))).toBe(true);
    expect(isFirstWorkday('2027-01-04', new Set(['2027-01-01']))).toBe(false);
    expect(isFirstWorkday('2027-01-04', new Set(['2027-01-01', '2027-01-02']))).toBe(true);
  });
});

describe('câu nhắc người duyệt', () => {
  const req = (id: string, sentOn: string, requestDate: string, kind: WaitingRequest['kind'] = 'ot'): WaitingRequest => ({
    id,
    kind,
    sentOn,
    requestDate,
  });

  it('chưa đủ 2 ngày và không có đơn của tháng chờ chốt thì chưa nhắc', () => {
    expect(approvalReminderSummary([req('a', '2026-12-01', '2026-12-03')], '2026-12-01', '2026-11')).toBeNull();
    expect(approvalReminderSummary([req('a', '2026-12-01', '2026-11-28')], '2026-12-01', null)).toBeNull();
  });

  it('đơn chờ từ 2 ngày: giữ câu cũ', () => {
    expect(
      approvalReminderSummary(
        [req('a', '2026-11-27', '2026-12-05'), req('b', '2026-12-01', '2026-12-06', 'business_trip')],
        '2026-12-01',
        '2026-11',
      ),
    ).toBe('Bạn còn 2 đơn chờ duyệt: 1 làm thêm giờ, 1 công tác. Đơn cũ nhất gửi từ 4 ngày trước.');
  });

  it('tháng trước chưa chốt đơn từ: đơn của tháng trước nhắc ngay, kèm số đơn cần duyệt trước khi chốt công', () => {
    expect(
      approvalReminderSummary([req('a', '2026-12-01', '2026-11-28'), req('b', '2026-12-01', '2026-12-02')], '2026-12-01', '2026-11'),
    ).toBe('Bạn còn 2 đơn chờ duyệt: 2 làm thêm giờ. 1 đơn của tháng 11 cần duyệt trước khi chốt công.');
    expect(approvalReminderSummary([req('a', '2026-11-25', '2026-11-20', 'leave')], '2026-12-03', '2026-11')).toBe(
      'Bạn còn 1 đơn chờ duyệt: 1 nghỉ phép. Đơn cũ nhất gửi từ 8 ngày trước. 1 đơn của tháng 11 cần duyệt trước khi chốt công.',
    );
  });
});

const holder = (positionId: string, employeeId: string, userId: string) => ({
  positionId,
  isPrimary: true,
  overrideId: null,
  employeeId,
  userId,
  name: '',
  email: null,
  code: null,
  inactive: false,
});
/** Sơ đồ: e1 (u1) báo cáo cho e2 (u2). */
const FACTS: OrgFacts = {
  positions: [
    { id: 'p-staff', name: 'NV', reportsToId: 'p-lead' },
    { id: 'p-lead', name: 'TP', reportsToId: null },
  ],
  holders: [holder('p-staff', 'e1', 'u1'), holder('p-lead', 'e2', 'u2')],
  employees: [
    { employeeId: 'e1', userId: 'u1', inactive: false },
    { employeeId: 'e2', userId: 'u2', inactive: false },
  ],
};

describe('nhắc người duyệt đơn tuỳ chỉnh', () => {
  beforeEach(() => loadOrgFactsMock.mockResolvedValue(FACTS));

  it('đơn không có thời gian không thuộc tháng chờ chốt: chờ đủ 2 ngày mới nhắc, không đếm vào tháng 11', async () => {
    // Gửi 30/11; ngày của đơn lấy theo ngày gửi chỉ để chọn người duyệt.
    const { pool, outbox } = fakePool({
      period: NOVEMBER,
      customs: [{ id: 'q1', employee_id: 'e1', created_at: '2026-11-30T03:00:00Z', request_date: '2026-11-30', sub_type_code: 'DN' }],
      kept: [{ id: 'q1', decided: [], creator: null, reopened_at: null, undated: true }],
    });
    await remindApprovers(pool, TENANT, NOW);
    expect(outbox.size).toBe(0);
    await remindApprovers(pool, TENANT, new Date('2026-12-02T02:00:00Z'));
    expect([...outbox.values()].map((e) => [e.payload.recipientUserIds, e.payload.summary])).toEqual([
      [['u2'], 'Bạn còn 1 đơn chờ duyệt: 1 đề nghị. Đơn cũ nhất gửi từ 2 ngày trước.'],
    ]);
  });
});

describe('việc nhắc buổi sáng', () => {
  it('nhắc người duyệt lỗi thì vẫn nhắc sửa công ngày làm việc đầu tiên, rồi mới báo lỗi', async () => {
    loadOrgFactsMock.mockRejectedValue(new Error('ràng buộc duyệt hỏng'));
    loadBoardMock.mockResolvedValue({
      calendar: [],
      employees: [employee('e1', [present('2026-11-02'), day('2026-11-03', 'ABSENT')])],
    });
    const { pool, outbox } = fakePool({ users: { e1: 'u1' } });
    // Công ty riêng: mốc lần chạy trước giữ theo công ty trong tiến trình.
    await expect(runHrmReminders(pool, '10000000-0000-4000-8000-000000000002', NOW)).rejects.toThrow('ràng buộc duyệt hỏng');
    expect([...outbox.values()].map((e) => e.type)).toEqual(['hrm.timesheet.fix-due']);
  });
});
