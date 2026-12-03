import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { DocumentSummary } from '@enterprise-platform/contracts-workspace';
import * as api from '../workspace-api';
import { DocumentPanel } from './document-panel';

jest.mock('../workspace-api', () => ({
  listDocuments: jest.fn(),
  listFolders: jest.fn(),
  getDocument: jest.fn(),
  getDownloadTicket: jest.fn(),
  archiveDocument: jest.fn(),
  listAllProjects: jest.fn().mockResolvedValue([]),
  loadDirectory: jest.fn().mockResolvedValue({ people: [], degraded: false }),
}));

const mocked = api as jest.Mocked<typeof api>;

function doc(id: string, name: string): DocumentSummary {
  return {
    id,
    folderId: null,
    projectId: 'p1',
    name,
    status: 'active',
    audience: 'internal',
    createdBy: 'u1',
    createdAt: '2026-12-03T02:00:00.000Z',
    updatedAt: '2026-12-03T02:00:00.000Z',
    versionCount: 1,
    links: [],
    currentVersion: {
      id: `v-${id}`,
      documentId: id,
      versionNo: 1,
      fileName: name,
      contentType: 'application/pdf',
      sizeBytes: 2048,
      uploadedBy: 'u1',
      createdAt: '2026-12-03T02:00:00.000Z',
    },
  } as unknown as DocumentSummary;
}

describe('DocumentPanel: xóa tài liệu trong dự án, công việc', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    (api.listAllProjects as jest.Mock).mockResolvedValue([]);
    (api.loadDirectory as jest.Mock).mockResolvedValue({ people: [], degraded: false });
    mocked.listFolders.mockResolvedValue({ items: [] } as never);
    mocked.listDocuments.mockResolvedValue({ items: [doc('d1', 'HĐ nháp.pdf'), doc('d2', 'Báo giá.pdf')] } as never);
    mocked.archiveDocument.mockResolvedValue({} as never);
  });
  afterEach(cleanup);

  it('người có quyền xóa thấy nút xóa ở từng dòng; xác nhận xong gọi đúng tài liệu rồi nạp lại danh sách', async () => {
    render(<DocumentPanel projectId="p1" canWrite canDelete currentUserId="u1" compact />);
    const button = await screen.findByRole('button', { name: 'Xóa tài liệu HĐ nháp.pdf' });
    expect(screen.getByRole('button', { name: 'Xóa tài liệu Báo giá.pdf' })).toBeTruthy();

    mocked.listDocuments.mockResolvedValue({ items: [doc('d2', 'Báo giá.pdf')] } as never);
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole('button', { name: 'Xóa tài liệu' }));
    await waitFor(() => expect(mocked.archiveDocument).toHaveBeenCalledWith('d1'));
    expect(mocked.archiveDocument).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Xóa tài liệu HĐ nháp.pdf' })).toBeNull());
  });

  it('không có quyền xóa, hoặc chỉ được xem thì không có nút xóa', async () => {
    const { unmount } = render(<DocumentPanel projectId="p1" canWrite canDelete={false} currentUserId="u1" compact />);
    await screen.findByText('HĐ nháp.pdf');
    expect(screen.queryByRole('button', { name: /^Xóa tài liệu/ })).toBeNull();
    unmount();
    render(<DocumentPanel projectId="p1" canWrite={false} canDelete currentUserId="u1" compact />);
    await screen.findByText('HĐ nháp.pdf');
    expect(screen.queryByRole('button', { name: /^Xóa tài liệu/ })).toBeNull();
  });

  it('tài liệu gắn với một công việc: cùng nút xóa', async () => {
    render(<DocumentPanel projectId="p1" linkedTo={{ entityType: 'work_item', entityId: 'w1' }} canWrite canDelete currentUserId="u1" compact />);
    expect(await screen.findByRole('button', { name: 'Xóa tài liệu Báo giá.pdf' })).toBeTruthy();
    expect(mocked.listDocuments).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'p1' }));
  });
});
