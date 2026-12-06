import type { HrmBoardDay } from '@enterprise-platform/contracts-hrm';
import { loadBoard } from './hrm-timesheet-board';
import { calculateTimesheet } from './hrm-timesheet-calculation';
import { closeMonth, monthCloseState, parseMonth } from './hrm-timesheet-month';
import { lockTimesheetPeriod } from './hrm-timesheet-period';

jest.mock('./hrm-timesheet-board', () => ({ loadBoard: jest.fn() }));
jest.mock('./hrm-timesheet-calculation', () => ({ calculateTimesheet: jest.fn(async () => ({ count: 1, abnormal: 1 })) }));
jest.mock('./hrm-timesheet-period', () => ({ lockTimesheetPeriod: jest.fn(async () => ({})) }));

const range = parseMonth('2026-11');
const TODAY = '2026-12-04';
/** Kỳ công tháng 11 đã chốt đơn từ, chưa chốt công. */
const db = {
  query: jest.fn(async (sql: string) => ({
    rows: sql.includes('FROM hrm_schema.timesheet_periods')
      ? [{ id: 'p1', period_code: '2026-11', from_date: '2026-11-01', to_date: '2026-11-30', status: 'OPEN', requests_closed_at: '2026-12-01T00:00:00Z' }]
      : [],
    rowCount: 0,
  })),
} as never;

const day = (status: string, anomalies: string[] = [], workdayUnits = 0) => ({ status, anomalies, workdayUnits }) as unknown as HrmBoardDay;
/** Bảng công: mỗi phần tử là các ngày (từ 02/11) của một nhân viên. */
const board = (people: HrmBoardDay[][]) =>
  (loadBoard as jest.Mock).mockResolvedValue({
    employees: people.map((days, i) => ({
      employeeId: `e${i + 1}`,
      employeeCode: `NV${i + 1}`,
      employeeName: `Người ${i + 1}`,
      days: Object.fromEntries(days.map((value, n) => [`2026-11-${String(n + 2).padStart(2, '0')}`, value])),
    })),
  });

describe('Cảnh báo ngày bất thường khi chốt công', () => {
  it('đếm theo loại các ngày tính 0 công; ngày vẫn có công không tính; không chặn chốt', async () => {
    const missingOut = day('ABNORMAL', ['MISSING_CHECK_OUT']);
    const absent = day('ABSENT');
    board([
      [absent, absent, ...Array.from({ length: 5 }, () => missingOut)],
      [absent, ...Array.from({ length: 4 }, () => missingOut), day('ABNORMAL', ['MISSING_CHECK_OUT'], 0.5), day('ABSENT', [], 1)],
      [day('PRESENT', [], 1)],
    ]);
    const state = await monthCloseState(db, 'tenant', range, TODAY);
    expect(state.blockersForLock).toEqual([]);
    expect(state.warningsForLock).toEqual([
      expect.objectContaining({
        code: 'ABNORMAL_DAYS',
        message: '12 ngày bất thường của 2 nhân viên sẽ tính 0 công: 9 ngày thiếu chấm ra, 3 ngày không có dữ liệu chấm',
        count: 12,
      }),
    ]);
    expect(state.warningsForLock?.[0].items?.[0]).toEqual({
      employeeId: 'e1',
      employeeCode: 'NV1',
      employeeName: 'Người 1',
      date: '2026-11-02',
      codes: ['NO_ATTENDANCE'],
    });
    await closeMonth(db, 'tenant', 'user', range, TODAY);
    expect(calculateTimesheet).toHaveBeenCalled();
    expect(lockTimesheetPeriod).toHaveBeenCalled();
  });

  it('ngày chưa có ca vẫn chặn chốt như cũ và không lẫn vào cảnh báo; danh sách cắt ở 200 ngày nhưng đếm đủ', async () => {
    board([[day('NO_SCHEDULE', ['NO_SHIFT'])], ...Array.from({ length: 210 }, () => [day('ABSENT')])]);
    const state = await monthCloseState(db, 'tenant', range, TODAY);
    expect(state.blockersForLock).toEqual([
      expect.objectContaining({ code: 'UNSCHEDULED_DAYS', message: 'Còn 1 ngày làm việc chưa có ca (1 nhân viên) cần phân ca', count: 1 }),
    ]);
    expect(state.warningsForLock?.[0]).toMatchObject({
      count: 210,
      message: '210 ngày bất thường của 210 nhân viên sẽ tính 0 công: 210 ngày không có dữ liệu chấm',
    });
    expect(state.warningsForLock?.[0].items).toHaveLength(200);
  });

  it('không có ngày bất thường thì không có cảnh báo', async () => {
    board([[day('PRESENT', [], 1)]]);
    expect((await monthCloseState(db, 'tenant', range, TODAY)).warningsForLock).toEqual([]);
  });
});
