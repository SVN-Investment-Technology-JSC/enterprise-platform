'use client';

import type { ApprovalObjectKind, ApprovalWaiting, CrmPerson, QuoteDetail } from '@enterprise-platform/contracts-crm';
import { useEffect, useState } from 'react';
import { loadBusinessPlanApprovalWaiting, loadObjectApprovalWaiting, loadQuoteApprovalWaiting } from '../crm-api';
import { personName } from '../sales.model';

/** Số tên hiện thẳng; còn lại gộp "+N người", rê chuột thấy đủ. */
const SHOWN_NAMES = 2;

export interface WaitingNames {
  /** "Nguyễn A, Trần B +1 người". */
  readonly short: string;
  /** Đủ mọi tên. */
  readonly full: string;
}

/** Tên người đang phải duyệt; rỗng khi không có tên nào để hiện (màn hình giữ câu chung). */
export function waitingNames(waiting: ApprovalWaiting | null | undefined, people: readonly CrmPerson[]): WaitingNames | undefined {
  if (!waiting) return undefined;
  const names = waiting.approvers.flatMap(({ userId, label }) => {
    const name = userId && people.some((person) => person.userId === userId) ? personName(people, userId) : label;
    return name ? [name] : [];
  });
  const unique = [...new Set(names)];
  if (!unique.length) return undefined;
  const rest = unique.length - SHOWN_NAMES;
  return { short: `${unique.slice(0, SHOWN_NAMES).join(', ')}${rest > 0 ? ` +${rest} người` : ''}`, full: unique.join(', ') };
}

/** Phần chữ sau "Đang chờ:": tên người, bước đang chờ, và với duyệt trực tiếp thì nhắc người khác có quyền cũng duyệt được. */
export function ApprovalWaitingText({ waiting, names }: { waiting: ApprovalWaiting; names: WaitingNames }) {
  return (
    <>
      <span title={names.full}>{names.short}</span>
      {waiting.stepName ? ` (bước ${waiting.stepName})` : ''}
      {waiting.source === 'DIRECT' ? ' (cấp trên gần nhất); người khác có quyền duyệt báo giá cũng duyệt được' : ''}
    </>
  );
}

function useWaiting(key: unknown, load: (() => Promise<ApprovalWaiting | null>) | null): ApprovalWaiting | null {
  const [waiting, setWaiting] = useState<ApprovalWaiting | null>(null);
  const active = load !== null;
  useEffect(() => {
    if (!load) {
      setWaiting(null);
      return undefined;
    }
    let cancelled = false;
    // Lỗi tra người không chặn màn chính: giữ câu chung.
    Promise.resolve()
      .then(load)
      .catch(() => null)
      .then((next) => {
        if (!cancelled) setWaiting(next);
      });
    return () => {
      cancelled = true;
    };
    // `load` dựng lại mỗi lần vẽ nên không nằm trong danh sách phụ thuộc: chỉ tải lại khi đối tượng được tải lại (`key`),
    // kể cả khi Quy trình sang bước khác mà trạng thái vẫn là chờ duyệt.
  }, [key, active]);
  return active ? waiting : null;
}

/** Phiên bản báo giá đang xem chờ ai duyệt; tải lại mỗi lần báo giá được tải lại, chỉ khi đang chờ duyệt. */
export function useQuoteApprovalWaiting(detail: QuoteDetail | undefined): ApprovalWaiting | null {
  return useWaiting(detail, detail?.version.status === 'PENDING' ? () => loadQuoteApprovalWaiting(detail.id, detail.version.versionNo) : null);
}

/** PAKD trình riêng của phiên bản đang xem chờ ai duyệt. */
export function useBusinessPlanApprovalWaiting(detail: QuoteDetail): ApprovalWaiting | null {
  return useWaiting(
    detail,
    detail.businessPlan?.status === 'PENDING' ? () => loadBusinessPlanApprovalWaiting(detail.id, detail.version.versionNo) : null,
  );
}

/** Hợp đồng, đơn bán chờ ai duyệt. */
export function useObjectApprovalWaiting(kind: ApprovalObjectKind, id: string, approval: { readonly status: string } | null | undefined): ApprovalWaiting | null {
  return useWaiting(approval, approval?.status === 'PENDING' ? () => loadObjectApprovalWaiting(kind, id) : null);
}
