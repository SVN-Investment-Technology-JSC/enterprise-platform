'use client';

import type { ApprovalObjectKind, ApprovalProgress, QuoteDetail } from '@enterprise-platform/contracts-crm';
import { useEffect, useState } from 'react';
import { loadBusinessPlanApprovalProgress, loadObjectApprovalProgress, loadQuoteApprovalProgress } from '../crm-api';
import { Steps } from '../ui';
import { approvalProgressSteps, approvalWaitingText, withCurrentAssignee } from './approval-flow.model';
import local from './approval-flows.module.scss';

/**
 * Tiến trình duyệt theo luồng (Quy trình duyệt trong Kinh doanh) của phiên bản báo giá đang xem, để ghép vào thanh tiến
 * trình của báo giá. `null` khi không duyệt theo luồng, luồng tắt "Hiển thị sơ đồ duyệt trong chi tiết đối tượng" hoặc lỗi
 * tải (không chặn màn báo giá). Tải lại mỗi lần báo giá được tải lại, kể cả khi quy trình sang bước khác mà trạng thái vẫn
 * là chờ duyệt; không dùng sơ đồ của phiên bản khác.
 */
export function useQuoteApprovalProgress(detail: QuoteDetail): ApprovalProgress | null {
  const [loaded, setLoaded] = useState<{ readonly key: string; readonly progress: ApprovalProgress | null } | null>(null);
  const hasLink = Boolean(detail.procedure?.instanceId);
  const { id } = detail;
  const { versionNo } = detail.version;
  const key = `${id}:${versionNo}`;

  useEffect(() => {
    if (!hasLink) {
      setLoaded(null);
      return undefined;
    }
    let cancelled = false;
    loadQuoteApprovalProgress(id, versionNo)
      .then((progress) => {
        if (!cancelled) setLoaded({ key, progress });
      })
      .catch(() => {
        if (!cancelled) setLoaded(null);
      });
    return () => {
      cancelled = true;
    };
  }, [detail, hasLink, id, versionNo, key]);

  return hasLink && loaded?.key === key ? loaded.progress : null;
}

/**
 * Tiến trình duyệt PAKD trình riêng (rỗng khi PAKD không duyệt theo luồng hoặc luồng không bật sơ đồ). Tải lại mỗi lần báo
 * giá được tải lại, chỉ khi PAKD đã từng trình.
 */
export function useBusinessPlanApprovalProgress(detail: QuoteDetail): ApprovalProgress | null {
  const [progress, setProgress] = useState<ApprovalProgress | null>(null);
  const submitted = Boolean(detail.businessPlan && detail.businessPlan.status !== 'DRAFT');
  useEffect(() => {
    if (!submitted) {
      setProgress(null);
      return undefined;
    }
    let cancelled = false;
    Promise.resolve()
      .then(() => loadBusinessPlanApprovalProgress(detail.id, detail.version.versionNo))
      .catch(() => null)
      .then((next) => {
        if (!cancelled) setProgress(next);
      });
    return () => {
      cancelled = true;
    };
  }, [submitted, detail]);
  return submitted ? progress : null;
}

/** Thanh tiến trình duyệt (phần vẽ): tên luồng, điều kiện đã chọn, đang chờ ai, các bước. */
export function ApprovalProgressStrip({ progress }: { progress: ApprovalProgress | null }) {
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

/** Thanh tiến trình duyệt của hợp đồng, đơn bán; tải lại khi trạng thái duyệt hoặc hồ sơ đổi. */
export function ObjectApprovalFlowProgress({
  kind,
  id,
  instanceId,
  status,
  assignee,
}: {
  kind: ApprovalObjectKind;
  id: string;
  instanceId: string | null | undefined;
  status: string;
  assignee?: string;
}) {
  const [progress, setProgress] = useState<ApprovalProgress | null>(null);
  useEffect(() => {
    if (!instanceId) {
      setProgress(null);
      return undefined;
    }
    let cancelled = false;
    loadObjectApprovalProgress(kind, id)
      .then((next) => {
        if (!cancelled) setProgress(next);
      })
      .catch(() => {
        if (!cancelled) setProgress(null);
      });
    return () => {
      cancelled = true;
    };
  }, [kind, id, instanceId, status]);
  return <ApprovalProgressStrip progress={progress && withCurrentAssignee(progress, assignee)} />;
}
