'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChatApiError } from './chat-api';
import { workChatApi } from './work-chat-api';
import type { WorkInboxFilter, WorkInboxGroup, WorkInboxItem } from './work-chat-types';
import { mergeGroups, normalizeGroup, patchChannel, removeChannel } from './work-inbox-groups';

/** Số DỰ ÁN tải mỗi lần cuộn tới cuối (máy chủ nhận tối đa 50 một trang). */
export const WORK_GROUP_PAGE_SIZE = 20;
const SEARCH_DEBOUNCE_MS = 250;

/** Bộ lọc Tất cả / Chưa đọc / Có @ người dùng chọn lần cuối: mở lại khung chat thì giữ nguyên, không quay về "Tất cả". */
export const WORK_FILTER_STORAGE_KEY = 'ep-chat.work-filter.v1';
const WORK_FILTERS: readonly WorkInboxFilter[] = ['all', 'unread', 'mentions'];

export function readSavedWorkFilter(): WorkInboxFilter {
  try {
    const raw = typeof window === 'undefined' ? null : window.localStorage.getItem(WORK_FILTER_STORAGE_KEY);
    return WORK_FILTERS.includes(raw as WorkInboxFilter) ? (raw as WorkInboxFilter) : 'all';
  } catch {
    return 'all';
  }
}

function saveWorkFilter(value: WorkInboxFilter): void {
  try {
    if (value === 'all') window.localStorage.removeItem(WORK_FILTER_STORAGE_KEY);
    else window.localStorage.setItem(WORK_FILTER_STORAGE_KEY, value);
  } catch {
    // Trình duyệt chặn lưu (chế độ riêng tư...): vẫn lọc được, chỉ không nhớ.
  }
}

export interface WorkInboxGroupPager {
  readonly groups: readonly WorkInboxGroup[];
  /** Tổng số dự án (khớp bộ lọc) và tổng số kênh bên trong. */
  readonly total: number;
  readonly channelTotal: number;
  /** Chưa có dữ liệu lần nào. */
  readonly loading: boolean;
  /** Đang tải thêm một trang (đã có dữ liệu cũ hiển thị). */
  readonly fetching: boolean;
  /** Còn trang chưa tải: cuộn tới cuối thì gọi `loadMore`. */
  readonly hasMore: boolean;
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
  /** Tải trang kế tiếp (không làm gì nếu đang tải hoặc hết trang). */
  readonly loadMore: () => void;
  /** Sửa ngay một dòng đang hiện (không đợi tải lại): đổi tuỳ chọn, đánh dấu đã đọc. */
  readonly patchItem: (workItemId: string, patch: (item: WorkInboxItem) => WorkInboxItem) => void;
  /** Bỏ ngay một dòng đang hiện (ẩn, xoá hội thoại). */
  readonly removeItem: (workItemId: string) => void;
}

interface Loaded {
  readonly scope: string;
  readonly groups: readonly WorkInboxGroup[];
  readonly total: number;
  readonly channelTotal: number;
  readonly pageCount: number;
  /** Số trang đã nối vào `items`. */
  readonly pages: number;
}

/**
 * Danh sách "Dự án & Công việc" GOM THEO DỰ ÁN (mỗi dự án một dòng, các công việc con nằm trong), tải dần khi cuộn: trang đầu tải ngay, cuộn tới cuối thì tải trang kế (`loadMore`), áp dụng cho cả ba tab
 * Tất cả / Chưa đọc / Có @. Khi có tin mới hoặc đổi ghim/ẩn (`refreshTick` tăng) thì tải lại đúng số trang đang xem để giữ nguyên vị trí
 * cuộn. Đổi từ khoá, bộ lọc hoặc dự án thì làm lại từ trang 1. Từ khoá gõ được dồn lại một nhịp ngắn trước khi hỏi máy chủ.
 */
export function useWorkInboxGroupPager(options: { readonly refreshTick: number; readonly enabled?: boolean }): WorkInboxGroupPager {
  const { refreshTick } = options;
  const enabled = options.enabled !== false;
  const [query, setQueryState] = useState('');
  const [debounced, setDebounced] = useState('');
  const [filter, setFilterState] = useState<WorkInboxFilter>(readSavedWorkFilter);
  const [projectId, setProjectIdState] = useState('');
  const [data, setData] = useState<Loaded | null>(null);
  const [fetching, setFetching] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const requestId = useRef(0);
  const busy = useRef(false);
  const dataRef = useRef<Loaded | null>(null);
  dataRef.current = data;

  useEffect(() => {
    if (query === debounced) return undefined;
    const timer = setTimeout(() => setDebounced(query), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [debounced, query]);

  const scope = `${debounced.trim()}|${filter}|${projectId}`;

  // Tải lại từ đầu khi đổi phạm vi; khi chỉ `refreshTick` đổi thì tải lại đúng số trang đã có (không nhảy về đầu danh sách).
  useEffect(() => {
    if (!enabled || unavailable) return undefined;
    const mine = (requestId.current += 1);
    const current = dataRef.current;
    const pages = current && current.scope === scope ? current.pages : 1;
    const ask = (page: number) => workChatApi.inboxGroups({ page, limit: WORK_GROUP_PAGE_SIZE, q: debounced, filter, projectId: projectId || undefined });
    busy.current = true;
    setFetching(true);
    void (async () => {
      // Trang 1 trước (cho biết tổng số trang), các trang đã xem còn lại tải SONG SONG (trước đây tuần tự: mỗi tin mới làm n lần chờ nối nhau).
      const first = await ask(1);
      if (mine !== requestId.current) return;
      if (!Array.isArray(first?.groups)) throw new Error('Không tải được trao đổi công việc.');
      const pageCount = Math.max(1, first.pageCount ?? 1);
      const last = Math.min(pages, pageCount);
      const rest = await Promise.all(Array.from({ length: Math.max(0, last - 1) }, (_, index) => ask(index + 2)));
      if (mine !== requestId.current) return;
      let groups: readonly WorkInboxGroup[] = [];
      let total = first.total ?? 0;
      let channelTotal = first.channelTotal ?? 0;
      let got = 0;
      for (const [index, result] of [first, ...rest].entries()) {
        if (!Array.isArray(result?.groups)) throw new Error('Không tải được trao đổi công việc.');
        groups = mergeGroups(groups, result.groups.map(normalizeGroup));
        total = result.total ?? total;
        channelTotal = result.channelTotal ?? channelTotal;
        got = index + 1;
      }
      setData({ scope, groups, total, channelTotal, pageCount, pages: Math.max(1, got) });
    })()
      .catch((cause: unknown) => {
        if (mine !== requestId.current) return;
        if (cause instanceof ChatApiError && (cause.status === 403 || cause.status === 404)) setUnavailable(true);
      })
      .finally(() => {
        if (mine === requestId.current) {
          busy.current = false;
          setFetching(false);
        }
      });
    return undefined;
  }, [debounced, enabled, filter, projectId, refreshTick, scope, unavailable]);

  const loadMore = useCallback(() => {
    const current = dataRef.current;
    if (!current || busy.current || current.scope !== scope || current.pages >= current.pageCount) return;
    const mine = (requestId.current += 1);
    const next = current.pages + 1;
    busy.current = true;
    setFetching(true);
    workChatApi
      .inboxGroups({ page: next, limit: WORK_GROUP_PAGE_SIZE, q: debounced, filter, projectId: projectId || undefined })
      .then((result) => {
        if (mine !== requestId.current) return;
        if (!Array.isArray(result?.groups)) throw new Error('Không tải được trao đổi công việc.');
        setData((latest) =>
          latest && latest.scope === scope
            ? {
                ...latest,
                groups: mergeGroups(latest.groups, result.groups.map(normalizeGroup)),
                total: result.total ?? latest.total,
                channelTotal: result.channelTotal ?? latest.channelTotal,
                pageCount: Math.max(1, result.pageCount ?? latest.pageCount),
                pages: next,
              }
            : latest,
        );
      })
      .catch(() => undefined)
      .finally(() => {
        if (mine === requestId.current) {
          busy.current = false;
          setFetching(false);
        }
      });
  }, [debounced, filter, projectId, scope]);

  const setQuery = useCallback((value: string) => setQueryState(value), []);
  const setFilter = useCallback((value: WorkInboxFilter) => {
    saveWorkFilter(value);
    setFilterState(value);
  }, []);
  const setProjectId = useCallback((value: string) => setProjectIdState(value), []);
  const clearFilters = useCallback(() => {
    setQueryState('');
    setDebounced('');
    saveWorkFilter('all');
    setFilterState('all');
    setProjectIdState('');
  }, []);
  const patchItem = useCallback((workItemId: string, patch: (item: WorkInboxItem) => WorkInboxItem) => {
    setData((current) => (current ? { ...current, groups: patchChannel(current.groups, workItemId, patch) } : current));
  }, []);
  const removeItem = useCallback((workItemId: string) => {
    setData((current) => {
      if (!current) return current;
      const groups = removeChannel(current.groups, workItemId);
      return { ...current, groups, total: Math.max(0, current.total - (current.groups.length - groups.length)), channelTotal: Math.max(0, current.channelTotal - 1) };
    });
  }, []);

  // Giữ danh sách cũ trên màn hình trong lúc tải kết quả của từ khoá/bộ lọc mới (không nháy trắng); `fetching` cho giao diện biết đang tải.
  const visible = data;
  return useMemo(
    () => ({
      groups: visible?.groups ?? [],
      total: visible?.total ?? 0,
      channelTotal: visible?.channelTotal ?? 0,
      loading: visible === null && !unavailable,
      fetching,
      hasMore: visible !== null && visible.scope === scope && visible.pages < visible.pageCount,
      unavailable,
      query,
      filter,
      projectId,
      filtered: query.trim() !== '' || filter !== 'all' || projectId !== '',
      setQuery,
      setFilter,
      setProjectId,
      clearFilters,
      loadMore,
      patchItem,
      removeItem,
    }),
    [clearFilters, fetching, filter, loadMore, patchItem, projectId, query, removeItem, scope, setFilter, setProjectId, setQuery, unavailable, visible],
  );
}
