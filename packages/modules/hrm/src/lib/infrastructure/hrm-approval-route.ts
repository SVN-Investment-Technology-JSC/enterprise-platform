import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type {
  ApprovalRouteConfigItem,
  DirectApproverSource,
  ApprovalRouteMode,
  ApprovalRoutePreview,
  HrmRequestKind,
  SetApprovalRoutePayload,
} from '@enterprise-platform/contracts-hrm';
import { loadAllowSelfApproval } from './hrm-approval-policy.js';
import { fetchPublishedProcedureDefinition, procedureApprovalModeNotes } from './hrm-procedure-api.js';
import {
  normalizeHrmRequestKind,
  saveHrmProcedureBinding,
} from './hrm-procedure-links.js';
import { loadOrgFacts } from './hrm-chief-fallback.js';
import { loadDirectManagerRef } from './hrm-personnel-decisions.js';
import {
  REQUEST_REASON_KIND_TO_REQUEST_KIND,
  type RequestReasonKind,
} from './hrm-request-reason.js';
import { requireUuid } from './hrm-validation.js';

/**
 * Cách duyệt đơn (hai cách): DIRECT = quản lý trực tiếp duyệt, PROCEDURE = theo quy trình của Procedure Engine.
 * Dữ liệu nằm ở `request_procedure_bindings` (kind + sub_type_code; sub_type_code là MÃ LÝ DO của đơn):
 *  - đơn nghỉ: lý do = loại nghỉ (`leave_types.code`);
 *  - đơn tuỳ chỉnh (kind `custom`): "lý do" = loại đơn do quản trị tạo (mã loại đơn);
 *  - làm thêm giờ, công tác, giải trình công, đổi ca: lý do = `request_reasons.code` của đúng loại danh mục;
 *  - ứng lương, đính chính hồ sơ: không có lý do, chỉ có cấu hình chung.
 * Quy tắc chọn cấu hình khi gửi đơn (khớp `prepareHrmProcedureLink`, truyền `subTypeCode` = mã lý do): có cấu hình
 * riêng theo mã lý do thì dùng nó, không thì dùng cấu hình chung của loại đơn (sub_type_code NULL), không có gì thì DIRECT.
 */

type Queryable = Pick<PoolClient, 'query'>;

export const APPROVAL_ROUTE_KINDS: readonly {
  readonly kind: HrmRequestKind;
  readonly label: string;
}[] = [
  { kind: 'leave', label: 'Nghỉ phép' },
  { kind: 'ot', label: 'Làm thêm giờ' },
  { kind: 'business_trip', label: 'Công tác' },
  { kind: 'shift_change', label: 'Đổi ca' },
  { kind: 'correction', label: 'Giải trình công' },
  { kind: 'absence', label: 'Vắng mặt' },
  { kind: 'advance', label: 'Ứng lương' },
  { kind: 'profile_correction', label: 'Đính chính hồ sơ' },
  // Mỗi loại đơn do quản trị tạo (engine GENERIC) là một "lý do" của dòng này: sub_type_code = mã loại.
  { kind: 'custom', label: 'Loại đơn tuỳ chỉnh' },
];

/** Loại đơn có lý do cấu hình được -> loại danh mục `request_reasons.kind` (đơn nghỉ dùng leave_types, không có ở đây). */
const REASON_KIND_OF_REQUEST_KIND: Partial<
  Record<HrmRequestKind, RequestReasonKind>
> = Object.fromEntries(
  Object.entries(REQUEST_REASON_KIND_TO_REQUEST_KIND).map(
    ([reasonKind, requestKind]) => [requestKind, reasonKind],
  ),
);

/** Loại đơn có thể cấu hình cách duyệt riêng theo lý do. */
export function kindHasReasons(kind: HrmRequestKind): boolean {
  return kind === 'leave' || kind === 'custom' || kind in REASON_KIND_OF_REQUEST_KIND;
}

export interface ApprovalBindingRow {
  id: string;
  request_kind: string;
  sub_type_code: string | null;
  mode: string;
  procedure_definition_id: string | null;
  fallback_position_id?: string | null;
  /** DIRECT_MANAGER (mặc định) hoặc POSITION; chỉ có nghĩa khi mode là DIRECT. */
  direct_approver_source?: string | null;
  approver_position_id?: string | null;
  configuration_status?: string | null;
  /** ANY | ALL; vắng khi tenant chưa áp migration 0091 (đọc qua to_jsonb). */
  direct_approval_mode?: string | null;
}

/** Một lý do đang dùng của một loại đơn (loại nghỉ hoặc dòng danh mục lý do). */
export interface ApprovalReasonRow {
  requestKind: HrmRequestKind;
  id: string;
  code: string;
  name: string;
}

export interface ApprovalPositionOptionRow {
  id: string;
  code: string;
  name: string;
}

export interface ApprovalRouteRows {
  bindings: readonly ApprovalBindingRow[];
  reasons: readonly ApprovalReasonRow[];
  /** Chức danh để chọn người duyệt: chỉ chức danh đang có người giữ quyền duyệt đơn. */
  positions?: readonly ApprovalPositionOptionRow[];
  /** Mọi chức danh, chỉ dùng tra tên chức danh đã gắn vào cấu hình (kể cả khi không còn trong danh sách chọn). */
  allPositions?: readonly ApprovalPositionOptionRow[];
}

export interface SelectedApprovalBinding {
  binding: ApprovalBindingRow | null;
  /** true nếu binding được chọn là cấu hình riêng theo mã lý do (không phải cấu hình chung). */
  specific: boolean;
  /** Có nhiều cấu hình mâu thuẫn trong cùng nhóm được chọn (gửi đơn sẽ bị chặn 409). */
  conflict: boolean;
}

/**
 * Chọn cấu hình áp dụng: riêng theo mã lý do (`subTypeCode`) nếu có, nếu không thì chung của loại đơn.
 * `rows` đã sắp theo created_at, id.
 */
export function selectApprovalBinding(
  rows: readonly ApprovalBindingRow[],
  kind: HrmRequestKind,
  subTypeCode?: string | null,
): SelectedApprovalBinding {
  const ofKind = rows.filter((row) => row.request_kind === kind);
  const specificRows = subTypeCode
    ? ofKind.filter((row) => row.sub_type_code === subTypeCode)
    : [];
  const specific = specificRows.length > 0;
  const selected = specific
    ? specificRows
    : ofKind.filter((row) => row.sub_type_code == null);
  const binding = selected[0] ?? null;
  const conflict =
    binding !== null &&
    selected.some(
      (row) =>
        row.configuration_status === 'CONFLICT' ||
        row.mode !== binding.mode ||
        row.procedure_definition_id !== binding.procedure_definition_id,
    );
  return { binding, specific, conflict };
}

function routeMode(binding: ApprovalBindingRow | null): ApprovalRouteMode {
  return binding?.mode === 'PROCEDURE' ? 'PROCEDURE' : 'DIRECT';
}

/** Nguồn người duyệt của cấu hình DIRECT: POSITION chỉ khi có chức danh được chỉ định, còn lại là quản lý trực tiếp. */
export function directApproverOf(
  binding: ApprovalBindingRow | null,
  mode: ApprovalRouteMode,
): DirectApproverSource {
  return mode === 'DIRECT' && binding?.direct_approver_source === 'POSITION' && binding.approver_position_id
    ? 'POSITION'
    : 'DIRECT_MANAGER';
}

/** Id quy trình đang được dùng bởi các cấu hình PROCEDURE còn hiệu lực (để tra tên một lần). */
export function procedureIdsInUse(rows: ApprovalRouteRows): string[] {
  return [
    ...new Set(
      rows.bindings
        .filter((row) => row.mode === 'PROCEDURE' && row.procedure_definition_id)
        .map((row) => row.procedure_definition_id as string),
    ),
  ];
}

/**
 * Thuần: dựng danh sách dòng cấu hình. Mọi loại đơn đều có một dòng (mặc định DIRECT); mỗi lý do đang dùng của
 * đơn nghỉ, làm thêm giờ, công tác, giải trình công, đổi ca có thêm một dòng, `inherited` khi lý do chưa có cấu hình riêng.
 */
export function buildApprovalRouteItems(
  rows: ApprovalRouteRows,
  procedureNames: ReadonlyMap<string, string> = new Map(),
  positionNames: ReadonlyMap<string, string> = new Map(),
  procedureNotes: ReadonlyMap<string, readonly string[]> = new Map(),
): ApprovalRouteConfigItem[] {
  const nameOf = (binding: ApprovalBindingRow | null, mode: ApprovalRouteMode) =>
    mode === 'PROCEDURE' && binding?.procedure_definition_id
      ? (procedureNames.get(binding.procedure_definition_id) ?? null)
      : null;
  /** Cách duyệt khi DIRECT có từ 2 người duyệt: chỉ thêm trường khi dòng DIRECT (ANY nếu chưa đặt/chưa có cột). */
  const directModeOf = (binding: ApprovalBindingRow | null, mode: ApprovalRouteMode) =>
    mode === 'DIRECT'
      ? { directApprovalMode: binding?.direct_approval_mode === 'ALL' ? ('ALL' as const) : ('ANY' as const) }
      : {};
  /** Tóm tắt cách duyệt nhiều người của quy trình được gán; chỉ thêm trường khi có. */
  const notesOf = (binding: ApprovalBindingRow | null, mode: ApprovalRouteMode) => {
    const notes =
      mode === 'PROCEDURE' && binding?.procedure_definition_id
        ? procedureNotes.get(binding.procedure_definition_id)
        : undefined;
    return notes?.length ? { procedureApprovalNotes: notes } : {};
  };
  const fallbackOf = (binding: ApprovalBindingRow | null, mode: ApprovalRouteMode) => {
    if (mode !== 'DIRECT' || !binding?.fallback_position_id) return { id: null, name: null };
    const id = binding.fallback_position_id;
    return { id, name: positionNames.get(id) ?? null };
  };
  const approverOf = (binding: ApprovalBindingRow | null, mode: ApprovalRouteMode) => {
    const source = directApproverOf(binding, mode);
    const id = source === 'POSITION' ? (binding?.approver_position_id ?? null) : null;
    return { source, id, name: id ? (positionNames.get(id) ?? null) : null };
  };
  const items: ApprovalRouteConfigItem[] = [];
  for (const { kind, label } of APPROVAL_ROUTE_KINDS) {
    const general = selectApprovalBinding(rows.bindings, kind);
    const generalMode = routeMode(general.binding);
    const generalFallback = fallbackOf(general.binding, generalMode);
    const generalApprover = approverOf(general.binding, generalMode);
    items.push({
      requestKind: kind,
      reasonId: null,
      reasonCode: null,
      reasonName: null,
      label,
      mode: generalMode,
      procedureDefinitionId:
        generalMode === 'PROCEDURE'
          ? (general.binding?.procedure_definition_id ?? null)
          : null,
      procedureName: nameOf(general.binding, generalMode),
      ...notesOf(general.binding, generalMode),
      directApprover: generalApprover.source,
      approverPositionId: generalApprover.id,
      approverPositionName: generalApprover.name,
      fallbackPositionId: generalFallback.id,
      fallbackPositionName: generalFallback.name,
      ...directModeOf(general.binding, generalMode),
      inherited: false,
      bindingId: general.binding?.id ?? null,
      conflict: general.conflict,
    });
    for (const reason of rows.reasons.filter((r) => r.requestKind === kind)) {
      const own = selectApprovalBinding(rows.bindings, kind, reason.code);
      const effective = own.specific ? own : general;
      const mode = routeMode(effective.binding);
      const effectiveFallback = fallbackOf(effective.binding, mode);
      const effectiveApprover = approverOf(effective.binding, mode);
      items.push({
        requestKind: kind,
        reasonId: reason.id,
        reasonCode: reason.code,
        reasonName: reason.name,
        label: `${label} · ${reason.name}`,
        mode,
        procedureDefinitionId:
          mode === 'PROCEDURE'
            ? (effective.binding?.procedure_definition_id ?? null)
            : null,
        procedureName: nameOf(effective.binding, mode),
        ...notesOf(effective.binding, mode),
        directApprover: effectiveApprover.source,
        approverPositionId: effectiveApprover.id,
        approverPositionName: effectiveApprover.name,
        fallbackPositionId: effectiveFallback.id,
        fallbackPositionName: effectiveFallback.name,
        ...directModeOf(effective.binding, mode),
        inherited: !own.specific,
        bindingId: own.specific ? (own.binding?.id ?? null) : null,
        conflict: effective.conflict,
      });
    }
  }
  return items;
}

/** Đọc cấu hình đang hiệu lực và các lý do đang dùng (loại nghỉ + danh mục lý do) của tenant. */
export async function loadApprovalRouteRows(
  db: Queryable,
  tenantId: string,
): Promise<ApprovalRouteRows> {
  const bindings = await db.query(
    `SELECT id,request_kind,sub_type_code,mode,procedure_definition_id,fallback_position_id,
            direct_approver_source,approver_position_id,configuration_status,
            to_jsonb(b)->>'direct_approval_mode' AS direct_approval_mode
       FROM hrm_schema.request_procedure_bindings b
      WHERE tenant_id=$1 AND is_active
      ORDER BY created_at,id`,
    [tenantId],
  );
  const leaveTypes = await db.query(
    `SELECT id,code,name FROM hrm_schema.leave_types
      WHERE tenant_id=$1 AND deleted_at IS NULL AND active=true
      ORDER BY code`,
    [tenantId],
  );
  const catalog = await db.query(
    `SELECT id,kind,code,name FROM hrm_schema.request_reasons
      WHERE tenant_id=$1 AND deleted_at IS NULL AND active=true AND code IS NOT NULL
      ORDER BY sort_order,name`,
    [tenantId],
  );
  // Loại đơn do quản trị tạo (migration 0047): mỗi loại là một dòng cấu hình riêng của kind `custom`.
  const customTypes = await db.query(
    `SELECT id,code,name FROM hrm_schema.request_reason_categories
      WHERE tenant_id=$1 AND engine='GENERIC' AND deleted_at IS NULL AND active
      ORDER BY sort_order,name`,
    [tenantId],
  );
  // Chức danh để chọn người duyệt: chỉ chức danh đang có người giữ quyền duyệt đơn (cùng cách tính với
  // thông báo: vai trò tenant-admin, quyền theo vai trò hoặc quyền cấp riêng).
  const positions = await db.query(
    `SELECT n.id, COALESCE(n.code, '') AS code, n.name
       FROM core_schema.organization_nodes n
      WHERE n.category = 'position' AND n.deleted_at IS NULL
        AND EXISTS (
          SELECT 1
            FROM core_schema.organization_node_assignments a
            JOIN core_schema.users u ON u.id = a.user_id AND u.status = 'active' AND u.is_active = true
           WHERE a.node_id = n.id AND a.deleted_at IS NULL AND a.status = 'active'
             AND (a.end_date IS NULL OR a.end_date >= (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)
             AND (
               EXISTS (
                 SELECT 1
                   FROM core_schema.user_roles ur
                   JOIN core_schema.roles r ON r.id = ur.role_id
                   LEFT JOIN core_schema.role_permissions rp ON rp.role_id = r.id
                   LEFT JOIN core_schema.permission_actions pa ON pa.permission_id = rp.permission_id
                  WHERE ur.user_id = u.id
                    AND (r.key = 'tenant-admin' OR pa.action_key = ANY($1::text[]))
               )
               OR EXISTS (
                 SELECT 1 FROM core_schema.user_permission_grants g
                  WHERE g.user_id = u.id AND g.action_key = ANY($1::text[])
               )
             )
        )
      ORDER BY n.name`,
    [['hrm.request.approve', 'hrm.request.approve.all', 'hrm.manage']],
  );
  const allPositions = await db.query(
    `SELECT id, COALESCE(code, '') AS code, name FROM core_schema.organization_nodes
      WHERE category = 'position' AND deleted_at IS NULL`,
  );
  const reasons: ApprovalReasonRow[] = [
    ...customTypes.rows.map(
      (row: { id: string; code: string; name: string }) => ({
        requestKind: 'custom' as HrmRequestKind,
        id: row.id,
        code: row.code,
        name: row.name,
      }),
    ),
    ...leaveTypes.rows.map(
      (row: { id: string; code: string; name: string }) => ({
        requestKind: 'leave' as HrmRequestKind,
        id: row.id,
        code: row.code,
        name: row.name,
      }),
    ),
  ];
  for (const row of catalog.rows as {
    id: string;
    kind: string;
    code: string;
    name: string;
  }[]) {
    const requestKind =
      REQUEST_REASON_KIND_TO_REQUEST_KIND[row.kind as RequestReasonKind];
    if (requestKind)
      reasons.push({ requestKind, id: row.id, code: row.code, name: row.name });
  }
  return {
    bindings: bindings.rows as ApprovalBindingRow[],
    reasons,
    positions: (positions.rows ?? []).map((row: { id: string; code?: string; name: string }) => ({
      id: row.id,
      code: row.code ?? '',
      name: row.name,
    })),
    allPositions: (allPositions.rows ?? []).map((row: { id: string; code?: string; name: string }) => ({
      id: row.id,
      code: row.code ?? '',
      name: row.name,
    })),
  };
}

/**
 * Tên các quy trình qua API nội bộ của Procedure (không đọc DB của Procedure).
 * Quy trình không đọc được (chưa công bố, Procedure tắt) thì bỏ qua; dòng đó hiện procedureName = null.
 */
export async function resolveProcedureNames(
  tenantId: string,
  ids: readonly string[],
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const results = await Promise.allSettled(
    ids.map((id) => fetchPublishedProcedureDefinition(tenantId, id)),
  );
  results.forEach((result, index) => {
    if (result.status === 'fulfilled' && result.value?.name)
      names.set(ids[index], result.value.name);
  });
  return names;
}

/**
 * Tên và tóm tắt cách duyệt nhiều người (`procedureApprovalModeNotes`) của các quy trình, qua API nội bộ của Procedure
 * (mỗi quy trình một lần gọi, như `resolveProcedureNames`). Quy trình không đọc được thì bỏ qua.
 */
export async function resolveProcedureSummaries(
  tenantId: string,
  ids: readonly string[],
): Promise<{ names: Map<string, string>; notes: Map<string, string[]> }> {
  const names = new Map<string, string>();
  const notes = new Map<string, string[]>();
  const results = await Promise.allSettled(
    ids.map((id) => fetchPublishedProcedureDefinition(tenantId, id)),
  );
  results.forEach((result, index) => {
    if (result.status !== 'fulfilled') return;
    if (result.value?.name) names.set(ids[index], result.value.name);
    const lines = procedureApprovalModeNotes(result.value);
    if (lines.length) notes.set(ids[index], lines);
  });
  return { names, notes };
}

/**
 * Tìm một lý do của loại đơn theo id hoặc theo mã. Đơn nghỉ: `leave_types`; bốn loại đơn còn lại: `request_reasons`
 * đúng loại danh mục. Loại đơn không có lý do (ứng lương, đính chính hồ sơ) luôn trả null.
 * `onlyLive`: bỏ qua lý do đã xóa (cấu hình mới chỉ cho lý do còn tồn tại; tra cứu khi xem trước thì không cần).
 */
export async function findApprovalReason(
  db: Queryable,
  tenantId: string,
  kind: HrmRequestKind,
  by: { id: string } | { code: string },
  onlyLive: boolean,
): Promise<{ id: string; code: string; name: string } | null> {
  const live = onlyLive ? ' AND deleted_at IS NULL' : '';
  const byId = 'id' in by;
  if (kind === 'leave') {
    const row = (
      await db.query(
        `SELECT id,code,name FROM hrm_schema.leave_types WHERE tenant_id=$1 AND ${
          byId ? 'id=$2' : 'code=$2'
        }${live}`,
        [tenantId, byId ? by.id : by.code],
      )
    ).rows[0];
    return row ?? null;
  }
  if (kind === 'custom') {
    const type = (
      await db.query(
        `SELECT id,code,name FROM hrm_schema.request_reason_categories WHERE tenant_id=$1 AND engine='GENERIC' AND ${
          byId ? 'id=$2' : 'upper(code)=upper($2)'
        }${live}`,
        [tenantId, byId ? by.id : by.code],
      )
    ).rows[0];
    return type ?? null;
  }
  const reasonKind = REASON_KIND_OF_REQUEST_KIND[kind];
  if (!reasonKind) return null;
  const row = (
    await db.query(
      `SELECT id,code,name FROM hrm_schema.request_reasons WHERE tenant_id=$1 AND kind=$3 AND ${
        byId ? 'id=$2' : 'upper(code)=upper($2)'
      } AND code IS NOT NULL${live}`,
      [tenantId, byId ? by.id : by.code, reasonKind],
    )
  ).rows[0];
  return row ?? null;
}

export interface ParsedApprovalRoute {
  kind: HrmRequestKind;
  reasonCode: string | null;
  mode: ApprovalRouteMode | 'INHERIT';
  definitionId: string | null;
  /** Nguồn người duyệt khi DIRECT (DIRECT_MANAGER nếu không chọn). */
  directApprover: DirectApproverSource;
  approverPositionId: string | null;
  fallbackPositionId: string | null;
  /** Cách duyệt khi DIRECT có từ 2 người duyệt (ANY nếu không gửi). */
  directApprovalMode: 'ANY' | 'ALL';
}

/** Kiểm tra và chuẩn hóa body của PUT /approval-config (chưa chạm DB hay Procedure). */
export function parseSetApprovalRoute(body: unknown): ParsedApprovalRoute {
  const input = (body ?? {}) as Partial<SetApprovalRoutePayload> & {
    [key: string]: unknown;
  };
  if (typeof input.requestKind !== 'string')
    throw new BadRequestException('Loại đơn không hợp lệ');
  const kind = normalizeHrmRequestKind(input.requestKind);
  const mode = input.mode;
  if (mode !== 'DIRECT' && mode !== 'PROCEDURE' && mode !== 'INHERIT')
    throw new BadRequestException('Chế độ duyệt không hợp lệ');
  if (input.reasonCode != null && typeof input.reasonCode !== 'string')
    throw new BadRequestException('Mã lý do không hợp lệ');
  const code = input.reasonCode?.trim() || null;
  if (code && !kindHasReasons(kind))
    throw new BadRequestException(
      'Loại đơn này không có lý do để cấu hình riêng',
    );
  if (code && code.length > 50)
    throw new BadRequestException('Mã lý do quá dài');
  if (mode === 'INHERIT' && !code)
    throw new BadRequestException(
      'Chỉ lý do mới có thể dùng lại cấu hình chung của loại đơn',
    );
  let definitionId: string | null = null;
  if (mode === 'PROCEDURE') {
    if (
      typeof input.procedureDefinitionId !== 'string' ||
      !input.procedureDefinitionId.trim()
    )
      throw new BadRequestException(
        'Cần chọn quy trình khi duyệt theo quy trình',
      );
    definitionId = requireUuid(input.procedureDefinitionId, 'Quy trình');
  }
  let fallbackPositionId: string | null = null;
  let directApprovalMode: 'ANY' | 'ALL' = 'ANY';
  let directApprover: DirectApproverSource = 'DIRECT_MANAGER';
  let approverPositionId: string | null = null;
  if (mode === 'DIRECT') {
    if (
      input.directApprover != null &&
      input.directApprover !== 'DIRECT_MANAGER' &&
      input.directApprover !== 'POSITION'
    )
      throw new BadRequestException('Nguồn người duyệt không hợp lệ');
    if (input.directApprover === 'POSITION') {
      directApprover = 'POSITION';
      if (typeof input.approverPositionId !== 'string' || !input.approverPositionId.trim())
        throw new BadRequestException('Cần chọn chức danh duyệt khi chỉ định chức danh');
      approverPositionId = requireUuid(input.approverPositionId.trim(), 'Chức danh duyệt');
    }
    if (input.directApprovalMode != null && input.directApprovalMode !== 'ANY' && input.directApprovalMode !== 'ALL')
      throw new BadRequestException('Cách duyệt khi có nhiều người duyệt không hợp lệ');
    directApprovalMode = input.directApprovalMode === 'ALL' ? 'ALL' : 'ANY';
    if (
      typeof input.fallbackPositionId === 'string' &&
      input.fallbackPositionId.trim()
    ) {
      fallbackPositionId = requireUuid(
        input.fallbackPositionId.trim(),
        'Chức danh dự phòng',
      );
    }
  }
  return {
    kind,
    reasonCode: code,
    mode,
    definitionId,
    directApprover,
    approverPositionId,
    fallbackPositionId,
    // Chỉ một người duyệt (không có chức danh dự phòng) thì "tất cả" không có nghĩa: lưu ANY.
    directApprovalMode: mode === 'DIRECT' && fallbackPositionId ? directApprovalMode : 'ANY',
  };
}

/**
 * Đảm bảo loại đơn có cấu hình chung (mặc định DIRECT) để các lý do không có cấu hình riêng vẫn rõ ràng.
 * Gọi trong giao dịch đã giữ khóa `hrm-binding:<tenant>:<kind>` của `saveHrmProcedureBinding`.
 */
export async function ensureDefaultDirectBinding(
  db: PoolClient,
  tenantId: string,
  kind: HrmRequestKind,
  actorId: string,
): Promise<boolean> {
  const exists = await db.query(
    `SELECT 1 FROM hrm_schema.request_procedure_bindings
      WHERE tenant_id=$1 AND request_kind=$2 AND sub_type_code IS NULL AND is_active LIMIT 1`,
    [tenantId, kind],
  );
  if (exists.rows.length) return false;
  await saveHrmProcedureBinding(db, {
    tenantId,
    kind,
    mode: 'DIRECT',
    actorId,
  });
  return true;
}

/** Gỡ cấu hình riêng của một lý do để nó dùng lại cấu hình chung (kế thừa). */
async function clearReasonBinding(
  db: PoolClient,
  tenantId: string,
  actorId: string,
  kind: HrmRequestKind,
  reasonCode: string,
): Promise<void> {
  await db.query(`SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, [
    `hrm-binding:${tenantId}:${kind}`,
  ]);
  const before = (
    await db.query(
      `SELECT * FROM hrm_schema.request_procedure_bindings
        WHERE tenant_id=$1 AND request_kind=$2 AND sub_type_code=$3 AND is_active
        ORDER BY created_at,id FOR UPDATE`,
      [tenantId, kind, reasonCode],
    )
  ).rows;
  if (!before.length) return;
  await db.query(
    `UPDATE hrm_schema.request_procedure_bindings SET is_active=false,updated_at=now(),updated_by=$4
      WHERE tenant_id=$1 AND request_kind=$2 AND sub_type_code=$3 AND is_active`,
    [tenantId, kind, reasonCode, actorId],
  );
  await db.query(
    `INSERT INTO hrm_schema.audit_log(tenant_id,actor_id,action,entity_type,entity_id,detail)
     VALUES($1,$2,'PROCEDURE_BINDING_CONFIGURED','request_procedure_binding',$3,$4)`,
    [
      tenantId,
      actorId,
      before[0].id,
      JSON.stringify({ before, after: { inherited: true } }),
    ],
  );
}

/**
 * Đặt cách duyệt cho một loại đơn hoặc một lý do của loại đơn, trong giao dịch của bên gọi.
 * - PROCEDURE: tái dùng `saveHrmProcedureBinding` (kiểm tra quy trình đã công bố qua API Procedure, khóa theo loại đơn,
 *   vô hiệu cấu hình trùng, ghi audit_log).
 * - DIRECT: cũng qua `saveHrmProcedureBinding`; cấu hình PROCEDURE khớp đúng (kind + mã lý do) được chuyển thành DIRECT.
 *   Với một lý do, cấu hình DIRECT riêng được lưu rõ để thắng cấu hình chung đang là PROCEDURE.
 * - INHERIT (chỉ lý do): gỡ cấu hình riêng.
 * Mã lý do phải khớp một lý do có thật của đúng loại đơn; mã lưu là mã gốc của lý do (đúng chữ hoa/thường).
 * Trả về các cảnh báo cấu hình (không chặn lưu).
 */
export async function applyApprovalRoute(
  db: PoolClient,
  input: {
    tenantId: string;
    actorId: string;
    route: ParsedApprovalRoute;
  },
): Promise<string[]> {
  const { tenantId, actorId, route } = input;
  let reasonCode: string | null = null;
  if (route.reasonCode) {
    const reason = await findApprovalReason(
      db,
      tenantId,
      route.kind,
      { code: route.reasonCode },
      true,
    );
    if (!reason)
      throw new NotFoundException('Không tìm thấy lý do của loại đơn này');
    reasonCode = reason.code;
  }
  if (route.mode === 'INHERIT') {
    await clearReasonBinding(
      db,
      tenantId,
      actorId,
      route.kind,
      reasonCode as string,
    );
    return [];
  }
  if (route.mode === 'DIRECT') {
    for (const [positionId, label] of [
      [route.approverPositionId, 'Chức danh duyệt'],
      [route.fallbackPositionId, 'Chức danh dự phòng'],
    ] as const) {
      if (!positionId) continue;
      const exists = await db.query(
        `SELECT 1 FROM core_schema.organization_nodes WHERE id=$1 AND category='position' AND deleted_at IS NULL LIMIT 1`,
        [positionId],
      );
      if (!exists.rows.length) throw new NotFoundException(`${label} không tồn tại hoặc đã bị xoá`);
    }
  }
  const saved = (await saveHrmProcedureBinding(db, {
    tenantId,
    kind: route.kind,
    subTypeCode: reasonCode ?? undefined,
    mode: route.mode,
    definitionId: route.definitionId ?? undefined,
    directApprover: route.directApprover,
    approverPositionId: route.approverPositionId ?? undefined,
    fallbackPositionId: route.fallbackPositionId ?? undefined,
    // Chỉ gửi khi ALL; vắng = ANY (hàm lưu đặt lại ANY).
    ...(route.directApprovalMode === 'ALL' ? { directApprovalMode: 'ALL' as const } : {}),
    actorId,
  })) as { warnings?: string[] };
  if (reasonCode)
    await ensureDefaultDirectBinding(db, tenantId, route.kind, actorId);
  return saved?.warnings ?? [];
}

export const NO_DIRECT_MANAGER_NOTE =
  'Chưa có quản lý trực tiếp; đơn do người có quyền duyệt toàn bộ xử lý';

/**
 * Người duyệt dự kiến của một đơn trước khi gửi. Cùng quy tắc chọn cấu hình với lúc gửi đơn.
 * `reasonId`: với đơn nghỉ là `leave_types.id`; với làm thêm giờ, công tác, giải trình công, đổi ca là
 * `request_reasons.id`. Tra ra mã lý do để chọn cấu hình theo sub_type_code trước, rồi mới tới cấu hình chung.
 */
export async function previewApprovalRoute(
  db: Queryable,
  input: {
    tenantId: string;
    kind: HrmRequestKind;
    employeeId: string;
    reasonId?: string | null;
  },
): Promise<ApprovalRoutePreview> {
  const { tenantId, kind, employeeId } = input;
  let reasonCode: string | null = null;
  if (input.reasonId && kindHasReasons(kind)) {
    const reason = await findApprovalReason(
      db,
      tenantId,
      kind,
      { id: input.reasonId },
      false,
    );
    if (!reason) throw new NotFoundException('Không tìm thấy lý do của đơn');
    reasonCode = reason.code;
  }
  const rows = (
    await db.query(
      `SELECT id,request_kind,sub_type_code,mode,procedure_definition_id,fallback_position_id,
              direct_approver_source,approver_position_id,configuration_status
         FROM hrm_schema.request_procedure_bindings
        WHERE tenant_id=$1 AND request_kind=$2 AND is_active AND (sub_type_code IS NULL OR sub_type_code=$3)
        ORDER BY created_at,id`,
      [tenantId, kind, reasonCode],
    )
  ).rows as ApprovalBindingRow[];
  const selected = selectApprovalBinding(rows, kind, reasonCode);
  const mode = routeMode(selected.binding);
  const selfApprovalBlocked = !(await loadAllowSelfApproval(db, tenantId));
  const conflictNote = selected.conflict
    ? 'Cấu hình quy trình đang xung đột; quản trị viên cần chọn lại trước khi gửi đơn.'
    : undefined;
  if (mode === 'PROCEDURE') {
    const definitionId = selected.binding?.procedure_definition_id ?? null;
    let procedureName: string | null = null;
    let note: string | undefined = conflictNote;
    if (!note && !definitionId)
      note = 'Chưa cấu hình quy trình được công bố; đơn chưa thể gửi.';
    else if (!note && definitionId) {
      try {
        procedureName =
          (await fetchPublishedProcedureDefinition(tenantId, definitionId))
            .name ?? null;
      } catch {
        note =
          'Chưa đọc được tên quy trình; Procedure Engine có thể tạm thời không khả dụng.';
      }
    }
    return {
      mode,
      procedureName,
      selfApprovalBlocked,
      ...(note ? { note } : {}),
    };
  }
  const positionRef = async (positionId: string | null | undefined) => {
    if (!positionId) return null;
    const posRes = await db.query(
      `SELECT id, name FROM core_schema.organization_nodes WHERE id=$1 AND category='position' AND deleted_at IS NULL LIMIT 1`,
      [positionId],
    );
    return posRes.rows[0]
      ? { positionId: posRes.rows[0].id as string, positionName: posRes.rows[0].name as string }
      : null;
  };
  const directApprover = directApproverOf(selected.binding, mode);
  const fallbackPosition = await positionRef(selected.binding?.fallback_position_id);
  if (directApprover === 'POSITION') {
    const position = await positionRef(selected.binding?.approver_position_id);
    const facts = position ? await loadOrgFacts(db, tenantId) : null;
    const holders = facts
      ? facts.holders
          .filter((h) => h.positionId === position?.positionId && !h.inactive && h.employeeId !== employeeId)
          .map((h) => ({ employeeId: h.employeeId, fullName: h.name }))
      : [];
    const fallbackText = fallbackPosition ? ` hoặc người giữ chức danh ${fallbackPosition.positionName}` : '';
    return {
      mode,
      directApprover,
      approverPosition: position ? { ...position, holders } : null,
      fallbackPosition,
      selfApprovalBlocked,
      note: conflictNote
        ? conflictNote
        : !position
          ? 'Chức danh được chỉ định duyệt không còn tồn tại; quản trị viên cần chọn lại trước khi gửi đơn.'
          : holders.length
            ? `Đơn do người giữ chức danh ${position.positionName} (${holders.map((h) => h.fullName).join(', ')})${fallbackText} duyệt.`
            : `Chức danh ${position.positionName} hiện chưa có người giữ${fallbackText ? `; đơn do${fallbackText.replace(' hoặc', '')}` : ''} hoặc người có quyền duyệt toàn bộ xử lý.`,
    };
  }
  const manager = await loadDirectManagerRef(db, tenantId, employeeId);
  return {
    mode,
    directApprover,
    directManager: manager
      ? {
          employeeId: manager.employeeId,
          fullName: manager.name,
          positionName: manager.title,
        }
      : null,
    fallbackPosition,
    selfApprovalBlocked,
    ...(conflictNote
      ? { note: conflictNote }
      : manager && fallbackPosition
        ? {
            note: `Đơn có thể được duyệt bởi Quản lý trực tiếp (${manager.name}) hoặc người giữ chức danh ${fallbackPosition.positionName}.`,
          }
        : manager
          ? {}
          : fallbackPosition
            ? {
                note: `Chưa có quản lý trực tiếp; đơn do người giữ chức danh ${fallbackPosition.positionName} hoặc người có quyền duyệt toàn bộ xử lý.`,
              }
            : { note: NO_DIRECT_MANAGER_NOTE }),
  };
}
