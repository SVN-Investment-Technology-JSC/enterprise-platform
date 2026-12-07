import type { ProjectDeletionCheck } from '@enterprise-platform/contracts-workspace';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DeleteProjectDialog } from './delete-project-dialog';

jest.mock('@enterprise-platform/shared-ui', () => ({ toast: { error: jest.fn(), success: jest.fn() } }));

const project = { id: 'p1', code: 'DA-0001', name: 'THO DEMO' };

const okCheck: ProjectDeletionCheck = {
  projectId: 'p1',
  code: 'DA-0001',
  canDelete: true,
  blockers: [],
  warnings: [{ key: 'finance', message: 'Chưa kiểm tra được phiếu thu/chi.' }],
  workItemCount: 4,
  memberCount: 1,
  documentCount: 0,
};

afterEach(() => cleanup());

function setup(check: ProjectDeletionCheck = okCheck) {
  const loadCheck = jest.fn().mockResolvedValue(check);
  const onConfirm = jest.fn().mockResolvedValue(undefined);
  const onClose = jest.fn();
  render(<DeleteProjectDialog project={project} loadCheck={loadCheck} onConfirm={onConfirm} onClose={onClose} />);
  return { loadCheck, onConfirm, onClose };
}

const deleteButton = () => screen.getByRole('button', { name: 'Xoá dự án' }) as HTMLButtonElement;

describe('DeleteProjectDialog', () => {
  it('nêu hậu quả và cảnh báo; nút xoá khoá tới khi có lý do và gõ đúng mã dự án', async () => {
    const { onConfirm } = setup();
    await screen.findByText(/4 công việc, 0 tài liệu/);
    expect(screen.getByText('Chưa kiểm tra được phiếu thu/chi.')).toBeTruthy();
    expect(deleteButton().disabled).toBe(true);

    fireEvent.change(screen.getByPlaceholderText(/Tạo nhầm dự án/), { target: { value: 'Tạo nhầm' } });
    expect(deleteButton().disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText('DA-0001'), { target: { value: 'da-0001' } });
    expect(deleteButton().disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText('DA-0001'), { target: { value: 'DA-0001' } });
    await waitFor(() => expect(deleteButton().disabled).toBe(false));

    fireEvent.click(deleteButton());
    await waitFor(() =>
      expect(onConfirm).toHaveBeenCalledWith(project, { reason: 'Tạo nhầm', confirmCode: 'DA-0001' }),
    );
  });

  it('còn dữ liệu liên kết: hiện lý do bị chặn và không cho xoá', async () => {
    const { onConfirm } = setup({
      ...okCheck,
      canDelete: false,
      blockers: [{ key: 'finance', message: 'Còn 2 phiếu thu/chi đã ghi sổ gắn với dự án (PC-1).' }],
    });
    await screen.findByText(/Còn 2 phiếu thu\/chi đã ghi sổ/);
    expect(deleteButton().disabled).toBe(true);
    fireEvent.click(deleteButton());
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('server từ chối khi xoá: hộp vẫn mở và nút xoá dùng lại được (lỗi hiện bằng toast của hộp xác nhận)', async () => {
    const loadCheck = jest.fn().mockResolvedValue(okCheck);
    const onConfirm = jest.fn().mockRejectedValue({ message: 'Dự án chưa huỷ.' });
    render(<DeleteProjectDialog project={project} loadCheck={loadCheck} onConfirm={onConfirm} onClose={jest.fn()} />);
    await screen.findByText(/4 công việc/);
    fireEvent.change(screen.getByPlaceholderText(/Tạo nhầm dự án/), { target: { value: 'Lý do' } });
    fireEvent.change(screen.getByPlaceholderText('DA-0001'), { target: { value: 'DA-0001' } });
    fireEvent.click(deleteButton());
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(deleteButton().disabled).toBe(false));
  });
});
