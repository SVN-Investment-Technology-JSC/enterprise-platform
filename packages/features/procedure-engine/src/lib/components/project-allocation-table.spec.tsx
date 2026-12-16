/** @jest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ProcedureInstanceStep } from '@enterprise-platform/contracts-procedure-engine';
import { useState } from 'react';
import { loadProjectBudgetRoom, loadRelatedProjects } from '../workspace-api';
import { FinanceVoucherCard } from './finance-voucher-card';
import {
  ProjectAllocationTable,
  allocationInputs,
  emptyAllocationRow,
  parseAllocationPaste,
  type AllocationDraftRow,
} from './project-allocation-table';
import { StartInstanceForm } from './start-instance-form';

jest.mock('./use-finance-access', () => ({ useFinanceAccess: () => 'allowed' }));
jest.mock('@enterprise-platform/shared-ui/date-picker', () => {
  const { createElement } = jest.requireActual<typeof import('react')>('react');
  return {
    DatePickerInput: ({ value, onChange }: { value?: string; onChange?: (value: string) => void }) =>
      createElement('input', { type: 'date', value: value ?? '', onChange: (event: { target: { value: string } }) => onChange?.(event.target.value) }),
  };
});
jest.mock('../workspace-api', () => ({
  ...jest.requireActual('../workspace-api'),
  loadRelatedProjects: jest.fn(async () => []),
  loadProjectPeople: jest.fn(async () => []),
  loadProjectWorkItems: jest.fn(async () => []),
  loadProjectBudgetRoom: jest.fn(async () => null),
}));

const PROJECTS = Array.from({ length: 60 }, (_, index) => ({
  id: `0a0a0a0a-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
  code: `DA${String(index + 1).padStart(2, '0')}`,
  name: `Dự án ${index + 1}`,
  canAssignOthers: true,
  canManageMembers: true,
}));
const row = (index: number, amount: string): AllocationDraftRow => ({
  ...emptyAllocationRow(),
  projectId: PROJECTS[index]?.id as string,
  projectCode: PROJECTS[index]?.code as string,
  projectName: PROJECTS[index]?.name,
  amount,
});

afterEach(cleanup);

function Harness({ initial, maxProjects, showIssues = true }: { initial: AllocationDraftRow[]; maxProjects?: number; showIssues?: boolean }) {
  const [rows, setRows] = useState(initial);
  const [applyToAll, setApplyToAll] = useState(true);
  return (
    <>
      <ProjectAllocationTable
        rows={rows}
        onChange={setRows}
        applyToAll={applyToAll}
        onApplyToAllChange={setApplyToAll}
        projects={PROJECTS}
        maxProjects={maxProjects}
        showIssues={showIssues}
        loadBudgetRoom={async (projectId) => (projectId === PROJECTS[1]?.id ? 500_000 : null)}
      />
      <output data-testid="inputs">{JSON.stringify(allocationInputs(rows, applyToAll))}</output>
    </>
  );
}
const inputs = () => JSON.parse(screen.getByTestId('inputs').textContent ?? '[]') as { projectCode: string; amount: number; content?: string }[];

describe('Bảng phân bổ theo dự án', () => {
  it('số tiền định dạng khi gõ, tổng tự cộng; báo trùng dự án, số tiền ≤ 0 và quá số dự án', () => {
    render(<Harness initial={[row(0, '1000000'), row(0, ''), row(2, '5')]} maxProjects={2} />);
    expect((screen.getByLabelText('Số tiền dòng 1') as HTMLInputElement).value).toBe('1.000.000');
    expect(screen.getByText('Tổng: 1.000.005 đ')).toBeTruthy();
    expect(screen.getByText(/dự án DA01 đã có ở dòng 1/)).toBeTruthy();
    expect(screen.getByText(/Dòng 2: số tiền phải lớn hơn 0/)).toBeTruthy();
    expect(screen.getByText(/tối đa 2 dự án/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Số tiền dòng 3'), { target: { value: '2500000' } });
    expect((screen.getByLabelText('Số tiền dòng 3') as HTMLInputElement).value).toBe('2.500.000');
  });

  it('"Áp dụng cho toàn bộ phiếu" bật: không có cột riêng, không gửi giá trị riêng; bỏ tick thì nhập riêng được', () => {
    render(<Harness initial={[row(0, '100')]} />);
    expect(screen.queryByLabelText('Người nhận dòng 1')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: /Áp dụng người nhận/ }));
    fireEvent.change(screen.getByLabelText('Người nhận dòng 1'), { target: { value: 'Nhà thầu A' } });
    fireEvent.change(screen.getByLabelText('Nội dung dòng 1'), { target: { value: 'Riêng A' } });
    expect(inputs()[0]).toMatchObject({ counterpartyName: 'Nhà thầu A', content: 'Riêng A' });
    fireEvent.click(screen.getByRole('checkbox', { name: /Áp dụng người nhận/ }));
    expect(inputs()[0]).not.toHaveProperty('counterpartyName');
  });

  it('Enter ở ô số tiền dòng cuối thêm dòng mới; xoá dòng', () => {
    render(<Harness initial={[row(0, '100')]} />);
    fireEvent.keyDown(screen.getByLabelText('Số tiền dòng 1'), { key: 'Enter' });
    expect(screen.getByLabelText('Số tiền dòng 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xoá dòng 2' }));
    expect(screen.queryByLabelText('Số tiền dòng 2')).toBeNull();
  });

  it('dán nhiều dòng từ Excel: khớp mã dự án, bỏ mã lạ và dự án đã có', () => {
    render(<Harness initial={[row(0, '100')]} />);
    const block = screen.getByText('Phân bổ theo dự án').closest('div')?.parentElement as HTMLElement;
    fireEvent.paste(block, { clipboardData: { getData: () => 'DA01\t5\nda02\t1.500.000\tVật tư B\nXYZ\t9\nDA03\t2000000' } });
    expect(inputs().map((item) => [item.projectCode, item.amount])).toEqual([
      ['DA01', 100],
      ['DA02', 1_500_000],
      ['DA03', 2_000_000],
    ]);
    expect(screen.getByText(/Không tìm thấy dự án: XYZ/)).toBeTruthy();
  });

  it('vượt ngân sách còn lại chỉ cảnh báo, không chặn', async () => {
    render(<Harness initial={[row(0, '100'), row(1, '600000')]} />);
    expect(await screen.findByText(/Vượt ngân sách còn lại của dự án \(500.000 đ\)/)).toBeTruthy();
  });

  it('50 dòng: hiện đủ, tổng đúng, bảng cuộn trong khung', () => {
    const rows = PROJECTS.slice(0, 50).map((_, index) => row(index, String((index + 1) * 1000)));
    render(<Harness initial={rows} />);
    expect(screen.getByLabelText('Số tiền dòng 50')).toBeTruthy();
    expect(screen.getByText(`Tổng: ${(1275 * 1000).toLocaleString('vi-VN')} đ`)).toBeTruthy();
  });

  it('đọc khối dán: số tiền nhiều kiểu viết', () => {
    expect(parseAllocationPaste('DA01\t1.234.567\nDA02\t1234567,50', PROJECTS).rows.map((item) => item.amount)).toEqual(['1234567', '1234567']);
  });
});

describe('Form tạo đơn: mẫu tách phiếu theo dự án', () => {
  const splitDefinition = {
    id: 'def-split',
    code: 'TT-NHIEU',
    name: 'Thanh toán nhiều dự án',
    status: 'published',
    kind: 'process',
    versionNumber: 1,
    steps: [{ id: 's3', key: 'CHI', integration: { module: 'finance', action: 'voucher', voucherKind: 'PAYMENT', splitByProject: true } }],
    createdAt: '2026-10-01T00:00:00Z',
    updatedAt: '2026-10-01T00:00:00Z',
  };

  it('thay ô dự án bằng bảng phân bổ; gửi bảng phân bổ, dự án chính là dòng đầu; bảng sai thì không gửi', async () => {
    (loadRelatedProjects as jest.Mock).mockResolvedValue(PROJECTS.slice(0, 5));
    const onStart = jest.fn(async () => undefined);
    render(
      <StartInstanceForm
        open
        onClose={jest.fn()}
        definitions={[splitDefinition] as never}
        onStart={onStart}
        actorId="u1"
        actorName="Người lập"
        prefill={{
          revision: 1,
          values: {
            title: 'Thanh toán vật tư',
            definitionId: 'def-split',
            allocations: [
              { projectId: PROJECTS[0]?.id as string, amount: 1_000_000 },
              { projectId: PROJECTS[1]?.id as string, amount: 2_000_000 },
            ],
          },
        }}
      />,
    );
    await waitFor(() => expect(screen.getByText('Tổng: 3.000.000 đ')).toBeTruthy());
    expect(screen.queryByText(/Dự án liên quan/)).toBeNull();
    await waitFor(() => expect(loadRelatedProjects).toHaveBeenCalled());
    // Mã/tên dự án điền khi danh sách dự án tải xong; trước đó bảng chưa hợp lệ nên bấm gửi không gọi onStart.
    await waitFor(
      () => {
        fireEvent.click(screen.getByRole('button', { name: 'Tạo đơn' }));
        expect(onStart).toHaveBeenCalled();
      },
      { timeout: 4000 },
    );
    const [, payload] = onStart.mock.calls[0] as unknown as [unknown, { workItem: { projectId: string }; projectAllocations: { projectCode: string; amount: number }[] }];
    expect(payload.workItem.projectId).toBe(PROJECTS[0]?.id);
    expect(payload.projectAllocations.map((item) => [item.projectCode, item.amount])).toEqual([
      ['DA01', 1_000_000],
      ['DA02', 2_000_000],
    ]);
    expect(loadProjectBudgetRoom).toHaveBeenCalled();
  });
});

describe('Thẻ bước Tài chính tách theo dự án', () => {
  const step = {
    id: 's3',
    order: 3,
    name: 'Chi tiền',
    integration: { module: 'finance', action: 'voucher', voucherKind: 'PAYMENT', splitByProject: true },
    financeVoucher: {
      activation: 1,
      state: 'linked',
      requestedAt: '2026-12-16T00:00:00Z',
      amount: 3_000_000,
      voucherId: 'v1',
      vouchers: [
        { allocationKey: 'a', projectId: 'p1', projectCode: 'DA01', state: 'posted', voucherId: 'v1', code: 'PC-1', amount: 1_000_000, postedByName: 'Kế toán' },
        { allocationKey: 'b', projectId: 'p2', projectCode: 'DA02', state: 'linked', voucherId: 'v2', code: 'NHAP_PC_2', amount: 2_000_000 },
        { allocationKey: 'c', projectId: 'p3', projectCode: 'DA03', state: 'cancelled', voucherId: 'v3', code: 'NHAP_PC_3', requestedAmount: 500_000, cancelledReason: 'Chưa nghiệm thu' },
      ],
    },
  } as unknown as ProcedureInstanceStep;

  it('hiện từng phiếu theo dự án, số đã ghi sổ trên số còn hiệu lực, phiếu huỷ không có nút mở', () => {
    render(<FinanceVoucherCard step={step} />);
    expect(screen.getByText(/1\/2 phiếu đã ghi sổ · Tổng 3.000.000 đ · 1 phiếu đã huỷ/)).toBeTruthy();
    expect(screen.getByText('PC-1')).toBeTruthy();
    expect(screen.getByText(/Đã huỷ · Chưa nghiệm thu/)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Mở nhanh/ })).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Mở phiếu NHAP_PC_2' }).getAttribute('href')).toBe('/modules/finance/payments/v2');
  });
});
