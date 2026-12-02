import type {
  CreateProcedureStepInput,
  ProcedureDefinition,
  ProcedureStepDefinition,
} from '@enterprise-platform/contracts-procedure-engine';
import { addStepToBranch, branchLetters, flowRowInfo, insertTrunkStep, moveTrunkStep } from './flow-edit';

const step = (id: string, order: number): ProcedureStepDefinition => ({
  id,
  key: id.toUpperCase(),
  order,
  name: id,
  assignments: [],
});

const toInput = (item: ProcedureStepDefinition): CreateProcedureStepInput => ({
  key: item.key,
  order: item.order,
  name: item.name,
  assignments: [],
});

/** Giống quy trình Thanh lý hợp đồng: 1 bước lập, 3 nhánh (3 bước, 2 bước, 1 bước), rồi bước hợp. */
function definition(): ProcedureDefinition {
  return {
    id: 'def',
    code: 'THANH-LY',
    name: 'Thanh lý',
    kind: 'process',
    status: 'draft',
    steps: ['lap', 'a1', 'a2', 'a3', 'b1', 'b2', 'c1', 'ky'].map((id, index) => step(id, index + 1)),
    gateways: [
      {
        id: 'g1',
        key: 'G1',
        name: 'Theo công nợ',
        type: 'exclusive',
        afterStepId: 'lap',
        branches: [
          { id: 'n1', key: 'N1', label: 'Còn nợ trên 100tr', isDefault: false, stepIds: ['a1', 'a2', 'a3'] },
          { id: 'n2', key: 'N2', label: 'Còn nợ', isDefault: false, stepIds: ['b1', 'b2'] },
          { id: 'n3', key: 'N3', label: 'Không công nợ', isDefault: true, stepIds: ['c1'] },
        ],
      },
    ],
  } as unknown as ProcedureDefinition;
}

describe('flowRowInfo — số hiển thị', () => {
  it('trục chính đếm liên tục bỏ qua bước trong nhánh; bước nhánh là chữ + vị trí', () => {
    const info = flowRowInfo(definition());
    const labels = ['lap', 'a1', 'a2', 'a3', 'b1', 'b2', 'c1', 'ky'].map((id) => info.get(id)?.label);
    expect(labels).toEqual(['1', 'A1', 'A2', 'A3', 'B1', 'B2', 'C1', '2']);
  });

  it('đánh dấu bước cuối của mỗi nhánh', () => {
    const info = flowRowInfo(definition());
    expect(['a3', 'b2', 'c1'].every((id) => info.get(id)?.branch?.isLast)).toBe(true);
    expect(info.get('a1')?.branch?.isLast).toBe(false);
  });

  it('chữ nhánh chạy tiếp qua điểm rẽ nhánh thứ hai', () => {
    const base = definition();
    const second = {
      ...base,
      steps: [...base.steps, step('d1', 9), step('e1', 10), step('ket', 11)],
      gateways: [
        ...(base.gateways ?? []),
        {
          id: 'g2',
          key: 'G2',
          name: 'Theo hình thức',
          type: 'exclusive' as const,
          afterStepId: 'ky',
          branches: [
            { id: 'm1', key: 'M1', label: 'Online', isDefault: false, stepIds: ['d1'] },
            { id: 'm2', key: 'M2', label: 'Ngược lại', isDefault: true, stepIds: ['e1'] },
          ],
        },
      ],
    } as ProcedureDefinition;
    expect([...branchLetters(second).values()]).toEqual(['A', 'B', 'C', 'D', 'E']);
    expect(flowRowInfo(second).get('ket')?.label).toBe('3');
  });
});

describe('addStepToBranch', () => {
  it('thêm bước vào cuối nhánh, tham chiếu bằng key, order vẫn liền mạch theo cấu trúc', () => {
    const change = addStepToBranch(definition(), { gatewayId: 'g1', branchId: 'n2' }, 'Kế toán xác nhận', toInput);
    const added = change.steps.find((item) => item.name === 'Kế toán xác nhận');
    expect(added).toBeDefined();
    expect(change.gateways[0].branches[1].stepIds).toEqual(['b1', 'b2', added?.key]);
    const orderOf = (key: string) => change.steps.find((item) => item.key === key)?.order;
    expect(orderOf(added?.key ?? '')).toBe((orderOf('B2') ?? 0) + 1);
    expect(orderOf('KY')).toBe(change.steps.length);
  });

  it('thêm được vào nhánh rỗng', () => {
    const base = definition();
    const empty = {
      ...base,
      gateways: base.gateways?.map((gateway) => ({
        ...gateway,
        branches: gateway.branches.map((branch) => (branch.id === 'n3' ? { ...branch, stepIds: [] } : branch)),
      })),
    } as ProcedureDefinition;
    const change = addStepToBranch(empty, { gatewayId: 'g1', branchId: 'n3' }, 'Bước C1', toInput);
    expect(change.gateways[0].branches[2].stepIds).toHaveLength(1);
  });
});

/** Quy trình tuyến tính 5 bước, không rẽ nhánh: để thử chèn "giữa bước 3 và 4". */
function linear(): ProcedureDefinition {
  return {
    id: 'def',
    code: 'TT',
    name: 'Tuyến tính',
    kind: 'process',
    status: 'draft',
    steps: ['b1', 'b2', 'b3', 'b4', 'b5'].map((id, index) => step(id, index + 1)),
    gateways: [],
  } as unknown as ProcedureDefinition;
}

const keysInOrder = (steps: readonly CreateProcedureStepInput[]) =>
  [...steps].sort((left, right) => left.order - right.order).map((item) => item.key);

describe('insertTrunkStep — kéo "Thêm bước" thả vào giữa', () => {
  it('chèn giữa bước 3 và 4: bước mới đứng thứ 4, order đánh lại liền mạch', () => {
    const change = insertTrunkStep(linear(), 'b4', 'Bước mới', toInput);
    expect(keysInOrder(change?.steps ?? [])).toEqual(['B1', 'B2', 'B3', 'B6', 'B4', 'B5']);
    expect(change?.steps.map((item) => item.order).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(change?.steps.find((item) => item.key === 'B6')?.name).toBe('Bước mới');
  });

  it('chèn trước bước đầu và xuống cuối (null)', () => {
    expect(keysInOrder(insertTrunkStep(linear(), 'b1', 'Đầu', toInput)?.steps ?? [])).toEqual(['B6', 'B1', 'B2', 'B3', 'B4', 'B5']);
    expect(keysInOrder(insertTrunkStep(linear(), null, 'Cuối', toInput)?.steps ?? [])).toEqual(['B1', 'B2', 'B3', 'B4', 'B5', 'B6']);
  });

  it('có điểm rẽ nhánh: chèn trước bước hợp thì nằm sau toàn bộ các nhánh, nhánh giữ nguyên', () => {
    const change = insertTrunkStep(definition(), 'ky', 'Duyệt thêm', toInput);
    expect(keysInOrder(change?.steps ?? [])).toEqual(['LAP', 'A1', 'A2', 'A3', 'B1', 'B2', 'C1', 'B9', 'KY']);
    expect(change?.gateways[0]?.branches.map((branch) => branch.stepIds)).toEqual([
      ['a1', 'a2', 'a3'],
      ['b1', 'b2'],
      ['c1'],
    ]);
  });

  it('đích là bước trong nhánh hoặc bước không có: không chèn', () => {
    expect(insertTrunkStep(definition(), 'a2', 'x', toInput)).toBeUndefined();
    expect(insertTrunkStep(linear(), 'khong-co', 'x', toInput)).toBeUndefined();
  });
});

describe('moveTrunkStep — kéo đổi chỗ bước', () => {
  it('kéo bước 5 lên trước bước 3', () => {
    const change = moveTrunkStep(linear(), 'b5', 'b3', toInput);
    expect(keysInOrder(change?.steps ?? [])).toEqual(['B1', 'B2', 'B5', 'B3', 'B4']);
  });

  it('kéo bước 2 xuống cuối (null)', () => {
    expect(keysInOrder(moveTrunkStep(linear(), 'b2', null, toInput)?.steps ?? [])).toEqual(['B1', 'B3', 'B4', 'B5', 'B2']);
  });

  it('không đổi gì: thả lên chính nó, thả ngay trước bước liền sau, bước cuối thả xuống cuối', () => {
    expect(moveTrunkStep(linear(), 'b3', 'b3', toInput)).toBeUndefined();
    expect(moveTrunkStep(linear(), 'b3', 'b4', toInput)).toBeUndefined();
    expect(moveTrunkStep(linear(), 'b5', null, toInput)).toBeUndefined();
  });

  it('bước đặt gateway đi cùng các nhánh khi kéo; không kéo bước nhánh, không thả vào nhánh', () => {
    const change = moveTrunkStep(definition(), 'lap', null, toInput);
    expect(keysInOrder(change?.steps ?? [])).toEqual(['KY', 'LAP', 'A1', 'A2', 'A3', 'B1', 'B2', 'C1']);
    expect(moveTrunkStep(definition(), 'a1', 'ky', toInput)).toBeUndefined();
    expect(moveTrunkStep(definition(), 'ky', 'a2', toInput)).toBeUndefined();
  });
});
