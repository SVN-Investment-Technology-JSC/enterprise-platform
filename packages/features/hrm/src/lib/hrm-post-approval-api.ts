import type {
  HrmPostApprovalCapability,
  HrmPostApprovalEditPreview,
  HrmPostApprovalEditResult,
  HrmPostApprovalHistory,
} from '@enterprise-platform/contracts-hrm';
import { hrmFetch } from './hrm-api';
import { newUuid } from './hrm-uuid';

/**
 * Sửa đơn SAU KHI đã duyệt (API HRM). `kind` nhận cả khoá màn duyệt (LEAVE, OT, ATTENDANCE...) lẫn khoá API (leave, ot,
 * correction...). Hợp đồng đầy đủ: docs/hrm-sua-don-sau-duyet.md.
 */

const base = (kind: string, id: string) => `/requests/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/edit-approved`;

export interface PostApprovalBody {
  reason: string;
  expectedUpdatedAt: string;
  changes: Record<string, unknown>;
}

export const postApprovalCapability = (kind: string, id: string) =>
  hrmFetch<{ data: HrmPostApprovalCapability }>(`${base(kind, id)}/capability`);

export const postApprovalHistory = (kind: string, id: string) =>
  hrmFetch<{ data: HrmPostApprovalHistory }>(`${base(kind, id)}/history`);

export const previewPostApprovalEdit = (kind: string, id: string, body: PostApprovalBody) =>
  hrmFetch<{ data: HrmPostApprovalEditPreview }>(`${base(kind, id)}/preview`, { method: 'POST', body: JSON.stringify(body) });

export const editApprovedRequest = (kind: string, id: string, body: PostApprovalBody) =>
  hrmFetch<{ data: HrmPostApprovalEditResult }>(base(kind, id), {
    method: 'POST',
    body: JSON.stringify({ ...body, idempotencyKey: newUuid() }),
  });
