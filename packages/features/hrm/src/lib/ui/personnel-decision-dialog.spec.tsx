/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { HrmPersonnelDecision } from '@enterprise-platform/contracts-hrm';
import { PersonnelDecisionDialog } from './personnel-decision-dialog';

let mockGranted: string[] = [];
let mockContext: unknown = null;
const mockHrmFetch = jest.fn();
const mockUpdate = jest.fn();

jest.mock('../hrm-permissions', () => ({
  useHrmPermissions: () => ({ can: (permission: string) => mockGranted.includes(permission) }),
}));
jest.mock('../hrm-api', () => ({
  hrmEmployeeOptions: async () => [],
  hrmFetch: (path: string) => mockHrmFetch(path),
}));
jest.mock('../hrm-personnel-decisions-api', () => ({
  createPersonnelDecision: jest.fn(),
  updatePersonnelDecision: (...args: unknown[]) => mockUpdate(...args),
  useAppointmentContext: () => ({ data: mockContext, loading: false, error: '' }),
  useOpenConcurrent: () => ({ data: [], loading: false, error: '' }),
}));
jest.mock('./date-picker-input', () => ({ DatePickerInput: () => null }));
jest.mock('./toast', () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

/** Quyết định có phần lương như máy chủ trả cho người không xem được lương. */
const decision = {
  id: 'd1',
  decisionNo: 'QDNS-2026-0001',
  decisionType: 'DISMISS',
  status: 'RECORDED',
  employeeId: 'e1',
  effectiveDate: '2026-12-01',
  reason: 'Miễn nhiệm theo nguyện vọng',
  managerMode: 'KEEP',
  subordinateMode: 'KEEP',
  salaryChanged: true,
  toBaseSalary: null,
  appliedSteps: {},
  applyAttempts: 0,
  version: 3,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
} as HrmPersonnelDecision;

beforeEach(() => {
  mockContext = null;
  mockUpdate.mockReset().mockResolvedValue(decision);
  mockHrmFetch.mockReset().mockImplementation(async () => ({ data: [] }));
});

describe('form quyết định nhân sự theo quyền xem lương', () => {
  it('không có hrm.salary.read: không hiện phần lương, vẫn lưu được phần khác', async () => {
    mockGranted = ['hrm.appointment.manage'];
    render(<PersonnelDecisionDialog open onOpenChange={jest.fn()} decision={decision} />);
    expect(screen.queryByRole('radio', { name: /Thay đổi lương/ })).toBeNull();
    expect(screen.queryByText('Lương cơ bản')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith('d1', expect.objectContaining({ version: 3 })));
    // Quyền có thể vừa được cấp mà form chưa biết: thân gửi đi không được đụng tới phần lương đã lưu.
    for (const key of ['salaryChanged', 'toBaseSalary'])
      expect(mockUpdate.mock.calls[0][1]).not.toHaveProperty(key);
    expect(mockHrmFetch.mock.calls.map(([path]) => path)).toEqual(['/positions']);
  });

  it('có hrm.salary.read: phần lương như cũ và vẫn phải nhập đủ', async () => {
    mockGranted = ['hrm.appointment.manage', 'hrm.salary.read'];
    render(<PersonnelDecisionDialog open onOpenChange={jest.fn()} decision={decision} />);
    expect(screen.getByRole('radio', { name: /Thay đổi lương/ }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('Lương cơ bản')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Nhập lương cơ bản hợp lệ.');
    expect(mockUpdate).not.toHaveBeenCalled();
    // Lương chỉ theo số: không còn ô ngạch, bậc và không gọi danh mục ngạch lương.
    expect(screen.queryByText(/Ngạch/)).toBeNull();
    expect(mockHrmFetch.mock.calls.map(([path]) => path)).not.toContain('/salary-grades');
  });
});

describe('form quyết định nhân sự: mặc định an toàn', () => {
  it('tạo mới: giữ nguyên lương và chỉ ghi nhận lịch sử là mặc định', () => {
    mockGranted = ['hrm.appointment.manage', 'hrm.salary.read'];
    render(<PersonnelDecisionDialog open onOpenChange={jest.fn()} initialEmployeeId="e1" />);
    expect(screen.getByRole('radio', { name: /Giữ nguyên lương/ }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: /Chỉ ghi nhận vào lịch sử/ }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: /Áp dụng khi đến ngày hiệu lực/ }).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByRole('button', { name: 'Ghi nhận quyết định' })).toBeTruthy();
  });

  it('chọn "Áp dụng" đổi nút lưu thành lập quyết định chờ duyệt; sửa thì không đổi được cách lưu', () => {
    mockGranted = ['hrm.appointment.manage'];
    const view = render(<PersonnelDecisionDialog open onOpenChange={jest.fn()} initialEmployeeId="e1" />);
    fireEvent.click(screen.getByRole('radio', { name: /Áp dụng khi đến ngày hiệu lực/ }));
    expect(screen.getByRole('button', { name: 'Lập quyết định' })).toBeTruthy();
    expect(screen.getByText(/hợp đồng lao động không bị thay đổi/)).toBeTruthy();
    view.unmount();
    render(<PersonnelDecisionDialog open onOpenChange={jest.fn()} decision={decision} />);
    expect((screen.getByRole('radio', { name: /Áp dụng khi đến ngày hiệu lực/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('form quyết định nhân sự: điều chỉnh lương', () => {
  it('mức lương mới và ngày áp dụng; được chọn giữ lương để chỉ đổi phụ cấp; không loại lương, không chức danh', () => {
    mockGranted = ['hrm.appointment.manage', 'hrm.salary.read'];
    const adjust = { ...decision, decisionType: 'SALARY_ADJUST', status: 'DRAFT', toBaseSalary: 20_000_000 } as HrmPersonnelDecision;
    render(<PersonnelDecisionDialog open onOpenChange={jest.fn()} decision={adjust} />);
    expect(screen.getByLabelText('Lương cơ bản mới')).toBeTruthy();
    // Điều chỉnh lương có thể chỉ đổi phụ cấp: mặc định đang chọn "Thay đổi lương".
    expect(screen.getByRole('radio', { name: /Thay đổi lương/ }).getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByText('Loại lương')).toBeNull();
    expect(screen.queryByText('Chức danh mới')).toBeNull();
    expect((screen.getByRole('radio', { name: /Chỉ ghi nhận vào lịch sử/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('form quyết định nhân sự: tăng lương theo %', () => {
  it('có mức hiện tại: nhập % thì lương mới tự tính, không có ô ngạch bậc; chưa có mức hiện tại thì ẩn ô %', () => {
    mockGranted = ['hrm.appointment.manage', 'hrm.salary.read'];
    mockContext = { salary: { baseSalary: 10_000_000, salaryType: 'GROSS' }, hasAccount: true };
    const view = render(<PersonnelDecisionDialog open onOpenChange={jest.fn()} initialEmployeeId="e1" />);
    fireEvent.click(screen.getByRole('radio', { name: /Thay đổi lương/ }));
    expect(screen.queryByText(/Ngạch|Bậc lương/)).toBeNull();
    expect(screen.getByTestId('salary-current').textContent).toContain('10.000.000');
    fireEvent.change(screen.getByLabelText('Tăng theo phần trăm'), { target: { value: '5' } });
    expect((screen.getByLabelText('Lương cơ bản mới') as HTMLInputElement).value).toBe('10.500.000');
    expect((screen.getByLabelText('Tăng thêm số tiền') as HTMLInputElement).value).toBe('500.000');
    view.unmount();
    mockContext = { salary: null, hasAccount: true };
    render(<PersonnelDecisionDialog open onOpenChange={jest.fn()} initialEmployeeId="e1" />);
    fireEvent.click(screen.getByRole('radio', { name: /Thay đổi lương/ }));
    expect(screen.queryByTestId('salary-raise-fields')).toBeNull();
    expect(screen.getByLabelText('Lương cơ bản mới')).toBeTruthy();
  });
});

describe('form quyết định nhân sự: chuẩn 1Office', () => {
  const reward = {
    ...decision,
    decisionType: 'REWARD',
    status: 'DRAFT',
    salaryChanged: false,
    decisionForm: 'CASH',
    payrollMode: 'PAYROLL',
    members: [
      { employeeId: 'e1', employeeName: 'An', amount: 1_000_000 },
      { employeeId: 'e2', employeeName: 'Bình', amount: 500_000 },
    ],
  } as HrmPersonnelDecision;

  it('khen thưởng: chọn nhiều người, mức chung, tổng tiền; không có phần lương hay trước / sau', async () => {
    mockGranted = ['hrm.appointment.manage', 'hrm.salary.read'];
    render(<PersonnelDecisionDialog open onOpenChange={jest.fn()} decision={reward} />);
    expect(screen.getByRole('button', { name: /Người được khen thưởng/ })).toBeTruthy();
    expect(screen.getByLabelText('Mức chung')).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Cộng vào kỳ lương' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('Tổng (2 người)')).toBeTruthy();
    expect(screen.queryByRole('radio', { name: /Thay đổi lương/ })).toBeNull();
    expect(screen.queryByText('Trước / Sau')).toBeNull();
    // Tiền vào kỳ lương: không chỉ ghi nhận được.
    expect((screen.getByRole('radio', { name: /Chỉ ghi nhận vào lịch sử/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));
    await waitFor(() =>
      expect(mockUpdate).toHaveBeenCalledWith(
        'd1',
        expect.objectContaining({
          members: [
            { employeeId: 'e1', amount: 1_000_000 },
            { employeeId: 'e2', amount: 500_000 },
          ],
          payrollMode: 'PAYROLL',
        }),
      ),
    );
  });

  it('chấm dứt HĐLĐ: chọn kiểu chấm dứt, thấy trước / sau nghỉ việc, không có phần lương', () => {
    mockGranted = ['hrm.appointment.manage', 'hrm.salary.read'];
    const termination = { ...decision, decisionType: 'TERMINATION', status: 'DRAFT', salaryChanged: false, decisionForm: 'MUTUAL' } as HrmPersonnelDecision;
    render(<PersonnelDecisionDialog open onOpenChange={jest.fn()} decision={termination} />);
    expect(screen.getByRole('radio', { name: 'Hai bên thoả thuận' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('Nghỉ việc')).toBeTruthy();
    expect(screen.queryByRole('radio', { name: /Thay đổi lương/ })).toBeNull();
    expect(screen.queryByText('Hiệu lực đến (tuỳ chọn)')).toBeNull();
  });

  it('điều chỉnh lương: hiện phụ cấp đang có với mức hiện tại, chỉ gửi dòng sửa', async () => {
    mockGranted = ['hrm.appointment.manage', 'hrm.salary.read'];
    mockContext = {
      employeeId: 'e1',
      hasAccount: true,
      salary: { baseSalary: 10_000_000 },
      allowances: [{ payItemId: 'lunch', name: 'Ăn trưa', amount: 800_000 }],
      allowanceItems: [
        { id: 'lunch', name: 'Ăn trưa' },
        { id: 'phone', name: 'Điện thoại' },
      ],
    };
    const adjust = { ...decision, decisionType: 'SALARY_ADJUST', status: 'DRAFT', salaryChanged: false, toBaseSalary: null } as HrmPersonnelDecision;
    render(<PersonnelDecisionDialog open onOpenChange={jest.fn()} decision={adjust} />);
    expect(screen.getByText('Ăn trưa')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Mức mới của Ăn trưa'), { target: { value: '900.000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));
    await waitFor(() =>
      expect(mockUpdate).toHaveBeenCalledWith('d1', expect.objectContaining({ allowanceChanges: [{ payItemId: 'lunch', amount: 900_000 }] })),
    );
  });
});
