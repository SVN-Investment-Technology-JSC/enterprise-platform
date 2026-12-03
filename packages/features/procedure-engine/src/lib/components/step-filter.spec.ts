import type { ProcedureDefinition, ProcedureInstance } from '@enterprise-platform/contracts-procedure-engine';
import { ALL_STEPS, currentStepName, matchStepFilter, stepFilterOptions } from './step-filter';

const at = (id: string, definitionName: string, stepName: string, status = 'running'): ProcedureInstance =>
  ({
    id,
    definitionName,
    status,
    currentStepId: `${id}-s`,
    steps: [
      { id: `${id}-s0`, name: 'Chuẩn bị' },
      { id: `${id}-s`, name: stepName },
    ],
  }) as unknown as ProcedureInstance;

const definition = (name: string, steps: string[], status = 'published'): ProcedureDefinition =>
  ({ name, status, steps: steps.map((step, index) => ({ id: `${name}-${index}`, name: step })) }) as unknown as ProcedureDefinition;

describe('lọc hồ sơ theo bước đang ở', () => {
  it('bước hiện tại của hồ sơ đang chạy; hồ sơ đã đóng thì không có', () => {
    expect(currentStepName(at('a', 'Thanh toán', '  Kế toán trưởng   duyệt '))).toBe('Kế toán trưởng duyệt');
    expect(currentStepName(at('b', 'Thanh toán', 'Kế toán trưởng duyệt', 'completed'))).toBeUndefined();
    expect(matchStepFilter(at('c', 'Thanh toán', 'Lập phiếu chi'), ALL_STEPS)).toBe(true);
    expect(matchStepFilter(at('c', 'Thanh toán', 'Lập phiếu chi'), 'Kế toán trưởng duyệt')).toBe(false);
  });

  it('liệt kê bước của quy trình đang công bố và bước hồ sơ đang đứng, kèm số hồ sơ; có hồ sơ lên trước', () => {
    const options = stepFilterOptions(
      [
        at('1', 'Thanh toán', 'Kế toán trưởng duyệt'),
        at('2', 'Tạm ứng', 'Kế toán trưởng duyệt'),
        at('3', 'Thanh toán', 'Lập phiếu chi'),
        at('4', 'Cũ', 'Bước đã bỏ'),
      ],
      [
        definition('Thanh toán', ['Chuẩn bị', 'Kế toán trưởng duyệt', 'Lập phiếu chi']),
        definition('Bản nháp', ['Không hiện'], 'draft'),
      ],
    );
    expect(options.map((option) => option.label)).toEqual([
      'Bước: Tất cả',
      'Kế toán trưởng duyệt (2)',
      'Bước đã bỏ (1)',
      'Lập phiếu chi (1)',
      'Chuẩn bị (0)',
    ]);
    expect(options[1]).toMatchObject({ value: 'Kế toán trưởng duyệt', description: 'Tạm ứng, Thanh toán' });
  });
});
