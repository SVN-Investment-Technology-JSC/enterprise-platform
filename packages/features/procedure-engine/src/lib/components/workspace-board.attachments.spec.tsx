/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ProcedureAttachment, ProcedureInstance } from '@enterprise-platform/contracts-procedure-engine';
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

function instance(id: string, title: string): ProcedureInstance {
  return {
    id,
    code: `PR-${id}`,
    title,
    definitionId: 'def',
    definitionCode: 'PR',
    definitionName: 'Quy trình',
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
        name: 'Bước 1',
        status: 'active',
        currentRoleStage: 'E',
        attributes: [],
        assignments: [],
      },
    ],
    authorization: {
      myRoles: ['E'],
      currentRoleStage: 'E',
      availableActions: ['comment'],
      isOverride: false,
      canManageSubtasks: false,
      mySubtaskIds: [],
      currentStepPart: 'act',
      editableAttributeKeys: [],
    },
  } as unknown as ProcedureInstance;
}

const baseProps = {
  definitions: [],
  canCreateInstances: false,
  actorId: 'u-1',
  onAction: jest.fn(async () => undefined),
  onOpenDefinitions: jest.fn(),
  onStart: jest.fn(async () => undefined),
};

const instances = [instance('inst-1', 'Hồ sơ một'), instance('inst-2', 'Hồ sơ hai'), instance('inst-3', 'Hồ sơ ba')];

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

describe('Tệp đính kèm của bảng hồ sơ', () => {
  it('chỉ nạp tệp của hồ sơ đang mở, không nạp cho cả danh sách', async () => {
    const loadAttachments = jest.fn(async (): Promise<ProcedureAttachment[]> => []);
    render(<WorkspaceBoard {...baseProps} instances={instances} loadAttachments={loadAttachments} />);
    await flush();
    // Dù bảng có tự mở hồ sơ đầu trang hay không, không bao giờ nạp cả 3 hồ sơ.
    expect(loadAttachments.mock.calls.length).toBeLessThanOrEqual(1);
    loadAttachments.mockClear();

    fireEvent.click(screen.getByRole('link', { name: 'Quy trình: Hồ sơ hai' }));
    await flush();
    expect(loadAttachments).toHaveBeenCalledWith('inst-2');
    expect(loadAttachments).not.toHaveBeenCalledWith('inst-3');
  });

  it('màn cha nạp lại sau thao tác (attachmentsRefreshKey đổi) thì nạp lại tệp của hồ sơ đang mở', async () => {
    const loadAttachments = jest.fn(async (): Promise<ProcedureAttachment[]> => []);
    const view = render(
      <WorkspaceBoard {...baseProps} instances={instances} loadAttachments={loadAttachments} attachmentsRefreshKey={0} />,
    );
    fireEvent.click(screen.getByRole('link', { name: 'Quy trình: Hồ sơ một' }));
    await flush();
    loadAttachments.mockClear();

    view.rerender(
      <WorkspaceBoard {...baseProps} instances={instances} loadAttachments={loadAttachments} attachmentsRefreshKey={1} />,
    );
    await flush();
    expect(loadAttachments).toHaveBeenCalledTimes(1);
    expect(loadAttachments).toHaveBeenCalledWith('inst-1');
  });

  it('không có loadAttachments (nhúng, test) thì không lỗi và không nạp', async () => {
    render(<WorkspaceBoard {...baseProps} instances={instances} />);
    fireEvent.click(screen.getByRole('link', { name: 'Quy trình: Hồ sơ một' }));
    await flush();
    expect(screen.getByRole('dialog', { name: 'Hồ sơ một' })).toBeTruthy();
  });

  it('nạp tệp lỗi thì bảng vẫn mở được hồ sơ', async () => {
    const loadAttachments = jest.fn(async (): Promise<ProcedureAttachment[]> => {
      throw new Error('503');
    });
    render(<WorkspaceBoard {...baseProps} instances={instances} loadAttachments={loadAttachments} />);
    fireEvent.click(screen.getByRole('link', { name: 'Quy trình: Hồ sơ một' }));
    await flush();
    expect(screen.getByRole('dialog', { name: 'Hồ sơ một' })).toBeTruthy();
  });
});
