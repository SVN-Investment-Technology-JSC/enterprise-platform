import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ProjectSummary } from '@enterprise-platform/contracts-workspace';
import { listAllProjects, type ListAllProjectsOptions } from '../workspace-api';
import { clearProjectListCache, readProjectListCache, writeProjectListCache } from '../project-list-cache';
import { ProjectsListView } from './projects-list-view';

// Test dựng danh sách lớn: trên máy CI chậm hoặc chạy song song thì 5s mặc định không đủ.
jest.setTimeout(30_000);

jest.mock('../workspace-api', () => ({
  listAllProjects: jest.fn(),
  listProjects: jest.fn().mockResolvedValue({ items: [], total: 0 }),
  listCustomers: jest.fn().mockResolvedValue([]),
  listProjectTypes: jest.fn().mockResolvedValue({ items: [] }),
  listProjectGroups: jest.fn().mockResolvedValue({ items: [], canEdit: false }),
  listTags: jest.fn().mockResolvedValue({ items: [] }),
  loadDirectory: jest.fn().mockResolvedValue({ people: [], degraded: false }),
  loadMyWorkProjectLoad: jest.fn().mockResolvedValue({ items: [] }),
  listProjectReportGroups: jest.fn(),
  listMembers: jest.fn().mockResolvedValue({ items: [] }),
}));
jest.mock('./project-form', () => ({ ProjectForm: () => null }));

const listAll = listAllProjects as jest.Mock;

const project = (index: number, patch: Partial<ProjectSummary> = {}) =>
  ({
    id: `p-${index}`,
    code: `P-${index}`,
    name: `Dự án số ${index}`,
    status: 'active',
    ownerUserId: 'u',
    createdBy: 'u',
    progressPercent: 0,
    progressMethod: 'avg_tasks',
    metadata: {},
    createdAt: '2026-10-23T02:17:00.000Z',
    updatedAt: '2026-10-23T02:17:00.000Z',
    totalItems: 0,
    closedItems: 0,
    overdueItems: 0,
    ...patch,
  }) as unknown as ProjectSummary;

/** Promise chưa xong, tự giải khi gọi `resolve`. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function openAllTab(props: { currentUserId?: string } = {}) {
  render(<ProjectsListView onOpenProject={jest.fn()} {...props} />);
  await act(async () => {
    fireEvent.click(screen.getByRole('tab', { name: /^Tất cả/ }));
  });
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  clearProjectListCache();
  listAll.mockReset();
});

afterEach(() => {
  cleanup();
  delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
});

describe('danh sách dự án: hiện ngay bản đã lưu rồi làm mới ngầm', () => {
  it('cùng người dùng: thấy ngay bản trước trong lúc tải, xong thì thay bằng bản mới và lưu lại', async () => {
    writeProjectListCache('u1', 'all', [project(1)], 0);
    const pending = deferred<ProjectSummary[]>();
    listAll.mockReturnValue(pending.promise);
    await openAllTab({ currentUserId: 'u1' });
    expect(screen.getByText('Dự án số 1')).toBeTruthy();
    expect(screen.getByText(/đang làm mới/)).toBeTruthy();

    await act(async () => {
      pending.resolve([project(1), project(2)]);
    });
    expect(screen.getByText('Dự án số 2')).toBeTruthy();
    expect(screen.queryByText(/đang làm mới/)).toBeNull();
    expect(readProjectListCache('u1', 'all')?.items.map((item) => item.id)).toEqual(['p-1', 'p-2']);
  });

  it('người dùng khác (hay chưa biết là ai) không thấy bản đã lưu', async () => {
    writeProjectListCache('u1', 'all', [project(1)], 0);
    listAll.mockReturnValue(new Promise(() => undefined));
    await openAllTab({ currentUserId: 'u2' });
    expect(screen.queryByText('Dự án số 1')).toBeNull();
    expect(screen.getAllByText('Đang tải…').length).toBeGreaterThan(0);
  });
});

describe('danh sách dự án: hiện dần khi chưa có gì', () => {
  it('trang đầu về là hiện, kèm "đang tải x/y"; xong thì đủ', async () => {
    const pending = deferred<ProjectSummary[]>();
    listAll.mockImplementation((_max: number, _filter: unknown, options?: ListAllProjectsOptions) => {
      options?.onProgress?.([project(1)], 2);
      return pending.promise;
    });
    await openAllTab();
    expect(screen.getByText('Dự án số 1')).toBeTruthy();
    expect(screen.getByText(/đang tải 1\/2/)).toBeTruthy();
    await act(async () => {
      pending.resolve([project(1), project(2)]);
    });
    expect(screen.getByText('Dự án số 2')).toBeTruthy();
    expect(screen.queryByText(/đang tải 1\/2/)).toBeNull();
  });

  it('lần tải cũ về sau lần tải mới thì bị bỏ qua', async () => {
    const slow = deferred<ProjectSummary[]>();
    const fast = deferred<ProjectSummary[]>();
    listAll.mockReturnValueOnce(slow.promise).mockReturnValueOnce(fast.promise);
    await openAllTab();
    // Lần 1 (tab nhớ sẵn) đang chờ; bấm Tải lại tạo lần 2.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
    });
    await act(async () => {
      fast.resolve([project(2)]);
    });
    await act(async () => {
      slow.resolve([project(1)]);
    });
    expect(screen.getByText('Dự án số 2')).toBeTruthy();
    expect(screen.queryByText('Dự án số 1')).toBeNull();
  });
});

describe('danh sách dự án lớn: dựng theo lô khi cuộn', () => {
  beforeEach(() => {
    // jsdom không có IntersectionObserver; bản giả không bao giờ báo "đã thấy", nên chỉ nút "Hiện thêm" dựng tiếp.
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = class {
      observe = jest.fn();
      disconnect = jest.fn();
    };
  });

  it('450 dự án: dựng 200 dòng, "Hiện thêm" dựng tiếp; chọn tất cả vẫn chọn đủ 450', async () => {
    listAll.mockResolvedValue(Array.from({ length: 450 }, (_, index) => project(index)));
    await openAllTab();
    const table = screen.getByRole('table');
    expect(table.querySelectorAll('[data-project-row]')).toHaveLength(200);
    fireEvent.click(screen.getByRole('button', { name: 'Hiện thêm 200 dự án (còn 250)' }));
    expect(table.querySelectorAll('[data-project-row]')).toHaveLength(400);
    fireEvent.click(screen.getByRole('button', { name: 'Hiện thêm 50 dự án (còn 50)' }));
    expect(table.querySelectorAll('[data-project-row]')).toHaveLength(450);
    expect(screen.queryByRole('button', { name: /Hiện thêm/ })).toBeNull();

    fireEvent.click(within(table).getByRole('checkbox', { name: 'Chọn tất cả' }));
    expect(screen.getByText(/đã chọn 450/)).toBeTruthy();
  });

  it('sắp xếp và lọc chạy trên toàn bộ dữ liệu, không chỉ phần đã dựng', async () => {
    // Tên xếp theo chữ: "Dự án số 0", "Dự án số 1", "Dự án số 10"... — dự án cuối mảng vẫn lên đầu nếu tên nhỏ nhất.
    const many = Array.from({ length: 449 }, (_, index) => project(index + 1));
    listAll.mockResolvedValue([...many, project(999, { name: 'A đầu bảng' })]);
    await openAllTab();
    const rows = screen.getByRole('table').querySelectorAll('[data-project-row]');
    expect(rows[0]?.getAttribute('data-project-row')).toBe('p-999');
  });
});
