/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { HrmPersonnelDecision } from '@enterprise-platform/contracts-hrm';
import { PersonnelDecisionDialog } from './personnel-decision-dialog';

let mockGranted: string[] = [];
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
  useAppointmentContext: () => ({ data: null, loading: false, error: '' }),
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
  mockUpdate.mockReset().mockResolvedValue(decision);
  // Như máy chủ: danh mục ngạch lương chỉ mở cho người xem được lương.
  mockHrmFetch.mockReset().mockImplementation(async (path: string) => {
    if (path === '/salary-grades' && !mockGranted.includes('hrm.salary.read')) throw new Error('Không có quyền');
    return { data: [] };
  });
});

describe('form quyết định nhân sự theo quyền xem lương', () => {
  it('không có hrm.salary.read: không hiện phần lương, không hỏi ngạch lương, vẫn lưu được phần khác', async () => {
    mockGranted = ['hrm.appointment.manage'];
    render(<PersonnelDecisionDialog open onOpenChange={jest.fn()} decision={decision} />);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByText('Lương cơ bản')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith('d1', expect.objectContaining({ version: 3 })));
    // Quyền có thể vừa được cấp mà form chưa biết: thân gửi đi không được đụng tới phần lương đã lưu.
    for (const key of ['salaryChanged', 'toSalaryGradeId', 'toSalaryStepId', 'toSalaryType', 'toBaseSalary'])
      expect(mockUpdate.mock.calls[0][1]).not.toHaveProperty(key);
    expect(mockHrmFetch.mock.calls.map(([path]) => path)).toEqual(['/positions']);
  });

  it('có hrm.salary.read: phần lương như cũ và vẫn phải nhập đủ', async () => {
    mockGranted = ['hrm.appointment.manage', 'hrm.salary.read'];
    render(<PersonnelDecisionDialog open onOpenChange={jest.fn()} decision={decision} />);
    expect(screen.getByRole('checkbox')).toBeTruthy();
    expect(screen.getByText('Lương cơ bản')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Nhập lương cơ bản hợp lệ.');
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockHrmFetch.mock.calls.map(([path]) => path)).toContain('/salary-grades');
  });
});
