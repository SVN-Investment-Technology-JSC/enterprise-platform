/** @jest-environment jsdom */
import { act, renderHook, waitFor } from '@testing-library/react';
import { useWorkInboxGroupPager, WORK_FILTER_STORAGE_KEY, WORK_GROUP_PAGE_SIZE } from './work-inbox-group-pager';
import type { WorkInboxGroup, WorkInboxGroupPage, WorkInboxPageQuery } from './work-chat-types';

const mockInboxGroups = jest.fn<Promise<WorkInboxGroupPage>, [WorkInboxPageQuery]>();
jest.mock('./work-chat-api', () => ({ workChatApi: { inboxGroups: (query: WorkInboxPageQuery) => mockInboxGroups(query) } }));

const group = (id: string): WorkInboxGroup => ({ projectId: `p${id}`, projectCode: `DA${id}`, projectName: `Dự án ${id}`, lastMessageAt: '2026-12-01T00:00:00.000Z', unread: 0, channelCount: 1, general: null, items: [] }) as unknown as WorkInboxGroup;
const groups = (from: number, count: number) => Array.from({ length: count }, (_, index) => group(String(from + index)));
const reply = (page: number, pageCount: number, count: number): WorkInboxGroupPage =>
  ({ groups: groups((page - 1) * WORK_GROUP_PAGE_SIZE, count), hasMore: page < pageCount, total: 45, channelTotal: 45, page, pageCount, pageSize: WORK_GROUP_PAGE_SIZE }) as WorkInboxGroupPage;

beforeEach(() => {
  window.localStorage.clear();
  mockInboxGroups.mockReset();
  mockInboxGroups.mockImplementation(async ({ page }) => reply(page, 3, page === 3 ? 5 : WORK_GROUP_PAGE_SIZE));
});

describe('useWorkInboxGroupPager', () => {
  it('trang đầu 20 dự án; loadMore nối trang kế, hết trang thì hasMore = false', async () => {
    const { result } = renderHook(() => useWorkInboxGroupPager({ refreshTick: 0 }));
    await waitFor(() => expect(result.current.groups).toHaveLength(20));
    expect(mockInboxGroups).toHaveBeenCalledWith({ page: 1, limit: 20, q: '', filter: 'all', projectId: undefined });
    expect(result.current.hasMore).toBe(true);
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.groups).toHaveLength(40));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.groups).toHaveLength(45));
    expect(result.current.hasMore).toBe(false);
  });

  it('tải lại do tin mới (refreshTick): các trang đã xem sau trang 1 được gọi SONG SONG, không nhảy về đầu', async () => {
    const { result, rerender } = renderHook(({ tick }) => useWorkInboxGroupPager({ refreshTick: tick }), { initialProps: { tick: 0 } });
    await waitFor(() => expect(result.current.groups).toHaveLength(20));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.groups).toHaveLength(40));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.groups).toHaveLength(45));
    mockInboxGroups.mockClear();
    const releases: (() => void)[] = [];
    mockInboxGroups.mockImplementation(
      ({ page }) => new Promise((resolve) => releases.push(() => resolve(reply(page, 3, page === 3 ? 5 : WORK_GROUP_PAGE_SIZE)))),
    );
    rerender({ tick: 1 });
    // Trang 1 trước; khi nó về thì trang 2 và 3 cùng được hỏi (không đợi nhau).
    await waitFor(() => expect(mockInboxGroups).toHaveBeenCalledTimes(1));
    // Dữ liệu cũ vẫn hiện trong lúc làm mới nền.
    expect(result.current.groups).toHaveLength(45);
    await act(async () => releases[0]?.());
    await waitFor(() => expect(mockInboxGroups).toHaveBeenCalledTimes(3));
    expect(mockInboxGroups.mock.calls.map(([query]) => query.page)).toEqual([1, 2, 3]);
    await act(async () => {
      releases[1]?.();
      releases[2]?.();
    });
    await waitFor(() => expect(result.current.fetching).toBe(false));
    expect(result.current.groups).toHaveLength(45);
  });

  it('nhớ bộ lọc chọn lần cuối cho lần mở sau; "Bỏ lọc" quay về Tất cả', async () => {
    const first = renderHook(() => useWorkInboxGroupPager({ refreshTick: 0 }));
    await waitFor(() => expect(first.result.current.groups).toHaveLength(20));
    act(() => first.result.current.setFilter('unread'));
    first.unmount();

    const again = renderHook(() => useWorkInboxGroupPager({ refreshTick: 0 }));
    expect(again.result.current.filter).toBe('unread');
    await waitFor(() => expect(mockInboxGroups).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, filter: 'unread' })));
    act(() => again.result.current.clearFilters());
    again.unmount();

    const third = renderHook(() => useWorkInboxGroupPager({ refreshTick: 0 }));
    expect(third.result.current.filter).toBe('all');
    window.localStorage.setItem(WORK_FILTER_STORAGE_KEY, 'rác');
    third.unmount();
    expect(renderHook(() => useWorkInboxGroupPager({ refreshTick: 0 })).result.current.filter).toBe('all');
  });
});
