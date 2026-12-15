import type { ApprovalObjectKind, ObjectApprovalInfo } from '@enterprise-platform/contracts-crm';
import { CrmConflictError } from '../domain/crm.error.js';
import type { CrmActor } from './crm-actor.js';
import type { ObjectApprovalStore } from './object-approval.port.js';
import type { ApprovalLinks } from './quote-store.port.js';

/**
 * Duyệt hợp đồng bán, đơn bán theo Quy trình duyệt của Kinh doanh. Đối tượng KHÔNG đổi trạng thái khi chờ duyệt: vẫn là Nháp,
 * nhưng `Xác nhận` bị chặn tới khi lần trình duyệt xong (Đã duyệt). Chưa có luồng Hoạt động cho đối tượng thì không cần duyệt
 * và Xác nhận như cũ; luồng tạm dừng hay xoá thì lần trình đang chạy vẫn xử lý, đối tượng mới không cần duyệt. Bị từ chối thì
 * vẫn Nháp kèm lý do để sửa rồi trình lại; sửa sau khi đã duyệt thì lần duyệt hết hiệu lực.
 */
export class ObjectApprovalService {
  constructor(
    private readonly store: ObjectApprovalStore,
    private readonly links: ApprovalLinks,
  ) {}

  /**
   * Tình trạng duyệt kèm chi tiết đối tượng; rỗng khi không có luồng và chưa từng trình. `objectStatus` là trạng thái của đối
   * tượng, `canWrite` là người xem có quyền ghi đối tượng (quyền trình duyệt = quyền ghi hợp đồng, đơn).
   */
  async info(
    tenantId: string,
    kind: ApprovalObjectKind,
    objectId: string,
    context: { readonly objectStatus: string; readonly canWrite: boolean },
  ): Promise<ObjectApprovalInfo | null> {
    const state = await this.store.state(tenantId, kind, objectId);
    if (!state.required && state.status === 'NONE') return null;
    return {
      required: state.required,
      status: state.status,
      flowName: state.flowName,
      reason: state.reason,
      instanceId: state.instanceId,
      instanceCode: state.instanceCode,
      submittedAt: state.submittedAt,
      decidedAt: state.decidedAt,
      canSubmit: context.canWrite && state.required && context.objectStatus === 'DRAFT' && (state.status === 'NONE' || state.status === 'REJECTED'),
    };
  }

  /** Chặn Xác nhận khi cần duyệt mà chưa duyệt xong. */
  async assertConfirmable(tenantId: string, kind: ApprovalObjectKind, objectId: string): Promise<void> {
    const state = await this.store.state(tenantId, kind, objectId);
    if (state.status === 'APPROVED') return;
    if (state.status === 'PENDING') throw new CrmConflictError('APPROVAL_PENDING', 'Đang chờ duyệt; chưa xác nhận được.');
    if (state.required) {
      throw new CrmConflictError(
        'APPROVAL_REQUIRED',
        state.status === 'REJECTED'
          ? `Lần trình duyệt trước bị từ chối${state.reason ? ` (${state.reason})` : ''}; hãy sửa rồi trình duyệt lại.`
          : 'Cần trình duyệt trước khi xác nhận.',
      );
    }
  }

  /** Trình duyệt (người gọi đã kiểm quyền ghi và phạm vi dữ liệu, đối tượng đang Nháp). */
  async submit(actor: CrmActor, kind: ApprovalObjectKind, object: { readonly id: string; readonly code: string; readonly customerName?: string }): Promise<void> {
    const label = kind === 'CONTRACT' ? 'hợp đồng' : 'đơn bán';
    const { linkId } = await this.store.submit({
      tenantId: actor.tenantId,
      kind,
      objectId: object.id,
      title: `Duyệt ${label} ${object.code}${object.customerName ? ` - ${object.customerName}` : ''}`,
      actorId: actor.userId,
    });
    // Tạo hồ sơ Quy trình ngay sau khi commit; lỗi đã ghi vào liên kết và worker thử lại.
    await this.links.start(actor.tenantId, linkId).catch(() => undefined);
  }

  /** Thu hồi lần trình đang chờ: huỷ hồ sơ Quy trình rồi đưa lần trình về hết hiệu lực. */
  async withdraw(actor: CrmActor, kind: ApprovalObjectKind, objectId: string): Promise<void> {
    const pending = await this.store.prepareWithdraw(actor.tenantId, kind, objectId);
    if (!pending) throw new CrmConflictError('NOT_PENDING', 'Không có lần trình duyệt nào đang chờ.');
    if (pending.instanceId) {
      const result = this.links.cancel
        ? await this.links.cancel(actor.tenantId, pending.instanceId, { reason: 'Người trình đã thu hồi.', actorUserId: actor.userId, actorName: actor.displayName })
        : 'unsupported';
      if (result === 'finished') throw new CrmConflictError('APPROVAL_FINISHED', 'Hồ sơ duyệt vừa kết thúc nên không thu hồi được; tải lại để xem kết quả.');
      if (result === 'unsupported') throw new CrmConflictError('APPROVAL_CANCEL_UNAVAILABLE', 'Chưa huỷ được hồ sơ duyệt bên Quy trình; vui lòng thử lại sau.');
    }
    await this.store.finishWithdraw(actor.tenantId, pending.approvalId, actor.userId);
  }

  /** Đối tượng bị sửa: lần đã duyệt hết hiệu lực; đang chờ duyệt thì chặn sửa. */
  onEdit(tenantId: string, kind: ApprovalObjectKind, objectId: string): Promise<void> {
    return this.store.onEdit(tenantId, kind, objectId);
  }
}
