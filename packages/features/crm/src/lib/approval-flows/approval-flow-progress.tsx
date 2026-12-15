'use client';

import type { ApprovalProgress, QuoteDetail } from '@enterprise-platform/contracts-crm';
import { useEffect, useState } from 'react';
import { loadQuoteApprovalProgress } from '../crm-api';
import { Steps } from '../ui';
import { approvalProgressSteps, approvalWaitingText } from './approval-flow.model';
import local from './approval-flows.module.scss';

/**
 * Thanh tiến trình duyệt theo luồng (Quy trình duyệt trong Kinh doanh) ở chi tiết báo giá: Gửi duyệt → từng bước duyệt (đã
 * duyệt, đang chờ ai, chưa tới) → kết quả. Chỉ hiện khi báo giá duyệt theo một luồng bật "Hiển thị sơ đồ duyệt trong chi tiết
 * đối tượng"; lỗi tải thì ẩn (không chặn màn báo giá). Tải lại khi trạng thái phiên bản đổi.
 */
export function QuoteApprovalFlowProgress({ detail }: { detail: QuoteDetail }) {
  const [progress, setProgress] = useState<ApprovalProgress | null>(null);
  const hasLink = Boolean(detail.procedure?.instanceId);
  const { id } = detail;
  const { versionNo, status } = detail.version;

  useEffect(() => {
    if (!hasLink) {
      setProgress(null);
      return undefined;
    }
    let cancelled = false;
    loadQuoteApprovalProgress(id, versionNo)
      .then((next) => {
        if (!cancelled) setProgress(next);
      })
      .catch(() => {
        if (!cancelled) setProgress(null);
      });
    return () => {
      cancelled = true;
    };
  }, [hasLink, id, versionNo, status]);

  if (!progress || !progress.steps.length) return null;
  const waiting = approvalWaitingText(progress);
  return (
    <section className={local.progress} aria-label="Tiến trình duyệt theo quy trình">
      <div className={local.progressHead}>
        <span className={local.progressTitle}>{progress.flowName}</span>
        {progress.branchLabel ? <span className={local.progressWait}>Điều kiện: {progress.branchLabel}</span> : null}
        {waiting ? <span className={local.progressWait}>{waiting}</span> : null}
      </div>
      <Steps aria-label="Các bước duyệt" steps={approvalProgressSteps(progress)} />
    </section>
  );
}
