/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ProcedureInstance } from '@enterprise-platform/contracts-procedure-engine';
import * as api from '../procedure-api';
import { ProcedureInstanceDrawer, caseTurnNotice } from './procedure-instance-drawer';

jest.mock('../organization-api', () => ({ loadOrganization: jest.fn(async () => undefined) }));
jest.mock('../procedure-api', () => ({
  applyProcedureAction: jest.fn(),
  cancelProcedureSubtask: jest.fn(),
  completeProcedureSubtask: jest.fn(),
  deleteProcedureInstance: jest.fn(),
  loadAssetCatalog: jest.fn(async () => []),
  loadMaterialCatalog: jest.fn(async () => []),
  loadProcedureAttachments: jest.fn(),
  loadProcedureInstance: jest.fn(),
  loadProcedureWorkspace: jest.fn(),
  postProcedureComment: jest.fn(),
  recheckStepMaterials: jest.fn(),
  relinkProcedureWorkspace: jest.fn(),
  requestProcedureMaterials: jest.fn(),
  reverseProcedureInstance: jest.fn(),
  saveProcedureAttributeValues: jest.fn(),
  setProcedureInstanceAsset: jest.fn(),
  setProcedureSubtasks: jest.fn(),
  uploadProcedureAttachment: jest.fn(),
}));

// Bảng hồ sơ thật rất nặng; test này chỉ kiểm cách drawer nối dữ liệu và thao tác vào nó.
const boardProps: { current?: Record<string, any> } = {};
jest.mock('./workspace-board', () => ({
  WorkspaceBoard: (props: Record<string, any>) => {
    boardProps.current = props;
    return <div data-testid="board">{props.instances.map((item: ProcedureInstance) => item.code).join(',')}</div>;
  },
}));

const mocked = api as jest.Mocked<typeof api>;
const instance = (extra: Partial<ProcedureInstance> = {}) =>
  ({ id: 'i1', code: 'PROC-1', title: 'Mua vật tư', status: 'running', steps: [], activity: [], ...extra }) as unknown as ProcedureInstance;
const actor = { id: 'u1', name: 'Quyền' };

beforeEach(() => {
  jest.clearAllMocks();
  boardProps.current = undefined;
  mocked.loadProcedureInstance.mockResolvedValue(instance());
  mocked.loadProcedureAttachments.mockResolvedValue([]);
  mocked.loadProcedureWorkspace.mockResolvedValue({
    definitions: [
      { id: 'd1', status: 'published', name: 'Mua sắm' },
      { id: 'd2', status: 'draft', name: 'Nháp' },
    ],
  } as never);
  mocked.applyProcedureAction.mockResolvedValue(instance());
});

const open = async (props: Partial<Parameters<typeof ProcedureInstanceDrawer>[0]> = {}) => {
  const onClose = jest.fn();
  const onChanged = jest.fn();
  render(<ProcedureInstanceDrawer instanceId="i1" actor={actor} onClose={onClose} onChanged={onChanged} {...props} />);
  await screen.findByTestId('board');
  return { onClose, onChanged };
};

describe('ProcedureInstanceDrawer', () => {
  it('nạp đúng hồ sơ và đưa vào bảng ở chế độ nhúng, kèm người đang đăng nhập', async () => {
    await open();
    expect(mocked.loadProcedureInstance).toHaveBeenCalledWith('i1');
    expect(mocked.loadProcedureAttachments).toHaveBeenCalledWith('i1');
    expect(screen.getByTestId('board').textContent).toBe('PROC-1');
    expect(boardProps.current).toMatchObject({
      embedded: true,
      actorId: 'u1',
      actorName: 'Quyền',
      canCreateInstances: false,
      initialInstanceId: 'i1',
    });
    expect(screen.getByRole('dialog', { name: 'Xử lý hồ sơ PROC-1' })).toBeTruthy();
  });

  it('báo lỗi khi không tải được hồ sơ', async () => {
    mocked.loadProcedureInstance.mockRejectedValue(new Error('Bạn không còn là người tham gia hồ sơ.'));
    render(<ProcedureInstanceDrawer instanceId="i1" actor={actor} onClose={jest.fn()} />);
    expect((await screen.findByRole('alert')).textContent).toContain('không còn là người tham gia');
    expect(screen.getByText('Không mở được hồ sơ này.')).toBeTruthy();
    expect(screen.queryByTestId('board')).toBeNull();
  });

  it.each(['approve', 'complete', 'reject', 'return', 'cancel'] as const)(
    'thao tác "%s" xong thì báo màn gọi tải lại và đóng drawer',
    async (action) => {
      const { onClose, onChanged } = await open();
      await act(async () => {
        await boardProps.current?.onAction('i1', action, 'ok', 'step-1', { amount: 1 });
      });
      expect(mocked.applyProcedureAction).toHaveBeenCalledWith('i1', action, 'ok', 'step-1', { amount: 1 });
      expect(onChanged).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
    },
  );

  it('trao đổi thì drawer ở lại và không coi là đổi hồ sơ', async () => {
    const { onClose, onChanged } = await open();
    await act(async () => {
      await boardProps.current?.onAction('i1', 'comment', 'Đã xem');
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('thao tác lỗi thì hiện lỗi, drawer ở lại và không báo đổi hồ sơ', async () => {
    mocked.applyProcedureAction.mockRejectedValue(new Error('Hồ sơ đã được người khác xử lý.'));
    const { onClose, onChanged } = await open();
    await act(async () => {
      await boardProps.current?.onAction('i1', 'approve');
    });
    expect((await screen.findByRole('alert')).textContent).toContain('đã được người khác xử lý');
    expect(onClose).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('trao đổi, tải tệp, lưu thuộc tính đi qua đúng API của Quy trình rồi nạp lại hồ sơ', async () => {
    await open();
    const file = new File(['x'], 'bao-gia.pdf', { type: 'application/pdf' });
    mocked.loadProcedureInstance.mockClear();
    await act(async () => {
      boardProps.current?.onSendComment('i1', 'Xin chào', ['u2'], 'c1');
      void boardProps.current?.onUploadFile('i1', file);
      boardProps.current?.onSupplementFile('i1', file);
      await boardProps.current?.onSaveAttributes('i1', { amount: 5 });
    });
    await waitFor(() => expect(mocked.loadProcedureInstance).toHaveBeenCalled());
    expect(mocked.postProcedureComment).toHaveBeenCalledWith('i1', 'Xin chào', ['u2'], 'c1');
    expect(mocked.uploadProcedureAttachment).toHaveBeenCalledWith('i1', file);
    expect(mocked.uploadProcedureAttachment).toHaveBeenCalledWith('i1', file, undefined, true);
    expect(mocked.saveProcedureAttributeValues).toHaveBeenCalledWith('i1', { amount: 5 });
  });

  it('xoá đơn thì đóng drawer và báo màn gọi', async () => {
    const { onClose, onChanged } = await open();
    await act(async () => {
      await boardProps.current?.onDeleteInstance('i1', 'Nhập nhầm');
    });
    expect(mocked.deleteProcedureInstance).toHaveBeenCalledWith('i1', 'Nhập nhầm');
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('nút huỷ hiệu lực theo quyền máy chủ tính (`authorization.canReverse`), không suy từ quyền override', async () => {
    mocked.loadProcedureInstance.mockResolvedValue(
      instance({ authorization: { canReverse: true } as ProcedureInstance['authorization'] }),
    );
    await open();
    expect(boardProps.current?.canReverse).toBe(true);
  });

  it('có quyền override nhưng máy chủ không cấp huỷ hiệu lực thì không thấy nút', async () => {
    mocked.loadProcedureInstance.mockResolvedValue(
      instance({ authorization: { isOverride: true } as ProcedureInstance['authorization'] }),
    );
    await open();
    expect(boardProps.current?.canReverse).toBe(false);
  });

  it('bấm lớp phủ không đóng drawer (tránh mất dữ liệu đang điền); chỉ nút đóng mới đóng', async () => {
    const { onClose } = await open();
    const backdrop = document.querySelector('[aria-hidden="true"]');
    if (backdrop) fireEvent.click(backdrop);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('thao tác đã ghi thành công nhưng nạp lại hồ sơ lỗi thì vẫn tính là xong: báo đổi, đóng, không báo thất bại', async () => {
    const { onClose, onChanged } = await open();
    mocked.loadProcedureInstance.mockRejectedValue(new Error('Mất mạng'));
    await act(async () => {
      await boardProps.current?.onAction('i1', 'approve');
    });
    expect(mocked.applyProcedureAction).toHaveBeenCalledTimes(1);
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('xin vật tư: có danh sách quy trình đã công bố, báo hồ sơ vừa mở và báo màn ngoài tải lại', async () => {
    mocked.loadProcedureInstance.mockResolvedValue(
      instance({ authorization: { currentRoleStage: 'E', isOverride: false } as ProcedureInstance['authorization'] }),
    );
    mocked.requestProcedureMaterials.mockResolvedValue({
      opened: [{ code: 'MUA-1', definitionName: 'Mua sắm' }],
      instance: instance(),
    } as never);
    const { onChanged } = await open();
    await waitFor(() => expect(boardProps.current?.definitions).toEqual([{ id: 'd1', status: 'published', name: 'Mua sắm' }]));
    await act(async () => {
      boardProps.current?.onRequestMaterials('i1', { subtaskId: 's1' });
    });
    expect((await screen.findByRole('status')).textContent).toContain('MUA-1 (Mua sắm)');
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('tải tệp lỗi thì từ chối để bảng không chạy hành động khi chưa có tệp', async () => {
    mocked.uploadProcedureAttachment.mockRejectedValue(new Error('Hết dung lượng'));
    await open();
    const file = new File(['x'], 'a.pdf');
    let failure: unknown;
    await act(async () => {
      await boardProps.current?.onUploadFile('i1', file).catch((cause: unknown) => (failure = cause));
    });
    expect(failure).toBeInstanceOf(Error);
    expect((await screen.findByRole('alert')).textContent).toContain('Hết dung lượng');
  });

  it('nút đóng đóng drawer', async () => {
    const { onClose } = await open();
    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('ProcedureInstanceDrawer dạng trang (/modules/procedure/desktop/xu-ly của trợ lý)', () => {
  it('không nền mờ, không hộp thoại, không tiêu đề riêng; báo onLoaded khi mở xong', async () => {
    const onLoaded = jest.fn();
    render(<ProcedureInstanceDrawer variant="page" instanceId="i1" actor={actor} onClose={jest.fn()} onLoaded={onLoaded} />);
    await screen.findByTestId('board');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Xử lý hồ sơ' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Xử lý hồ sơ PROC-1' })).toBeTruthy();
    expect(onLoaded).toHaveBeenCalledWith({ instance: expect.objectContaining({ code: 'PROC-1' }) });
  });

  it.each(['approve', 'reject', 'return', 'complete', 'cancel'] as const)('xử lý "%s" xong: gọi onDone, KHÔNG tự đóng', async (action) => {
    const onClose = jest.fn();
    const onDone = jest.fn();
    render(<ProcedureInstanceDrawer variant="page" instanceId="i1" actor={actor} onClose={onClose} onDone={onDone} />);
    await screen.findByTestId('board');
    await act(async () => {
      await boardProps.current?.onAction('i1', action, 'ok');
    });
    expect(onDone).toHaveBeenCalledWith(action);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('trao đổi không phải "xong"; thao tác lỗi không gọi onDone', async () => {
    const onDone = jest.fn();
    render(<ProcedureInstanceDrawer variant="page" instanceId="i1" actor={actor} onClose={jest.fn()} onDone={onDone} />);
    await screen.findByTestId('board');
    await act(async () => {
      await boardProps.current?.onAction('i1', 'comment', 'Đã xem');
    });
    mocked.applyProcedureAction.mockRejectedValueOnce(new Error('Hồ sơ đã được người khác xử lý.'));
    await act(async () => {
      await boardProps.current?.onAction('i1', 'approve', 'ok');
    });
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toMatch(/người khác xử lý/);
  });

  it('xoá hồ sơ: onDone("delete")', async () => {
    const onDone = jest.fn();
    render(<ProcedureInstanceDrawer variant="page" instanceId="i1" actor={actor} onClose={jest.fn()} onDone={onDone} />);
    await screen.findByTestId('board');
    await act(async () => {
      await boardProps.current?.onDeleteInstance('i1', 'nhầm');
    });
    expect(onDone).toHaveBeenCalledWith('delete');
  });

  it('hồ sơ không còn ở bước của người dùng: báo thân thiện, vẫn xem được nội dung', async () => {
    mocked.loadProcedureInstance.mockResolvedValue(instance({ authorization: { availableActions: [], myRoles: [] } } as never));
    render(<ProcedureInstanceDrawer variant="page" instanceId="i1" actor={actor} onClose={jest.fn()} />);
    await screen.findByTestId('board');
    expect(screen.getByRole('status').textContent).toMatch(/không còn chờ bạn xử lý/);
  });

  it('không mở được: một câu ngắn, gọi onLoaded với lỗi', async () => {
    mocked.loadProcedureInstance.mockRejectedValue(new Error('Không tìm thấy hồ sơ.'));
    const onLoaded = jest.fn();
    render(<ProcedureInstanceDrawer variant="page" instanceId="i1" actor={actor} onClose={jest.fn()} onLoaded={onLoaded} />);
    expect((await screen.findByRole('alert')).textContent).toBe('Không tìm thấy hồ sơ.');
    expect(screen.getByText('Không mở được hồ sơ này.')).toBeTruthy();
    expect(onLoaded).toHaveBeenCalledWith({ error: 'Không tìm thấy hồ sơ.' });
  });
});

describe('caseTurnNotice', () => {
  const base = (extra: Record<string, unknown>) => instance(extra as never);
  it('đang có việc (có hành động hoặc được hoàn duyệt): không báo', () => {
    expect(caseTurnNotice(base({ authorization: { availableActions: ['approve'] } }))).toBeNull();
    expect(caseTurnNotice(base({ authorization: { availableActions: [], canWithdraw: true } }))).toBeNull();
  });
  it('đã xong phần mình / chưa tới lượt / người khác đã xử lý', () => {
    expect(caseTurnNotice(base({ authorization: { availableActions: [], currentStepPart: 'done' } }))).toBe('Bạn đã xử lý xong bước này.');
    expect(caseTurnNotice(base({ authorization: { availableActions: [], currentStepPart: 'upcoming' } }))).toBe('Chưa tới lượt bạn.');
    expect(caseTurnNotice(base({ authorization: { availableActions: [] } }))).toBe('Hồ sơ không còn chờ bạn xử lý.');
  });
  it.each([
    ['completed', 'đã hoàn thành'],
    ['rejected', 'đã bị từ chối'],
    ['cancelled', 'đã bị huỷ'],
    ['reversed', 'đã kết thúc'],
  ])('hồ sơ %s: báo "%s"', (status, text) => {
    expect(caseTurnNotice(base({ status, authorization: { availableActions: [] } }))).toContain(text);
  });
});

