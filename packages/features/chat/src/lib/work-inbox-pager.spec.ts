/** @jest-environment jsdom */
import { act, renderHook, waitFor } from '@testing-library/react';
import { pageSizeFor, useWorkInboxPager, WORK_FALLBACK_PAGE_SIZE, WORK_MAX_PAGE_SIZE, WORK_MIN_PAGE_SIZE, WORK_ROW_HEIGHT } from './work-inbox-pager';
import type { WorkInboxPage, WorkInboxPageQuery } from './work-chat-types';

const mockInboxPage = jest.fn<Promise<WorkInboxPage>, [WorkInboxPageQuery]>();
jest.mock('./work-chat-api', () => ({ workChatApi: { inboxPage: (query: WorkInboxPageQuery) => mockInboxPage(query) } }));

const reply = (over: Partial<WorkInboxPage> = {}): WorkInboxPage => ({ items: [], hasMore: false, nextBefore: null, total: 0, page: 1, pageCount: 1, ...over });

beforeEach(() => {
  mockInboxPage.mockReset();
  mockInboxPage.mockResolvedValue(reply());
});

describe('pageSizeFor: số dòng vừa khít chiều cao khung', () => {
  it('chia chiều cao cho chiều cao dòng, làm tròn xuống', () => {
    expect(pageSizeFor(WORK_ROW_HEIGHT * 7 + 30)).toBe(7);
    expect(pageSizeFor(800)).toBe(Math.floor(800 / WORK_ROW_HEIGHT));
  });
  it('tối thiểu 3, tối đa 50; chưa đo được thì dùng cỡ tạm', () => {
    expect(pageSizeFor(10)).toBe(WORK_MIN_PAGE_SIZE);
    expect(pageSizeFor(100_000)).toBe(WORK_MAX_PAGE_SIZE);
    expect(pageSizeFor(0)).toBe(WORK_FALLBACK_PAGE_SIZE);
    expect(pageSizeFor(Number.NaN)).toBe(WORK_FALLBACK_PAGE_SIZE);
  });
});

describe('useWorkInboxPager', () => {
  it('chưa biết cỡ trang thì chưa gọi máy chủ; có cỡ trang thì tải trang 1', async () => {
    const { result, rerender } = renderHook((props: { pageSize: number | null }) => useWorkInboxPager({ pageSize: props.pageSize, refreshTick: 0 }), {
      initialProps: { pageSize: null as number | null },
    });
    expect(mockInboxPage).not.toHaveBeenCalled();
    expect(result.current.loading).toBe(true);
    rerender({ pageSize: 8 });
    await waitFor(() => expect(mockInboxPage).toHaveBeenCalledWith({ page: 1, limit: 8, q: '', filter: 'all', projectId: undefined }));
    await waitFor(() => expect(result.current.loading).toBe(false));
  });

  it('tải lại (refreshTick tăng) giữ nguyên trang đang xem', async () => {
    mockInboxPage.mockResolvedValue(reply({ total: 30, pageCount: 3, page: 1 }));
    const { result, rerender } = renderHook((props: { tick: number }) => useWorkInboxPager({ pageSize: 10, refreshTick: props.tick }), { initialProps: { tick: 0 } });
    await waitFor(() => expect(result.current.pageCount).toBe(3));
    mockInboxPage.mockResolvedValue(reply({ total: 30, pageCount: 3, page: 2 }));
    act(() => result.current.goTo(2));
    await waitFor(() => expect(mockInboxPage).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 })));
    mockInboxPage.mockClear();
    rerender({ tick: 1 });
    await waitFor(() => expect(mockInboxPage).toHaveBeenCalledWith(expect.objectContaining({ page: 2 })));
    expect(result.current.page).toBe(2);
  });

  it('trang không còn (máy chủ lùi về trang cuối) thì theo trang máy chủ trả về', async () => {
    mockInboxPage.mockResolvedValue(reply({ total: 30, pageCount: 3, page: 1 }));
    const { result, rerender } = renderHook((props: { tick: number }) => useWorkInboxPager({ pageSize: 10, refreshTick: props.tick }), { initialProps: { tick: 0 } });
    await waitFor(() => expect(result.current.pageCount).toBe(3));
    act(() => result.current.goTo(3));
    await waitFor(() => expect(mockInboxPage).toHaveBeenLastCalledWith(expect.objectContaining({ page: 3 })));
    mockInboxPage.mockResolvedValue(reply({ total: 12, pageCount: 2, page: 2 }));
    rerender({ tick: 1 });
    await waitFor(() => expect(result.current.page).toBe(2));
    expect(result.current.pageCount).toBe(2);
  });

  it('đổi bộ lọc, dự án, từ khoá hoặc cỡ trang thì về trang 1', async () => {
    mockInboxPage.mockResolvedValue(reply({ total: 50, pageCount: 5, page: 1 }));
    const { result, rerender } = renderHook((props: { size: number }) => useWorkInboxPager({ pageSize: props.size, refreshTick: 0 }), { initialProps: { size: 10 } });
    await waitFor(() => expect(result.current.pageCount).toBe(5));
    act(() => result.current.goTo(4));
    await waitFor(() => expect(result.current.page).toBe(4));
    act(() => result.current.setFilter('unread'));
    await waitFor(() => expect(mockInboxPage).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, filter: 'unread' })));
    act(() => result.current.goTo(3));
    await waitFor(() => expect(result.current.page).toBe(3));
    rerender({ size: 12 });
    await waitFor(() => expect(mockInboxPage).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, limit: 12 })));
    expect(result.current.page).toBe(1);
  });

  it('goTo bị kẹp trong [1, số trang]', async () => {
    mockInboxPage.mockResolvedValue(reply({ total: 30, pageCount: 3, page: 1 }));
    const { result } = renderHook(() => useWorkInboxPager({ pageSize: 10, refreshTick: 0 }));
    await waitFor(() => expect(result.current.pageCount).toBe(3));
    act(() => result.current.goTo(99));
    expect(result.current.page).toBe(3);
    act(() => result.current.goTo(-4));
    expect(result.current.page).toBe(1);
  });

  it('kết quả của yêu cầu cũ (đến muộn) không ghi đè kết quả mới', async () => {
    let resolveOld: (value: WorkInboxPage) => void = () => undefined;
    mockInboxPage.mockImplementationOnce(() => new Promise<WorkInboxPage>((resolve) => (resolveOld = resolve)));
    mockInboxPage.mockResolvedValue(reply({ total: 2, pageCount: 1, page: 1 }));
    const { result, rerender } = renderHook((props: { tick: number }) => useWorkInboxPager({ pageSize: 10, refreshTick: props.tick }), { initialProps: { tick: 0 } });
    rerender({ tick: 1 });
    await waitFor(() => expect(result.current.total).toBe(2));
    await act(async () => resolveOld(reply({ total: 99, pageCount: 10, page: 1 })));
    expect(result.current.total).toBe(2);
  });
});
