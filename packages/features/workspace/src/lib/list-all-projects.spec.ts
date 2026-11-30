import type { ProjectSummary } from '@enterprise-platform/contracts-workspace';
import { authFetch } from '@enterprise-platform/shared-ui';
import { PROJECT_BULK_PAGE_SIZE, listAllProjects } from './workspace-api';

jest.mock('@enterprise-platform/shared-ui', () => ({ authFetch: jest.fn() }));

const fetchMock = authFetch as jest.Mock;

const project = (index: number) => ({ id: `p${index}`, code: `P-${index}`, name: `Dự án ${index}` }) as ProjectSummary;

/**
 * Server giả: `total` dự án, kẹp cỡ trang ở `maxPageSize`, trả chậm theo `delay(page)` (để các trang về lệch thứ tự),
 * lỗi ở các trang trong `failPages`. Ghi lại số request đang chạy cùng lúc.
 */
function fakeServer(options: {
  total: number;
  maxPageSize?: number;
  delay?: (page: number) => number;
  failPages?: readonly number[];
  shift?: (page: number) => number;
}) {
  const requested: { page: number; pageSize: number }[] = [];
  let running = 0;
  let peak = 0;
  fetchMock.mockImplementation(async (url: string) => {
    const query = new URL(url, 'http://x').searchParams;
    const page = Number(query.get('page'));
    const pageSize = Math.min(Number(query.get('pageSize')), options.maxPageSize ?? 500);
    requested.push({ page, pageSize });
    running += 1;
    peak = Math.max(peak, running);
    await new Promise((resolve) => setTimeout(resolve, options.delay?.(page) ?? 0));
    running -= 1;
    if (options.failPages?.includes(page)) {
      return { ok: false, status: 500, json: async () => ({ code: 'BOOM', message: `Trang ${page} lỗi` }) };
    }
    const start = (page - 1) * pageSize + (options.shift?.(page) ?? 0);
    const items = Array.from({ length: Math.max(Math.min(pageSize, options.total - start), 0) }, (_, i) => project(start + i));
    return { ok: true, status: 200, json: async () => ({ items, total: options.total, page, pageSize }) };
  });
  return { requested, peak: () => peak };
}

beforeEach(() => fetchMock.mockReset());

describe('listAllProjects — tải song song nhiều trang', () => {
  it('1000 dự án: trang đầu rồi 3 trang song song, ghép đúng thứ tự dù trang về lệch', async () => {
    // Trang sau về TRƯỚC trang trước.
    const server = fakeServer({ total: 1000, delay: (page) => (page === 1 ? 0 : (6 - page) * 5) });
    const items = await listAllProjects(20, { archived: 'exclude' });
    expect(items).toHaveLength(1000);
    expect(items.map((item) => item.id)).toEqual(Array.from({ length: 1000 }, (_, i) => `p${i}`));
    expect(server.requested).toHaveLength(4);
    expect(server.requested.every((entry) => entry.pageSize === PROJECT_BULK_PAGE_SIZE)).toBe(true);
    expect(server.requested[0]?.page).toBe(1);
    expect(fetchMock.mock.calls[0]?.[0]).toContain('archived=exclude');
  });

  it('không quá `concurrency` request cùng lúc', async () => {
    const server = fakeServer({ total: 3000, delay: () => 3 });
    const items = await listAllProjects(20, {}, { concurrency: 3 });
    expect(items).toHaveLength(3000);
    expect(server.requested).toHaveLength(12);
    expect(server.peak()).toBeLessThanOrEqual(3);
  });

  it('server cũ còn trần 60: chia trang theo cỡ server trả về, vẫn đủ', async () => {
    const server = fakeServer({ total: 130, maxPageSize: 60 });
    const items = await listAllProjects();
    expect(items.map((item) => item.id)).toEqual(Array.from({ length: 130 }, (_, i) => `p${i}`));
    expect(server.requested.map((entry) => entry.page)).toEqual([1, 2, 3]);
  });

  it('một trang: chỉ một request; danh sách rỗng cũng vậy', async () => {
    fakeServer({ total: 7 });
    expect(await listAllProjects()).toHaveLength(7);
    fetchMock.mockClear();
    fakeServer({ total: 0 });
    expect(await listAllProjects()).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('bỏ dòng trùng khi danh sách xê dịch giữa hai lượt gọi (dự án mới đẩy dòng sang trang sau)', async () => {
    fakeServer({ total: 600, shift: (page) => (page === 2 ? -1 : 0) });
    const items = await listAllProjects();
    expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
  });

  it('có trần số trang', async () => {
    const server = fakeServer({ total: 5000 });
    const items = await listAllProjects(2);
    expect(items).toHaveLength(2 * PROJECT_BULK_PAGE_SIZE);
    expect(server.requested).toHaveLength(2);
  });

  it('một trang lỗi: cả lần gom lỗi với thông báo của server, không gọi thêm trang mới', async () => {
    const server = fakeServer({ total: 2500, failPages: [2], delay: (page) => (page === 2 ? 1 : 20) });
    await expect(listAllProjects(20, {}, { concurrency: 2 })).rejects.toMatchObject({ message: 'Trang 2 lỗi' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    // Trang 1, hai trang đầu tiên của 2 luồng (2, 3); sau khi trang 2 lỗi không xin thêm trang nào ngoài trang đang chạy.
    expect(server.requested.map((entry) => entry.page).sort((a, b) => a - b)).toEqual([1, 2, 3]);
  });

  it('báo tiến độ theo thứ tự trang, lần cuối là đủ danh sách', async () => {
    fakeServer({ total: 700, delay: (page) => (page === 2 ? 15 : 0) });
    const seen: { count: number; total: number; firstId?: string }[] = [];
    const items = await listAllProjects(20, {}, {
      onProgress: (partial, total) => seen.push({ count: partial.length, total, firstId: partial[0]?.id }),
    });
    expect(seen[0]).toEqual({ count: 250, total: 700, firstId: 'p0' });
    expect(seen.at(-1)).toEqual({ count: 700, total: 700, firstId: 'p0' });
    expect(seen.every((entry) => entry.firstId === 'p0')).toBe(true);
    expect(items).toHaveLength(700);
  });

  it('huỷ: dừng xin trang mới, từ chối với AbortError', async () => {
    const server = fakeServer({ total: 5000, delay: () => 5 });
    const controller = new AbortController();
    const pending = listAllProjects(20, {}, {
      signal: controller.signal,
      concurrency: 1,
      onProgress: (partial) => {
        if (partial.length >= 500) controller.abort();
      },
    });
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(server.requested.length).toBeLessThan(20);
  });
});
