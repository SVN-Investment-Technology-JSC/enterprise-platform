/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { HrmEmploymentContract } from '@enterprise-platform/contracts-hrm';
import { HrmContractPanel } from './hrm-contract-panel';

const mockHrmFetch = jest.fn();
jest.mock('../hrm-permissions', () => ({ useHrmPermissions: () => ({ can: () => true }) }));
jest.mock('../hrm-api', () => ({ hrmFetch: (path: string, init?: RequestInit) => mockHrmFetch(path, init) }));
jest.mock('./date-picker-input', () => ({
  DatePickerInput: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <input aria-label="ngày" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));
jest.mock('./toast', () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock('./button', () => ({
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  Button: ({ permission, ...props }: Record<string, unknown>) => <button type="button" {...props} />,
}));

const parent = {
  id: 'p',
  tenantId: 't',
  employeeId: 'e',
  contractCode: 'HD-01',
  contractType: 'DEFINITE',
  effectiveFrom: '2026-01-01',
  effectiveTo: '2026-12-31',
  status: 'ACTIVE',
  baseSalary: 10_000_000,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
} as HrmEmploymentContract;
const amendment = {
  ...parent,
  id: 'a',
  contractCode: 'HD-01/PL01',
  contractType: 'AMENDMENT',
  parentContractId: 'p',
  effectiveFrom: '2026-03-15',
  amendmentChanges: { kinds: ['SALARY'], salary: { fromBaseSalary: 10_000_000, baseSalary: 12_000_000, allowances: [] } },
} as HrmEmploymentContract;

beforeEach(() => {
  mockHrmFetch.mockReset().mockImplementation(async (path: string) => {
    if (path.endsWith('/amendment-context'))
      return {
        data: {
          contractId: 'p',
          suggestedCode: 'HD-01/PL02',
          contractType: 'DEFINITE',
          effectiveFrom: '2026-01-01',
          effectiveTo: '2026-12-31',
          seesSalary: true,
          canSetSalary: true,
          baseSalary: 12_000_000,
          allowances: [],
          allowanceItems: [],
        },
      };
    if (path.endsWith('/contracts')) return { data: [parent, amendment] };
    return { data: {} };
  });
});

describe('tab Hợp đồng: phụ lục lồng dưới hợp đồng gốc, lập phụ lục theo "Thay đổi gì"', () => {
  it('hiện phụ lục dưới hợp đồng gốc kèm tóm tắt trước → sau', async () => {
    render(<HrmContractPanel employeeId="e" rows={[parent, amendment]} onChanged={jest.fn()} />);
    const timeline = await screen.findByRole('list', { name: 'Phụ lục' });
    expect(within(timeline).getByText('HD-01/PL01')).toBeTruthy();
    expect(within(timeline).getByText('Lương: 10.000.000 → 12.000.000')).toBeTruthy();
    expect(screen.getByText('1 phụ lục')).toBeTruthy();
  });

  it('form chỉ hiện phần được chọn; ký gửi đúng thân request', async () => {
    render(<HrmContractPanel employeeId="e" rows={[parent, amendment]} onChanged={jest.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Lập phụ lục' }));
    expect(await screen.findByPlaceholderText('Tự sinh: HD-01/PL02')).toBeTruthy();
    expect(screen.queryByLabelText('Lương mới')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Thời hạn, loại hợp đồng' }));
    expect(screen.queryByLabelText('Lương mới')).toBeNull();
    const dates = screen.getAllByLabelText('ngày');
    fireEvent.change(dates[dates.length - 1], { target: { value: '2027-12-31' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ký phụ lục' }));
    await waitFor(() =>
      expect(mockHrmFetch).toHaveBeenCalledWith('/contracts/p/amendments', expect.objectContaining({ method: 'POST' })),
    );
    const call = mockHrmFetch.mock.calls.find(([path]) => path === '/contracts/p/amendments')!;
    expect(JSON.parse(call[1].body)).toMatchObject({
      kinds: ['TERM'],
      term: { contractType: null, effectiveTo: '2027-12-31' },
      salary: null,
      status: 'ACTIVE',
      expectedUpdatedAt: parent.updatedAt,
    });
  });
});
