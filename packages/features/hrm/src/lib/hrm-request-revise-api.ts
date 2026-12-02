import type {
  HrmRequestRevisionResult,
} from '@enterprise-platform/contracts-hrm';
import { hrmFetch } from './hrm-api';
import { newUuid } from './hrm-uuid';

/**
 * Người duyệt chỉnh sửa đơn, người nộp sửa đơn đang chờ duyệt (API HRM). `kind` nhận cả khoá màn duyệt (LEAVE, OT,
 * ATTENDANCE...) lẫn khoá API (leave, ot, correction...).
 */

const path = (kind: string, id: string, action: 'revise' | 'edit') =>
  `/requests/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/${action}`;

export function reviseHrmRequest(
  kind: string,
  id: string,
  fields: Record<string, unknown>,
  options: { approve?: boolean; note?: string; expectedUpdatedAt?: string } = {},
) {
  return hrmFetch<{ data: HrmRequestRevisionResult }>(path(kind, id, 'revise'), {
    method: 'POST',
    body: JSON.stringify({ ...fields, ...options, idempotencyKey: newUuid() }),
  });
}

/** Người nộp sửa chính đơn đang chờ duyệt của mình. */
export function ownerReviseHrmRequest(kind: string, id: string, fields: Record<string, unknown>) {
  return hrmFetch<{ data: HrmRequestRevisionResult }>(path(kind, id, 'edit'), {
    method: 'POST',
    body: JSON.stringify(fields),
  });
}
