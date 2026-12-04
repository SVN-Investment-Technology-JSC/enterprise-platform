import { assistantReadProblems } from '@enterprise-platform/contracts-assistant';
import { PROCEDURE_ASSISTANT_READS } from './assistant-reads.js';
import type {
  ProcedureHistoryStatusFilter,
  ProcedureInstanceRow,
  ProcedureInstanceStatus,
  ProcedureStartableDefinition,
} from './procedure-engine.contracts.js';
import type { ProcedureSlaState } from './procedure-sla.js';

const { instances, startable } = PROCEDURE_ASSISTANT_READS;

describe('PROCEDURE_ASSISTANT_READS', () => {
  it('khai báo hợp lệ theo chuẩn của Trợ lý', () => {
    expect(assistantReadProblems(PROCEDURE_ASSISTANT_READS)).toEqual([]);
  });

  it('cột là trường có thật của phản hồi', () => {
    const row: readonly (keyof ProcedureInstanceRow)[] = [
      'code', 'title', 'definitionName', 'status', 'currentStepName', 'currentAssigneeName', 'stepStartedAt', 'stepDueAt',
      'sla', 'initiatorName', 'startedAt', 'completedAt',
    ];
    const definition: readonly (keyof ProcedureStartableDefinition)[] = ['code', 'name', 'category', 'description'];
    expect(Object.keys(instances.columns)).toEqual(row);
    expect(Object.keys(startable.columns)).toEqual(definition);
  });

  it('mọi trạng thái đều có chữ, bộ lọc là giá trị API nhận', () => {
    const status: Record<ProcedureInstanceStatus, string> = instances.columns.status.values;
    const sla: Record<ProcedureSlaState, string> = instances.columns.sla.values;
    const tabs: Record<Exclude<ProcedureHistoryStatusFilter, 'all'>, string> = instances.params.status.values;
    expect([status.running, sla.breached, tabs.running]).toEqual(['Đang xử lý', 'Quá hạn', 'đang xử lý']);
  });
});
