import { assistantReadProblems } from '@enterprise-platform/contracts-assistant';
import { MAINTENANCE_ASSISTANT_READS } from './assistant-reads.js';
import type { MaintenanceOccurrence, MaintenanceSchedule, MaintenanceScheduleStatus } from './contracts-maintenance.js';

const columnsOf = <T extends object>(read: { readonly columns: T }) => Object.keys(read.columns) as (keyof T)[];

describe('MAINTENANCE_ASSISTANT_READS', () => {
  const { history, schedules } = MAINTENANCE_ASSISTANT_READS;

  it('khai báo hợp lệ theo chuẩn của Trợ lý', () => {
    expect(assistantReadProblems(MAINTENANCE_ASSISTANT_READS)).toEqual([]);
  });

  it('cột là trường có thật của phản hồi, mọi trạng thái lịch đều có chữ', () => {
    const occurrence: readonly (keyof MaintenanceOccurrence)[] = columnsOf(history);
    const schedule: readonly (keyof MaintenanceSchedule)[] = columnsOf(schedules);
    const status: Record<MaintenanceScheduleStatus, string> = schedules.columns.status.values;
    expect([occurrence[0], schedule[0], status.active]).toEqual(['assetCode', 'assetCode', 'Đang chạy']);
  });
});
