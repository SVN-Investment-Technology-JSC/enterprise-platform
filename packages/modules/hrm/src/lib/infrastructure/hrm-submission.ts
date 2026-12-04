import { assertQuotaOnCreate } from './hrm-request-quota.js';
import { assertRequestTiming } from './hrm-request-time-rules.js';
import { assertRequestWithinMonth } from './hrm-request-month.js';
import type { Pool, PoolClient } from 'pg';
import type {
  HrmProcedureLink,
  HrmRequestKind,
  HrmSubmission,
} from '@enterprise-platform/contracts-hrm';
import {
  HRM_REQUEST_TABLES,
  prepareHrmProcedureLink,
  mapHrmProcedureLink,
} from './hrm-procedure-links.js';
import {
  applyFieldMappings,
  defaultFieldMappings,
  formFieldValues,
  type HrmFieldMapping,
} from './hrm-field-mappings.js';
import { hrmTransaction } from './hrm-transaction.js';
import { lockEmployee } from './hrm-time.js';
import { ConflictException } from '@nestjs/common';
import { assertLifecycleVersion, lifecycleAudit } from './hrm-lifecycle.js';
import type { HrmDraftRef } from './hrm-request-drafts.js';
import { requestReasonCode } from './hrm-request-reason-input.js';
import { approvalDetail } from './hrm-approval-detail.js';
import {
  isAwaitingApproval,
  notifyApproversOfDirectRequest,
} from './hrm-approval-notification.js';
import {
  attachOverlappingRequestsToTrip,
  attachRequestToOverlappingTrips,
  registerRequestProject,
  type RequestProjectInput,
} from './hrm-request-project-links.js';
import type { RequestProjectDetail } from './hrm-trip-details.js';
import {
  linkReplacement,
  supersedeRequest,
  type RequestReplacement,
} from './hrm-request-edit.js';

/** Loại đơn có danh mục lý do (đơn nghỉ dùng loại nghỉ làm lý do nên xử lý riêng). */
const REASON_CATALOG_KINDS: ReadonlySet<HrmRequestKind> = new Set([
  'ot',
  'business_trip',
  'correction',
  'shift_change',
]);

type Submission = Omit<HrmSubmission, 'requestId' | 'revision'> & {
  draft?: HrmDraftRef;
  /** Sửa đơn chưa duyệt: đơn cũ bị hủy và đơn mới thay chỗ trong cùng giao dịch (xem hrm-request-edit.ts). */
  replaces?: RequestReplacement;
  /**
   * "Dự án liên kết" của đơn, nếu có. Đơn được gửi sang Workspace để nhận mã
   * DTxxx; hồ sơ quy trình (nếu có) chỉ mở sau khi có mã đó.
   */
  project?: RequestProjectInput & {
    fromDate?: string;
    toDate?: string;
    /** Chi tiết đơn gửi kèm sang Workspace; tính SAU khi dòng đơn đã ghi nên đọc được cả lý do, phương tiện… */
    details?: (row: Record<string, unknown>) => readonly RequestProjectDetail[];
  };
};
type Starter = {
  startOrResume(
    pool: Pool,
    linkId: string,
    tenantId: string,
  ): Promise<HrmProcedureLink>;
};

/**
 * Thuộc tính gửi sang Procedure = thuộc tính người nộp + giá trị hệ thống theo ánh xạ của binding
 * (FIX-E-05). Không truyền `mappings` thì dùng bảng mặc định (tương thích hành vi mã cố định cũ);
 * `extraValues` bổ sung giá trị ngữ cảnh (phòng ban, chức danh...) đã tải sẵn.
 */
export function submissionAttributes(
  input: Pick<Submission, 'kind' | 'attributes'>,
  row: Record<string, unknown>,
  mappings: readonly HrmFieldMapping[] = defaultFieldMappings(
    input.kind as HrmRequestKind,
  ),
  extraValues: Record<string, unknown> = {},
): Record<string, unknown> {
  return applyFieldMappings(
    input.attributes,
    { ...formFieldValues(input.kind as HrmRequestKind, row), ...extraValues },
    mappings,
  );
}

export async function submitHrmRequest(
  pool: Pool,
  bridge: Starter,
  input: Submission,
  create: (db: PoolClient) => Promise<Record<string, unknown>>,
): Promise<{ row: Record<string, unknown>; link: HrmProcedureLink | null }> {
  const prepared = await hrmTransaction(pool, async (db) => {
    await lockEmployee(db, input.tenantId, input.employeeId);
    const draft = input.draft
      ? (
          await db.query(
            'SELECT * FROM hrm_schema.request_drafts WHERE tenant_id=$1 AND employee_id=$2 AND request_kind=$3 AND id=$4 FOR UPDATE',
            [input.tenantId, input.employeeId, input.kind, input.draft.id],
          )
        ).rows[0]
      : null;
    if (input.draft) {
      if (!draft || draft.status === 'DELETED')
        throw new ConflictException('Bản nháp đã bị xóa; vui lòng tải lại.');
      if (draft.status === 'SUBMITTED') {
        const row = (
          await db.query(
            `SELECT * FROM hrm_schema.${HRM_REQUEST_TABLES[input.kind]} WHERE tenant_id=$1 AND id=$2`,
            [input.tenantId, draft.submitted_request_id],
          )
        ).rows[0];
        if (!row)
          throw new ConflictException('Không tìm thấy đơn đã gửi từ bản nháp.');
        const linkRow = (
          await db.query(
            'SELECT * FROM hrm_schema.procedure_links WHERE tenant_id=$1 AND request_kind=$2 AND request_id=$3 ORDER BY revision DESC LIMIT 1',
            [input.tenantId, input.kind, row.id],
          )
        ).rows[0];
        return { row, link: linkRow ? mapHrmProcedureLink(linkRow) : null };
      }
      assertLifecycleVersion(draft, input.draft.expectedUpdatedAt);
    }
    const employee = await db.query(
      'SELECT employment_status FROM hrm_schema.employee_profiles WHERE tenant_id=$1 AND employee_id=$2',
      [input.tenantId, input.employeeId],
    );
    if (
      ['RESIGNED', 'TERMINATED'].includes(employee.rows[0]?.employment_status)
    ) {
      throw new ConflictException(
        'Hồ sơ nhân viên đã ngừng hoạt động; không thể tạo đơn HRM mới.',
      );
    }
    if (input.replaces)
      await supersedeRequest(db, {
        tenantId: input.tenantId,
        kind: input.kind as HrmRequestKind,
        employeeId: input.employeeId,
        actorId: input.initiatedBy,
      }, input.replaces);
    const row = await create(db);
    if (input.replaces)
      await linkReplacement(db, {
        tenantId: input.tenantId,
        kind: input.kind as HrmRequestKind,
        actorId: input.initiatedBy,
        newRequestId: row.id as string,
      }, input.replaces);
    if (row.status !== 'DRAFT') assertRequestWithinMonth(input.kind as HrmRequestKind, row);
    if (row.status !== 'DRAFT') await assertQuotaOnCreate(db, input.tenantId, input.kind as HrmRequestKind, row);
    if (row.status !== 'DRAFT') await assertRequestTiming(db, input.tenantId, input.kind as HrmRequestKind, row);
    if (draft) {
      await db.query(
        "UPDATE hrm_schema.request_drafts SET status='SUBMITTED',submitted_request_id=$3,updated_at=GREATEST(clock_timestamp(),updated_at+interval '1 millisecond') WHERE tenant_id=$1 AND id=$2",
        [input.tenantId, draft.id, row.id],
      );
      await lifecycleAudit(
        db,
        input.tenantId,
        input.initiatedBy,
        'REQUEST_DRAFT_SUBMITTED',
        draft.id,
        { kind: input.kind, requestId: row.id, revision: draft.revision },
      );
    }
    // Drafts and swaps waiting for a peer have no Procedure side effects.
    if (
      row.status === 'DRAFT' ||
      (input.kind === 'shift_change' &&
        row.swap_with_employee_id &&
        !row.swap_peer_confirmed)
    )
      return { row, link: null };
    // Cách duyệt chọn theo MÃ LÝ DO của đơn (sub_type_code): đơn nghỉ dùng mã loại nghỉ; làm thêm giờ, công tác,
    // giải trình công, đổi ca dùng mã lý do trong danh mục. Không có cấu hình riêng thì dùng cấu hình chung của loại đơn.
    let subTypeCode = input.subTypeCode;
    let leaveUnit: unknown;
    if (input.kind === 'leave') {
      const leaveType = (
        await db.query(
          'SELECT code,unit FROM hrm_schema.leave_types WHERE tenant_id=$1 AND id=$2',
          [input.tenantId, row.leave_type_id],
        )
      ).rows[0];
      subTypeCode = leaveType?.code;
      leaveUnit = leaveType?.unit;
    } else if (input.kind === 'custom') subTypeCode = row.type_code as string;
    else if (REASON_CATALOG_KINDS.has(input.kind))
      subTypeCode = await requestReasonCode(db, input.tenantId, row.reason_id);
    const link = await prepareHrmProcedureLink(db, {
      ...input,
      subTypeCode,
      requestId: row.id as string,
      revision: Number(row.revision ?? 1),
      attributes: input.attributes,
      fieldRow: row,
    });
    if (input.project) {
      await registerRequestProject(db, {
        tenantId: input.tenantId,
        kind: input.kind as HrmRequestKind,
        requestId: row.id as string,
        employeeId: input.employeeId,
        initiatedBy: input.initiatedBy,
        requestTypeLabel: input.title,
        project: input.project,
        status: String(row.status),
        fromDate: input.project.fromDate,
        toDate: input.project.toDate,
        details: input.project.details?.(row as Record<string, unknown>),
      });
      // Đơn công tác gắn dự án kéo theo các đơn có ngày đã gửi trong thời gian đó.
      if (input.kind === 'business_trip' && input.project.fromDate && input.project.toDate)
        await attachOverlappingRequestsToTrip(db, {
          tenantId: input.tenantId,
          tripId: row.id as string,
          employeeId: input.employeeId,
          initiatedBy: input.initiatedBy,
          project: input.project,
          fromDate: input.project.fromDate,
          toDate: input.project.toDate,
        });
    }
    // Đơn có ngày rơi vào thời gian công tác tự hiện ở dự án của đơn công tác.
    await attachRequestToOverlappingTrips(db, {
      tenantId: input.tenantId,
      kind: input.kind as HrmRequestKind,
      requestId: row.id as string,
      employeeId: input.employeeId,
      initiatedBy: input.initiatedBy,
      requestTypeLabel: input.title,
      status: String(row.status),
    });
    // Đơn qua Procedure được báo bằng `procedure.assignment.created`; chỉ đơn DIRECT mới cần báo ở đây.
    if (!link && isAwaitingApproval(row.status))
      await notifyApproversOfDirectRequest(db, {
        tenantId: input.tenantId,
        requestId: row.id as string,
        requestKind: input.kind,
        employeeId: input.employeeId,
        actorUserId: input.initiatedBy,
        detail: approvalDetail(input.kind, row, leaveUnit),
      });
    return { row, link };
  });
  if (!prepared.link) return prepared;
  const link = await bridge.startOrResume(
    pool,
    prepared.link.id,
    input.tenantId,
  );
  const row = (
    await pool.query(
      `SELECT * FROM hrm_schema.${HRM_REQUEST_TABLES[input.kind]} WHERE tenant_id=$1 AND id=$2`,
      [input.tenantId, prepared.row.id],
    )
  ).rows[0];
  return { row, link };
}
