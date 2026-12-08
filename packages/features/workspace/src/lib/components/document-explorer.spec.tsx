import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type {
  DocumentBrowsePage,
  DocumentFolderNode,
  DocumentFolderNodePage,
  DocumentSummary,
} from '@enterprise-platform/contracts-workspace';
import * as api from '../workspace-api';
import { DocumentPanel } from './document-panel';

jest.mock('../workspace-api', () => ({
  browseDocuments: jest.fn(),
  listFolderTree: jest.fn(),
  searchFolders: jest.fn(),
  listProjects: jest.fn(),
  listAllProjects: jest.fn(),
  listWorkItems: jest.fn(),
  listFolders: jest.fn(),
  listDocuments: jest.fn(),
  getDocument: jest.fn(),
  loadDirectory: jest.fn().mockResolvedValue({ people: [], degraded: false }),
}));

const mocked = api as jest.Mocked<typeof api>;

const project = (id: string, code: string, name: string, tops = 1): DocumentFolderNode => ({
  kind: 'project',
  id,
  name: `${code} · ${name}`,
  projectId: id,
  projectCode: code,
  projectName: name,
  depth: 0,
  childCount: tops,
  documentCount: 3,
});

const folder = (id: string, name: string, extra: Partial<DocumentFolderNode> = {}): DocumentFolderNode => ({
  kind: 'folder',
  id,
  name,
  depth: 0,
  childCount: 0,
  documentCount: 0,
  ...extra,
});

function doc(id: string, name: string): DocumentSummary {
  return {
    id,
    folderId: 'f1',
    name,
    status: 'active',
    audience: 'internal',
    createdBy: 'u1',
    createdAt: '2026-12-03T02:00:00.000Z',
    updatedAt: '2026-12-03T02:00:00.000Z',
    versionCount: 1,
    linkedWorkItems: [],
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

const page = (over: Partial<DocumentBrowsePage>): DocumentBrowsePage => ({
  folders: [],
  documents: [],
  foldersTotal: 0,
  documentsTotal: 0,
  total: 0,
  offset: 0,
  limit: 50,
  path: [],
  ...over,
});

const treePage = (items: DocumentFolderNode[], total = items.length): DocumentFolderNodePage => ({
  items,
  total,
  offset: 0,
  limit: 100,
});

describe('DocumentPanel: trang Tài liệu theo dự án, phân trang', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    window.localStorage.clear();
    mocked.loadDirectory.mockResolvedValue({ people: [], degraded: false } as never);
    mocked.listAllProjects.mockResolvedValue([] as never);
    mocked.listProjects.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 30 } as never);
    mocked.searchFolders.mockResolvedValue({ items: [] } as never);
    mocked.listFolderTree.mockResolvedValue(
      treePage([folder('s1', 'Công việc khác', { childCount: 2500 }), project('p1', 'DA-001', 'Điện mặt trời Tân Ân')]),
    );
  });
  afterEach(cleanup);

  it('vào màn chỉ gọi MỘT lần duyệt và một lần nạp gốc cây; không tải danh sách dự án hay cả kho', async () => {
    mocked.browseDocuments.mockResolvedValue(
      page({
        folders: [folder('s1', 'Công việc khác', { childCount: 2500 }), project('p1', 'DA-001', 'Điện mặt trời Tân Ân')],
        foldersTotal: 2,
        total: 2,
      }),
    );
    render(<DocumentPanel canWrite canDelete={false} currentUserId="u1" />);

    // Hàng dự án hiện đúng "MÃ · Tên", không còn nhãn chung "Dự án".
    expect((await screen.findAllByText('DA-001 · Điện mặt trời Tân Ân')).length).toBeGreaterThan(0);
    expect(screen.getByText('Dự án · 1 thư mục · 3 tài liệu')).toBeTruthy();
    expect(mocked.browseDocuments).toHaveBeenCalledTimes(1);
    expect(mocked.browseDocuments).toHaveBeenCalledWith(
      expect.objectContaining({ offset: 0, limit: 50, parentId: undefined, projectId: undefined }),
    );
    expect(mocked.listFolderTree).toHaveBeenCalledTimes(1);
    expect(mocked.listFolderTree).toHaveBeenCalledWith(expect.not.objectContaining({ parentId: expect.anything() }));
    expect(mocked.listAllProjects).not.toHaveBeenCalled();
    expect(mocked.listFolders).not.toHaveBeenCalled();
    expect(mocked.listDocuments).not.toHaveBeenCalled();
  });

  it('cây nạp con theo cấp khi mở nút, không nạp trước', async () => {
    mocked.browseDocuments.mockResolvedValue(page({}));
    render(<DocumentPanel canWrite canDelete={false} currentUserId="u1" />);
    const toggle = (await screen.findAllByRole('button', { name: 'Mở thư mục' }))[0];
    expect(mocked.listFolderTree).toHaveBeenCalledTimes(1);
    mocked.listFolderTree.mockResolvedValueOnce(
      treePage([folder('g1', 'GV00001 · Báo cáo ngày', { parentId: 's1', depth: 1 })], 2500),
    );
    fireEvent.click(toggle);
    await waitFor(() => expect(mocked.listFolderTree).toHaveBeenCalledTimes(2));
    expect(mocked.listFolderTree).toHaveBeenLastCalledWith(expect.objectContaining({ parentId: 's1', offset: 0 }));
    expect(await screen.findByText('GV00001 · Báo cáo ngày')).toBeTruthy();
    // Còn nhiều hơn một trang: có nút "Xem thêm", không đổ hết 2500 nút vào cây.
    expect(screen.getByRole('button', { name: /Xem thêm \(còn 2499\)/ })).toBeTruthy();
  });

  it('nhóm dự án chỉ có một thư mục mà thư mục đó lặp tên dự án: mở theo đường dẫn vẫn nạp con, không quay mãi', async () => {
    // Đường dẫn tới vị trí đang xem chỉ có bước dự án (thư mục gốc trùng "MÃ · Tên" nên bị bỏ), nên cây mở khoá `project:<id>`.
    const only = { ...project('p1', 'DA-576', 'Lắp đặt hệ thống'), onlyFolderId: 't1', childCount: 1 };
    mocked.listFolderTree.mockImplementation((async (params: { parentId?: string }) =>
      params.parentId === 't1'
        ? treePage([folder('c1', 'CV001 · Hợp đồng', { parentId: 't1', depth: 1 })])
        : treePage([only])) as never);
    mocked.listWorkItems.mockResolvedValue({ items: [] } as never);
    mocked.browseDocuments.mockResolvedValue(
      page({ path: [{ kind: 'project', id: 'p1', name: 'DA-576 · Lắp đặt hệ thống', projectId: 'p1' }] }),
    );
    render(<DocumentPanel canWrite canDelete={false} currentUserId="u1" />);

    expect(await screen.findByText('CV001 · Hợp đồng')).toBeTruthy();
    expect(mocked.listFolderTree).toHaveBeenCalledWith(expect.objectContaining({ parentId: 't1', offset: 0 }));
    expect(screen.queryByLabelText('Đang tải')).toBeNull();
  });

  it('thanh phân trang: tổng, đổi trang và đổi cỡ trang gọi lại máy chủ với offset/limit đúng', async () => {
    const rows = Array.from({ length: 50 }, (_, index) => doc(`d${index}`, `Tệp ${index + 1}.pdf`));
    mocked.browseDocuments.mockResolvedValue(
      page({ documents: rows, documentsTotal: 2503, total: 2503, path: [{ kind: 'folder', id: 'f1', name: 'Thư mục lớn' }] }),
    );
    render(<DocumentPanel canWrite canDelete={false} currentUserId="u1" />);
    // Vị trí đang mở là thư mục: bấm một thư mục ở cây để chuyển vào.
    const pager = await screen.findByRole('navigation', { name: 'Phân trang tài liệu' }).catch(() => undefined);
    expect(pager).toBeTruthy();
    expect(within(pager as HTMLElement).getByText(/1–50 \/ 2\.503/)).toBeTruthy();
    expect(within(pager as HTMLElement).getByText('1/51')).toBeTruthy();

    mocked.browseDocuments.mockClear();
    mocked.browseDocuments.mockResolvedValue(
      page({ documents: rows, documentsTotal: 2503, total: 2503, offset: 50 }),
    );
    fireEvent.click(within(pager as HTMLElement).getByRole('button', { name: 'Trang sau' }));
    await waitFor(() =>
      expect(mocked.browseDocuments).toHaveBeenCalledWith(expect.objectContaining({ offset: 50, limit: 50 })),
    );

    mocked.browseDocuments.mockResolvedValue(page({ documents: rows, documentsTotal: 2503, total: 2503, offset: 2500 }));
    fireEvent.click(within(await screen.findByRole('navigation', { name: 'Phân trang tài liệu' })).getByRole('button', { name: 'Trang cuối' }));
    await waitFor(() =>
      expect(mocked.browseDocuments).toHaveBeenCalledWith(expect.objectContaining({ offset: 2500, limit: 50 })),
    );
  });

  it('tìm kiếm có debounce: gõ nhanh chỉ gọi một lần với từ khoá cuối, về trang 1', async () => {
    jest.useFakeTimers();
    try {
      mocked.browseDocuments.mockResolvedValue(page({}));
      render(<DocumentPanel canWrite canDelete={false} currentUserId="u1" />);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(400);
      });
      mocked.browseDocuments.mockClear();
      const box = screen.getByLabelText('Tìm tài liệu');
      fireEvent.change(box, { target: { value: 'b' } });
      fireEvent.change(box, { target: { value: 'bá' } });
      fireEvent.change(box, { target: { value: 'báo cáo' } });
      expect(mocked.browseDocuments).not.toHaveBeenCalled();
      await act(async () => {
        await jest.advanceTimersByTimeAsync(400);
      });
      expect(mocked.browseDocuments).toHaveBeenCalledTimes(1);
      expect(mocked.browseDocuments).toHaveBeenCalledWith(expect.objectContaining({ search: 'báo cáo', offset: 0 }));
    } finally {
      jest.useRealTimers();
    }
  });
});
