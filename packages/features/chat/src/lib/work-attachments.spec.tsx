/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { WorkMessageAttachments, isOfficeDocument, workDocumentHref } from './work-attachments';
import { workAttachmentInfo, workAttachmentUrl } from './work-chat-attachments';

jest.mock('./work-chat-attachments', () => ({
  ...jest.requireActual('./work-chat-attachments'),
  workAttachmentInfo: jest.fn(),
  workAttachmentUrl: jest.fn(),
}));

const info = workAttachmentInfo as jest.Mock;
const urlOf = workAttachmentUrl as jest.Mock;

const image = (id: string) => ({ id, fileName: `${id}.png`, contentType: 'image/png', sizeBytes: 100, isImage: true, unavailable: false });
const file = (id: string, contentType: string, fileName: string) => ({ id, fileName, contentType, sizeBytes: 100, isImage: false, unavailable: false });

describe('WorkMessageAttachments (tệp đính kèm trong chat công việc)', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    urlOf.mockResolvedValue('https://kho/anh');
  });

  it('nhiều ảnh gom thành MỘT lưới (không xếp dọc từng khối riêng như trước)', async () => {
    info.mockImplementation(async (id: string) => image(id));
    const { container } = render(<WorkMessageAttachments documentIds={['a', 'b', 'c']} />);
    await waitFor(() => expect(container.querySelectorAll('[class*="imageThumb"]')).toHaveLength(3));
    const grids = container.querySelectorAll('[class*="images"]');
    expect(grids).toHaveLength(1);
    expect(grids[0]?.className).not.toContain('imagesSingle');
  });

  it('một ảnh hiện lớn (imagesSingle); ảnh lẫn tệp: ảnh trong lưới, tệp thành thẻ riêng', async () => {
    info.mockImplementation(async (id: string) => (id === 'p' ? file('p', 'application/pdf', 'Báo giá.pdf') : image(id)));
    const { container } = render(<WorkMessageAttachments documentIds={['x', 'p']} />);
    await screen.findByText('Báo giá.pdf');
    expect(container.querySelectorAll('[class*="imageThumb"]')).toHaveLength(1);
    expect(container.querySelector('[class*="imagesSingle"]')).not.toBeNull();
  });

  it('Word, Excel và PDF đều có nút Xem mở khung xem trước ngay trong trang (không còn liên kết sang tab mới)', async () => {
    info.mockImplementation(async (id: string) =>
      id === 'w'
        ? file('w', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'Hợp đồng.docx')
        : file('p', 'application/pdf', 'Bảng giá.pdf'),
    );
    render(<WorkMessageAttachments documentIds={['w', 'p']} />);
    expect(await screen.findByRole('button', { name: 'Xem Hợp đồng.docx' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Hợp đồng\.docx/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Xem Bảng giá.pdf' })).toBeTruthy();
  });

  it('bấm vào tên/thẻ tệp mở xem trước (không cần bấm con mắt); hai nút nhỏ giữ nguyên và không kích hoạt lần bấm của thẻ', async () => {
    info.mockResolvedValue(file('p', 'application/pdf', 'Bảng giá.pdf'));
    render(<WorkMessageAttachments documentIds={['p']} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở Bảng giá.pdf' }));
    expect(await screen.findByRole('dialog', { name: 'Xem trước Bảng giá.pdf' })).toBeTruthy();
    expect(urlOf).toHaveBeenCalledWith('p', 'preview');
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // Bấm vào vùng thẻ (không phải nút con) cũng mở; nút Xem chỉ mở MỘT khung.
    fireEvent.click(screen.getByTestId('work-file-card'));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Xem Bảng giá.pdf' }));
    expect(await screen.findAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Xem Bảng giá.pdf' }).getAttribute('title')).toBe('Xem trước');
    expect(screen.getByRole('button', { name: 'Tải Bảng giá.pdf' }).getAttribute('title')).toBe('Tải về');
  });

  it('tệp nén: bấm vào thẻ tải thẳng về máy, không mở khung và không có nút Xem', async () => {
    const saved: string[] = [];
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(`${this.href}|${this.download}`);
    });
    info.mockResolvedValue(file('z', 'application/zip', 'Ho-so.zip'));
    render(<WorkMessageAttachments documentIds={['z']} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở Ho-so.zip' }));
    await waitFor(() => expect(saved).toEqual(['https://kho/anh|Ho-so.zip']));
    expect(urlOf).toHaveBeenCalledWith('z', 'download');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Xem Ho-so.zip' })).toBeNull();
    click.mockRestore();
  });

  it('Word đời cũ (.doc): bấm tên tệp xin bản PDF do máy chủ chuyển và dựng trong khung; lỗi thì báo kèm nút Tải về', async () => {
    info.mockResolvedValue(file('d', 'application/msword', 'Báo cáo.doc'));
    render(<WorkMessageAttachments documentIds={['d']} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở Báo cáo.doc' }));
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước Báo cáo.doc' });
    await waitFor(() => expect(dialog.querySelector('iframe')?.getAttribute('src')).toBe('https://kho/anh'));
    expect(urlOf).toHaveBeenCalledWith('d', 'pdf');
    expect(urlOf).not.toHaveBeenCalledWith('d', 'download');
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    urlOf.mockRejectedValue(new Error('Máy chủ chưa bật xem trước tệp Office. Hãy tải tệp về để mở.'));
    fireEvent.click(screen.getByRole('button', { name: 'Xem Báo cáo.doc' }));
    const failed = await screen.findByRole('dialog');
    expect((await within(failed).findByRole('alert')).textContent).toContain('chưa bật xem trước');
    expect(within(failed).getByRole('button', { name: 'Tải tệp về' })).toBeTruthy();
  });

  it('tài liệu đã xoá hiện nhãn mờ; trong lúc tải hiện "Đang tải tệp…"', async () => {
    info.mockResolvedValueOnce({ id: 'g', fileName: 'Tài liệu đính kèm', contentType: '', isImage: false, unavailable: true });
    render(<WorkMessageAttachments documentIds={['g']} />);
    expect(screen.getByText('Đang tải tệp…')).toBeTruthy();
    await screen.findByText('Không còn truy cập được');
  });
});

describe('isOfficeDocument / workDocumentHref', () => {
  it('nhận đúng loại Office và mã hoá id trong liên kết', () => {
    for (const type of ['application/msword', 'application/vnd.ms-excel', 'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']) {
      expect(isOfficeDocument(type)).toBe(true);
    }
    for (const type of ['application/pdf', 'image/png', 'text/plain', '']) expect(isOfficeDocument(type)).toBe(false);
    expect(workDocumentHref('a b')).toBe('/modules/workspace#documents/a%20b');
  });
});
