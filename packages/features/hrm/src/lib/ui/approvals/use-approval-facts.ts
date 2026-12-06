'use client';

import type { HrmApprovalFacts } from '@enterprise-platform/contracts-hrm';
import { useEffect, useState } from 'react';
import { hrmFetch } from '../../hrm-api';
import { formatOtHours } from '../../ot-request-view';
import { formatDateVn } from '../../request-time-format';
import { leaveQuantityLabel, type Row } from './approvals-model';

const KINDS: readonly string[] = ['LEAVE', 'OT', 'BUSINESS_TRIP'];

/** Dữ kiện để duyệt đơn đang mở (`GET /approval-scope/facts`); lỗi hoặc không có quyền thì không có gì. */
export function useApprovalFacts(row: Row | null, canAct: boolean, refreshKey: unknown): HrmApprovalFacts | null {
  const [facts, setFacts] = useState<HrmApprovalFacts | null>(null);
  const kind = row?.source.kind ?? '';
  const id = row?.id ?? '';
  const enabled = canAct && KINDS.includes(kind);
  useEffect(() => {
    setFacts(null);
    if (!enabled) return;
    let cancelled = false;
    void Promise.resolve(hrmFetch<{ data: HrmApprovalFacts }>(`/approval-scope/facts?kind=${kind}&requestId=${id}`)).then(
      (res) => {
        if (!cancelled && res?.data?.away) setFacts(res.data);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [kind, id, enabled, refreshKey]);
  return facts;
}

const days = (value: number) => leaveQuantityLabel(value, 'DAYS');
const shortDate = (date: string) => formatDateVn(date).slice(0, 5);

/** Các ô [nhãn, giá trị] thêm vào "Thông tin chính"; `otMinutes` là số phút của đơn làm thêm đang xem. */
export function approvalFactFields(facts: HrmApprovalFacts | null, otMinutes = 0): [string, string][] {
  if (!facts) return [];
  const { annualLeave, away, overtime } = facts;
  const fields: [string, string][] = [];
  if (annualLeave)
    fields.push([
      'Phép năm còn lại',
      annualLeave.thisRequest
        ? `${days(annualLeave.available)}, sau đơn này còn ${days(annualLeave.available - annualLeave.thisRequest)}`
        : days(annualLeave.available),
    ]);
  if (away.length)
    fields.push([
      'Cùng nhóm vắng',
      away
        .map((a) => {
          const range = a.fromDate === a.toDate ? shortDate(a.fromDate) : `${shortDate(a.fromDate)} – ${shortDate(a.toDate)}`;
          return `${a.name} ${a.kind === 'leave' ? 'nghỉ' : 'công tác'} ${range}`;
        })
        .join('\n'),
    ]);
  if (overtime)
    fields.push([
      `Làm thêm tháng ${Number(overtime.month.slice(5))}`,
      `${formatOtHours(overtime.approvedMinutes)}, thêm đơn này là ${formatOtHours(overtime.approvedMinutes + otMinutes)}`,
    ]);
  return fields;
}
