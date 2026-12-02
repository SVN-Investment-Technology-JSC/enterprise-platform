/** @jest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ProcedureActivity, ProcedureInstance } from '@enterprise-platform/contracts-procedure-engine';
import { ChatPanel } from './chat-panel';

jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  retainProcedureRoom: () => () => undefined,
  sendRealtime: jest.fn(),
  useRealtimeEvent: jest.fn(),
  useRealtimeStatus: () => true,
}));

const NOW = Date.now();
const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const comment = (id: string, extra: Partial<ProcedureActivity> = {}): ProcedureActivity => ({
  id,
  action: 'comment',
  actorId: 'u-me',
  actorName: 'Tôi',
  summary: 'Đã gửi trao đổi.',
  comment: `Nội dung ${id}`,
  createdAt: minutesAgo(2),
  ...extra,
});

const instanceOf = (activity: ProcedureActivity[]): ProcedureInstance =>
  ({ id: 'inst-1', status: 'running', steps: [], activity, authorization: { canComment: true } }) as unknown as ProcedureInstance;

const baseProps = { busy: undefined, participants: [], currentUserId: 'u-me', onSend: jest.fn() };

afterEach(cleanup);

describe('ChatPanel: sửa và xoá trao đổi', () => {
  it('trao đổi của mình còn trong 15 phút có Sửa và Xoá; trao đổi người khác (không có cờ) không có nút nào ngoài Trả lời', () => {
    render(
      <ChatPanel
        {...baseProps}
        instance={instanceOf([
          comment('c-other', { actorId: 'u-other', actorName: 'Người khác' }),
          comment('c-mine', { canEdit: true, canDelete: true }),
        ])}
        onEdit={jest.fn()}
        onDelete={jest.fn()}
      />,
    );
    expect(screen.getAllByRole('button', { name: 'Sửa' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Xoá' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Trả lời' })).toHaveLength(2);
  });

  it('quá 15 phút thì ẩn nút Sửa nhưng vẫn xoá được (người viết xoá bất cứ lúc nào)', () => {
    render(
      <ChatPanel
        {...baseProps}
        instance={instanceOf([comment('c-old', { createdAt: minutesAgo(40), canEdit: true, canDelete: true })])}
        onEdit={jest.fn()}
        onDelete={jest.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Sửa' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Xoá' })).toBeTruthy();
  });

  it('quản trị: chỉ có Xoá trên trao đổi của người khác (server không cấp canEdit)', () => {
    render(
      <ChatPanel
        {...baseProps}
        instance={instanceOf([comment('c-other', { actorId: 'u-other', actorName: 'Người khác', canEdit: false, canDelete: true })])}
        onEdit={jest.fn()}
        onDelete={jest.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Sửa' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Xoá' })).toBeTruthy();
  });

  it('không truyền onEdit/onDelete thì không có nút Sửa/Xoá dù có cờ', () => {
    render(<ChatPanel {...baseProps} instance={instanceOf([comment('c1', { canEdit: true, canDelete: true })])} />);
    expect(screen.queryByRole('button', { name: 'Sửa' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Xoá' })).toBeNull();
  });

  it('Sửa tại chỗ: hiện nội dung cũ, lưu gửi nội dung mới (đã cắt khoảng trắng) và đóng hộp sửa', async () => {
    const onEdit = jest.fn().mockResolvedValue(undefined);
    render(<ChatPanel {...baseProps} instance={instanceOf([comment('c1', { canEdit: true, canDelete: true })])} onEdit={onEdit} onDelete={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sửa' }));
    const box = screen.getByRole('textbox', { name: 'Sửa trao đổi' }) as HTMLTextAreaElement;
    expect(box.value).toBe('Nội dung c1');
    fireEvent.change(box, { target: { value: '  Nội dung đã sửa  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(onEdit).toHaveBeenCalledWith('c1', 'Nội dung đã sửa', []));
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Sửa trao đổi' })).toBeNull());
  });

  it('lưu lỗi thì giữ hộp sửa và hiện lỗi tại chỗ; để trống thì không gửi; Huỷ thoát không gửi gì', async () => {
    const onEdit = jest.fn().mockRejectedValue(new Error('Chỉ sửa được trao đổi trong 15 phút sau khi gửi.'));
    render(<ChatPanel {...baseProps} instance={instanceOf([comment('c1', { canEdit: true })])} onEdit={onEdit} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sửa' }));
    const box = screen.getByRole('textbox', { name: 'Sửa trao đổi' });
    fireEvent.change(box, { target: { value: '   ' } });
    expect((screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(box, { target: { value: 'Sửa lại' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    expect((await screen.findByRole('alert')).textContent).toContain('15 phút');
    expect(screen.getByRole('textbox', { name: 'Sửa trao đổi' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
    expect(screen.queryByRole('textbox', { name: 'Sửa trao đổi' })).toBeNull();
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it('Xoá có xác nhận "Xoá bình luận?"; xác nhận thì gọi onDelete đúng id, không dùng chữ thu hồi', async () => {
    const onDelete = jest.fn().mockResolvedValue(undefined);
    render(<ChatPanel {...baseProps} instance={instanceOf([comment('c1', { canEdit: true, canDelete: true })])} onEdit={jest.fn()} onDelete={onDelete} />);
    fireEvent.click(screen.getByRole('button', { name: 'Xoá' }));
    expect(screen.getByText('Xoá bình luận?')).toBeTruthy();
    expect(onDelete).not.toHaveBeenCalled();
    // Nút thùng rác và nút xác nhận cùng tên "Xoá"; ô xác nhận mở sau nên nằm cuối.
    fireEvent.click(screen.getAllByRole('button', { name: 'Xoá' }).at(-1) as HTMLElement);
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith('c1'));
    expect(document.body.textContent).not.toMatch(/thu hồi/i);
  });

  it('hiện "đã sửa" khi trao đổi có editedAt; không có placeholder nào về trao đổi đã xoá', () => {
    render(<ChatPanel {...baseProps} instance={instanceOf([comment('c1', { editedAt: minutesAgo(1) }), comment('c2')])} />);
    expect(screen.getAllByText('đã sửa')).toHaveLength(1);
    expect(document.body.textContent).not.toMatch(/thu hồi|đã bị xoá|đã xoá/i);
  });
});
