/** @jest-environment jsdom */
import { render, screen, waitFor } from '@testing-library/react';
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

  it('Word, Excel, PowerPoint có nút xem trước mở trang Tài liệu ở tab mới; PDF không có nút này', async () => {
    info.mockImplementation(async (id: string) =>
      id === 'w'
        ? file('w', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'Hợp đồng.docx')
        : file('p', 'application/pdf', 'Bảng giá.pdf'),
    );
    render(<WorkMessageAttachments documentIds={['w', 'p']} />);
    const link = await screen.findByRole('link', { name: 'Xem Hợp đồng.docx trong Tài liệu' });
    expect(link.getAttribute('href')).toBe('/modules/workspace#documents/w');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(screen.queryByRole('link', { name: /Bảng giá\.pdf/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Xem Bảng giá.pdf' })).toBeTruthy();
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
