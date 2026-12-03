/** @jest-environment jsdom */
import { act, renderHook, waitFor } from '@testing-library/react';
import { useWorkInboxPager, WORK_PAGE_SIZE } from './work-inbox-pager';
import type { WorkInboxItem, WorkInboxPage, WorkInboxPageQuery } from './work-chat-types';

const mockInboxPage = jest.fn<Promise<WorkInboxPage>, [WorkInboxPageQuery]>();
jest.mock('./work-chat-api', () => ({ workChatApi: { inboxPage: (query: WorkInboxPageQuery) => mockInboxPage(query) } }));

const reply = (over: Partial<WorkInboxPage> = {}): WorkInboxPage => ({ items: [], hasMore: false, nextBefore: null, total: 0, page: 1, pageCount: 1, ...over });
const row = (id: string): WorkInboxItem => ({ channelId: `c${id}`, workItemId: `w${id}` }) as unknown as WorkInboxItem;
const rows = (from: number, count: number): WorkInboxItem[] => Array.from({ length: count }, (_, index) => row(String(from + index)));

beforeEach(() => {
  mockInboxPage.mockReset();
  mockInboxPage.mockResolvedValue(reply());
});

describe('useWorkInboxPager (cuộn vô hạn)', () => {
  it('tải trang 1 với cỡ trang cố định', async () => {
    const { result } = renderHook(() => useWorkInboxPager({ refreshTick: 0 }));
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(mockInboxPage).toHaveBeenCalledWith({ page: 1, limit: WORK_PAGE_SIZE, q: '', filter: 'all', projectId: undefined }));
    await waitFor(() => expect(result.current.loading).toBe(false));
  });

  it('loadMore nối trang kế vào cuối; hết trang thì hasMore = false và không gọi thêm', async () => {
    mockInboxPage.mockImplementation(async ({ page }) =>
      reply({ items: rows((page - 1) * 30, page === 3 ? 5 : 30), total: 65, page, pageCount: 3 }),
    );
    const { result } = renderHook(() => useWorkInboxPager({ refreshTick: 0 }));
    await waitFor(() => expect(result.current.items).toHaveLength(30));
    expect(result.current.hasMore).toBe(true);
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.items).toHaveLength(60));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.items).toHaveLength(65));
    expect(result.current.hasMore).toBe(false);
    mockInboxPage.mockClear();
    act(() => result.current.loadMore());
    expect(mockInboxPage).not.toHaveBeenCalled();
    expect(result.current.total).toBe(65);
  });

  it('dòng trùng giữa hai trang (tin mới đẩy dòng xuống) chỉ hiện một lần', async () => {
    mockInboxPage.mockImplementation(async ({ page }) =>
      reply({ items: page === 1 ? rows(0, 30) : rows(29, 5), total: 40, page, pageCount: 2 }),
    );
    const { result } = renderHook(() => useWorkInboxPager({ refreshTick: 0 }));
    await waitFor(() => expect(result.current.items).toHaveLength(30));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.items).toHaveLength(34));
  });

  it('tải lại (refreshTick tăng) giữ số trang đang xem, không nhảy về đầu', async () => {
    mockInboxPage.mockImplementation(async ({ page }) => reply({ items: rows((page - 1) * 30, 30), total: 90, page, pageCount: 3 }));
    const { result, rerender } = renderHook((props: { tick: number }) => useWorkInboxPager({ refreshTick: props.tick }), { initialProps: { tick: 0 } });
    await waitFor(() => expect(result.current.items).toHaveLength(30));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.items).toHaveLength(60));
    mockInboxPage.mockClear();
    rerender({ tick: 1 });
    await waitFor(() => expect(mockInboxPage).toHaveBeenCalledTimes(2));
    expect(mockInboxPage.mock.calls.map(([query]) => query.page)).toEqual([1, 2]);
    await waitFor(() => expect(result.current.items).toHaveLength(60));
  });

  it('đổi bộ lọc, dự án hoặc từ khoá thì làm lại từ trang 1', async () => {
    mockInboxPage.mockImplementation(async ({ page, filter }) =>
      reply({ items: filter === 'unread' ? rows(100, 2) : rows((page - 1) * 30, 30), total: filter === 'unread' ? 2 : 90, page, pageCount: filter === 'unread' ? 1 : 3 }),
    );
    const { result } = renderHook(() => useWorkInboxPager({ refreshTick: 0 }));
    await waitFor(() => expect(result.current.items).toHaveLength(30));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.items).toHaveLength(60));
    act(() => result.current.setFilter('unread'));
    await waitFor(() => expect(mockInboxPage).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, filter: 'unread' })));
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    expect(result.current.hasMore).toBe(false);
    act(() => result.current.setProjectId('pb'));
    await waitFor(() => expect(mockInboxPage).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, projectId: 'pb' })));
  });

  it('kết quả của yêu cầu cũ (đến muộn) không ghi đè kết quả mới', async () => {
    let resolveOld: (value: WorkInboxPage) => void = () => undefined;
    mockInboxPage.mockImplementationOnce(() => new Promise<WorkInboxPage>((resolve) => (resolveOld = resolve)));
    mockInboxPage.mockResolvedValue(reply({ items: rows(0, 2), total: 2, pageCount: 1, page: 1 }));
    const { result, rerender } = renderHook((props: { tick: number }) => useWorkInboxPager({ refreshTick: props.tick }), { initialProps: { tick: 0 } });
    rerender({ tick: 1 });
    await waitFor(() => expect(result.current.total).toBe(2));
    await act(async () => resolveOld(reply({ items: rows(50, 9), total: 99, pageCount: 10, page: 1 })));
    expect(result.current.total).toBe(2);
    expect(result.current.items).toHaveLength(2);
  });
});
