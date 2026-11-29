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
  Element.prototype.scrollIntoView = jest.fn();
});
afterEach(() => {
  delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
});

const MESSAGE =
  'Bước “Thực hiện sửa chữa” có 2 đầu việc mẫu của thiết bị nhưng chưa phân rã. ' +
  'Vào Phân rã & Giao việc → Lưu phân rã trước khi hoàn thành.';

function instanceAtE(extra: Partial<ProcedureInstance> = {}): ProcedureInstance {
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
        assignments: [
          {
            id: 'as-e',
            role: 'E',
            subjectType: 'user',
            subjectId: 'u-1',
            subjectLabel: 'Hồ Thọ',
            eTaskSource: 'inventory_asset',
            eTaskConfig: { assetCode: 'MAY-1', taskTemplate: [{ name: 'Tháo vỏ máy' }, { name: 'Lắp lại' }] },
          },
        ],
      },
    ],
    authorization: {
      myRoles: ['E'],
      currentRoleStage: 'E',
      availableActions: ['complete', 'comment'],
      isOverride: false,
      canManageSubtasks: true,
      mySubtaskIds: [],
      currentStepPart: 'act',
      editableAttributeKeys: [],
    },
    ...extra,
  } as unknown as ProcedureInstance;
}

const baseProps = {
  definitions: [],
  canCreateInstances: false,
  actorId: 'u-1',
  onAction: jest.fn(async () => undefined),
  onOpenDefinitions: jest.fn(),
  onStart: jest.fn(async () => undefined),
  onSeedSubtasks: jest.fn(),
  onSetSubtasks: jest.fn(),
  onCompleteSubtask: jest.fn(),
  onCancelSubtask: jest.fn(),
  onUploadEvidence: jest.fn(),
};

function openPanel(instance: ProcedureInstance) {
  render(<WorkspaceBoard {...baseProps} instances={[instance]} />);
  fireEvent.click(screen.getByRole('link', { name: 'Quy trình: Sửa máy nén khí' }));
  const dialog = screen.getByRole('dialog', { name: 'Sửa máy nén khí' });
  return within(dialog).getByRole('region', { name: 'Việc cần làm' });
}

describe('Nút Hoàn tất khi bước có đầu việc mẫu của thiết bị mà chưa phân rã', () => {
  it('vô hiệu hoá nút và hiện lý do ngay, không để bấm rồi mới lỗi', () => {
    const panel = openPanel(instanceAtE());
    const button = within(panel).getByRole('button', { name: 'Hoàn tất' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toBe(MESSAGE);
    expect(within(panel).getByRole('note').textContent).toBe(MESSAGE);
  });

  it('đã lưu phân rã (kể cả đã huỷ hết) thì nút bấm được và không có ghi chú', () => {
    const panel = openPanel(
      instanceAtE({
        subtasks: [
          { id: 'st-1', instanceId: 'inst-1', stepInstanceId: 'step-1', title: 'Việc', order: 1, weight: 100, status: 'cancelled', createdAt: '2026-11-20T02:00:00.000Z' },
        ],
      }),
    );
    expect((within(panel).getByRole('button', { name: 'Hoàn tất' }) as HTMLButtonElement).disabled).toBe(false);
    expect(within(panel).queryByRole('note')).toBeNull();
  });

  it('quản trị override vẫn bấm được nhưng thấy ghi chú về việc bỏ qua phân rã', () => {
    const base = instanceAtE();
    const panel = openPanel({
      ...base,
      authorization: { ...base.authorization!, isOverride: true },
    });
    expect((within(panel).getByRole('button', { name: 'Hoàn tất' }) as HTMLButtonElement).disabled).toBe(false);
    expect(within(panel).getByRole('note').textContent).toContain('Quản trị vẫn có thể bỏ qua');
  });
});
