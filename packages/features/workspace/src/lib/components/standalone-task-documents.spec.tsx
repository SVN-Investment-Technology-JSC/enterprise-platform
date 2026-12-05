import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { DocumentSummary } from '@enterprise-platform/contracts-workspace';
import * as api from '../workspace-api';
import { StandaloneTaskDocuments } from './standalone-task-documents';
import type { DirectoryView } from './use-directory';

jest.mock('../workspace-api', () => ({
  listStandaloneTaskDocuments: jest.fn(),
  getDownloadTicket: jest.fn(),
}));

const mocked = api as jest.Mocked<typeof api>;

const directory = {
  nameOf: (userId: string | undefined) => (userId === 'u-thuy' ? 'Nguyễn Thị Thủy' : (userId ?? '—')),
} as unknown as DirectoryView;

function document(id: string, name: string, extra: Partial<DocumentSummary['currentVersion']> = {}): DocumentSummary {
  return {
    id,
    folderId: 'f-task',
    name,
    status: 'active',
    audience: 'internal',
    createdBy: 'u-thuy',
    createdAt: '2025-05-01T02:00:00.000Z',
    updatedAt: '2025-05-01T02:00:00.000Z',
    versionCount: 1,
    currentVersion: {
      id: `v-${id}`,
      documentId: id,
      versionNo: 1,
      fileName: name,
      contentType: 'application/pdf',
      sizeBytes: 2048,
      uploadedBy: 'u-thuy',
      createdAt: '2025-05-01T02:00:00.000Z',
      ...extra,
    },
  } as DocumentSummary;
}

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

describe('Tài liệu của Công việc khác', () => {
  it('liệt kê tệp đã gắn việc kèm dung lượng và người tải; tải xuống lưu thẳng về máy', async () => {
    mocked.listStandaloneTaskDocuments.mockResolvedValue({
      items: [document('d1', 'Bien ban nghiem thu.pdf'), document('d2', 'Du toan.xlsx', { contentType: 'application/zip' })],
    });
    mocked.getDownloadTicket.mockResolvedValue({
      downloadUrl: 'https://s3.test/signed',
      expiresInSeconds: 300,
      fileName: 'Du toan.xlsx',
      contentType: 'application/zip',
    });
    const saved: string[] = [];
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(`${this.href}|${this.download}`);
    });

    render(<StandaloneTaskDocuments taskId="t-1" directory={directory} />);
    const section = await screen.findByLabelText('Tài liệu của công việc');
    expect(mocked.listStandaloneTaskDocuments).toHaveBeenCalledWith('t-1');
    expect(section.textContent).toContain('Bien ban nghiem thu.pdf');
    expect(section.textContent).toContain('2 KB');
    expect(section.textContent).toContain('Nguyễn Thị Thủy');
    // Chỉ đọc: không có nút tải lên hay xoá.
    expect(screen.queryByRole('button', { name: /Tải lên|Xoá/ })).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Tải xuống Du toan.xlsx' }));
    });
    expect(mocked.getDownloadTicket).toHaveBeenCalledWith('d2', undefined);
    // Bấm tải: lưu thẳng về máy, không mở tab mới.
    expect(saved).toEqual(['https://s3.test/signed|Du toan.xlsx']);
    click.mockRestore();
  });

  it('tài liệu của việc độc lập kéo được sang chat (kho dùng chung: id dự án rỗng); tệp chưa tải xong thì không kéo', async () => {
    const DOC = '22222222-2222-4222-8222-222222222222';
    const PENDING = '44444444-4444-4444-8444-444444444444';
    mocked.listStandaloneTaskDocuments.mockResolvedValue({
      items: [document(DOC, 'Du toan.xlsx'), document(PENDING, 'Dang tai.pdf', { sizeBytes: null as unknown as number })],
    });
    render(<StandaloneTaskDocuments taskId="t-1" directory={directory} />);
    await screen.findByText('Du toan.xlsx');
    const row = screen.getByText('Du toan.xlsx').closest('li') as HTMLElement;
    const data: Record<string, string> = {};
    fireEvent.dragStart(row, { dataTransfer: { effectAllowed: 'all', setData: (type: string, value: string) => (data[type] = value) } });
    expect(row.getAttribute('draggable')).toBe('true');
    expect(data['text/plain']).toBe(`ep-doc::${DOC}`);
    expect((screen.getByText('Dang tai.pdf').closest('li') as HTMLElement).getAttribute('draggable')).toBeNull();
  });

  it('việc chưa có tài liệu nào thì không vẽ khối', async () => {
    mocked.listStandaloneTaskDocuments.mockResolvedValue({ items: [] });
    const { container } = render(<StandaloneTaskDocuments taskId="t-2" directory={directory} />);
    await waitFor(() => expect(mocked.listStandaloneTaskDocuments).toHaveBeenCalledWith('t-2'));
    await act(async () => undefined);
    expect(container.innerHTML).toBe('');
  });

  it('người không có quyền xem tài liệu: không vẽ khối, không báo lỗi; lỗi khác thì báo', async () => {
    mocked.listStandaloneTaskDocuments.mockRejectedValueOnce({ code: 'ACCESS_DENIED', message: 'x' });
    const { container } = render(<StandaloneTaskDocuments taskId="t-3" directory={directory} />);
    await waitFor(() => expect(mocked.listStandaloneTaskDocuments).toHaveBeenCalledWith('t-3'));
    await act(async () => undefined);
    expect(container.innerHTML).toBe('');
    cleanup();

    mocked.listStandaloneTaskDocuments.mockRejectedValueOnce({ code: 'INTERNAL', message: 'x' });
    render(<StandaloneTaskDocuments taskId="t-4" directory={directory} />);
    expect((await screen.findByLabelText('Tài liệu của công việc')).textContent).toContain(
      'Không tải được tài liệu lúc này.',
    );
  });
});
