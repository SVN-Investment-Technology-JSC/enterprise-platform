import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from '@enterprise-platform/shared-ui';
import { CloneProjectDialog, CloneWorkItemDialog } from './clone-dialogs';

jest.mock('@enterprise-platform/shared-ui', () => ({ toast: { error: jest.fn(), success: jest.fn() } }));

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

const project = { id: 'p1', code: 'DA-0001', name: 'Trạm biến áp', startDate: '2026-03-01' };
const item = { id: 'w1', code: 'CV-0007', title: 'Lắp tủ điện' };

/** Tên của ô tích là chữ của nhãn bao quanh; so theo phần đầu. */
const checkbox = (start: string) => screen.getByRole('checkbox', { name: new RegExp(`^${start}`) }) as HTMLElement;
/** Ô tích của Base UI đổi trạng thái khi bấm vào nhãn bao quanh (như người dùng bấm vào chữ). */
const toggle = (start: string) => fireEvent.click(checkbox(start).closest('label') as HTMLElement);
const submit = () => screen.getByRole('button', { name: 'Nhân bản' }) as HTMLButtonElement;

describe('CloneProjectDialog', () => {
  it('mặc định tên "(bản sao)", chép việc và thành viên, không giữ người phụ trách; gửi đúng body', async () => {
    const onConfirm = jest.fn().mockResolvedValue(undefined);
    render(<CloneProjectDialog project={project} onClose={jest.fn()} onConfirm={onConfirm} />);
    expect((screen.getByLabelText('Tên dự án mới') as HTMLInputElement).value).toBe('Trạm biến áp (bản sao)');
    expect(checkbox('Chép công việc').getAttribute('aria-checked')).toBe('true');
    expect(checkbox('Chép thành viên').getAttribute('aria-checked')).toBe('true');
    expect(checkbox('Giữ người phụ trách công việc').getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText(/Không chép: tài liệu, chat, lịch, chi phí/)).toBeTruthy();

    fireEvent.click(submit());
    await waitFor(() =>
      expect(onConfirm).toHaveBeenCalledWith(project, {
        name: 'Trạm biến áp (bản sao)',
        copyTasks: true,
        copyMembers: true,
        keepAssignees: false,
      }),
    );
  });

  it('tắt chép công việc thì khoá ô giữ người phụ trách; đổi tên và tắt chép thành viên được gửi lên', async () => {
    const onConfirm = jest.fn().mockResolvedValue(undefined);
    render(<CloneProjectDialog project={project} onClose={jest.fn()} onConfirm={onConfirm} />);
    toggle('Giữ người phụ trách công việc');
    expect(checkbox('Giữ người phụ trách công việc').getAttribute('aria-checked')).toBe('true');
    toggle('Chép công việc');
    expect(checkbox('Giữ người phụ trách công việc').getAttribute('aria-checked')).toBe('false');
    expect(checkbox('Giữ người phụ trách công việc').getAttribute('aria-disabled')).toBe('true');
    toggle('Chép thành viên');
    fireEvent.change(screen.getByLabelText('Tên dự án mới'), { target: { value: ' Trạm B ' } });
    fireEvent.click(submit());
    await waitFor(() =>
      expect(onConfirm).toHaveBeenCalledWith(project, { name: 'Trạm B', copyTasks: false, copyMembers: false, keepAssignees: false }),
    );
  });

  it('tên rỗng thì khoá nút; lỗi từ máy chủ hiện trong hộp và không đóng hộp', async () => {
    const onConfirm = jest.fn().mockRejectedValue(new Error('Đã vượt hạn mức số dự án của gói.'));
    render(<CloneProjectDialog project={project} onClose={jest.fn()} onConfirm={onConfirm} />);
    fireEvent.change(screen.getByLabelText('Tên dự án mới'), { target: { value: '   ' } });
    expect(submit().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Tên dự án mới'), { target: { value: 'Dự án mới' } });
    fireEvent.click(submit());
    // Hộp thoại báo lỗi bằng toast (xem `Dialog`).
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Đã vượt hạn mức số dự án của gói.'));
  });

  it('không có dự án thì không hiện gì', () => {
    render(<CloneProjectDialog onClose={jest.fn()} onConfirm={jest.fn()} />);
    expect(screen.queryByText(/Nhân bản dự án/)).toBeNull();
  });
});

describe('CloneWorkItemDialog', () => {
  it('mặc định kèm việc con, không giữ người phụ trách, không dời ngày', async () => {
    const onConfirm = jest.fn().mockResolvedValue(undefined);
    render(<CloneWorkItemDialog item={item} onClose={jest.fn()} onConfirm={onConfirm} />);
    expect((screen.getByLabelText('Tên bản sao') as HTMLInputElement).value).toBe('Lắp tủ điện (bản sao)');
    fireEvent.click(submit());
    await waitFor(() =>
      expect(onConfirm).toHaveBeenCalledWith(item, { title: 'Lắp tủ điện (bản sao)', includeChildren: true, keepAssignees: false }),
    );
  });

  it('nhập số ngày dời âm và bỏ việc con', async () => {
    const onConfirm = jest.fn().mockResolvedValue(undefined);
    render(<CloneWorkItemDialog item={item} onClose={jest.fn()} onConfirm={onConfirm} />);
    toggle('Kèm việc con');
    fireEvent.change(screen.getByLabelText('Dời ngày dự kiến (ngày)'), { target: { value: '-3' } });
    fireEvent.click(submit());
    await waitFor(() =>
      expect(onConfirm).toHaveBeenCalledWith(item, {
        title: 'Lắp tủ điện (bản sao)',
        includeChildren: false,
        keepAssignees: false,
        shiftDays: -3,
      }),
    );
  });

  it('số ngày dời không phải số nguyên bị chặn, không gọi máy chủ', async () => {
    const onConfirm = jest.fn().mockResolvedValue(undefined);
    render(<CloneWorkItemDialog item={item} onClose={jest.fn()} onConfirm={onConfirm} />);
    fireEvent.change(screen.getByLabelText('Dời ngày dự kiến (ngày)'), { target: { value: '1.5' } });
    fireEvent.click(submit());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Số ngày dời phải là số nguyên')));
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
