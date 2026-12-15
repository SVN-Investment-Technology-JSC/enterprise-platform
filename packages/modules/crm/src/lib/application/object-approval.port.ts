import type { ApprovalObjectKind, ObjectApprovalStatus } from '@enterprise-platform/contracts-crm';

/** Token DI của `ObjectApprovalStore`. */
export const CRM_OBJECT_APPROVAL_STORE = Symbol('CRM_OBJECT_APPROVAL_STORE');

/** Tình trạng duyệt của một hợp đồng, đơn bán đọc từ kho (chưa kèm quyền người xem). */
export interface ObjectApprovalState {
  /** Có luồng duyệt Hoạt động cho đối tượng: Xác nhận phải có lần duyệt đã xong. */
  readonly required: boolean;
  readonly status: ObjectApprovalStatus;
  readonly flowName: string | null;
  readonly reason: string | null;
  readonly instanceId: string | null;
  readonly instanceCode: string | null;
  readonly linkId: string | null;
  readonly submittedAt: string | null;
  readonly decidedAt: string | null;
}

export interface SubmitObjectApproval {
  readonly tenantId: string;
  readonly kind: ApprovalObjectKind;
  readonly objectId: string;
  readonly title: string;
  readonly actorId: string;
}

export interface ObjectApprovalStore {
  state(tenantId: string, kind: ApprovalObjectKind, objectId: string): Promise<ObjectApprovalState>;
  /** Tạo lần trình duyệt và liên kết Quy trình trong một giao dịch; trả mã liên kết để tạo hồ sơ sau khi commit. */
  submit(request: SubmitObjectApproval): Promise<{ approvalId: string; linkId: string }>;
  /** Thu hồi lần trình đang chờ (hồ sơ Quy trình huỷ xong thì gọi); trả hồ sơ cần huỷ. */
  prepareWithdraw(tenantId: string, kind: ApprovalObjectKind, objectId: string): Promise<{ approvalId: string; instanceId: string | null; linkId: string | null } | null>;
  finishWithdraw(tenantId: string, approvalId: string, actorId: string): Promise<void>;
  /** Đối tượng bị sửa: lần đã duyệt hết hiệu lực. Đang chờ duyệt thì 409. */
  onEdit(tenantId: string, kind: ApprovalObjectKind, objectId: string): Promise<void>;
}
