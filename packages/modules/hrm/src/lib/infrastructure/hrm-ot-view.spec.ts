import 'reflect-metadata';
import { HrmRequestController } from '../presentation/hrm-request.controller';
import { nextDayRestOf, otGroupRangesView } from './hrm-ot-view';

// Controller kéo theo cả dịch vụ đăng nhập (ESM, không chạy được trong Jest) mà mapOt không dùng tới.
jest.mock('./hrm-context.service.js', () => ({ HrmContextService: class {} }));
jest.mock('./hrm-procedure-bridge.service.js', () => ({
  HrmProcedureBridgeService: class {},
}));

describe('nextDayRestOf', () => {
  it('chỉ nhận NONE, HALF, FULL; giá trị khác hoặc thiếu (tenant cũ chưa có cột) là undefined', () => {
    expect(nextDayRestOf('NONE')).toBe('NONE');
    expect(nextDayRestOf('HALF')).toBe('HALF');
    expect(nextDayRestOf('FULL')).toBe('FULL');
    expect(nextDayRestOf(undefined)).toBeUndefined();
    expect(nextDayRestOf(null)).toBeUndefined();
    expect(nextDayRestOf('half')).toBeUndefined();
  });
});

describe('otGroupRangesView', () => {
  it('trả từng khoảng kèm nextDayRest, mốc giờ ISO và số phút là số', () => {
    const ranges = otGroupRangesView([
      {
        id: 'a',
        workDate: '2026-11-26',
        startTime: '17:00:00',
        endTime: '03:00:00',
        fromAt: '2026-11-26T10:00:00+00:00',
        toAt: '2026-11-26T20:00:00+00:00',
        plannedMinutes: 600,
        nextDayRest: 'FULL',
        status: 'PENDING',
      },
      {
        id: 'b',
        workDate: '2026-11-27',
        startTime: '17:00:00',
        endTime: '00:00:00',
        fromAt: null,
        toAt: null,
        plannedMinutes: '420',
        status: 'PENDING',
      },
    ]);
    expect(ranges[0]).toEqual({
      id: 'a',
      workDate: '2026-11-26',
      startTime: '17:00:00',
      endTime: '03:00:00',
      fromAt: '2026-11-26T10:00:00.000Z',
      toAt: '2026-11-26T20:00:00.000Z',
      plannedMinutes: 600,
      nextDayRest: 'FULL',
      status: 'PENDING',
    });
    expect(ranges[1]?.plannedMinutes).toBe(420);
    expect(ranges[1]?.nextDayRest).toBeUndefined();
    expect(ranges[1]?.fromAt).toBeNull();
  });
});

describe('HrmRequestController đọc đơn làm thêm giờ', () => {
  const map = (row: Record<string, unknown>) =>
    (
      new HrmRequestController({} as never, {} as never) as unknown as {
        mapOt(r: Record<string, unknown>): Record<string, unknown>;
      }
    ).mapOt(row);
  const row = {
    id: 'o1',
    tenant_id: 't',
    employee_id: 'e',
    work_date: '2026-11-26',
    start_time: '17:00:00',
    end_time: '03:00:00',
    planned_minutes: 600,
    status: 'PENDING',
    created_at: '2026-11-25T01:00:00Z',
    updated_at: '2026-11-25T01:00:00Z',
  };

  it('GET ot-requests trả totalMinutes của cả đơn; singleRangeMinutes là null ở đơn nhiều khoảng', async () => {
    const range = { workDate: '2026-11-26', startTime: '17:00:00', endTime: '03:00:00', status: 'PENDING' };
    const rows = [
      row,
      {
        ...row,
        id: 'o2',
        group_id: 'o2',
        group_ranges: [
          { ...range, id: 'o2', plannedMinutes: 600 },
          { ...range, id: 'o3', plannedMinutes: '420' },
        ],
      },
    ];
    const pool = {
      query: async (sql: string) => ({ rows: sql.includes('FROM hrm_schema.ot_requests') ? rows : [] }),
    };
    const controller = new HrmRequestController(
      { scoped: async () => ({ pool, tenantId: 't', principal: {} }) } as never,
      {} as never,
    );
    const { data } = await controller.listOtRequests({ headers: {} } as never);
    expect(data.map((ot) => [ot.id, ot.plannedMinutes, ot.totalMinutes, ot.singleRangeMinutes])).toEqual([
      ['o1', 600, 600, 600],
      ['o2', 600, 1020, null],
    ]);
  });

  it('đơn một khoảng: cột next_day_rest', () => {
    expect(map({ ...row, next_day_rest: 'HALF' }).nextDayRest).toBe('HALF');
    expect(map(row).nextDayRest).toBeUndefined();
  });

  it('đơn nhiều khoảng: nextDayRest theo từng khoảng trong groupRanges', () => {
    const out = map({
      ...row,
      next_day_rest: 'NONE',
      group_id: 'o1',
      group_ranges: [
        {
          id: 'o1',
          workDate: '2026-11-26',
          startTime: '17:00:00',
          endTime: '03:00:00',
          fromAt: null,
          toAt: null,
          plannedMinutes: 600,
          nextDayRest: 'NONE',
          status: 'PENDING',
        },
        {
          id: 'o2',
          workDate: '2026-11-27',
          startTime: '17:00:00',
          endTime: '00:00:00',
          fromAt: null,
          toAt: null,
          plannedMinutes: 420,
          nextDayRest: 'FULL',
          status: 'PENDING',
        },
      ],
    });
    expect(
      (out.groupRanges as { nextDayRest?: string }[]).map((g) => g.nextDayRest),
    ).toEqual(['NONE', 'FULL']);
  });
});
