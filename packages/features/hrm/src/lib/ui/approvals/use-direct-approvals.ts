'use client';

import { useCallback, useEffect, useState } from 'react';
import { hrmFetch } from '../../hrm-api';
import type { ApprovalSummaryView } from '../../approver-status-view';

/** Loại đơn ở màn Duyệt đơn (LEAVE, ATTENDANCE...) và ở API (leave, correction...) về cùng một khoá. */
const FRONT_KIND: Readonly<Record<string, string>> = {
  correction: 'attendance',
  profile_correction: 'profile',
};
export const directApprovalKey = (kind: string, requestId: string) => {
  const lower = kind.toLowerCase();
  return `${FRONT_KIND[lower] ?? lower}:${requestId}`;
};

export interface DirectApprovalsView {
  /** Ai đã duyệt / ai chờ của đơn duyệt trực tiếp "tất cả phải duyệt". */
  summaryOf: (kind: string, requestId: string) => ApprovalSummaryView | undefined;
  /** Người dùng đã duyệt phần của mình, đơn đang chờ người khác: ẩn nút duyệt. */
  approvedByMe: (kind: string, requestId: string) => boolean;
  /** Tên (nhãn) những người còn thiếu của đơn tôi đã duyệt phần mình. */
  waitingFor: (kind: string, requestId: string) => string[];
  /** Đọc lại ngay (sau khi máy chủ báo tôi đã duyệt rồi, hoặc sau duyệt / rút lại duyệt). */
  refresh: () => void;
  /** Đổi tham chiếu mỗi khi dữ liệu tiến độ duyệt được nạp lại: dùng làm khoá cho các giá trị suy ra từ `approvedByMe`. */
  version: unknown;
  /** Đã đọc xong lần đầu (thành công hoặc lỗi): trước đó `approvedByMe` chưa đáng tin để phân tab. */
  loaded: boolean;
}

export interface DirectApprovalEntry extends ApprovalSummaryView {
  requestKind: string;
  requestId: string;
  approvedByMe?: boolean;
  myPartDone?: boolean;
  waitingFor?: string[];
}
type Entry = DirectApprovalEntry;

/** Phản hồi `GET /request-direct-approvals` thành bảng tra theo (loại đơn, mã đơn); sai hình dạng thì rỗng. */
export function parseDirectApprovals(res: unknown): ReadonlyMap<string, DirectApprovalEntry> {
  const next = new Map<string, Entry>();
  const data = (res as { data?: unknown } | null | undefined)?.data;
  for (const item of Array.isArray(data) ? (data as Entry[]) : []) {
    if (item?.requestId && item.requestKind) next.set(directApprovalKey(item.requestKind, item.requestId), item);
  }
  return next;
}

/** Cách đọc bảng tra tiến độ duyệt; `loaded` do nơi tải quyết định (trước đó `approvedByMe` chưa đáng tin để phân tab). */
export function directApprovalsView(
  entries: ReadonlyMap<string, DirectApprovalEntry>,
  refresh: () => void,
  loaded: boolean,
): DirectApprovalsView {
  return {
    summaryOf: (kind, requestId) => entries.get(directApprovalKey(kind, requestId)),
    approvedByMe: (kind, requestId) => {
      const entry = entries.get(directApprovalKey(kind, requestId));
      return entry?.myPartDone === true || entry?.approvedByMe === true;
    },
    waitingFor: (kind, requestId) => entries.get(directApprovalKey(kind, requestId))?.waitingFor ?? [],
    refresh,
    version: entries,
    loaded,
  };
}

/**
 * Đơn duyệt trực tiếp có 2 người duyệt ở chế độ "tất cả phải duyệt" (`GET /request-direct-approvals`). Lỗi hoặc tenant
 * chưa cập nhật CSDL thì rỗng: màn hình giữ hiển thị một người duyệt như cũ. `refreshKey` đổi thì đọc lại.
 * (Màn "Đơn từ cần xử lý" không dùng hook này: nó tải song song với danh sách trong cùng một lượt để phân tab không sai.)
 */
export function useDirectApprovals(refreshKey: unknown = 0, enabled = true): DirectApprovalsView {
  const [entries, setEntries] = useState<ReadonlyMap<string, Entry>>(new Map());
  const [loaded, setLoaded] = useState(false);
  const [manual, setManual] = useState(0);
  const refresh = useCallback(() => setManual((n) => n + 1), []);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void Promise.resolve(hrmFetch<{ data: Entry[] }>('/request-direct-approvals')).then(
      (res) => {
        if (cancelled) return;
        setEntries(parseDirectApprovals(res));
        setLoaded(true);
      },
      () => {
        if (!cancelled) setLoaded(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [refreshKey, enabled, manual]);
  return directApprovalsView(entries, refresh, loaded);
}
