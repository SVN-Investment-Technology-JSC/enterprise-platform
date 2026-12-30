/** @jest-environment jsdom */
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ProcedureInstance } from '@enterprise-platform/contracts-procedure-engine';
import { WorkspaceBoard } from './workspace-board';

jest.mock('@enterprise-platform/shared-ui/date-picker', () => ({ DatePickerInput: () => null }));
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  retainProcedureRoom: () => () => undefined,
}));

class MockResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe() {
    this.callback([{ contentRect: { width: 1400 } } as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
  unobserve = jest.fn();
  disconnect = jest.fn();
}

beforeEach(() => {
  jest.clearAllMocks();
  window.localStorage.clear();
  window.location.hash = '';
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = MockResizeObserver;
  // jsdom không có scrollIntoView; ô chọn có tìm kiếm dùng nó để cuộn tới mục đang chọn.
  Element.prototype.scrollIntoView = jest.fn();
});
afterEach(() => {
  delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
});

/**
 * Hồ sơ ở bước E do Hồ Thọ (u-1) giữ. Nhân viên Khoa (u-khoa) KHÔNG giữ vai RACI nào, chỉ được giao
 * một trong ba đầu việc: server trả `myRoles: []`, `availableActions: []`, `mySubtaskIds` có đúng đầu việc đó
 * và `currentStepPart: 'act'`.
 */
function eStep(authorization: Record<string, unknown>): ProcedureInstance {
  return {
    id: 'inst-1',
    code: 'PR-1',
    title: 'Sửa máy nén khí',
    definitionId: 'def',
    definitionCode: 'PR',
    definitionName: 'Sửa chữa',
    definitionVersion: 1,
    status: 'running',
    initiatedBy: 'u-1',
    startedAt: '2026-11-20T01:00:00.000Z',
    currentStepId: 'step-1',
    activity: [],
    authorization,
    subtasks: [
      { id: 'st-1', instanceId: 'inst-1', stepInstanceId: 'step-1', title: 'Tháo vỏ máy', order: 1, assigneeId: 'u-khoa', assigneeName: 'Nguyễn Đăng Khoa', weight: 50, status: 'open', createdAt: '2026-11-20T02:00:00.000Z' },
      { id: 'st-2', instanceId: 'inst-1', stepInstanceId: 'step-1', title: 'Thay dây curoa', order: 2, assigneeId: 'u-2', assigneeName: 'Trần Văn B', weight: 50, status: 'open', createdAt: '2026-11-20T02:00:00.000Z' },
    ],
    steps: [
      {
        id: 'step-1',
        definitionStepId: 'def-1',
        key: 's1',
        order: 1,
        name: 'Thực hiện sửa chữa',
        status: 'active',
        currentRoleStage: 'E',
        attributes: [],
        assignments: [{ id: 'as-e', role: 'E', subjectType: 'user', subjectId: 'u-1', subjectLabel: 'Hồ Thọ' }],
      },
    ],
  } as unknown as ProcedureInstance;
}

const WORKER = {
  myRoles: [],
  currentRoleStage: 'E',
  availableActions: [],
  isOverride: false,
  canManageSubtasks: false,
  mySubtaskIds: ['st-1'],
  currentStepPart: 'act',
  editableAttributeKeys: [],
};

const baseProps = {
  definitions: [],
  canCreateInstances: false,
  actorId: 'u-khoa',
  onAction: jest.fn(async () => undefined),
  onOpenDefinitions: jest.fn(),
  onStart: jest.fn(async () => undefined),
  onSeedSubtasks: jest.fn(),
  onSetSubtasks: jest.fn(),
  onCompleteSubtask: jest.fn(),
  onCancelSubtask: jest.fn(),
  onUploadEvidence: jest.fn(),
};

describe('Người được giao đầu việc (không giữ vai RACI nào) thấy và tích được việc của mình', () => {
  it('chế độ nhúng: khung việc có phân rã công việc, tích Xong đúng đầu việc của mình', () => {
    render(<WorkspaceBoard {...baseProps} embedded instances={[eStep(WORKER)]} initialInstanceId="inst-1" />);
    expect(screen.queryByText('Bạn không giữ vai ở bước này.')).toBeNull();
    // Người chỉ được giao việc: khung phân rã mở sẵn, không phải bấm "Mở phân rã".
    expect(screen.getByText(/Bạn được giao 1 đầu việc ở bước này, còn 1 chưa xong/)).toBeTruthy();
    expect(screen.getByText('việc của bạn')).toBeTruthy();
    const done = screen.getAllByRole('button', { name: 'Xong' });
    // Chỉ đầu việc của mình có nút Xong; việc của Trần Văn B thì không.
    expect(done).toHaveLength(1);
    fireEvent.click(done[0] as HTMLElement);
    expect(baseProps.onCompleteSubtask).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Đồng ý, đã xong' }));
    expect(baseProps.onCompleteSubtask).toHaveBeenCalledWith('inst-1', 'st-1');
    // Người nhận việc không huỷ / phân rã lại được.
    expect(screen.queryByRole('button', { name: 'Bỏ' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Chỉnh sửa công việc phân rã/ })).toBeNull();
  });

  it('giao diện mới: cửa sổ hồ sơ có phân rã công việc, tích Xong đúng đầu việc của mình', () => {
    render(<WorkspaceBoard {...baseProps} instances={[eStep(WORKER)]} />);
    fireEvent.click(screen.getByRole('link', { name: 'Quy trình: Sửa máy nén khí' }));
    const dialog = screen.getByRole('dialog', { name: 'Sửa máy nén khí' });
    const panel = within(dialog).getByRole('region', { name: 'Việc cần làm' });
    expect(within(panel).queryByText('Bạn không giữ vai ở bước này.')).toBeNull();
    expect(within(panel).getByText('việc của bạn')).toBeTruthy();
    const done = within(panel).getAllByRole('button', { name: 'Xong' });
    expect(done).toHaveLength(1);
    fireEvent.click(done[0] as HTMLElement);
    expect(baseProps.onCompleteSubtask).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Đồng ý, đã xong' }));
    expect(baseProps.onCompleteSubtask).toHaveBeenCalledWith('inst-1', 'st-1');
  });

  it('người không giữ vai và không được giao việc vẫn thấy câu "không giữ vai", không có phân rã', () => {
    render(
      <WorkspaceBoard
        {...baseProps}
        embedded
        instances={[eStep({ ...WORKER, mySubtaskIds: [], currentStepPart: undefined })]}
        initialInstanceId="inst-1"
      />,
    );
    expect(screen.getByText('Bạn không giữ vai ở bước này.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Phân rã công việc \(WBS\)/ })).toBeNull();
  });
});

describe('Vai E chọn người giao việc: bất kỳ nhân viên nào trong tổ chức', () => {
  const E_HOLDER = {
    myRoles: ['E'],
    currentRoleStage: 'E',
    availableActions: ['comment', 'complete'],
    isOverride: false,
    canManageSubtasks: true,
    mySubtaskIds: [],
    editableAttributeKeys: [],
  };
  const organization = {
    units: [
      { id: 'u-vh', name: 'Phòng Vận hành' },
      { id: 'u-kt', name: 'Phòng Kỹ thuật' },
    ],
    positions: [],
    members: [
      { membershipId: 'm1', userId: 'u-1', displayName: 'Hồ Thọ', email: '', unitId: 'u-vh', positionName: 'Trưởng phòng', isHead: true },
      { membershipId: 'm2', userId: 'u-an', displayName: 'Phạm An', email: '', unitId: 'u-vh', isHead: false },
      { membershipId: 'm3', userId: 'u-khoa', displayName: 'Nguyễn Đăng Khoa', email: '', unitId: 'u-kt', positionName: 'Kỹ thuật viên', isHead: false },
    ],
  } as unknown as import('@enterprise-platform/contracts-organization').TenantOrganizationSnapshot;

  it('tìm theo tên ra người khác phòng, ghi đơn vị cạnh tên, chọn xong thì lưu đúng người đó', () => {
    const onSetSubtasks = jest.fn();
    const base = eStep(E_HOLDER);
    const noTasks = {
      ...base,
      subtasks: [],
      steps: [
        {
          ...base.steps[0],
          assignments: [{ id: 'as-e', role: 'E', subjectType: 'organization_unit', subjectId: 'u-vh', subjectLabel: 'Phòng Vận hành' }],
        },
      ],
    } as unknown as ProcedureInstance;
    render(
      <WorkspaceBoard
        {...baseProps}
        actorId="u-1"
        embedded
        organization={organization}
        onSetSubtasks={onSetSubtasks}
        instances={[noTasks]}
        initialInstanceId="inst-1"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Phân rã công việc \(WBS\)/ }));
    fireEvent.click(screen.getByRole('button', { name: /Tự nhập đầu việc/ }));
    const dialog = screen.getByText('Phân rã & Giao việc').closest('div[class]')?.parentElement?.parentElement as HTMLElement;
    const scope = within(dialog ?? document.body);
    fireEvent.change(scope.getByPlaceholderText('Tên đầu việc'), { target: { value: 'Tháo vỏ máy' } });

    const picker = scope.getByPlaceholderText('— Chưa giao cho ai —');
    fireEvent.click(picker);
    // Mở ra thấy cả người khác phòng, người cùng phòng đứng trước; có ghi đơn vị.
    const options = scope.getAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual([
      expect.stringContaining('Hồ Thọ'),
      expect.stringContaining('Phạm An'),
      expect.stringContaining('Nguyễn Đăng Khoa'),
    ]);
    expect(options[0]?.textContent).toContain('Cùng đơn vị');
    expect(options[2]?.textContent).toContain('Phòng Kỹ thuật');
    expect(options[2]?.textContent).not.toContain('Cùng đơn vị');

    // Gõ tên không dấu cũng ra.
    fireEvent.change(picker, { target: { value: 'khoa' } });
    const found = scope.getAllByRole('option');
    expect(found).toHaveLength(1);
    fireEvent.click(found[0] as HTMLElement);

    fireEvent.click(scope.getByRole('button', { name: 'Lưu phân rã' }));
    expect(onSetSubtasks).toHaveBeenCalledWith(
      'inst-1',
      [expect.objectContaining({ title: 'Tháo vỏ máy', weight: 100, assigneeId: 'u-khoa', assigneeName: 'Nguyễn Đăng Khoa' })],
      'parallel',
    );
  });
});
