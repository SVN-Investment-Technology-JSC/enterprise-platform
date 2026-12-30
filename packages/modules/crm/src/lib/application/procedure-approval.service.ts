import type {
  ProcedureDecisionOptions,
  ProcedureDecisionRequest,
  ProcedureDecisionResult,
} from '@enterprise-platform/contracts-procedure-engine';
import { CrmConflictError, CrmForbiddenError, CrmNotFoundError, CrmValidationError } from '../domain/crm.error.js';
import { isUuid } from '../domain/fields.js';
import type { CrmActor } from './crm-actor.js';
import type { AwaitingApprovalReader } from './crm-task.service.js';
import type { CrmDataScopeService } from './data-scope.js';
import type { ProcedureDecisionClient, QuoteApprovalTarget, QuoteProcedureApprovals } from './procedure-approval.port.js';
import type { QuoteStore } from './quote-store.port.js';

const NOT_FOUND = 'Không tìm thấy hồ sơ duyệt báo giá.';
const SELF_APPROVAL = 'Không được tự duyệt báo giá do mình gửi.';
const NOT_PENDING = 'Báo giá không còn chờ duyệt. Tải lại trang để xem trạng thái mới.';
const COMMENT_MAX = 2000;

/** Thân `POST v1/procedure-approvals/:instanceId/decision`; người bấm và chứng từ nguồn do máy chủ xác định. */
export type CrmProcedureDecisionRequest = Partial<
  Pick<ProcedureDecisionRequest, 'action' | 'comment' | 'expectedStepId' | 'expectedRoleStage' | 'idempotencyKey'>
>;

/**
 * Duyệt / từ chối ngay trong Bán hàng một báo giá đang chạy ở Quy trình. Quy trình vẫn là nơi quyết định ai được làm gì
 * (theo phân công của bước, không đòi thêm `crm.quote.approve`). Cố ý KHÔNG đòi quyền vào phân hệ Quy trình: người được
 * giao bước duyệt ngay trong Bán hàng. Bán hàng thêm hai luật: phải xem được báo giá (trong phạm vi, hoặc đang đến lượt
 * duyệt đúng báo giá đó) và người gửi phiên bản không tự quyết.
 */
export class ProcedureApprovalService {
  constructor(
    private readonly approvals: QuoteProcedureApprovals,
    private readonly quotes: Pick<QuoteStore, 'getQuote'>,
    private readonly scopes: Pick<CrmDataScopeService, 'access'>,
    private readonly procedures: ProcedureDecisionClient,
    private readonly warn: (message: string) => void = () => undefined,
    /** Người đến lượt duyệt ngoài phạm vi dữ liệu; rỗng thì chỉ theo phạm vi. */
    private readonly approvers?: Pick<AwaitingApprovalReader, 'isCurrentApprover'>,
  ) {}

  async options(actor: CrmActor, instanceId: string): Promise<ProcedureDecisionOptions> {
    const target = await this.target(actor, instanceId);
    const blocker = target.submittedBy === actor.userId ? SELF_APPROVAL : isPending(target) ? null : NOT_PENDING;
    if (blocker) return blocked(blocker);
    return this.procedures.decisionOptions(actor.tenantId, instanceId, this.source(actor, target));
  }

  async decide(actor: CrmActor, instanceId: string, request: CrmProcedureDecisionRequest): Promise<ProcedureDecisionResult> {
    const action = request?.action;
    if (action !== 'approve' && action !== 'reject') {
      throw new CrmValidationError('INVALID_ACTION', 'Thao tác duyệt không hợp lệ.');
    }
    const comment = text(request.comment);
    if (comment.length > COMMENT_MAX) {
      throw new CrmValidationError('COMMENT_TOO_LONG', `Ý kiến tối đa ${COMMENT_MAX} ký tự.`);
    }
    if (action === 'reject' && !comment) throw new CrmValidationError('REASON_REQUIRED', 'Phải ghi lý do từ chối.');
    const expectedStepId = text(request.expectedStepId);
    const expectedRoleStage = request.expectedRoleStage;
    const idempotencyKey = text(request.idempotencyKey);
    if (!expectedStepId || !expectedRoleStage || !idempotencyKey || idempotencyKey.length > 200) {
      throw new CrmValidationError('INVALID_REQUEST', 'Thiếu thông tin bước đang duyệt. Tải lại trang rồi thử lại.');
    }

    const target = await this.target(actor, instanceId);
    if (target.submittedBy === actor.userId) throw new CrmForbiddenError(SELF_APPROVAL);
    if (!isPending(target)) throw new CrmConflictError('QUOTE_NOT_PENDING', NOT_PENDING);

    const result = await this.procedures.decide(actor.tenantId, instanceId, {
      ...this.source(actor, target),
      action,
      ...(comment ? { comment } : {}),
      expectedStepId,
      expectedRoleStage,
      idempotencyKey,
    });
    const { status } = result;
    if (status === 'completed' || status === 'rejected' || status === 'cancelled') {
      // Quy trình đã ghi nhận: áp lỗi thì không báo thất bại, sự kiện hoặc lượt đối soát của worker áp sau.
      await this.approvals
        .apply(actor.tenantId, {
          instanceId,
          linkId: target.linkId,
          status,
          actorId: actor.userId,
          ...(comment ? { comment } : {}),
        })
        .catch((error: unknown) =>
          this.warn(`Chưa áp được kết quả hồ sơ ${instanceId}: ${error instanceof Error ? error.message : String(error)}`),
        );
    }
    return result;
  }

  private source(actor: CrmActor, target: QuoteApprovalTarget) {
    return { actorUserId: actor.userId, sourceType: 'crm_quote' as const, sourceId: target.linkId };
  }

  /** Hồ sơ của một phiên bản báo giá người này xem được (cùng luật với màn xem báo giá); còn lại là 404. */
  private async target(actor: CrmActor, instanceId: string): Promise<QuoteApprovalTarget> {
    const target = isUuid(instanceId) ? await this.approvals.find(actor.tenantId, instanceId) : undefined;
    if (!target) throw new CrmNotFoundError(NOT_FOUND);
    const { read } = await this.scopes.access(actor, 'crm.opportunity');
    const visible = await this.quotes.getQuote(actor.tenantId, read, target.quoteId, target.versionNo);
    if (!visible && !(isPending(target) && (await this.approvers?.isCurrentApprover(actor, target.quoteId)))) {
      throw new CrmNotFoundError(NOT_FOUND);
    }
    return target;
  }
}

function blocked(blocker: string): ProcedureDecisionOptions {
  return { canApprove: false, canReject: false, stepId: null, roleStage: null, blocker };
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isPending(target: QuoteApprovalTarget): boolean {
  return (
    target.versionStatus === 'PENDING' &&
    target.versionNo === target.currentVersion &&
    target.linkStatus !== 'APPLIED' &&
    target.linkStatus !== 'CLOSED'
  );
}
