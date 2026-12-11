import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { HrmRequestKind } from '@enterprise-platform/contracts-hrm';
import type { Pool } from 'pg';
import {
  actorHoldsPosition,
  directBindingOf,
  type HrmApprovalPolicyService,
  loadBindingRows,
  loadDirectCandidates,
  resolveDirectBinding,
  type DirectBinding,
  type Queryable,
} from './hrm-approval-policy.js';
import { HRM_REQUEST_DATE_SQL, loadOrgFacts, managerUserIdsOf, type OrgFacts } from './hrm-chief-fallback.js';
import { directApprovalSchemaReady } from './hrm-direct-approval-schema.js';
import { notifyApprovalPartDone } from './hrm-approval-notification.js';
import { HRM_REQUEST_TABLES } from './hrm-procedure-links.js';
import { hrmTransaction } from './hrm-transaction.js';
import { appliedRangeFilter, type AppliedRange } from './hrm-applied-range.js';

/**
 * Duyệt trực tiếp có từ 2 người duyệt (mode DIRECT): suất PRIMARY là chức danh chỉ định (nguồn POSITION) hoặc quản lý
 * trực tiếp (nguồn DIRECT_MANAGER), suất FALLBACK là chức danh duyệt dự phòng.
 *
 *  - ANY (mặc định, hành vi cũ): một người duyệt là đủ — module này không làm gì.
 *  - ALL: mỗi suất phải có một lượt duyệt thì đơn mới chuyển APPROVED. Người giữ chức danh dự phòng là người duyệt
 *    ngang hàng nên duyệt được ngay (không chờ số ngày chuyển dự phòng). Phân công theo chức danh: một người giữ chức
 *    danh duyệt là đủ cho suất đó.
 *
 * Lượt duyệt ghi vào `direct_approval_decisions` theo PHIÊN BẢN nội dung đơn (`updated_at` lúc duyệt). Sửa đơn (người
 * duyệt "Chỉnh sửa", người gửi sửa sau khi bị trả lại) đổi `updated_at` nên mọi lượt duyệt cũ tự hết hiệu lực — mọi người
 * duyệt lại trên nội dung mới. Từ chối của bất kỳ ai vẫn kết thúc đơn như cũ (đường từ chối không đổi).
 * Khoá hàng đơn (`FOR UPDATE`) + UNIQUE theo suất: hai người bấm cùng lúc được xử lý lần lượt, không suất nào bị tính hai lần.
 */
export type DirectSlotKey = 'PRIMARY' | 'FALLBACK';

const PENDING = ['PENDING', 'PEER_CONFIRMED'];

/** Mã lỗi 409 khi người đã duyệt phần của mình bấm duyệt lại (đơn còn chờ người khác). Mobile hiện đúng `message`. */
export const ALREADY_APPROVED_BY_ME = 'HRM_ALREADY_APPROVED_BY_ME';
/** Người không giữ suất duyệt nào của đơn "tất cả cùng duyệt" (vd cấp trên của quản lý trực tiếp) bấm duyệt. */
export const NOT_A_DIRECT_APPROVER = 'HRM_NOT_A_DIRECT_APPROVER';
/** Mã lỗi 409 khi rút lại duyệt mà người gọi không có lượt duyệt nào đang hiệu lực trên đơn. */
export const NO_MY_APPROVAL_TO_WITHDRAW = 'HRM_NO_MY_APPROVAL_TO_WITHDRAW';

/** Cấu hình này cần TẤT CẢ người duyệt: chế độ ALL và có chức danh dự phòng (2 suất). */
export function requiresAllDirectApprovers(binding: DirectBinding | null | undefined): binding is DirectBinding {
  return !!binding && binding.approvalMode === 'ALL' && !!binding.fallbackPositionId;
}

export function directSlotKeys(binding: DirectBinding): DirectSlotKey[] {
  return binding.fallbackPositionId ? ['PRIMARY', 'FALLBACK'] : ['PRIMARY'];
}

interface DecisionRow {
  request_id: string;
  slot: DirectSlotKey;
  user_id: string;
  user_name: string | null;
  override: boolean;
  created_at: Date | string;
  request_version: string;
}

/** Nhãn từng suất: chức danh + người đang giữ, hoặc "Quản lý trực tiếp" + tên quản lý. */
export function directSlotLabel(
  facts: OrgFacts,
  binding: DirectBinding,
  slot: DirectSlotKey,
  employeeId: string,
  onDate?: string,
): string {
  const positionName = (id: string | null) => facts.positions.find((p) => p.id === id)?.name ?? 'Chức danh duyệt';
  const holders = (positionId: string | null) =>
    [
      ...new Set(
        facts.holders
          .filter((h) => h.positionId === positionId && !h.inactive && h.employeeId !== employeeId)
          .map((h) => h.name)
          .filter(Boolean),
      ),
    ];
  const withNames = (title: string, names: string[]) => (names.length ? `${title} (${names.join(', ')})` : title);
  if (slot === 'FALLBACK') return withNames(positionName(binding.fallbackPositionId), holders(binding.fallbackPositionId));
  if (binding.source === 'POSITION') return withNames(positionName(binding.approverPositionId), holders(binding.approverPositionId));
  const managerIds = managerUserIdsOf(facts, employeeId, onDate);
  const names = [...new Set(facts.holders.filter((h) => managerIds.includes(h.userId)).map((h) => h.name))];
  return withNames('Quản lý trực tiếp', names);
}

async function requestState(db: Queryable, tenantId: string, kind: HrmRequestKind, requestId: string, lock: boolean) {
  const row = (
    await db.query(
      `SELECT r.status, r.employee_id, e.user_id AS employee_user_id, ${HRM_REQUEST_DATE_SQL} AS request_date,
              COALESCE(to_jsonb(r)->>'updated_at', to_jsonb(r)->>'created_at', '') AS version
         FROM hrm_schema.${HRM_REQUEST_TABLES[kind]} r
         LEFT JOIN core_schema.employees e ON e.tenant_id = r.tenant_id AND e.id = r.employee_id
        WHERE r.tenant_id = $1 AND r.id = $2${lock ? ' FOR UPDATE OF r' : ''}`,
      [tenantId, requestId],
    )
  ).rows[0] as
    | { status: string; employee_id: string; employee_user_id: string | null; version: string; request_date: string | null }
    | undefined;
  return row;
}

/** Suất người này giữ trong đơn: dự phòng nếu giữ chức danh dự phòng; chính nếu giữ chức danh chỉ định / là quản lý. */
export async function actorDirectSlots(
  db: Queryable,
  binding: DirectBinding,
  facts: OrgFacts,
  employeeId: string,
  actorUserId: string,
  onDate?: string,
): Promise<DirectSlotKey[]> {
  const slots: DirectSlotKey[] = [];
  if (binding.source === 'POSITION') {
    if (binding.approverPositionId && (await actorHoldsPosition(db, actorUserId, binding.approverPositionId)))
      slots.push('PRIMARY');
  } else if (managerUserIdsOf(facts, employeeId, onDate).includes(actorUserId)) {
    // Suất quản lý trực tiếp chỉ của đúng quản lý trực tiếp (hoặc QLTT theo lệnh điều động); cấp trên không duyệt thay suất này.
    slots.push('PRIMARY');
  }
  if (binding.fallbackPositionId && (await actorHoldsPosition(db, actorUserId, binding.fallbackPositionId)))
    slots.push('FALLBACK');
  return slots;
}

/** Lượt duyệt do chính lần gọi này ghi (để hoàn tác nếu bước chốt đơn lỗi); rỗng nếu lần này không ghi gì. */
export interface DirectApprovalWritten {
  readonly version: string;
  readonly slots: readonly DirectSlotKey[];
}

export type DirectApprovalOutcome =
  | { readonly status: 'not_applicable' }
  | { readonly status: 'complete'; readonly written?: DirectApprovalWritten }
  | {
      readonly status: 'partial';
      readonly approvedCount: number;
      readonly requiredCount: number;
      readonly waiting: string[];
      readonly written?: DirectApprovalWritten;
    };

/**
 * Ghi lượt duyệt của người này cho đơn DIRECT chế độ ALL, trong transaction riêng (khoá hàng đơn), TRƯỚC khi chuyển
 * đơn sang APPROVED. `complete`: mọi suất đã duyệt — nơi gọi chạy tiếp việc duyệt như cũ (gọi lại được khi lần chuyển
 * trạng thái trước lỗi). `partial`: đã ghi, đơn vẫn chờ người còn lại. `not_applicable`: chế độ ANY / một người duyệt /
 * tenant chưa áp migration — giữ nguyên hành vi cũ.
 * Người không giữ suất nào (người duyệt toàn tenant, người tự duyệt được phép) hoặc đã duyệt xong suất của mình nhưng
 * có quyền duyệt toàn tenant: duyệt thay mọi suất còn chờ.
 */
export async function recordDirectApproval(
  pool: Pool,
  input: {
    tenantId: string;
    kind: HrmRequestKind;
    requestId: string;
    actorUserId: string;
    approveAll: boolean;
    isManagerByScope: (employeeUserId: string | null) => Promise<boolean>;
  },
): Promise<DirectApprovalOutcome> {
  const { tenantId, kind, requestId, actorUserId } = input;
  if (!(await directApprovalSchemaReady(pool))) return { status: 'not_applicable' };
  const binding = await resolveDirectBinding(pool, tenantId, kind, requestId);
  if (!requiresAllDirectApprovers(binding)) return { status: 'not_applicable' };
  const facts = await loadOrgFacts(pool, tenantId);
  return hrmTransaction(pool, async (db) => {
    const state = await requestState(db, tenantId, kind, requestId, true);
    // Đơn không còn chờ: để đường duyệt cũ báo lỗi trạng thái như trước.
    if (!state || !PENDING.includes(state.status)) return { status: 'not_applicable' } as const;
    const slots = directSlotKeys(binding);
    const decided = async () =>
      new Set(
        (
          await db.query(
            `SELECT slot FROM hrm_schema.direct_approval_decisions
              WHERE tenant_id=$1 AND request_kind=$2 AND request_id=$3 AND request_version=$4`,
            [tenantId, kind, requestId, state.version],
          )
        ).rows.map((row: { slot: DirectSlotKey }) => row.slot),
      );
    const before = await decided();
    const mine = await actorDirectSlots(
      db,
      binding,
      facts,
      state.employee_id,
      actorUserId,
      state.request_date ?? undefined,
    );
    let target = mine.filter((slot) => !before.has(slot));
    let override = false;
    if (!target.length) {
      if (slots.every((slot) => before.has(slot))) return { status: 'complete' } as const;
      if (input.approveAll) {
        target = slots.filter((slot) => !before.has(slot));
        override = true;
      } else if (!mine.length) {
        // Không giữ suất nào (vd cấp trên của quản lý trực tiếp): không được duyệt thay, chỉ người duyệt toàn công ty mới duyệt thay.
        const waiting = slots
          .filter((slot) => !before.has(slot))
          .map((slot) => directSlotLabel(facts, binding, slot, state.employee_id, state.request_date ?? undefined));
        throw new ForbiddenException({
          code: NOT_A_DIRECT_APPROVER,
          message: `Đơn này cần ${waiting.join(', ')} duyệt; bạn không thuộc người duyệt của đơn.`,
          waitingFor: waiting,
        });
      } else {
        const waiting = slots
          .filter((slot) => !before.has(slot))
          .map((slot) => directSlotLabel(facts, binding, slot, state.employee_id, state.request_date ?? undefined));
        throw new ConflictException({
          code: ALREADY_APPROVED_BY_ME,
          message: `Bạn đã duyệt phần của mình; đơn đang chờ ${waiting.join(', ')} duyệt.`,
          waitingFor: waiting,
          approvedCount: slots.length - waiting.length,
          requiredCount: slots.length,
        });
      }
    }
    const name = (
      await db.query(
        `SELECT full_name FROM hrm_schema.employee_directory WHERE tenant_id=$1 AND user_id=$2 LIMIT 1`,
        [tenantId, actorUserId],
      )
    ).rows[0]?.full_name as string | undefined;
    for (const slot of target) {
      await db.query(
        `INSERT INTO hrm_schema.direct_approval_decisions
           (tenant_id,request_kind,request_id,slot,request_version,user_id,user_name,override)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (tenant_id,request_kind,request_id,request_version,slot) DO NOTHING`,
        [tenantId, kind, requestId, slot, state.version, actorUserId, name ?? null, override],
      );
    }
    const after = await decided();
    const waiting = slots.filter((slot) => !after.has(slot));
    // Chỉ hoàn tác được những suất do lần này ghi thật sự (ON CONFLICT DO NOTHING có thể không ghi vì người khác vừa ghi).
    const written: DirectApprovalWritten = { version: state.version, slots: target.filter((slot) => !before.has(slot)) };
    if (!waiting.length) return { status: 'complete', written } as const;
    // Đã duyệt phần mình, đơn còn chờ người khác: xoá thông báo "cần phê duyệt" của riêng người này.
    if (written.slots.length) await notifyApprovalPartDone(db, { tenantId, requestId, requestKind: kind, userId: actorUserId });
    return {
      status: 'partial',
      written,
      approvedCount: slots.length - waiting.length,
      requiredCount: slots.length,
      waiting: waiting.map((slot) => directSlotLabel(facts, binding, slot, state.employee_id, state.request_date ?? undefined)),
    } as const;
  });
}

/**
 * Gọi ở các đường DUYỆT đơn DIRECT, ngay sau `assertCanDecide` và trước khi chuyển đơn sang APPROVED. Chế độ "tất cả
 * phải duyệt" mà còn người chưa duyệt: ghi lượt duyệt và trả kết quả để nơi gọi trả về ngay (đơn vẫn chờ). Ngược lại trả
 * null: nơi gọi duyệt như cũ.
 */
/** Hoàn tác các lượt duyệt vừa ghi (chỉ đúng suất, đúng phiên bản đơn, đúng người) khi bước chốt đơn lỗi. */
export async function undoDirectApproval(
  pool: Pool,
  input: { tenantId: string; kind: HrmRequestKind; requestId: string; actorUserId: string; written: DirectApprovalWritten },
): Promise<void> {
  if (!input.written.slots.length) return;
  await pool.query(
    `DELETE FROM hrm_schema.direct_approval_decisions
      WHERE tenant_id=$1 AND request_kind=$2 AND request_id=$3 AND request_version=$4 AND user_id=$5 AND slot = ANY($6::text[])`,
    [input.tenantId, input.kind, input.requestId, input.written.version, input.actorUserId, [...input.written.slots]],
  );
}

export interface DirectApprovalGate {
  /** Có giá trị: đơn còn chờ người khác, nơi gọi trả luôn giá trị này và không chốt đơn. */
  readonly partial: { data: { partial: true; approvedCount: number; requiredCount: number; message: string } } | null;
  /**
   * Chạy bước chốt đơn (chuyển sang Đã duyệt). Lỗi thì hoàn tác lượt duyệt vừa ghi rồi ném lại lỗi: đơn không bao giờ ở trạng
   * thái "đủ lượt duyệt nhưng chưa hoàn thành" do lần duyệt này.
   */
  run<T>(finalize: () => Promise<T>): Promise<T>;
}

export async function recordDirectApprovalFor(
  approvals: Pick<HrmApprovalPolicyService, 'directApprovalScope'>,
  ctx: { pool: Queryable; tenantId: string; principal: { userId: string; permissions?: readonly string[] } },
  requestId: string,
  kind: HrmRequestKind,
): Promise<DirectApprovalGate> {
  const scope = approvals.directApprovalScope(ctx, kind);
  const outcome = await recordDirectApproval(ctx.pool as unknown as Pool, {
    tenantId: ctx.tenantId,
    kind,
    requestId,
    actorUserId: ctx.principal.userId,
    approveAll: scope.approveAll,
    isManagerByScope: scope.isManagerByScope,
  });
  const written = outcome.status === 'not_applicable' ? undefined : outcome.written;
  const run = async <T>(finalize: () => Promise<T>): Promise<T> => {
    try {
      return await finalize();
    } catch (error) {
      if (written?.slots.length) {
        await undoDirectApproval(ctx.pool as unknown as Pool, {
          tenantId: ctx.tenantId,
          kind,
          requestId,
          actorUserId: ctx.principal.userId,
          written,
        }).catch(() => undefined);
      }
      throw error;
    }
  };
  if (outcome.status !== 'partial') return { partial: null, run };
  return {
    partial: {
      data: {
        partial: true,
        approvedCount: outcome.approvedCount,
        requiredCount: outcome.requiredCount,
        message: `Đã ghi nhận lượt duyệt của bạn (${outcome.approvedCount}/${outcome.requiredCount}); đơn chờ ${outcome.waiting.join(', ')} duyệt.`,
      },
    },
    run,
  };
}

/** Một người duyệt trong tóm tắt (cùng hình `ProcedureApprovalSummaryEntry` để giao diện dùng chung). */
export interface DirectApprovalEntry {
  stepId: string;
  stepName: string;
  slotId: DirectSlotKey;
  label: string;
  status: 'approved' | 'pending';
  actorName?: string;
  at?: string;
  approvalMode: 'all';
  /** Lượt duyệt này là của người đang gọi API ("bạn"). */
  isMe: boolean;
  /** Ý kiến người duyệt kèm khi duyệt (nếu có). */
  comment?: string;
}

export interface DirectApprovalSummary {
  requestKind: HrmRequestKind;
  requestId: string;
  approvedCount: number;
  requiredCount: number;
  approvers: DirectApprovalEntry[];
  /** Người gọi đã duyệt phần của mình (đơn vẫn chờ người khác): ẩn nút duyệt. */
  approvedByMe: boolean;
  /** Cùng nghĩa `approvedByMe`, tên theo hợp đồng API duyệt đơn (đơn còn chờ và tôi đã duyệt phần của mình). */
  myPartDone: boolean;
  /** Nhãn những suất còn thiếu ("Chức danh (Tên)"); rỗng khi đã đủ hoặc đơn đã xử lý xong. */
  waitingFor: string[];
}

const STEP_NAME = 'Duyệt trực tiếp';

/** Phần dùng chung giữa các loại đơn trong một lần gọi (kiểm schema và sơ đồ tổ chức chỉ nạp một lần). */
export interface DirectSummaryShared {
  ready?: Promise<boolean>;
  facts?: Promise<OrgFacts>;
}

export interface DirectSummaryOptions {
  shared?: DirectSummaryShared;
  /** Chỉ tính đơn đã xử lý có ngày áp dụng trong khoảng này (đơn đang chờ luôn được tính). */
  range?: Pick<AppliedRange, 'from' | 'to'>;
  /** Chỉ tính các đơn này (mã đơn), kể cả đơn đã xử lý. */
  ids?: readonly string[];
}

/**
 * Tóm tắt ai đã duyệt / ai chờ của các đơn DIRECT chế độ ALL loại `kind`: đơn đang chờ (theo suất của cấu hình, phiên bản
 * nội dung hiện tại) và đơn đã xử lý có lượt duyệt được ghi (lượt của phiên bản mới nhất).
 */
export async function directApprovalSummaries(
  db: Queryable,
  tenantId: string,
  kind: HrmRequestKind,
  actorUserId: string,
  options: DirectSummaryOptions = {},
): Promise<DirectApprovalSummary[]> {
  const shared = options.shared ?? {};
  shared.ready ??= directApprovalSchemaReady(db);
  if (!(await shared.ready)) return [];
  const rows = await loadBindingRows(db, tenantId, kind);
  const idFilter = options.ids ? new Set(options.ids) : null;
  const candidates = (await loadDirectCandidates(db, tenantId, kind)).filter(
    (row) => (!idFilter || idFilter.has(row.id)) && requiresAllDirectApprovers(directBindingOf(rows, row.sub_type_code)),
  );
  // Đơn đã xử lý chỉ cần lượt duyệt của các đơn người dùng đang xem (theo `ids` hoặc khoảng ngày áp dụng); đơn chờ luôn tính.
  let scope: string[] | null = null;
  if (options.ids) {
    scope = [...new Set([...options.ids, ...candidates.map((row) => row.id)])];
  } else if (options.range && (options.range.from || options.range.to)) {
    const filter = appliedRangeFilter(kind, 'r', 2, { ...options.range, includePending: false });
    const inRange = await db.query(
      `SELECT r.id::text AS id FROM hrm_schema.${HRM_REQUEST_TABLES[kind]} r WHERE r.tenant_id=$1 AND ${filter.sql}`,
      [tenantId, ...filter.params],
    );
    scope = [...new Set([...(inRange.rows as { id: string }[]).map((row) => row.id), ...candidates.map((row) => row.id)])];
  }
  const decisions = scope && !scope.length
    ? []
    : ((
        await db.query(
          `SELECT request_id::text AS request_id, slot, user_id::text AS user_id, user_name, override, created_at, request_version
             FROM hrm_schema.direct_approval_decisions
            WHERE tenant_id=$1 AND request_kind=$2${scope ? ' AND request_id = ANY($3::uuid[])' : ''}
            ORDER BY created_at DESC
            LIMIT 5000`,
          scope ? [tenantId, kind, scope] : [tenantId, kind],
        )
      ).rows as DecisionRow[]);
  if (!candidates.length && !decisions.length) return [];
  const comments = await decisionComments(db, tenantId, kind, [...new Set(decisions.map((d) => d.request_id))]);
  shared.facts ??= loadOrgFacts(db, tenantId);
  const facts = await shared.facts;
  const versions = new Map<string, string>();
  if (candidates.length) {
    const result = await db.query(
      `SELECT r.id::text AS id, COALESCE(to_jsonb(r)->>'updated_at', to_jsonb(r)->>'created_at', '') AS version
         FROM hrm_schema.${HRM_REQUEST_TABLES[kind]} r
        WHERE r.tenant_id=$1 AND r.id = ANY($2::uuid[])`,
      [tenantId, candidates.map((row) => row.id)],
    );
    for (const row of result.rows as { id: string; version: string }[]) versions.set(row.id, row.version);
  }
  const iso = (value: Date | string) => (value instanceof Date ? value.toISOString() : String(value));
  const out: DirectApprovalSummary[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const binding = directBindingOf(rows, candidate.sub_type_code) as DirectBinding;
    const version = versions.get(candidate.id) ?? '';
    const mine = decisions.filter((d) => d.request_id === candidate.id && d.request_version === version);
    const approvers = directSlotKeys(binding).map((slot): DirectApprovalEntry => {
      const decision = mine.find((d) => d.slot === slot);
      const label = directSlotLabel(facts, binding, slot, candidate.employee_id, candidate.request_date ?? undefined);
      const note = decision ? comments.get(`${candidate.id}:${decision.user_id}`) : undefined;
      return decision
        ? {
            stepId: 'direct', stepName: STEP_NAME, slotId: slot, label, status: 'approved',
            actorName: decision.user_name ?? undefined, at: iso(decision.created_at), approvalMode: 'all',
            isMe: decision.user_id === actorUserId, ...(note ? { comment: note } : {}),
          }
        : { stepId: 'direct', stepName: STEP_NAME, slotId: slot, label, status: 'pending', approvalMode: 'all', isMe: false };
    });
    seen.add(candidate.id);
    const approvedByMe = mine.some((d) => d.user_id === actorUserId);
    out.push({
      requestKind: kind,
      requestId: candidate.id,
      approvedCount: approvers.filter((a) => a.status === 'approved').length,
      requiredCount: approvers.length,
      approvers,
      approvedByMe,
      myPartDone: approvedByMe,
      waitingFor: approvers.filter((a) => a.status === 'pending').map((a) => a.label),
    });
  }
  // Đơn đã xử lý: các lượt duyệt của phiên bản mới nhất.
  const byRequest = new Map<string, DecisionRow[]>();
  for (const decision of decisions) {
    if (seen.has(decision.request_id)) continue;
    const list = byRequest.get(decision.request_id) ?? [];
    if (list.length && list[0]?.request_version !== decision.request_version) continue;
    list.push(decision);
    byRequest.set(decision.request_id, list);
  }
  for (const [requestId, list] of byRequest) {
    const approvers = [...list]
      .sort((a, b) => (a.slot === b.slot ? 0 : a.slot === 'PRIMARY' ? -1 : 1))
      .map((d): DirectApprovalEntry => ({
        stepId: 'direct',
        stepName: STEP_NAME,
        slotId: d.slot,
        label: d.user_name ?? (d.slot === 'PRIMARY' ? 'Người duyệt' : 'Người duyệt dự phòng'),
        status: 'approved',
        actorName: d.user_name ?? undefined,
        at: iso(d.created_at),
        approvalMode: 'all',
        isMe: d.user_id === actorUserId,
        ...(comments.get(`${requestId}:${d.user_id}`) ? { comment: comments.get(`${requestId}:${d.user_id}`) } : {}),
      }));
    out.push({
      requestKind: kind,
      requestId,
      approvedCount: approvers.length,
      requiredCount: Math.max(2, approvers.length),
      approvers,
      approvedByMe: false,
      myPartDone: false,
      waitingFor: [],
    });
  }
  return out;
}

/** Ý kiến kèm lần duyệt gần nhất của từng người (khoá `requestId:userId`); lỗi đọc thì bỏ qua, không làm hỏng danh sách. */
async function decisionComments(
  db: Queryable,
  tenantId: string,
  kind: HrmRequestKind,
  requestIds: readonly string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!requestIds.length) return out;
  try {
    const result = await db.query(
      `SELECT DISTINCT ON (request_id, author_user_id) request_id::text AS request_id, author_user_id::text AS user_id, body
         FROM hrm_schema.request_comments
        WHERE tenant_id=$1 AND request_kind=$2 AND request_id = ANY($3::uuid[]) AND kind='DECISION' AND decision='APPROVE'
        ORDER BY request_id, author_user_id, created_at DESC`,
      [tenantId, kind, requestIds],
    );
    for (const row of result.rows as { request_id: string; user_id: string; body: string }[])
      if (row.body?.trim()) out.set(`${row.request_id}:${row.user_id}`, row.body.trim());
  } catch {
    /* thiếu bảng trao đổi: chỉ không có ý kiến */
  }
  return out;
}

export interface WithdrawDirectApprovalResult {
  requestKind: HrmRequestKind;
  requestId: string;
  withdrawnSlots: DirectSlotKey[];
  approvedCount: number;
  requiredCount: number;
}

/**
 * "Rút lại duyệt của tôi": xoá lượt duyệt của người gọi trên đơn DIRECT chế độ ALL còn chờ người khác, để người này duyệt
 * lại hoặc từ chối. Chỉ lượt của CHÍNH người gọi, đúng phiên bản nội dung hiện tại. Ghi nhật ký kiểm toán và một dòng vào
 * Trao đổi của đơn; lý do bắt buộc (nơi gọi kiểm). Đơn đã đủ người duyệt thì không rút được (dùng Hoàn duyệt).
 */
export async function withdrawDirectApproval(
  pool: Pool,
  input: { tenantId: string; kind: HrmRequestKind; requestId: string; actorUserId: string; reason: string },
): Promise<WithdrawDirectApprovalResult> {
  const { tenantId, kind, requestId, actorUserId } = input;
  const notFound = () =>
    new ConflictException({ code: NO_MY_APPROVAL_TO_WITHDRAW, message: 'Bạn chưa duyệt phần nào của đơn này (hoặc đơn đã được sửa nên lượt duyệt cũ hết hiệu lực).' });
  if (!(await directApprovalSchemaReady(pool))) throw notFound();
  return hrmTransaction(pool, async (db) => {
    const state = await requestState(db, tenantId, kind, requestId, true);
    if (!state)
      throw new ConflictException({ code: 'HRM_REQUEST_NOT_FOUND', message: 'Không tìm thấy đơn.' });
    if (!PENDING.includes(state.status))
      throw new ConflictException({
        code: 'HRM_REQUEST_NOT_PENDING',
        message: 'Đơn không còn chờ duyệt nên không rút lại lượt duyệt được; nếu đơn đã duyệt xong hãy dùng Hoàn duyệt.',
      });
    const removed = (
      await db.query(
        `DELETE FROM hrm_schema.direct_approval_decisions
          WHERE tenant_id=$1 AND request_kind=$2 AND request_id=$3 AND request_version=$4 AND user_id=$5
          RETURNING slot`,
        [tenantId, kind, requestId, state.version, actorUserId],
      )
    ).rows as { slot: DirectSlotKey }[];
    if (!removed.length) throw notFound();
    const remaining = (
      await db.query(
        `SELECT count(*)::int AS n FROM hrm_schema.direct_approval_decisions
          WHERE tenant_id=$1 AND request_kind=$2 AND request_id=$3 AND request_version=$4`,
        [tenantId, kind, requestId, state.version],
      )
    ).rows[0] as { n: number };
    const binding = await resolveDirectBinding(db, tenantId, kind, requestId);
    const requiredCount = binding ? directSlotKeys(binding).length : Math.max(2, remaining.n + removed.length);
    const name = (
      await db.query(
        `SELECT COALESCE((SELECT full_name FROM hrm_schema.employee_directory WHERE tenant_id=$1 AND user_id=$2 LIMIT 1),
                         (SELECT full_name FROM core_schema.users WHERE id=$2)) AS full_name`,
        [tenantId, actorUserId],
      )
    ).rows[0]?.full_name as string | undefined;
    await db.query(
      `INSERT INTO hrm_schema.audit_log(tenant_id,actor_id,action,entity_type,entity_id,detail) VALUES($1,$2,'REQUEST_APPROVAL_WITHDRAWN',$3,$4,$5)`,
      [tenantId, actorUserId, kind, requestId, JSON.stringify({ reason: input.reason, slots: removed.map((r) => r.slot) })],
    );
    await db.query(
      `INSERT INTO hrm_schema.request_comments (tenant_id,request_kind,request_id,author_user_id,author_name,kind,decision,body)
       VALUES ($1,$2,$3,$4,$5,'DECISION','WITHDRAW_APPROVAL',$6)`,
      [tenantId, kind, requestId, actorUserId, name?.trim() || 'Người duyệt', `Rút lại lượt duyệt của mình. Lý do: ${input.reason}`.slice(0, 4000)],
    );
    return { requestKind: kind, requestId, withdrawnSlots: removed.map((r) => r.slot), approvedCount: remaining.n, requiredCount };
  });
}
