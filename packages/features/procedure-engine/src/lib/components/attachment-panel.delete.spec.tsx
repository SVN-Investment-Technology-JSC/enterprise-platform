/** @jest-environment jsdom */
import type { ProcedureAttachment, ProcedureInstance } from '@enterprise-platform/contracts-procedure-engine';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AttachmentPanel } from './attachment-panel';
import { HistoryPanel } from './history-panel';

jest.mock('../procedure-api', () => ({
  getProcedureAttachmentPreviewTicket: jest.fn(),
}));

const INSTANCE = {
  id: 'inst-1',
  steps: [{ id: 'st-1', order: 1, name: 'Thực hiện' }],
  authorization: {},
  activity: [],
} as unknown as ProcedureInstance;

const attachment = (patch: Partial<ProcedureAttachment>): ProcedureAttachment => ({
  id: 'a-1',
  instanceId: 'inst-1',
  fileName: 'HD đèn tầng 3.pdf',
  contentType: 'application/pdf',
  sizeBytes: 2048,
  uploadedBy: 'u-1',
  createdAt: '2026-12-01T01:00:00.000Z',
  downloadUrl: 'https://kho.test/download/a-1',
  canDelete: true,
  ...patch,
});

afterEach(cleanup);

describe('AttachmentPanel: nút "Xoá" tệp', () => {
  const files = [
    attachment({ id: 'a-1', origin: 'supplement' }),
    attachment({ id: 'a-2', stepInstanceId: 'st-1', origin: 'step' }),
  ];

  it('hiện nút "Xoá" ở từng tệp có canDelete, cạnh "Xem trực tiếp" và "Tải về"', () => {
    render(<AttachmentPanel instance={INSTANCE} attachments={files} onDelete={jest.fn()} />);
    expect(screen.getAllByRole('button', { name: /^Xoá / })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: /Xem trực tiếp/ })).toHaveLength(2);
    expect(screen.getAllByRole('link', { name: /Tải về/ })).toHaveLength(2);
  });

  it('ẩn nút khi tệp không có canDelete, khi không truyền onDelete và với hồ sơ lịch sử 1Office', () => {
    const onDelete = jest.fn();
    const { rerender } = render(
      <AttachmentPanel
        instance={INSTANCE}
        attachments={[attachment({ canDelete: false }), attachment({ id: 'a-2', canDelete: undefined })]}
        onDelete={onDelete}
      />,
    );
    expect(screen.queryByRole('button', { name: /^Xoá / })).toBeNull();

    rerender(<AttachmentPanel instance={INSTANCE} attachments={files} />);
    expect(screen.queryByRole('button', { name: /^Xoá / })).toBeNull();

    const history = { ...INSTANCE, sourceType: 'oneoffice_history' } as unknown as ProcedureInstance;
    rerender(<AttachmentPanel instance={history} attachments={files} onDelete={onDelete} />);
    expect(screen.queryByRole('button', { name: /^Xoá / })).toBeNull();
  });

  it('bấm "Xoá" mở hộp xác nhận; "Giữ lại", bấm ra ngoài hay Esc đóng mà không xoá', () => {
    const onDelete = jest.fn();
    render(<AttachmentPanel instance={INSTANCE} attachments={[files[0]]} onDelete={onDelete} />);

    fireEvent.click(screen.getByRole('button', { name: /^Xoá / }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Xoá tài liệu')).toBeTruthy();
    expect(within(dialog).getByText('HD đèn tầng 3.pdf')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Xoá tệp' })).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Giữ lại' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /^Xoá / }));
    fireEvent.click(screen.getByRole('dialog')); // bấm vào lớp nền ngoài hộp
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /^Xoá / }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();

    expect(onDelete).not.toHaveBeenCalled();
  });

  it('"Xoá tệp" gửi đúng tệp kèm lý do (đã cắt khoảng trắng; để trống cũng được) rồi đóng hộp', async () => {
    const onDelete = jest.fn(async () => undefined);
    render(<AttachmentPanel instance={INSTANCE} attachments={[files[0]]} onDelete={onDelete} />);

    fireEvent.click(screen.getByRole('button', { name: /^Xoá / }));
    expect(screen.getByLabelText(/Lý do xoá/).getAttribute('maxlength')).toBe('500');
    fireEvent.change(screen.getByLabelText(/Lý do xoá/), { target: { value: '  Tải nhầm tệp  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Xoá tệp' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onDelete).toHaveBeenCalledWith(files[0], 'Tải nhầm tệp');

    fireEvent.click(screen.getByRole('button', { name: /^Xoá / }));
    fireEvent.click(screen.getByRole('button', { name: 'Xoá tệp' }));
    await waitFor(() => expect(onDelete).toHaveBeenLastCalledWith(files[0], ''));
  });

  it('lỗi từ server hiện ngay trong hộp, hộp vẫn mở để thử lại hoặc giữ tệp', async () => {
    const onDelete = jest.fn(async () => {
      throw new Error('Hồ sơ đã kết thúc: chỉ quản trị quy trình mới xoá được tài liệu.');
    });
    render(<AttachmentPanel instance={INSTANCE} attachments={[files[0]]} onDelete={onDelete} />);

    fireEvent.click(screen.getByRole('button', { name: /^Xoá / }));
    fireEvent.click(screen.getByRole('button', { name: 'Xoá tệp' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('chỉ quản trị quy trình mới xoá được tài liệu');
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Xoá tệp' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('Lịch sử thao tác: mục xoá tài liệu', () => {
  it('hiện nhãn "Xoá tài liệu", người xoá, tên tệp và lý do', () => {
    const instance = {
      ...INSTANCE,
      activity: [
        {
          id: 'x-1',
          action: 'attachment_delete',
          actorId: 'u-1',
          actorName: 'Nguyễn Văn An',
          summary: 'Đã xoá tài liệu “HD đèn tầng 3.pdf”.',
          comment: 'Tải trùng',
          createdAt: '2026-12-02T03:00:00.000Z',
        },
      ],
    } as unknown as ProcedureInstance;
    render(<HistoryPanel instance={instance} />);
    expect(screen.getByText('Xoá tài liệu')).toBeTruthy();
    expect(screen.getByText('Nguyễn Văn An')).toBeTruthy();
    expect(screen.getByText(/Đã xoá tài liệu “HD đèn tầng 3\.pdf”\./)).toBeTruthy();
    expect(screen.getByText('Tải trùng')).toBeTruthy();
  });
});
