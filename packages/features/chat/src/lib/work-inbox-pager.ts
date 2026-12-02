'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChatApiError } from './chat-api';
import { workChatApi } from './work-chat-api';
import type { WorkInboxFilter, WorkInboxItem } from './work-chat-types';

/**
 * Chiều cao một dòng của tab "Dự án & Công việc" (px). PHẢI khớp `--work-row-height` trong `chat.module.scss`: số dòng mỗi trang
 * bằng chiều cao vùng danh sách chia cho số này, nên mỗi trang vừa khít khung và không có thanh cuộn.
 */
export const WORK_ROW_HEIGHT = 80;
/** Tối thiểu 3 (không phải 5): khung quá thấp thì ít dòng còn hơn dòng bị cắt dở, vì vùng danh sách không cuộn. */
export const WORK_MIN_PAGE_SIZE = 3;
/** Khớp mức tối đa máy chủ chấp nhận cho một trang (`MAX_INBOX_PAGE_SIZE`). */
export const WORK_MAX_PAGE_SIZE = 50;
/** Trước khi đo được khung (môi trường không có ResizeObserver): cỡ trang tạm. */
export const WORK_FALLBACK_PAGE_SIZE = 10;
const SEARCH_DEBOUNCE_MS = 250;

/** Số dòng vừa khít vùng danh sách cao `boxHeight` px, trong khoảng [3, 50]. */
export function pageSizeFor(boxHeight: number, rowHeight: number = WORK_ROW_HEIGHT): number {
  if (!Number.isFinite(boxHeight) || boxHeight <= 0) return WORK_FALLBACK_PAGE_SIZE;
  return Math.min(WORK_MAX_PAGE_SIZE, Math.max(WORK_MIN_PAGE_SIZE, Math.floor(boxHeight / rowHeight)));
}

export interface WorkInboxPager {
  readonly items: readonly WorkInboxItem[];
  readonly total: number;
  readonly page: number;
  readonly pageCount: number;
  /** Chưa có dữ liệu lần nào. */
  readonly loading: boolean;
  /** Đang tải một trang (đã có dữ liệu cũ hiển thị). */
  readonly fetching: boolean;
  /** Tenant không có Workspace hoặc không có quyền: ẩn danh sách. */
  readonly unavailable: boolean;
  readonly query: string;
  readonly filter: WorkInboxFilter;
  readonly projectId: string;
  readonly filtered: boolean;
  readonly setQuery: (value: string) => void;
  readonly setFilter: (value: WorkInboxFilter) => void;
  readonly setProjectId: (value: string) => void;
  readonly clearFilters: () => void;
  readonly goTo: (page: number) => void;
  /** Sửa ngay một dòng đang hiện (không đợi tải lại): đổi tuỳ chọn, đánh dấu đã đọc, đổi tên gợi nhớ. */
  readonly patchItem: (workItemId: string, patch: (item: WorkInboxItem) => WorkInboxItem) => void;
  /** Bỏ ngay một dòng đang hiện (ẩn, xoá hội thoại). */
  readonly removeItem: (workItemId: string) => void;
}

/**
 * Danh sách phân trang của tab "Dự án & Công việc": mỗi trang là đúng `pageSize` dòng (giao diện đo theo chiều cao khung). Giữ nguyên
 * trang đang xem khi có tin mới / đổi ghim / ẩn (`refreshTick` tăng thì tải lại cùng trang; máy chủ lùi về trang cuối nếu trang đó không
 * còn). Đổi từ khoá, bộ lọc, dự án hoặc cỡ trang thì về trang 1. Từ khoá gõ được dồn lại một nhịp ngắn trước khi hỏi máy chủ.
 */
export function useWorkInboxPager(options: { readonly pageSize: number | null; readonly refreshTick: number; readonly enabled?: boolean }): WorkInboxPager {
  const { pageSize, refreshTick } = options;
  const enabled = options.enabled !== false;
  const [query, setQueryState] = useState('');
  const [debounced, setDebounced] = useState('');
  const [filter, setFilterState] = useState<WorkInboxFilter>('all');
  const [projectId, setProjectIdState] = useState('');
  const [data, setData] = useState<{ items: readonly WorkInboxItem[]; total: number; pageCount: number } | null>(null);
  const [fetching, setFetching] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [pageState, setPageState] = useState<{ scope: string; page: number }>({ scope: '', page: 1 });
  const requestId = useRef(0);

  useEffect(() => {
    if (query === debounced) return undefined;
    const timer = setTimeout(() => setDebounced(query), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [debounced, query]);

  // Phạm vi của số trang: đổi bất kỳ thứ nào trong đó thì số trang tự về 1 (không cần effect đặt lại, tránh tải hai lần).
  const scope = `${pageSize ?? 0}|${debounced.trim()}|${filter}|${projectId}`;
  const page = pageState.scope === scope ? pageState.page : 1;

  useEffect(() => {
    if (!enabled || pageSize === null || unavailable) return undefined;
    const mine = (requestId.current += 1);
    setFetching(true);
    workChatApi
      .inboxPage({ page, limit: pageSize, q: debounced, filter, projectId: projectId || undefined })
      .then((result) => {
        if (mine !== requestId.current) return;
        if (!Array.isArray(result?.items)) throw new Error('Không tải được trao đổi công việc.');
        setData({ items: result.items, total: result.total ?? result.items.length, pageCount: Math.max(1, result.pageCount ?? 1) });
        // Máy chủ lùi về trang cuối khi trang xin không còn: theo đúng trang thực trả về.
        if (result.page !== undefined && result.page !== page) setPageState({ scope, page: result.page });
      })
      .catch((cause: unknown) => {
        if (mine !== requestId.current) return;
        if (cause instanceof ChatApiError && (cause.status === 403 || cause.status === 404)) setUnavailable(true);
      })
      .finally(() => {
        if (mine === requestId.current) setFetching(false);
      });
    return undefined;
  }, [debounced, enabled, filter, page, pageSize, projectId, refreshTick, scope, unavailable]);

  const setQuery = useCallback((value: string) => setQueryState(value), []);
  const setFilter = useCallback((value: WorkInboxFilter) => setFilterState(value), []);
  const setProjectId = useCallback((value: string) => setProjectIdState(value), []);
  const clearFilters = useCallback(() => {
    setQueryState('');
    setDebounced('');
    setFilterState('all');
    setProjectIdState('');
  }, []);
  const goTo = useCallback(
    (target: number) => setPageState({ scope, page: Math.max(1, Math.min(target, data?.pageCount ?? 1)) }),
    [data?.pageCount, scope],
  );
  const patchItem = useCallback((workItemId: string, patch: (item: WorkInboxItem) => WorkInboxItem) => {
    setData((current) => (current ? { ...current, items: current.items.map((item) => (item.workItemId === workItemId ? patch(item) : item)) } : current));
  }, []);
  const removeItem = useCallback((workItemId: string) => {
    setData((current) =>
      current ? { ...current, items: current.items.filter((item) => item.workItemId !== workItemId), total: Math.max(0, current.total - 1) } : current,
    );
  }, []);

  return useMemo(
    () => ({
      items: data?.items ?? [],
      total: data?.total ?? 0,
      page,
      pageCount: data?.pageCount ?? 1,
      loading: data === null && !unavailable,
      fetching,
      unavailable,
      query,
      filter,
      projectId,
      filtered: query.trim() !== '' || filter !== 'all' || projectId !== '',
      setQuery,
      setFilter,
      setProjectId,
      clearFilters,
      goTo,
      patchItem,
      removeItem,
    }),
    [clearFilters, data, fetching, filter, goTo, page, patchItem, projectId, query, removeItem, setFilter, setProjectId, setQuery, unavailable],
  );
}
