'use client';

import { useEffect, useMemo, useState } from 'react';
import { hrmFetch } from '../../hrm-api';
import { chunkIds, type ApprovalSummaryView } from '../../approver-status-view';

/**
 * Người duyệt của nhiều đơn đi qua quy trình (cột "Người duyệt"): gọi `POST /request-workflows/approvers` theo lô tối
 * đa 100 hồ sơ, mỗi lô một lần gọi (không N+1). Lỗi thì giữ bản đã có; cột rơi về nhãn cũ.
 * `refreshKey` đổi (sau khi duyệt, tải lại danh sách) thì đọc lại.
 */
export function useApprovalSummaries(
  instanceIds: readonly (string | undefined | null)[],
  refreshKey: unknown = 0,
): ReadonlyMap<string, ApprovalSummaryView> {
  const key = useMemo(
    () => [...new Set(instanceIds.filter((id): id is string => typeof id === 'string' && !!id))].sort().join(','),
    [instanceIds],
  );
  const [summaries, setSummaries] = useState<ReadonlyMap<string, ApprovalSummaryView>>(new Map());

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    const chunks = chunkIds(key.split(','));
    void Promise.all(
      chunks.map((ids) =>
        Promise.resolve(
          hrmFetch<{ data: { instanceId: string; approvalSummary: ApprovalSummaryView }[] }>(
            '/request-workflows/approvers',
            { method: 'POST', body: JSON.stringify({ instanceIds: ids }) },
          ),
        ).then(
          (res) => res?.data ?? [],
          () => [] as { instanceId: string; approvalSummary: ApprovalSummaryView }[],
        ),
      ),
    ).then((lists) => {
      if (cancelled) return;
      setSummaries((previous) => {
        const next = new Map(previous);
        for (const item of lists.flat()) {
          if (item?.instanceId && item.approvalSummary) next.set(item.instanceId, item.approvalSummary);
        }
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [key, refreshKey]);

  return summaries;
}
