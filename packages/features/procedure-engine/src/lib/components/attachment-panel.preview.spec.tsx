import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ProcedureAttachment, ProcedureInstance } from '@enterprise-platform/contracts-procedure-engine';
import { AttachmentPanel } from './attachment-panel';

jest.mock('../procedure-api', () => ({
  getProcedureAttachmentPreviewTicket: jest.fn(async (_instanceId: string, attachmentId: string) => ({
    downloadUrl: `https://kho.test/preview/${attachmentId}`,
    expiresInSeconds: 300,
    fileName: 'x',
    contentType: 'application/pdf',
  })),
}));

const INSTANCE = { id: 'inst-1', steps: [], authorization: {} } as unknown as ProcedureInstance;

const attachment = (patch: Partial<ProcedureAttachment>): ProcedureAttachment => ({
  id: 'a-1',
  instanceId: 'inst-1',
  fileName: 'Hoa-don-phan-tich-mau-dau-MBA-HP4.pdf',
  contentType: 'application/pdf',
  sizeBytes: 1024 * 200,
  uploadedBy: 'u-1',
  createdAt: '2026-11-20T01:00:00.000Z',
  downloadUrl: 'https://kho.test/download/a-1',
  ...patch,
});

afterEach(cleanup);

describe('AttachmentPanel: Xem trực tiếp', () => {
  const files = [
    attachment({ id: 'a-1' }),
    attachment({ id: 'a-2', fileName: 'Bang-ke.xls', contentType: 'application/vnd.ms-excel' }),
  ];

  it('"Xem trực tiếp" mở khung xem trước ngay trong trang, không còn là liên kết sang tab mới', () => {
    render(<AttachmentPanel instance={INSTANCE} attachments={files} />);

    expect(document.querySelector('a[target="_blank"]')).toBeNull();
    const buttons = screen.getAllByRole('button', { name: /Xem trực tiếp/ });
    expect(buttons).toHaveLength(2);
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(buttons[0]);
    const dialog = screen.getByRole('dialog', { name: 'Xem trước Hoa-don-phan-tich-mau-dau-MBA-HP4.pdf' });
    expect(within(dialog).getByText('1 / 2')).toBeTruthy();

    // Mũi tên chuyển sang tệp kế tiếp của đúng danh sách đang hiện; .xls báo không xem được và vẫn cho tải về.
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toContain('.xls');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('nút "Tải về" ở dòng tệp giữ nguyên', () => {
    render(<AttachmentPanel instance={INSTANCE} attachments={[files[0]]} />);
    const download = screen.getByRole('link', { name: /Tải về/ });
    expect(download.getAttribute('href')).toBe('https://kho.test/download/a-1');
    expect(download.getAttribute('download')).toBe('Hoa-don-phan-tich-mau-dau-MBA-HP4.pdf');
  });

  it('tệp chưa có link thì vẫn hiện "Đang xử lý link..." như cũ', () => {
    render(<AttachmentPanel instance={INSTANCE} attachments={[attachment({ downloadUrl: undefined })]} />);
    expect(screen.getByText('Đang xử lý link...')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Xem trực tiếp/ })).toBeNull();
  });
});
