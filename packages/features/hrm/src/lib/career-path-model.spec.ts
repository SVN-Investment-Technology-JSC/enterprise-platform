import type { HrmCareerEvent } from '@enterprise-platform/contracts-hrm';
import { careerPathSteps } from './career-path-model';

const ev = (patch: Partial<HrmCareerEvent>): HrmCareerEvent => ({
  id: patch.id ?? 'e',
  source: 'DECISION',
  kind: 'APPOINT',
  title: 'x',
  effectiveDate: '2024-01-01',
  endDate: null,
  positionName: 'Nhân viên',
  unitName: null,
  reference: null,
  note: null,
  ...patch,
});

describe('chặng đường chức danh', () => {
  it('sắp từ cũ tới mới, gắn nhãn loại quyết định và ngày', () => {
    const steps = careerPathSteps([
      ev({ id: '3', kind: 'PROMOTE', positionName: 'Trưởng nhóm', effectiveDate: '2026-12-01' }),
      ev({ id: '1', kind: 'APPOINT', positionName: 'Nhân viên', effectiveDate: '2024-03-01' }),
      ev({ id: '2', kind: 'TRANSFER', positionName: 'Chuyên viên', effectiveDate: '2025-06-15' }),
    ]);
    expect(steps.map((s) => s.positionName)).toEqual(['Nhân viên', 'Chuyên viên', 'Trưởng nhóm']);
    expect(steps[2]?.label).toBe('Thăng chức · 01/12/2026');
  });

  it('bỏ hợp đồng, kiêm nhiệm, bãi nhiệm và sự kiện không có chức danh', () => {
    const steps = careerPathSteps([
      ev({ id: '1', source: 'CONTRACT', kind: 'DEFINITE', positionName: 'Nhân viên' }),
      ev({ id: '2', kind: 'CONCURRENT', laneId: 'l1', positionName: 'Kiêm trưởng ca' }),
      ev({ id: '3', kind: 'REVOKE', laneId: 'l1', positionName: 'Kiêm trưởng ca' }),
      ev({ id: '4', kind: 'PROMOTE', positionName: null }),
      ev({ id: '5', kind: 'DISMISS', positionName: 'Nhân viên' }),
    ]);
    expect(steps).toEqual([]);
  });

  it('hai chặng liên tiếp cùng chức danh gộp một', () => {
    const steps = careerPathSteps([
      ev({ id: '1', kind: 'APPOINT', positionName: 'Kế toán', effectiveDate: '2024-01-01' }),
      ev({ id: '2', kind: 'TRANSFER', positionName: 'Kế toán', effectiveDate: '2025-01-01' }),
    ]);
    expect(steps).toHaveLength(1);
  });

  it('bỏ quyết định chờ hiệu lực và mốc lương; quyết định đã áp dụng vẫn là một chặng', () => {
    const steps = careerPathSteps([
      ev({ id: '1', kind: 'APPOINT', positionName: 'Nhân viên', effectiveDate: '2024-01-01', status: 'APPLIED' }),
      ev({ id: '2', kind: 'PROMOTE', positionName: 'Trưởng nhóm', effectiveDate: '2999-01-01', status: 'APPROVED', pending: true }),
      ev({ id: '3', source: 'SALARY', kind: 'SALARY', positionName: null, baseSalary: 20_000_000 }),
    ]);
    expect(steps.map((s) => s.positionName)).toEqual(['Nhân viên']);
  });
});
