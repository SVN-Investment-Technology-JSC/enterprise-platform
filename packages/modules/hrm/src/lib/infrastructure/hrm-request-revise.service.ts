import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { Request } from 'express';
import { createIntegrationEvent } from '@enterprise-platform/contracts-integration';
import type {
  ApplyHrmWorkflowActionPayload,
  HrmProcedureLink,
  HrmRequestKind,
  HrmRequestRef,
  HrmRequestRevisionResult,
} from '@enterprise-platform/contracts-hrm';
import type { HrmApprovalPolicyService } from './hrm-approval-policy.js';
import { approvalRecipientFields } from './hrm-approval-notification.js';
import type { HrmContextService } from './hrm-context.service.js';
import { approvalAudienceOf } from './hrm-direct-approvers.js';
import { lifecycleAudit, assertLifecycleVersion } from './hrm-lifecycle.js';
import { fetchActionableProcedureInstanceIds } from './hrm-procedure-api.js';
import { HRM_REQUEST_TABLES } from './hrm-procedure-links.js';
import { normalizeRequestKind, requestKindLabel } from './hrm-request-comment.js';
import {
  NOT_REVISABLE_REASON,
  changeLines,
  hasRevisionFields,
  isRevisableKind,
  reviseRequest,
  type RevisionChange,
} from './hrm-request-revision.js';
import { recordDirectApprovalFor } from './hrm-direct-approval.js';
import { applyHrmRequestResult } from './hrm-request-transition.js';
import { hrmTransaction } from './hrm-transaction.js';
import { optionalText, requireUuid } from './hrm-validation.js';

/**
 * SỬA ĐƠN ĐANG CHỜ DUYỆT. Sửa đơn giữ nguyên đơn (cùng mã, cùng lịch sử, cùng liên kết quy trình); giá trị mới kiểm tra bằng đúng quy tắc khi tạo
 * đơn (hrm-request-revision.ts), mỗi lần sửa ghi "cũ → mới" vào Trao đổi và nhật ký:
 *  - người duyệt đang được giao (duyệt trực tiếp: đúng phạm vi duyệt; quy trình: Procedure xác nhận đang giao bước hiện tại)
 *    sửa rồi "Lưu" hoặc "Lưu và phê duyệt"; người nộp được báo;
 *  - người nộp (hoặc người tạo hộ) sửa đơn còn chờ duyệt của mình; người duyệt được báo.
 */

const PENDING_STATUSES = ['PENDING', 'PEER_CONFIRMED'];
const MAX_REASON = 2000;
const MAX_COMMENT = 4000;

type Queryable = Pick<PoolClient, 'query'>;
type Bridge = {
  applyAction(
    req: Request,
    ref: HrmRequestRef,
    input: ApplyHrmWorkflowActionPayload & { idempotencyKey: string },
  ): Promise<HrmProcedureLink>;
};

const clip = (value: string) => (value.length > MAX_COMMENT ? `${value.slice(0, MAX_COMMENT - 1)}…` : value);

/** Nội dung dòng "đã chỉnh sửa" trong luồng trao đổi: các trường đổi, giá trị cũ → mới. */
export function revisionCommentBody(changes: readonly RevisionChange[], intro = 'Đã chỉnh sửa đơn:'): string {
  return clip(changes.length ? `${intro}\n${changeLines(changes)}` : intro);
}

export async function displayName(db: Queryable, tenantId: string, userId: string, fallback: string): Promise<string> {
  const row = (
    await db.query(
      `SELECT COALESCE(
         (SELECT full_name FROM core_schema.employees WHERE tenant_id=$1 AND user_id=$2 AND deleted_at IS NULL LIMIT 1),
         (SELECT full_name FROM core_schema.users WHERE id=$2)) AS name`,
      [tenantId, userId],
    )
  ).rows[0] as { name?: string | null } | undefined;
  return row?.name?.trim() || fallback;
}

/** Chủ đơn (tài khoản của nhân viên) và người tạo hộ (nếu có). */
export async function requestParties(db: Queryable, tenantId: string, kind: HrmRequestKind, requestId: string) {
  const row = (
    await db.query(
      `SELECT r.employee_id, e.user_id, e.full_name, to_jsonb(r)->>'submitted_by' AS submitted_by
         FROM hrm_schema.${HRM_REQUEST_TABLES[kind]} r
         LEFT JOIN core_schema.employees e ON e.tenant_id=r.tenant_id AND e.id=r.employee_id
        WHERE r.tenant_id=$1 AND r.id=$2`,
      [tenantId, requestId],
    )
  ).rows[0] as { employee_id: string; user_id: string | null; full_name: string | null; submitted_by: string | null } | undefined;
  if (!row) throw new NotFoundException({ code: 'HRM_REQUEST_NOT_FOUND', message: 'Không tìm thấy đơn.' });
  return row;
}

/** Ý kiến kèm quyết định ghi thẳng vào luồng trao đổi (thông báo do sự kiện riêng lo, không phát thêm). */
export async function insertDecisionComment(
  db: Queryable,
  input: { tenantId: string; kind: HrmRequestKind; requestId: string; actorId: string; actorName: string; decision: string; body: string },
): Promise<string> {
  const res = await db.query(
    `INSERT INTO hrm_schema.request_comments (tenant_id,request_kind,request_id,author_user_id,author_name,kind,decision,body)
     VALUES ($1,$2,$3,$4,$5,'DECISION',$6,$7) RETURNING id`,
    [input.tenantId, input.kind, input.requestId, input.actorId, input.actorName, input.decision, clip(input.body)],
  );
  return String((res.rows[0] as { id: string }).id);
}

export async function insertEvent(db: Queryable, event: ReturnType<typeof createIntegrationEvent>) {
  await db.query(
    `INSERT INTO integration_schema.outbox_events
       (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
     VALUES ($1, 'hrm-request', $2, $3, $4, $5::jsonb, $6)`,
    [event.id, event.correlationId, event.type, event.version, JSON.stringify(event), event.occurredAt],
  );
}

/**
 * Thông báo cho người nộp (và người tạo hộ). Nội dung chỉ gồm người thao tác, loại đơn và (khi huỷ phê duyệt) lý do người
 * duyệt viết; không đưa giá trị trong đơn (giờ, ngày, số tiền...) vào thông báo.
 */
export function requesterEvent(input: {
  type: 'hrm.request.revised' | 'hrm.request.reopened';
  tenantId: string;
  kind: HrmRequestKind;
  requestId: string;
  actorUserId: string;
  recipientUserIds: readonly string[];
  summary: string;
  commentId?: string;
}) {
  const query = `request=${encodeURIComponent(input.requestId)}${
    input.commentId ? `&comment=${encodeURIComponent(input.commentId)}` : ''
  }`;
  return createIntegrationEvent({
    id: randomUUID(),
    type: input.type,
    version: 1,
    tenantId: input.tenantId,
    source: 'hrm',
    correlationId: input.requestId,
    payload: {
      requestId: input.requestId,
      requestKind: input.kind,
      actorUserId: input.actorUserId,
      recipientUserIds: [...new Set(input.recipientUserIds)].filter((id) => id && id !== input.actorUserId),
      summary: input.summary,
      deepLink: `/modules/hrm/requests?${query}`,
    },
  });
}

export async function latestLink(db: Queryable, tenantId: string, kind: HrmRequestKind, requestId: string) {
  return (
    await db.query(
      `SELECT * FROM hrm_schema.procedure_links WHERE tenant_id=$1 AND request_kind=$2 AND request_id=$3 ORDER BY revision DESC LIMIT 1`,
      [tenantId, kind, requestId],
    )
  ).rows[0] as
    | { id: string; revision: number; instance_id: string | null; sync_status: string }
    | undefined;
}

/** Hồ sơ Procedure đang chạy của đơn; quy trình chưa khởi tạo xong hoặc đã kết thúc thì 409. */
function assertRunningLink(link: { instance_id: string | null; sync_status: string }): string {
  if (!link.instance_id || link.sync_status !== 'RUNNING')
    throw new ConflictException('Quy trình của đơn chưa sẵn sàng hoặc đã kết thúc.');
  return link.instance_id;
}

async function lockRequest(db: Queryable, tenantId: string, kind: HrmRequestKind, requestId: string) {
  const row = (
    await db.query(`SELECT * FROM hrm_schema.${HRM_REQUEST_TABLES[kind]} WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [
      tenantId,
      requestId,
    ])
  ).rows[0] as Record<string, unknown> | undefined;
  if (!row) throw new NotFoundException({ code: 'HRM_REQUEST_NOT_FOUND', message: 'Không tìm thấy đơn.' });
  return row;
}

function assertPending(row: Record<string, unknown>, message: string) {
  if (!PENDING_STATUSES.includes(String(row.status)))
    throw new ConflictException({ code: 'HRM_REQUEST_NOT_PENDING', message });
}

export class HrmRequestReviseService {
  constructor(
    private readonly ctx: HrmContextService,
    private readonly bridge: Bridge,
    private readonly approvals: HrmApprovalPolicyService,
  ) {}

  /** Đơn qua quy trình: người dùng này phải đang được Procedure giao xử lý bước hiện tại. */
  private async assertProcedureAssignee(tenantId: string, userId: string, instanceId: string): Promise<void> {
    const actionable = await fetchActionableProcedureInstanceIds(tenantId, userId, [instanceId]);
    if (!actionable.includes(instanceId))
      throw new ForbiddenException({
        code: 'HRM_NOT_CURRENT_APPROVER',
        message: 'Chỉ người đang được giao duyệt đơn ở bước hiện tại mới thực hiện được thao tác này.',
      });
  }

  /** Thẩm quyền của người duyệt khi chỉnh sửa đơn: như khi phê duyệt; kèm liên kết quy trình nếu có. */
  private async approverOf(req: Request, kind: HrmRequestKind, requestId: string) {
    const base = await this.ctx.getContext(req, 'hrm.read');
    const link = await latestLink(base.pool, base.tenantId, kind, requestId);
    if (link) {
      const instanceId = assertRunningLink(link);
      await this.approvals.assertNotSelfDecision(base, requestId, kind, 'APPROVE');
      await this.assertProcedureAssignee(base.tenantId, base.principal.userId, instanceId);
      return { context: base, link };
    }
    const context = await this.ctx.approverContext(req, 'hrm.request.approve', kind, requestId);
    await this.approvals.assertCanDecide(context, requestId, kind, 'approve');
    return { context, link };
  }

  /**
   * Người duyệt đang được giao sửa đơn (thông tin sai) thay vì trả lại; `approve` = "Lưu và phê duyệt" một bước.
   * Lưu chỉnh sửa trước rồi mới duyệt. Đơn trực tiếp đi qua cùng cổng với nút Phê duyệt: chế độ "tất cả phải duyệt" còn
   * người chưa duyệt thì chỉ ghi lượt của người này (`partial`), đủ lượt mới chốt; chốt lỗi thì hoàn tác lượt vừa ghi.
   * Đơn qua quy trình: duyệt bước hiện tại. Duyệt lỗi thì chỉnh sửa vẫn được lưu và lỗi được báo rõ để bấm Phê duyệt lại.
   */
  async revise(
    req: Request,
    kindInput: unknown,
    idInput: unknown,
    body: Record<string, unknown>,
  ): Promise<HrmRequestRevisionResult> {
    const kind = normalizeRequestKind(kindInput);
    const requestId = requireUuid(idInput, 'Đơn');
    if (!isRevisableKind(kind))
      throw new BadRequestException(NOT_REVISABLE_REASON[kind] ?? 'Loại đơn này chưa sửa trực tiếp được.');
    if (!hasRevisionFields(body)) throw new BadRequestException('Chưa có nội dung nào được sửa.');
    const approve = body?.approve === true;
    const note = optionalText(body?.note, 'Ý kiến xử lý', MAX_REASON);
    const { context, link } = await this.approverOf(req, kind, requestId);
    const { pool, tenantId, principal } = context;
    const saved = await hrmTransaction(pool, async (db) => {
      const row = await lockRequest(db, tenantId, kind, requestId);
      assertPending(row, 'Đơn đã kết thúc nên không sửa được.');
      if (typeof body.expectedUpdatedAt === 'string' && row.updated_at)
        assertLifecycleVersion(row as { updated_at: unknown }, body.expectedUpdatedAt);
      const result = await reviseRequest(db, { tenantId, kind, row, body, procedureLinked: Boolean(link) });
      if (!result.changes.length) throw new BadRequestException('Chưa có thay đổi nào so với đơn hiện tại.');
      const actorName = await displayName(db, tenantId, principal.userId, principal.displayName ?? 'Người duyệt');
      const commentId = await insertDecisionComment(db, {
        tenantId,
        kind,
        requestId,
        actorId: principal.userId,
        actorName,
        decision: 'REVISE',
        body: revisionCommentBody(result.changes),
      });
      await lifecycleAudit(db, tenantId, principal.userId, 'REQUEST_REVISED', requestId, {
        kind,
        by: 'APPROVER',
        changes: result.changes,
        approve,
      });
      const parties = await requestParties(db, tenantId, kind, requestId);
      await insertEvent(
        db,
        requesterEvent({
          type: 'hrm.request.revised',
          tenantId,
          kind,
          requestId,
          actorUserId: principal.userId,
          recipientUserIds: [parties.user_id, parties.submitted_by].filter((id): id is string => Boolean(id)),
          summary: `${actorName} đã chỉnh sửa đơn ${requestKindLabel(kind)} của bạn${approve ? ' và phê duyệt' : ''}.`,
          commentId,
        }),
      );
      return { changes: result.changes, revision: Number(row.revision ?? 1) };
    });
    const changes = saved.changes;
    if (approve && !link) {
      // Cùng cổng với nút Phê duyệt: không được bỏ qua chế độ "tất cả phải duyệt".
      const gate = await recordDirectApprovalFor(this.approvals, context, requestId, kind);
      if (gate.partial) return { requestKind: kind, requestId, changes, approved: false, partial: gate.partial.data };
      try {
        await gate.run(() =>
          hrmTransaction(pool, (db) =>
            applyHrmRequestResult(db, { tenantId, kind, requestId, revision: saved.revision }, 'APPROVED', principal.userId),
          ),
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Không chốt được đơn';
        throw new ConflictException({
          code: 'HRM_REVISED_NOT_APPROVED',
          message: `Đã lưu chỉnh sửa nhưng chưa phê duyệt được: ${message}`,
        });
      }
    }
    if (approve && link) {
      try {
        await this.bridge.applyAction(
          req,
          { tenantId, kind, requestId, revision: Number(link.revision) },
          {
            action: 'APPROVE',
            ...(note ? { comment: note } : {}),
            idempotencyKey:
              typeof body.idempotencyKey === 'string' && body.idempotencyKey ? `revise:${body.idempotencyKey}` : `revise:${randomUUID()}`,
          },
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Procedure không trả lời';
        throw new ConflictException({
          code: 'HRM_REVISED_NOT_APPROVED',
          message: `Đã lưu chỉnh sửa nhưng chưa phê duyệt được: ${message}`,
        });
      }
    }
    return { requestKind: kind, requestId, changes, approved: approve };
  }

  /**
   * Người nộp (hoặc người tạo hộ) sửa chính đơn còn chờ duyệt của mình, tại chỗ. Ghi "cũ → mới" vào Trao đổi và nhật ký;
   * báo người duyệt như khi người nộp trả lời trong Trao đổi (`hrm.request.comment.to-approvers`: người được giao duyệt
   * trực tiếp, cấp trên giữ quyền duyệt trong phạm vi, người duyệt toàn tenant). Đơn qua quy trình không đổi bước.
   */
  async ownerRevise(
    req: Request,
    kindInput: unknown,
    idInput: unknown,
    body: Record<string, unknown>,
  ): Promise<HrmRequestRevisionResult> {
    const kind = normalizeRequestKind(kindInput);
    const requestId = requireUuid(idInput, 'Đơn');
    if (!isRevisableKind(kind))
      throw new BadRequestException(NOT_REVISABLE_REASON[kind] ?? 'Loại đơn này chưa sửa trực tiếp được.');
    if (!hasRevisionFields(body)) throw new BadRequestException('Chưa có nội dung nào được sửa.');
    const { pool, tenantId, principal } = await this.ctx.getContext(req, 'hrm.read');
    const parties = await requestParties(pool, tenantId, kind, requestId);
    if (parties.user_id !== principal.userId && parties.submitted_by !== principal.userId)
      throw new ForbiddenException({ code: 'HRM_NOT_REQUEST_OWNER', message: 'Chỉ người nộp đơn mới sửa được đơn này.' });
    const link = await latestLink(pool, tenantId, kind, requestId);
    if (link) assertRunningLink(link);
    const changes = await hrmTransaction(pool, async (db) => {
      const row = await lockRequest(db, tenantId, kind, requestId);
      assertPending(row, 'Đơn đã được xử lý xong nên không sửa được.');
      if (typeof body.expectedUpdatedAt === 'string' && row.updated_at)
        assertLifecycleVersion(row as { updated_at: unknown }, body.expectedUpdatedAt);
      const result = await reviseRequest(db, { tenantId, kind, row, body, procedureLinked: Boolean(link) });
      if (!result.changes.length) throw new BadRequestException('Chưa có thay đổi nào so với đơn hiện tại.');
      const actorName = await displayName(db, tenantId, principal.userId, principal.displayName ?? 'Người nộp');
      const commentId = await insertDecisionComment(db, {
        tenantId,
        kind,
        requestId,
        actorId: principal.userId,
        actorName,
        decision: 'REVISE',
        body: revisionCommentBody(result.changes, 'Đã cập nhật đơn:'),
      });
      await lifecycleAudit(db, tenantId, principal.userId, 'REQUEST_REVISED', requestId, {
        kind,
        by: 'OWNER',
        changes: result.changes,
      });
      const audience = await approvalAudienceOf(db, tenantId, kind, requestId, String(row.employee_id));
      await insertEvent(
        db,
        createIntegrationEvent({
          id: randomUUID(),
          type: 'hrm.request.comment.to-approvers',
          version: 1,
          tenantId,
          source: 'hrm',
          correlationId: requestId,
          payload: {
            requestId,
            requestKind: kind,
            commentId,
            actorUserId: principal.userId,
            summary: `${actorName} đã cập nhật đơn ${requestKindLabel(kind)} đang chờ bạn duyệt.`,
            ...approvalRecipientFields(kind, audience, principal.userId),
            deepLink: `/modules/hrm/approvals?request=${encodeURIComponent(requestId)}&comment=${encodeURIComponent(commentId)}`,
          },
        }),
      );
      return result.changes;
    });
    return { requestKind: kind, requestId, changes, approved: false };
  }
}
