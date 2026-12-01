'use client';

import { useEffect, useState } from 'react';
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
}

interface Entry extends ApprovalSummaryView {
  requestKind: string;
  requestId: string;
  approvedByMe?: boolean;
}

/**
 * Đơn duyệt trực tiếp có 2 người duyệt ở chế độ "tất cả phải duyệt" (`GET /request-direct-approvals`). Lỗi hoặc tenant
 * chưa cập nhật CSDL thì rỗng: màn hình giữ hiển thị một người duyệt như cũ. `refreshKey` đổi thì đọc lại.
 */
export function useDirectApprovals(refreshKey: unknown = 0, enabled = true): DirectApprovalsView {
  const [entries, setEntries] = useState<ReadonlyMap<string, Entry>>(new Map());
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void Promise.resolve(hrmFetch<{ data: Entry[] }>('/request-direct-approvals')).then(
      (res) => {
        if (cancelled) return;
        const next = new Map<string, Entry>();
        for (const item of Array.isArray(res?.data) ? res.data : []) {
          if (item?.requestId && item.requestKind) next.set(directApprovalKey(item.requestKind, item.requestId), item);
        }
        setEntries(next);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [refreshKey, enabled]);
  return {
    summaryOf: (kind, requestId) => entries.get(directApprovalKey(kind, requestId)),
    approvedByMe: (kind, requestId) => entries.get(directApprovalKey(kind, requestId))?.approvedByMe === true,
  };
}
