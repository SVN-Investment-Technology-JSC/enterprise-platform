/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { HrmEmployeeProfile } from '@enterprise-platform/contracts-hrm';
import { EmployeeDetailDialog } from './employee-detail-dialog';

let mockGranted: string[] = [];
const mockHrmFetch = jest.fn();

jest.mock('../hrm-permissions', () => ({
  useHrmPermissions: () => ({ can: (permission: string) => mockGranted.includes(permission) }),
}));
jest.mock('../hrm-api', () => {
  const actual = jest.requireActual('../hrm-api');
  return { ...actual, hrmFetch: (path: string) => mockHrmFetch(path) };
});
jest.mock('../hrm-personnel-decisions-api', () => ({
  quickAssignPosition: jest.fn(),
  useAppointmentContext: () => ({ data: null, loading: false, error: '', reload: jest.fn() }),
}));
jest.mock('./hrm-profile-documents-panel', () => ({ HrmProfileDocumentsPanel: () => null }));
jest.mock('./hrm-family-panel', () => ({ HrmFamilyPanel: () => null }));
jest.mock('./hrm-contract-panel', () => ({ HrmContractPanel: () => null }));
jest.mock('./hrm-custody-panel', () => ({ HrmCustodyPanel: () => null }));
jest.mock('./current-manager-line', () => ({ CurrentManagerLine: () => null }));

const EMPLOYEE_ID = '11111111-1111-4111-8111-111111111111';
const employee = {
  employeeId: EMPLOYEE_ID,
  employeeCode: 'NV001',
  fullName: 'Nguyễn Văn An',
  employmentStatus: 'OFFICIAL',
  dependents: [],
  contracts: [],
} as unknown as HrmEmployeeProfile;

const events = [
  {
    id: 'd1',
    source: 'DECISION',
    kind: 'PROMOTE',
    title: 'Thăng chức',
    effectiveDate: '2026-12-01',
    endDate: null,
    positionName: 'Trưởng nhóm',
    unitName: 'Phòng Kỹ thuật',
    reference: 'QDNS-2026-0001',
    note: null,
    status: 'APPLIED',
    issueDate: '2026-11-25',
    effectiveTo: null,
  },
];

function renderDrawer() {
  return render(
    <EmployeeDetailDialog
      employee={employee}
      open
      onOpenChange={jest.fn()}
      canSensitive={false}
      onDependentsChanged={jest.fn()}
      onContractsChanged={jest.fn()}
    />,
  );
}

beforeEach(() => {
  mockHrmFetch.mockReset().mockImplementation(async (path: string) =>
    path.startsWith(`/employees/${EMPLOYEE_ID}/career-events`) ? { data: events } : { data: [] },
  );
});

const careerCalls = () => mockHrmFetch.mock.calls.filter(([path]) => String(path).includes('career-events'));

describe('tab Quá trình công tác trong hồ sơ nhân viên', () => {
  it('không có quyền xem quá trình công tác: không có tab, không gọi API', () => {
    mockGranted = ['hrm.employee.manage'];
    renderDrawer();
    expect(screen.queryByRole('tab', { name: 'Quá trình công tác' })).toBeNull();
    expect(careerCalls()).toHaveLength(0);
  });

  it('hrm.career.read: có tab; chỉ tải khi mở tab, kèm quyết định chờ hiệu lực và mốc lương', async () => {
    mockGranted = ['hrm.career.read'];
    renderDrawer();
    expect(careerCalls()).toHaveLength(0);
    fireEvent.click(screen.getByRole('tab', { name: 'Quá trình công tác' }));
    expect(await screen.findByText(/Thăng chức: Trưởng nhóm/)).toBeTruthy();
    expect(screen.getByText('Ngày ban hành: 25/11/2026')).toBeTruthy();
    expect(careerCalls()[0][0]).toBe(`/employees/${EMPLOYEE_ID}/career-events?include=pending,salary`);
  });

  it('chỉ hrm.career.read.unit: hiện tab khi máy chủ cho xem (nhân viên thuộc cấp)', async () => {
    mockGranted = ['hrm.career.read.unit'];
    renderDrawer();
    expect(await screen.findByRole('tab', { name: 'Quá trình công tác' })).toBeTruthy();
  });

  it('chỉ hrm.career.read.unit: nhân viên ngoài phạm vi (403) thì không hiện tab', async () => {
    mockGranted = ['hrm.career.read.unit'];
    const { HrmApiError } = jest.requireActual('../hrm-api');
    mockHrmFetch.mockImplementation(async (path: string) => {
      if (String(path).includes('career-events')) throw new HrmApiError('Không có quyền', 403);
      return { data: [] };
    });
    renderDrawer();
    await waitFor(() => expect(careerCalls()).toHaveLength(1));
    expect(screen.queryByRole('tab', { name: 'Quá trình công tác' })).toBeNull();
  });
});
