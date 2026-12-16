import { randomUUID } from 'node:crypto';
import { createIntegrationEvent } from '@enterprise-platform/contracts-integration';
import {
  FINANCE_MAX_AMOUNT,
  FINANCE_SOURCE_HANDLING_TTL_MINUTES,
  FINANCE_STEP_VOUCHER_KINDS,
  FINANCE_VOUCHER_CANCELLED,
  FINANCE_VOUCHER_LINKED,
  FINANCE_VOUCHER_POSTED,
  FINANCE_VOUCHER_RETURNED,
  FINANCE_VOUCHER_UNPOSTED,
  roundMoney,
  type FinanceSourceLockedField,
  type FinanceStepAssigneeSubject,
  type FinanceStepVoucherAllocation,
  type FinanceVoucherAllocationRef,
  type FinanceVoucherCancelledPayload,
  type FinanceVoucherSourceAllocation,
  type FinanceStepVoucherRequestedPayload,
  type FinanceStepVoucherRequestedValues,
  type FinanceInstanceReversalCheck,
  type FinanceVoucherKind,
  type FinanceVoucherLinkedPayload,
  type FinanceVoucherPostedPayload,
  type FinanceVoucherReturnedPayload,
  type FinanceVoucherUnpostedPayload,
  type FinanceVoucherSource,
  type FinanceVoucherSourceStatus,
} from '@enterprise-platform/contracts-finance';
import { can, canApprove, canDeleteVoucher, withoutBalances, type FinanceActor } from '../domain/finance.access.js';
import { FinanceError, conflict, forbidden, invalid, invalidMany, notFound } from '../domain/finance.error.js';
import { FINANCE_SYSTEM_ACTOR_ID } from '../domain/procedure-attributes.js';
import { isValidDate, type NormalizedVoucher } from '../domain/voucher.rules.js';
import { dateOnly, iso, num, optStr, todayVn, type Db } from './finance.database.js';
import { loadSettings } from './catalogs.store.js';
import {
  closeWithoutPosting,
  deleteVoucherRow,
  isProcedureSource,
  postApproval,
  postReversal,
  reversalBlocker,
  reverseLedgerForUnpost,
  sourceEventFields,
  sourceRequester,
  submitErrors,
  type Decider,
} from './voucher-workflow.js';
import {
  addEvent,
  allocationColumns,
  canViewVoucher,
  createVoucher,
  loadVoucherRecord,
  replaceChildren,
  type ResolvedWorkspaceLinks,
  type Row,
} from './vouchers.store.js';

/**
 * Phiếu tạo từ bước Tài chính của một hồ sơ quy trình (`approval_mode = 'INHERITED'`).
 *
 * - Hồ sơ đề nghị dữ liệu ban đầu (số tiền, nội dung, người nhận...): phiếu điền sẵn các trường này nhưng kế toán vẫn sửa được hết,
 *   kể cả số tiền (chi một phần, phần còn lại nhân bản sang phiếu khác); chỉ mã phiếu không đổi.
 * - Phiếu sở hữu dữ liệu kế toán (tài khoản, lý do, ngày hạch toán, hoá đơn...).
 * - Một hồ sơ = một phiếu. Hồ sơ quay lại bước Tài chính thì cập nhật đúng phiếu nháp đó.
 * - Ngoại lệ: bước Tài chính bật "Tách phiếu theo dự án" gửi kèm `allocations` — mỗi dòng (dự án) một phiếu, khoá theo
 *   (hồ sơ, `allocation_key`). Mỗi phiếu xử lý độc lập theo đúng luật của phiếu đơn; chỉ khác: huỷ một phiếu nháp không trả hồ
 *   sơ về (báo `finance.voucher.cancelled`), trả hồ sơ về thì các phiếu anh em đang chờ cũng chờ theo, huỷ ghi sổ thì các phiếu
 *   anh em nhận lần kích hoạt mới cùng bước.
 * - Kết quả (ghi sổ / trả hồ sơ) báo cho Procedure bằng sự kiện ghi vào outbox CÙNG giao dịch với thay đổi của phiếu.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Bảng nguồn đã có (migration 0006): worker chờ migration trước khi nhận yêu cầu tạo phiếu. */
export async function financeVoucherSourcesReady(pool: Db): Promise<boolean> {
  return Boolean((await pool.query(`SELECT to_regclass('finance_schema.voucher_sources') AS relation`)).rows[0]?.relation);
}

/**
 * Đã sinh được nhiều phiếu cho một hồ sơ chưa: có cột `allocation_key` (migration 0016) VÀ đã gỡ unique cũ một hồ sơ một phiếu
 * (migration 0017, pha 2). Quy trình hỏi qua capabilities trước khi cho công bố mẫu bật "Tách phiếu theo dự án".
 */
export async function voucherSourceSplitReady(pool: Db): Promise<boolean> {
  const row = (
    await pool.query(
      `SELECT EXISTS (SELECT 1 FROM information_schema.columns
                       WHERE table_schema='finance_schema' AND table_name='voucher_sources' AND column_name='allocation_key') AS has_column,
              EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
                       WHERE n.nspname='finance_schema' AND c.conname='uq_finance_voucher_sources_instance') AS has_old_unique`,
    )
  ).rows[0] as { has_column?: boolean; has_old_unique?: boolean } | undefined;
  return Boolean(row?.has_column) && !row?.has_old_unique;
}

/* --------------------------------- Payload --------------------------------- */

const clip = (value: unknown, max: number): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
};

/** Kiểm và chuẩn hoá payload yêu cầu; sai cấu trúc thì ném lỗi (sự kiện hỏng, không thử lại được). */
export function parseVoucherRequested(raw: unknown): FinanceStepVoucherRequestedPayload {
  const p = (raw ?? {}) as Partial<FinanceStepVoucherRequestedPayload> & { values?: Partial<FinanceStepVoucherRequestedValues> };
  if (typeof p.instanceId !== 'string' || !UUID.test(p.instanceId)) throw new Error('Yêu cầu tạo phiếu thiếu instanceId hợp lệ.');
  if (typeof p.stepInstanceId !== 'string' || !p.stepInstanceId || p.stepInstanceId.length > 100)
    throw new Error('Yêu cầu tạo phiếu thiếu stepInstanceId hợp lệ.');
  if (!Number.isInteger(p.activation) || (p.activation as number) < 1) throw new Error('Yêu cầu tạo phiếu thiếu activation hợp lệ.');
  if (!(FINANCE_STEP_VOUCHER_KINDS as readonly string[]).includes(String(p.voucherKind))) throw new Error('Loại phiếu của bước Tài chính không hợp lệ.');
  if (typeof p.initiatedBy !== 'string' || !UUID.test(p.initiatedBy)) throw new Error('Yêu cầu tạo phiếu thiếu người khởi tạo hồ sơ.');
  const values: Partial<FinanceStepVoucherRequestedValues> = p.values ?? {};
  const amount = typeof values.amount === 'number' && Number.isFinite(values.amount) ? values.amount : null;
  const subjects = Array.isArray(p.assigneeSubjects)
    ? p.assigneeSubjects
        .filter((s): s is FinanceStepAssigneeSubject => Boolean(s) && typeof s.subjectType === 'string' && typeof s.subjectId === 'string')
        .slice(0, 50)
        .map((s) => ({ subjectType: s.subjectType, subjectId: s.subjectId, ...(s.subjectLabel ? { subjectLabel: String(s.subjectLabel).slice(0, 255) } : {}) }))
    : [];
  return {
    instanceId: p.instanceId.toLowerCase(),
    instanceCode: clip(p.instanceCode, 80) ?? p.instanceId.slice(0, 8),
    instanceTitle: clip(p.instanceTitle, 255) ?? '',
    definitionId: typeof p.definitionId === 'string' && UUID.test(p.definitionId) ? p.definitionId : '',
    definitionName: clip(p.definitionName, 255) ?? '',
    stepInstanceId: p.stepInstanceId,
    stepName: clip(p.stepName, 255) ?? '',
    activation: p.activation as number,
    voucherKind: p.voucherKind as FinanceStepVoucherRequestedPayload['voucherKind'],
    values: {
      amount,
      content: clip(values.content, 500),
      counterpartyName: clip(values.counterpartyName, 255),
      counterpartyAccountNo: clip(values.counterpartyAccountNo, 60),
      counterpartyBank: clip(values.counterpartyBank, 120),
      voucherDate: typeof values.voucherDate === 'string' && isValidDate(values.voucherDate) ? values.voucherDate : null,
    },
    ...(typeof p.projectId === 'string' && UUID.test(p.projectId) ? { projectId: p.projectId.toLowerCase() } : {}),
    ...(typeof p.workItemId === 'string' && UUID.test(p.workItemId) ? { workItemId: p.workItemId.toLowerCase() } : {}),
    initiatedBy: p.initiatedBy,
    ...(clip(p.initiatedByName, 255) ? { initiatedByName: clip(p.initiatedByName, 255) as string } : {}),
    assigneeIds: Array.isArray(p.assigneeIds) ? p.assigneeIds.filter((id) => typeof id === 'string' && UUID.test(id)).slice(0, 200) : [],
    assigneeSubjects: subjects,
    ...(clip(p.assigneeLabel, 255) ? { assigneeLabel: clip(p.assigneeLabel, 255) as string } : {}),
    requestedAt: typeof p.requestedAt === 'string' ? p.requestedAt : new Date().toISOString(),
    ...(Array.isArray(p.allocations) && p.allocations.length ? { allocations: parseAllocations(p.allocations) } : {}),
  };
}

const ALLOCATION_KEY = /^[A-Za-z0-9_-]{1,100}$/;

/** Dòng phân bổ của yêu cầu tách phiếu theo dự án. Sai cấu trúc (thiếu khoá, trùng khoá/dự án) thì ném: sự kiện hỏng. */
function parseAllocations(raw: readonly unknown[]): FinanceStepVoucherAllocation[] {
  const keys = new Set<string>();
  const projects = new Set<string>();
  return raw.map((item, position) => {
    const a = (item ?? {}) as Partial<FinanceStepVoucherAllocation>;
    if (typeof a.key !== 'string' || !ALLOCATION_KEY.test(a.key)) throw new Error('Dòng phân bổ thiếu khoá hợp lệ.');
    if (typeof a.projectId !== 'string' || !UUID.test(a.projectId)) throw new Error('Dòng phân bổ thiếu dự án hợp lệ.');
    const key = a.key.toLowerCase();
    const projectId = a.projectId.toLowerCase();
    if (keys.has(key) || projects.has(projectId)) throw new Error('Dòng phân bổ bị trùng khoá hoặc trùng dự án.');
    keys.add(key);
    projects.add(projectId);
    const amount = typeof a.amount === 'number' && Number.isFinite(a.amount) ? a.amount : null;
    return {
      key,
      index: Number.isInteger(a.index) && (a.index as number) > 0 ? (a.index as number) : position + 1,
      projectId,
      ...(clip(a.projectCode, 64) ? { projectCode: clip(a.projectCode, 64) as string } : {}),
      ...(clip(a.projectName, 255) ? { projectName: clip(a.projectName, 255) as string } : {}),
      amount: amount ?? 0,
      content: clip(a.content, 500),
      counterpartyName: clip(a.counterpartyName, 255),
      counterpartyAccountNo: clip(a.counterpartyAccountNo, 60),
      counterpartyBank: clip(a.counterpartyBank, 120),
      voucherDate: typeof a.voucherDate === 'string' && isValidDate(a.voucherDate) ? a.voucherDate : null,
      ...(typeof a.workItemId === 'string' && UUID.test(a.workItemId) ? { workItemId: a.workItemId.toLowerCase() } : {}),
    };
  });
}

/**
 * Payload của MỘT phiếu trong yêu cầu tách theo dự án: giá trị và dự án của dòng, còn lại (hồ sơ, bước, người phụ trách) như
 * yêu cầu gốc. Dùng lại nguyên `planRequestedVoucher` và luật của phiếu đơn cho từng dòng.
 */
export function allocationPayload(payload: FinanceStepVoucherRequestedPayload, allocation: FinanceStepVoucherAllocation): FinanceStepVoucherRequestedPayload {
  const next: { -readonly [K in keyof FinanceStepVoucherRequestedPayload]: FinanceStepVoucherRequestedPayload[K] } = { ...payload };
  delete next.allocations;
  delete next.workItemId;
  return {
    ...next,
    values: {
      amount: allocation.amount,
      content: allocation.content,
      counterpartyName: allocation.counterpartyName,
      counterpartyAccountNo: allocation.counterpartyAccountNo,
      counterpartyBank: allocation.counterpartyBank,
      voucherDate: allocation.voucherDate,
    },
    projectId: allocation.projectId,
    ...(allocation.workItemId ? { workItemId: allocation.workItemId } : {}),
  };
}

/**
 * Dựng phiếu cho MỌI dòng của yêu cầu tách theo dự án (gọi Workspace ngoài giao dịch, tuần tự để không dồn N lời gọi cùng lúc).
 * Khoá của map là khoá dòng.
 */
export async function planRequestedVouchers(
  payload: FinanceStepVoucherRequestedPayload,
  resolveAllocation: (allocation: NormalizedVoucher['allocation']) => Promise<ResolvedWorkspaceLinks>,
  findWorkItemProject: (workItemId: string) => Promise<string | null>,
  today: string = todayVn(),
): Promise<Map<string, RequestedVoucherPlan>> {
  const plans = new Map<string, RequestedVoucherPlan>();
  for (const allocation of payload.allocations ?? []) {
    plans.set(allocation.key, await planRequestedVoucher(allocationPayload(payload, allocation), resolveAllocation, findWorkItemProject, today));
  }
  return plans;
}

/** Phiếu dựng từ hồ sơ, cùng hạch toán đã xác nhận với Workspace (nếu có) và các trường bị khoá. */
export interface RequestedVoucherPlan {
  voucher: NormalizedVoucher;
  links: ResolvedWorkspaceLinks;
  lockedFields: FinanceSourceLockedField[];
  /** Ghi chú khi hồ sơ có dự án/công việc mà không xác nhận được với Workspace: kế toán tự chọn hạch toán. */
  allocationNote: string | null;
}

/** Số tiền dùng được của hồ sơ: dương và trong giới hạn; còn lại coi như 0 (phiếu không ghi sổ được, kế toán trả hồ sơ về). */
export function requestedAmount(amount: number | null): number {
  if (amount === null || !(amount > 0) || amount > FINANCE_MAX_AMOUNT) return 0;
  return roundMoney(amount);
}

/**
 * Dựng phiếu nháp từ payload. Hạch toán luôn ở cấp dự án: lấy dự án của hồ sơ, hoặc (hồ sơ sinh từ công việc) dự án chứa công việc
 * đó; `resolveAllocation` hỏi Workspace (gọi NGOÀI giao dịch). Không xác nhận được thì để trống, không khoá, và ghi chú để kế toán
 * tự chọn. Công việc của hồ sơ chỉ để tra dự án và hiện ở mục "Liên quan" của phiếu, không phải đích hạch toán.
 */
export async function planRequestedVoucher(
  payload: FinanceStepVoucherRequestedPayload,
  resolveAllocation: (allocation: NormalizedVoucher['allocation']) => Promise<ResolvedWorkspaceLinks>,
  findWorkItemProject: (workItemId: string) => Promise<string | null>,
  today: string = todayVn(),
): Promise<RequestedVoucherPlan> {
  const v = payload.values;
  const amount = requestedAmount(v.amount);
  const content = v.content ?? (payload.instanceTitle || `Hồ sơ ${payload.instanceCode}`).slice(0, 500);
  const lockedFields: FinanceSourceLockedField[] = ['amount', 'content'];
  if (v.counterpartyName) lockedFields.push('counterpartyName');
  if (v.counterpartyAccountNo) lockedFields.push('counterpartyAccountNo');
  if (v.counterpartyBank) lockedFields.push('counterpartyBank');
  if (v.voucherDate) lockedFields.push('voucherDate');

  let links: ResolvedWorkspaceLinks = { allocation: null, relatedProjects: [] };
  let allocationNote: string | null = null;
  if (payload.workItemId || payload.projectId) {
    // Dự án của hồ sơ thử trước; không có thì lấy dự án chứa công việc nguồn. Tra công việc lỗi (đã xoá, Workspace chập chờn) thì
    // vẫn còn dự án của hồ sơ để thử, thay vì mất cả hạch toán.
    const attempts: NormalizedVoucher['allocation'][] = [];
    if (payload.projectId) attempts.push({ type: 'PROJECT', projectId: payload.projectId, workItemId: null });
    if (payload.workItemId) {
      try {
        const projectId = await findWorkItemProject(payload.workItemId);
        if (projectId && projectId !== payload.projectId) attempts.push({ type: 'PROJECT', projectId, workItemId: null });
      } catch {
        // Không tra được công việc: chỉ còn dự án của hồ sơ (nếu có).
      }
    }
    let failure: unknown = payload.workItemId ? invalid('Công việc của hồ sơ không còn tồn tại.') : undefined;
    for (const allocation of attempts) {
      try {
        links = await resolveAllocation(allocation);
        if (links.allocation) {
          lockedFields.push('allocation');
          failure = undefined;
          break;
        }
      } catch (error) {
        failure = error;
      }
    }
    if (!links.allocation) {
      links = { allocation: null, relatedProjects: [] };
      const reason = failure instanceof Error ? failure.message : 'không rõ lý do';
      allocationNote = `Chưa xác nhận được dự án/công việc của hồ sơ (${reason}); kế toán chọn hạch toán.`;
    }
  }

  return {
    voucher: {
      kind: payload.voucherKind,
      voucherDate: v.voucherDate ?? today,
      postingDate: today,
      content,
      reasonId: null,
      accountId: null,
      destAccountId: null,
      counterpartyGroupId: null,
      counterpartyName: v.counterpartyName,
      counterpartyAccountNo: v.counterpartyAccountNo,
      counterpartyBank: v.counterpartyBank,
      allocation: links.allocation
        ? { type: links.allocation.type, projectId: links.allocation.projectId, workItemId: links.allocation.workItemId }
        : null,
      taxIncluded: false,
      taxRate: 0,
      note: null,
      totalAmount: amount,
      lines: amount > 0 ? [{ lineNo: 1, description: content, quantity: 1, unitAmount: amount, total: amount }] : [],
      invoices: [],
      relatedProjectIds: [],
    },
    links,
    lockedFields,
    allocationNote,
  };
}

/* --------------------------------- Sự kiện --------------------------------- */

/**
 * Ghi sự kiện của phiếu có nguồn vào outbox trong giao dịch hiện tại. Nguồn Quy trình tương quan theo hồ sơ; nguồn khác theo
 * `sourceRef` (không có thì theo phiếu).
 */
export async function emitSourceEvent(
  db: Db,
  tenantId: string,
  type: string,
  voucherId: string,
  payload:
    | FinanceVoucherLinkedPayload
    | FinanceVoucherPostedPayload
    | FinanceVoucherReturnedPayload
    | FinanceVoucherUnpostedPayload
    | FinanceVoucherCancelledPayload,
): Promise<void> {
  const event = createIntegrationEvent({
    id: randomUUID(),
    type,
    version: 1,
    tenantId,
    source: 'finance',
    correlationId: payload.instanceId ?? ('sourceRef' in payload ? payload.sourceRef : null) ?? voucherId,
    payload,
  });
  await db.query(
    `INSERT INTO integration_schema.outbox_events (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
     VALUES ($1, 'finance-voucher', $2, $3, $4, $5::jsonb, $6)`,
    [event.id, voucherId, event.type, event.version, JSON.stringify(event), event.occurredAt],
  );
}

/* ------------------------------ Nguồn của phiếu ------------------------------ */

export async function loadSourceRow(db: Db, tenantId: string, voucherId: string, lock = false): Promise<Row | undefined> {
  return (
    await db.query(`SELECT * FROM finance_schema.voucher_sources WHERE tenant_id=$1 AND voucher_id=$2${lock ? ' FOR UPDATE' : ''}`, [tenantId, voucherId])
  ).rows[0] as Row | undefined;
}

/** Khoá mềm còn hiệu lực: ai đó đã thao tác trong vòng TTL. */
export function activeHandler(source: Row, now: Date = new Date()): { userId: string; name: string | null; since: string } | null {
  if (!source.handling_by || !source.handling_since) return null;
  const since = new Date(String(source.handling_since instanceof Date ? source.handling_since.toISOString() : source.handling_since));
  if (now.getTime() - since.getTime() > FINANCE_SOURCE_HANDLING_TTL_MINUTES * 60_000) return null;
  return { userId: String(source.handling_by), name: optStr(source.handling_by_name), since: iso(source.handling_since) };
}

export function mapSource(source: Row, canAct: boolean | null, canActReason: string | null, now: Date = new Date()): FinanceVoucherSource {
  const snapshot = (source.snapshot ?? {}) as {
    values?: FinanceStepVoucherRequestedValues;
    projectId?: string;
    workItemId?: string;
    requestedBy?: string;
    requestedByName?: string;
  };
  const handler = activeHandler(source, now);
  const allocation = allocationOfSource(source);
  return {
    ...sourceEventFields(source),
    instanceId: optStr(source.instance_id),
    instanceCode: String(source.instance_code),
    instanceTitle: optStr(source.instance_title),
    definitionName: optStr(source.definition_name),
    stepName: optStr(source.step_name),
    activation: num(source.activation),
    status: source.status as FinanceVoucherSourceStatus,
    values: {
      amount: snapshot.values?.amount ?? null,
      content: snapshot.values?.content ?? null,
      counterpartyName: snapshot.values?.counterpartyName ?? null,
      counterpartyAccountNo: snapshot.values?.counterpartyAccountNo ?? null,
      counterpartyBank: snapshot.values?.counterpartyBank ?? null,
      voucherDate: snapshot.values?.voucherDate ?? null,
    },
    requestedProjectId: snapshot.projectId ?? null,
    requestedWorkItemId: snapshot.workItemId ?? null,
    lockedFields: ((source.locked_fields as string[] | null) ?? []) as FinanceSourceLockedField[],
    assigneeLabel: optStr(source.assignee_label),
    handlingBy: handler?.userId ?? null,
    handlingByName: handler?.name ?? null,
    handlingSince: handler?.since ?? null,
    canAct,
    canActReason,
    reversalReason: optStr(source.reversal_reason),
    reversalError: optStr(source.reversal_error),
    requestedBy: optStr(snapshot.requestedBy),
    requestedByName: optStr(snapshot.requestedByName),
    ...(allocation ? { allocation } : {}),
  };
}

/** Dòng phân bổ của phiếu (hồ sơ nhiều dự án), chụp trong `snapshot.allocation`; null với phiếu một-hồ-sơ-một-phiếu. */
export function allocationOfSource(source: Row): FinanceVoucherSourceAllocation | null {
  const raw = ((source.snapshot ?? {}) as { allocation?: Partial<FinanceVoucherSourceAllocation> }).allocation;
  if (!raw || typeof raw.key !== 'string' || !raw.key) return null;
  return {
    key: raw.key,
    index: Number(raw.index) || 1,
    count: Number(raw.count) || 1,
    projectId: String(raw.projectId ?? ''),
    projectCode: raw.projectCode ?? null,
    projectName: raw.projectName ?? null,
  };
}

/** Trường `allocationKey`/`allocationCount` cho sự kiện gửi Quy trình; rỗng với phiếu đơn (sự kiện giữ nguyên như cũ). */
export function allocationRef(source: Row): FinanceVoucherAllocationRef {
  const allocation = allocationOfSource(source);
  return allocation ? { allocationKey: allocation.key, allocationCount: allocation.count } : {};
}

interface SnapshotAllocation {
  allocation: FinanceStepVoucherAllocation;
  count: number;
}

const snapshotOf = (payload: FinanceStepVoucherRequestedPayload, split?: SnapshotAllocation) =>
  JSON.stringify({
    values: payload.values,
    projectId: payload.projectId ?? null,
    workItemId: payload.workItemId ?? null,
    requestedAt: payload.requestedAt,
    ...(split
      ? {
          allocation: {
            key: split.allocation.key,
            index: split.allocation.index,
            count: split.count,
            projectId: split.allocation.projectId,
            projectCode: split.allocation.projectCode ?? null,
            projectName: split.allocation.projectName ?? null,
          },
        }
      : {}),
  });

function linkedPayload(payload: FinanceStepVoucherRequestedPayload, voucher: Row, split?: SnapshotAllocation): FinanceVoucherLinkedPayload {
  return {
    instanceId: payload.instanceId,
    stepInstanceId: payload.stepInstanceId,
    activation: payload.activation,
    voucherId: String(voucher.id),
    code: String(voucher.code),
    status: String(voucher.status),
    amount: num(voucher.total_amount),
    ...(split ? { allocationKey: split.allocation.key, allocationCount: split.count } : {}),
  };
}

/** Lý do của phiếu đã ghi sổ gần nhất cùng quy trình; chỉ phiếu đã ghi sổ vì lý do ở đó đã được kế toán xác nhận. */
async function lastPostedReason(db: Db, tenantId: string, payload: FinanceStepVoucherRequestedPayload): Promise<{ reasonId: string; code: string } | null> {
  if (!payload.definitionId) return null;
  const row = (
    await db.query(
      `SELECT v.reason_id, v.code
         FROM finance_schema.voucher_sources s
         JOIN finance_schema.vouchers v ON v.id = s.voucher_id
         JOIN finance_schema.reasons r ON r.id = v.reason_id AND r.is_active
        WHERE s.tenant_id = $1 AND s.definition_id = $2 AND v.kind = $3 AND v.status = 'APPROVED'
        ORDER BY v.posted_at DESC LIMIT 1`,
      [tenantId, payload.definitionId, payload.voucherKind],
    )
  ).rows[0] as Row | undefined;
  return row ? { reasonId: String(row.reason_id), code: String(row.code) } : null;
}

export type VoucherRequestedOutcome = 'created' | 'updated' | 'relinked' | 'reposted' | 'ignored';

/**
 * Nhận yêu cầu tạo phiếu của bước Tài chính (trong giao dịch, sau khi đã giành hộp thư). Một hồ sơ = một phiếu:
 * - chưa có phiếu: tạo phiếu nháp INHERITED và nguồn;
 * - có phiếu nháp và lần kích hoạt mới hơn: cập nhật các trường lấy từ hồ sơ, giữ phần kế toán đã nhập;
 * - cùng lần kích hoạt (giao lại): báo lại `linked`;
 * - phiếu đã ghi sổ: báo lại `posted` (bù sự kiện bị mất); phiếu đã huỷ: bỏ qua.
 *
 * Yêu cầu có `allocations` (bước tách phiếu theo dự án) đi `applySplitVoucherRequested`: mỗi dòng một phiếu theo đúng các luật
 * trên, khoá theo (hồ sơ, khoá dòng).
 */
export async function applyVoucherRequested(
  db: Db,
  tenantId: string,
  payload: FinanceStepVoucherRequestedPayload,
  plan: RequestedVoucherPlan | Map<string, RequestedVoucherPlan>,
): Promise<VoucherRequestedOutcome> {
  if (payload.allocations?.length) {
    if (!(plan instanceof Map)) throw new Error('Yêu cầu tách phiếu theo dự án thiếu phiếu dựng cho từng dòng.');
    return applySplitVoucherRequested(db, tenantId, payload, plan);
  }
  if (plan instanceof Map) throw new Error('Yêu cầu một phiếu nhận nhầm phiếu dựng theo dòng.');
  const existing = (
    await db.query(`SELECT * FROM finance_schema.voucher_sources WHERE tenant_id=$1 AND instance_id=$2 FOR UPDATE`, [tenantId, payload.instanceId])
  ).rows[0] as Row | undefined;
  return applySourceRequest(db, tenantId, payload, plan, existing);
}

const OUTCOME_RANK: Readonly<Record<VoucherRequestedOutcome, number>> = { ignored: 0, relinked: 1, reposted: 2, updated: 3, created: 4 };

/**
 * Yêu cầu tách phiếu theo dự án: tạo/cập nhật từng phiếu theo dòng; dòng đã bỏ khỏi hồ sơ (sửa phân bổ khi bị trả về) thì
 * phiếu nháp của dòng đó chuyển ĐÃ HUỶ (không bút toán). Phiếu đã ghi sổ của dòng bị bỏ được giữ nguyên (Quy trình không cho bỏ
 * dòng đã ghi sổ; giữ ở đây chỉ để phòng thủ). Kết quả trả về là kết quả "mạnh" nhất trong các dòng.
 */
async function applySplitVoucherRequested(
  db: Db,
  tenantId: string,
  payload: FinanceStepVoucherRequestedPayload,
  plans: Map<string, RequestedVoucherPlan>,
): Promise<VoucherRequestedOutcome> {
  const allocations = payload.allocations ?? [];
  const rows = (
    await db.query(`SELECT * FROM finance_schema.voucher_sources WHERE tenant_id=$1 AND instance_id=$2 ORDER BY created_at FOR UPDATE`, [
      tenantId,
      payload.instanceId,
    ])
  ).rows as Row[];
  const byKey = new Map(rows.map((row) => [String(row.allocation_key ?? ''), row]));
  let outcome: VoucherRequestedOutcome = 'ignored';
  for (const allocation of allocations) {
    const plan = plans.get(allocation.key);
    if (!plan) throw new Error(`Thiếu phiếu dựng cho dòng ${allocation.key}.`);
    const result = await applySourceRequest(db, tenantId, allocationPayload(payload, allocation), plan, byKey.get(allocation.key), {
      allocation,
      count: allocations.length,
    });
    if (OUTCOME_RANK[result] > OUTCOME_RANK[outcome]) outcome = result;
  }
  const kept = new Set(allocations.map((allocation) => allocation.key));
  for (const row of rows) {
    const key = String(row.allocation_key ?? '');
    if (!key || kept.has(key) || row.status === 'CLOSED') continue;
    const voucher = (await db.query(`SELECT * FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [tenantId, String(row.voucher_id)]))
      .rows[0] as Row | undefined;
    if (!voucher || voucher.status !== 'DRAFT') continue;
    const project = allocationOfSource(row)?.projectCode;
    await closeWithoutPosting(
      db,
      tenantId,
      String(voucher.id),
      'CANCELLED',
      { userId: FINANCE_SYSTEM_ACTOR_ID, displayName: SOURCE_DECIDER_NAME },
      `Hồ sơ ${payload.instanceCode} đã bỏ dự án${project ? ` ${project}` : ''} khỏi bảng phân bổ`,
    );
    await closeSource(db, tenantId, String(voucher.id));
    if (OUTCOME_RANK.updated > OUTCOME_RANK[outcome]) outcome = 'updated';
  }
  return outcome;
}

/** Áp yêu cầu cho MỘT nguồn (phiếu đơn, hoặc một dòng của yêu cầu tách theo dự án khi có `split`). */
async function applySourceRequest(
  db: Db,
  tenantId: string,
  payload: FinanceStepVoucherRequestedPayload,
  plan: RequestedVoucherPlan,
  existing: Row | undefined,
  split?: SnapshotAllocation,
): Promise<VoucherRequestedOutcome> {
  const assignees = [payload.assigneeIds, JSON.stringify(payload.assigneeSubjects), payload.assigneeLabel ?? null];
  const ref = split ? { allocationKey: split.allocation.key, allocationCount: split.count } : {};

  if (!existing) {
    const creator: FinanceActor = {
      tenantId,
      userId: payload.initiatedBy,
      displayName: payload.initiatedByName ?? 'Người khởi tạo hồ sơ',
      permissions: [],
    };
    const last = await lastPostedReason(db, tenantId, payload);
    const voucherId = await createVoucher(db, tenantId, creator, { ...plan.voucher, reasonId: last?.reasonId ?? null }, plan.links);
    await db.query(`UPDATE finance_schema.vouchers SET approval_mode='INHERITED' WHERE tenant_id=$1 AND id=$2`, [tenantId, voucherId]);
    const reasonNote = last ? `. Lý do ${payload.voucherKind === 'RECEIPT' ? 'thu' : 'chi'} theo phiếu ${last.code}.` : '';
    const part = split
      ? `, phiếu ${split.allocation.index}/${split.count} cho dự án ${split.allocation.projectCode ?? split.allocation.projectId}`
      : '';
    await db.query(
      `UPDATE finance_schema.voucher_events SET note=$2 WHERE voucher_id=$1 AND action='CREATED'`,
      [voucherId, `Tạo từ hồ sơ ${payload.instanceCode}${payload.stepName ? ` (bước ${payload.stepName})` : ''}${part}${reasonNote}`],
    );
    if (plan.allocationNote) await addEvent(db, tenantId, voucherId, 'UPDATED', null, plan.allocationNote);
    // Phiếu đơn không nhắc tới cột allocation_key (DEFAULT ''), để chạy được cả khi migration 0016 chưa áp.
    await db.query(
      `INSERT INTO finance_schema.voucher_sources
         (voucher_id, tenant_id, instance_id, instance_code, instance_title, definition_id, definition_name, step_instance_id, step_name,
          activation, snapshot, locked_fields, assignee_ids, assignee_subjects, assignee_label${split ? ', allocation_key' : ''})
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14::jsonb,$15${split ? ',$16' : ''})`,
      [
        voucherId, tenantId, payload.instanceId, payload.instanceCode, payload.instanceTitle || null, payload.definitionId || null,
        payload.definitionName || null, payload.stepInstanceId, payload.stepName || null, payload.activation, snapshotOf(payload, split),
        plan.lockedFields, ...assignees, ...(split ? [split.allocation.key] : []),
      ],
    );
    const voucher = (await db.query(`SELECT * FROM finance_schema.vouchers WHERE id=$1`, [voucherId])).rows[0] as Row;
    await emitSourceEvent(db, tenantId, FINANCE_VOUCHER_LINKED, voucherId, linkedPayload(payload, voucher, split));
    return 'created';
  }

  const voucherId = String(existing.voucher_id);
  const voucher = (await db.query(`SELECT * FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [tenantId, voucherId])).rows[0] as Row;
  if (voucher.status === 'APPROVED' && existing.status === 'POSTED') {
    // Hồ sơ nhiều dự án bị trả về rồi quay lại: phiếu đã ghi sổ của dòng này giữ nguyên, chỉ theo lần kích hoạt mới của bước
    // (để huỷ ghi sổ về sau khớp đúng lần kích hoạt đang chạy).
    if (split && payload.activation > num(existing.activation))
      await db.query(
        `UPDATE finance_schema.voucher_sources SET activation=$3, step_instance_id=$4, step_name=$5, snapshot=$6::jsonb, updated_at=now()
          WHERE tenant_id=$1 AND voucher_id=$2`,
        [tenantId, voucherId, payload.activation, payload.stepInstanceId, payload.stepName || null, snapshotOf(payload, split)],
      );
    await emitSourceEvent(db, tenantId, FINANCE_VOUCHER_POSTED, voucherId, {
      instanceId: payload.instanceId,
      stepInstanceId: payload.stepInstanceId,
      activation: payload.activation,
      voucherId,
      code: String(voucher.code),
      voucherCode: String(voucher.code),
      amount: num(voucher.total_amount),
      postedAt: iso(voucher.posted_at ?? voucher.decided_at ?? new Date()),
      postedBy: String(voucher.decided_by ?? payload.initiatedBy),
      ...(voucher.decided_by_name ? { postedByName: String(voucher.decided_by_name) } : {}),
      ...sourceEventFields(existing),
      ...ref,
    });
    return 'reposted';
  }
  if (voucher.status !== 'DRAFT' || existing.status === 'CLOSED') return 'ignored';
  if (payload.activation < num(existing.activation)) return 'ignored';
  if (payload.activation === num(existing.activation)) {
    // Đã trả hồ sơ về ở lần này: sự kiện giao lại của chính lần đó không mở lại phiếu.
    if (existing.status !== 'OPEN') return 'ignored';
    await emitSourceEvent(db, tenantId, FINANCE_VOUCHER_LINKED, voucherId, linkedPayload(payload, voucher, split));
    return 'relinked';
  }

  // Hồ sơ quay lại bước Tài chính: cập nhật đúng phiếu nháp này theo giá trị mới của hồ sơ.
  const v = plan.voucher;
  const allocation = plan.lockedFields.includes('allocation') ? allocationColumns(plan.links) : null;
  await db.query(
    `UPDATE finance_schema.vouchers SET content=$3, voucher_date=$4, counterparty_name=$5, counterparty_account_no=$6, counterparty_bank=$7,
            total_amount=$8, revision=revision+1, updated_at=now()
      WHERE tenant_id=$1 AND id=$2`,
    [tenantId, voucherId, v.content, v.voucherDate, v.counterpartyName, v.counterpartyAccountNo, v.counterpartyBank, v.totalAmount],
  );
  if (allocation)
    await db.query(
      `UPDATE finance_schema.vouchers SET alloc_type=$3, alloc_project_id=$4, alloc_project_code=$5, alloc_project_name=$6,
              alloc_work_item_id=$7, alloc_work_item_code=$8, alloc_work_item_title=$9 WHERE tenant_id=$1 AND id=$2`,
      [tenantId, voucherId, ...allocation],
    );
  await db.query(`DELETE FROM finance_schema.voucher_lines WHERE voucher_id=$1`, [voucherId]);
  for (const line of v.lines)
    await db.query(
      `INSERT INTO finance_schema.voucher_lines (tenant_id, voucher_id, line_no, description, quantity, unit_amount, total) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [tenantId, voucherId, line.lineNo, line.description, line.quantity, line.unitAmount, line.total],
    );
  const locked = new Set(plan.lockedFields);
  // Hạch toán do kế toán tự chọn lần trước (hồ sơ không có dự án) vẫn được giữ, không khoá.
  if (!allocation) locked.delete('allocation');
  await db.query(
    `UPDATE finance_schema.voucher_sources SET activation=$3, step_instance_id=$4, step_name=$5, snapshot=$6::jsonb, locked_fields=$7,
            assignee_ids=$8, assignee_subjects=$9::jsonb, assignee_label=$10, status='OPEN',
            handling_by=NULL, handling_by_name=NULL, handling_since=NULL, updated_at=now()
      WHERE tenant_id=$1 AND voucher_id=$2`,
    [tenantId, voucherId, payload.activation, payload.stepInstanceId, payload.stepName || null, snapshotOf(payload, split), [...locked], ...assignees],
  );
  await addEvent(
    db,
    tenantId,
    voucherId,
    'UPDATED',
    null,
    `Hồ sơ ${payload.instanceCode} quay lại bước Tài chính (lần ${payload.activation}); cập nhật theo hồ sơ.${plan.allocationNote ? ` ${plan.allocationNote}` : ''}`,
  );
  const updated = (await db.query(`SELECT * FROM finance_schema.vouchers WHERE id=$1`, [voucherId])).rows[0] as Row;
  await emitSourceEvent(db, tenantId, FINANCE_VOUCHER_LINKED, voucherId, linkedPayload(payload, updated, split));
  return 'updated';
}

/* --------------------------- Thao tác của kế toán --------------------------- */

/** Bối cảnh thao tác đã được Procedure xác nhận (`can-act`) ngoài giao dịch. */
export interface SourcedAction {
  /** Lần kích hoạt mà `can-act` đã xác nhận; phiếu đã sang lần khác thì từ chối. */
  activation: number;
  /** Phiên bản phiếu người dùng đang xem (khoá lạc quan). */
  revision?: number;
}

interface LockedSourced {
  row: Row;
  source: Row;
  kind: FinanceVoucherKind;
}

/** Khoá phiếu và nguồn, kiểm điều kiện chung của mọi thao tác kế toán trên phiếu có nguồn. */
async function lockSourced(db: Db, tenantId: string, actor: FinanceActor, voucherId: string, action: SourcedAction, requireHandler: boolean): Promise<LockedSourced> {
  const row = (await db.query(`SELECT * FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [tenantId, voucherId])).rows[0] as
    | Row
    | undefined;
  if (!row || !canViewVoucher(actor, row)) throw notFound('phiếu');
  const kind = row.kind as FinanceVoucherKind;
  const source = await loadSourceRow(db, tenantId, voucherId, true);
  if (row.approval_mode !== 'INHERITED' || !source) throw conflict('FINANCE_VOUCHER_STATE', 'Phiếu không tạo từ hồ sơ quy trình.');
  if (!canApprove(actor, kind) || !can(actor, 'finance.voucher.source.process')) throw forbidden('Bạn không có quyền xử lý loại phiếu có nguồn này.');
  if (row.status !== 'DRAFT' || source.status !== 'OPEN')
    throw conflict(
      'FINANCE_SOURCE_STATE',
      row.status === 'APPROVED'
        ? `Phiếu đã được ghi sổ${row.decided_by_name ? ` bởi ${String(row.decided_by_name)}` : ''}.`
        : source.status === 'RETURNED'
          ? 'Hồ sơ đã được trả về; chờ hồ sơ quay lại bước Tài chính.'
          : 'Phiếu không còn chờ ghi sổ.',
    );
  if (num(source.activation) !== action.activation)
    throw conflict('FINANCE_SOURCE_STALE', 'Hồ sơ đã chuyển sang lần xử lý khác; tải lại phiếu.');
  if (action.revision !== undefined && action.revision !== num(row.revision))
    throw conflict('FINANCE_REVISION_CONFLICT', 'Phiếu đã được thay đổi bởi lần lưu khác; tải lại trước khi thao tác.');
  if (requireHandler) {
    const handler = activeHandler(source);
    if (handler && handler.userId !== actor.userId)
      throw conflict('FINANCE_SOURCE_HANDLED', `${handler.name ?? 'Người khác'} đang xử lý phiếu này; dùng "Nhận xử lý thay" nếu cần.`);
  }
  return { row, source, kind };
}

async function markHandling(db: Db, tenantId: string, voucherId: string, actor: FinanceActor): Promise<void> {
  await db.query(
    `UPDATE finance_schema.voucher_sources SET handling_by=$3, handling_by_name=$4, handling_since=now(), updated_at=now() WHERE tenant_id=$1 AND voucher_id=$2`,
    [tenantId, voucherId, actor.userId, actor.displayName],
  );
}

/**
 * Kế toán lưu phiếu có nguồn. Nguồn hồ sơ Quy trình: mọi trường đều sửa được, kể cả các trường lấy từ hồ sơ và số tiền (dòng chi
 * tiết): hồ sơ đề nghị 5.000.000 mà kế toán chi 3.000.000 từ tài khoản này, phần còn lại nhân bản sang phiếu khác cùng dự án. Chỉ mã
 * phiếu và loại phiếu không đổi; hồ sơ được báo lại `linked` để hiện đúng số tiền đang chờ ghi sổ. Nguồn khác (Bán hàng) vẫn giữ các
 * trường lấy từ nguồn. Lưu cũng là nhận xử lý phiếu (khoá mềm).
 */
export async function updateSourcedVoucher(
  db: Db,
  tenantId: string,
  actor: FinanceActor,
  voucherId: string,
  input: NormalizedVoucher,
  links: ResolvedWorkspaceLinks,
  action: SourcedAction,
): Promise<void> {
  const { row, source, kind } = await lockSourced(db, tenantId, actor, voucherId, action, true);
  if (input.kind !== kind) throw invalid('Không đổi được loại phiếu.');
  const procedureSource = isProcedureSource(source);
  // Nguồn ngoài Quy trình (Bán hàng): các trường lấy từ nguồn (và dòng chi tiết, tổng tiền) giữ nguyên như đang lưu, dù client gửi
  // gì, vì số tiền đã được phân bổ vào công nợ bên nguồn.
  if (!procedureSource) input = await keepExternalSourceFields(db, tenantId, row, source, input);
  const changes: string[] = [];
  if (num(row.total_amount) !== input.totalAmount)
    changes.push(`số tiền ${num(row.total_amount).toLocaleString('vi-VN')} → ${input.totalAmount.toLocaleString('vi-VN')}`);
  const updated = (
    await db.query(
      `UPDATE finance_schema.vouchers SET voucher_date=$3, posting_date=$4, reason_id=$5, account_id=$6, counterparty_group_id=$7,
              counterparty_name=$8, counterparty_account_no=$9, counterparty_bank=$10, tax_included=$11, tax_rate=$12, note=$13,
              alloc_type=$14, alloc_project_id=$15, alloc_project_code=$16, alloc_project_name=$17,
              alloc_work_item_id=$18, alloc_work_item_code=$19, alloc_work_item_title=$20,
              content=$21, total_amount=$22, revision=revision+1, updated_at=now()
        WHERE tenant_id=$1 AND id=$2 RETURNING *`,
      [
        tenantId, voucherId, input.voucherDate, input.postingDate, input.reasonId, input.accountId, input.counterpartyGroupId,
        input.counterpartyName ?? null, input.counterpartyAccountNo ?? null, input.counterpartyBank ?? null, input.taxIncluded, input.taxRate, input.note,
        ...allocationColumns(links),
        input.content, input.totalAmount,
      ],
    )
  ).rows[0] as Row;
  await replaceChildren(db, tenantId, voucherId, input, links);
  await markHandling(db, tenantId, voucherId, actor);
  await addEvent(db, tenantId, voucherId, 'UPDATED', actor, changes.length ? `Sửa ${changes.join(', ')} (hồ sơ đề nghị khác)` : null);
  if (procedureSource)
    await emitSourceEvent(db, tenantId, FINANCE_VOUCHER_LINKED, voucherId, {
      instanceId: String(source.instance_id),
      stepInstanceId: String(source.step_instance_id),
      activation: num(source.activation),
      voucherId,
      code: String(updated.code),
      status: String(updated.status),
      amount: num(updated.total_amount),
      ...allocationRef(source),
    });
}

/** Giữ nguyên các trường lấy từ nguồn ngoài Quy trình (nội dung, số tiền/dòng chi tiết và các trường trong `locked_fields`). */
async function keepExternalSourceFields(db: Db, tenantId: string, row: Row, source: Row, input: NormalizedVoucher): Promise<NormalizedVoucher> {
  const locked = new Set(((source.locked_fields as string[] | null) ?? []) as FinanceSourceLockedField[]);
  const record = await loadVoucherRecord(db, tenantId, String(row.id));
  return {
    ...input,
    content: String(row.content),
    voucherDate: locked.has('voucherDate') ? dateOnly(row.voucher_date) : input.voucherDate,
    counterpartyName: locked.has('counterpartyName') ? optStr(row.counterparty_name) : input.counterpartyName,
    counterpartyAccountNo: locked.has('counterpartyAccountNo') ? optStr(row.counterparty_account_no) : input.counterpartyAccountNo,
    counterpartyBank: locked.has('counterpartyBank') ? optStr(row.counterparty_bank) : input.counterpartyBank,
    totalAmount: num(row.total_amount),
    lines: record.lines.map((line) => ({
      lineNo: num(line.line_no),
      description: String(line.description),
      quantity: num(line.quantity),
      unitAmount: num(line.unit_amount),
      total: num(line.total),
    })),
  };
}

/**
 * Huỷ phiếu có nguồn (chưa ghi sổ): XOÁ hẳn phiếu và nguồn, không hỏi xác nhận. Phiếu đang chờ ghi sổ (nguồn OPEN) thì báo nguồn
 * `finance.voucher.returned` trong cùng giao dịch để bên nguồn không bị kẹt: Quy trình trả hồ sơ về bước đã cấu hình (như "Trả hồ
 * sơ"), khi hồ sơ tới lại bước Tài chính sẽ có phiếu mới; Bán hàng chuyển lần thu sang "Bị trả lại" để gửi lại. Phiếu đã trả hồ sơ
 * (nguồn RETURNED) thì bên nguồn đã được báo, chỉ còn xoá. Nguồn Quy trình đang chờ phải được Procedure xác nhận người huỷ đang được
 * giao bước (`action`, kiểm ngoài giao dịch như Trả hồ sơ).
 */
export async function cancelSourcedVoucher(
  db: Db,
  tenantId: string,
  actor: FinanceActor,
  voucherId: string,
  action: SourcedAction | null,
  note: string | undefined,
): Promise<{ id: string; code: string; deleted: boolean }> {
  const row = (await db.query(`SELECT * FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [tenantId, voucherId])).rows[0] as
    | Row
    | undefined;
  if (!row || !canViewVoucher(actor, row)) throw notFound('phiếu');
  const kind = row.kind as FinanceVoucherKind;
  const source = await loadSourceRow(db, tenantId, voucherId, true);
  if (row.approval_mode !== 'INHERITED' || !source) throw conflict('FINANCE_VOUCHER_STATE', 'Phiếu không tạo từ hồ sơ quy trình.');
  if (!canApprove(actor, kind) || !canDeleteVoucher(actor, kind)) throw forbidden('Bạn không có quyền huỷ loại phiếu này.');
  if (row.status !== 'DRAFT' || (source.status !== 'OPEN' && source.status !== 'RETURNED'))
    throw conflict('FINANCE_SOURCE_STATE', row.status === 'CANCELLED' ? 'Phiếu đã huỷ.' : 'Phiếu không còn chờ ghi sổ.');
  const reason = `Kế toán huỷ phiếu ${String(row.code)}${note?.trim() ? `: ${note.trim()}` : ''}`.slice(0, 2000);
  const split = isProcedureSource(source) ? allocationOfSource(source) : null;
  if (split) {
    // Hồ sơ nhiều dự án: huỷ RIÊNG phiếu này, không trả hồ sơ về và không đụng phiếu khác. Quy trình đánh dấu dòng hết hiệu lực;
    // bước đóng khi các phiếu còn lại đã ghi sổ.
    if (source.status === 'OPEN') {
      if (!action || num(source.activation) !== action.activation)
        throw conflict('FINANCE_SOURCE_STALE', 'Hồ sơ đã chuyển sang lần xử lý khác; tải lại phiếu.');
      const handler = activeHandler(source);
      if (handler && handler.userId !== actor.userId)
        throw conflict('FINANCE_SOURCE_HANDLED', `${handler.name ?? 'Người khác'} đang xử lý phiếu này; dùng "Nhận xử lý thay" nếu cần.`);
    }
    const cancelled: FinanceVoucherCancelledPayload = {
      instanceId: String(source.instance_id),
      stepInstanceId: String(source.step_instance_id),
      activation: num(source.activation),
      voucherId,
      code: String(row.code),
      allocationKey: split.key,
      allocationCount: split.count,
      wasPosted: false,
      reason,
      actorId: actor.userId,
      actorName: actor.displayName,
      cancelledAt: new Date().toISOString(),
    };
    await emitSourceEvent(db, tenantId, FINANCE_VOUCHER_CANCELLED, voucherId, cancelled);
    await deleteVoucherRow(db, tenantId, row, actor, reason);
    return { id: voucherId, code: String(row.code), deleted: true };
  }
  if (source.status === 'OPEN') {
    if (isProcedureSource(source)) {
      if (!action || num(source.activation) !== action.activation)
        throw conflict('FINANCE_SOURCE_STALE', 'Hồ sơ đã chuyển sang lần xử lý khác; tải lại phiếu.');
      const handler = activeHandler(source);
      if (handler && handler.userId !== actor.userId)
        throw conflict('FINANCE_SOURCE_HANDLED', `${handler.name ?? 'Người khác'} đang xử lý phiếu này; dùng "Nhận xử lý thay" nếu cần.`);
    }
    await emitSourceEvent(db, tenantId, FINANCE_VOUCHER_RETURNED, voucherId, {
      ...procedureStepOf(source),
      voucherId,
      reason,
      actorId: actor.userId,
      actorName: actor.displayName,
      ...sourceEventFields(source),
    });
  }
  // Nguồn CRM: không báo người đề nghị "Phiếu đã bị huỷ" qua Tài chính; CRM báo họ lần thu bị trả lại (sự kiện returned ở trên).
  await deleteVoucherRow(db, tenantId, row, actor, reason, isProcedureSource(source) ? undefined : sourceEventFields(source));
  return { id: voucherId, code: String(row.code), deleted: true };
}

/** Người khác đang giữ khoá mềm: nhận xử lý thay, ghi vào nhật ký phiếu. */
export async function takeOverSourcedVoucher(db: Db, tenantId: string, actor: FinanceActor, voucherId: string, action: SourcedAction): Promise<void> {
  if (!can(actor, 'finance.voucher.source.take_over')) throw forbidden('Bạn không có quyền nhận xử lý thay phiếu có nguồn.');
  const { source } = await lockSourced(db, tenantId, actor, voucherId, action, false);
  const handler = activeHandler(source);
  await markHandling(db, tenantId, voucherId, actor);
  if (handler && handler.userId !== actor.userId)
    await addEvent(db, tenantId, voucherId, 'TAKEN_OVER', actor, `Nhận xử lý thay ${handler.name ?? 'người đang xử lý'}`);
}

/**
 * Hồ sơ Quy trình gắn với dự án/công việc mà phiếu chưa hạch toán (Workspace không trả lời lúc tạo phiếu, hoặc kế toán chưa chọn,
 * hoặc đã bỏ chọn): ghi sổ lúc này thì khoản chi không bao giờ hiện ở dự án. Bắt chọn hạch toán trước, thay vì để mất số liệu.
 */
export function sourcedAllocationProblem(row: Row, source: Row): string | null {
  const requested = (source.snapshot ?? {}) as { projectId?: string; workItemId?: string };
  if (isProcedureSource(source) && (requested.projectId || requested.workItemId) && !row.alloc_project_id)
    return 'Hồ sơ Quy trình này gắn với một dự án nhưng phiếu chưa hạch toán nội bộ cho dự án. Hãy chọn hạch toán cho phiếu rồi ghi sổ, nếu không khoản chi sẽ không hiện ở tab Tài chính của dự án.';
  return null;
}

/**
 * Ghi sổ phiếu có nguồn: kiểm đủ điều kiện như gửi duyệt, rồi ghi sổ y như duyệt trực tiếp (khoá sổ, số dư, cấp mã chính thức)
 * và báo Procedure đóng bước — tất cả trong một giao dịch.
 */
export async function postSourcedVoucher(
  db: Db,
  tenantId: string,
  actor: FinanceActor,
  voucherId: string,
  action: SourcedAction,
  note?: string,
): Promise<void> {
  const { row, source } = await lockSourced(db, tenantId, actor, voucherId, action, true);
  const procedureSource = isProcedureSource(source);
  // Nguồn Quy trình: hồ sơ đã được duyệt ở quy trình. Nguồn khác chưa qua ai duyệt, nên áp quy tắc không tự duyệt như phiếu thường.
  // Người không được tự ghi sổ là người đề nghị (người thu bên CRM), không phải người lập: phiếu mới do hệ thống lập.
  if (!procedureSource && sourceRequester(source, row)?.userId === actor.userId && !(await loadSettings(db, tenantId)).allowSelfApproval)
    throw forbidden('Không được tự ghi sổ phiếu do mình đề nghị.');
  const errors = await submitErrors(db, tenantId, await loadVoucherRecord(db, tenantId, voucherId));
  if (errors.length) throw invalidMany('FINANCE_POST_INVALID', errors);
  const fields = sourceEventFields(source);
  const allocationProblem = sourcedAllocationProblem(row, source);
  if (allocationProblem) throw invalid(allocationProblem);
  await postApproval(db, tenantId, row, actor, note, procedureSource ? undefined : fields);
  const posted = (await db.query(`SELECT * FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2`, [tenantId, voucherId])).rows[0] as Row;
  await db.query(
    `UPDATE finance_schema.voucher_sources SET status='POSTED', handling_by=NULL, handling_by_name=NULL, handling_since=NULL, updated_at=now()
      WHERE tenant_id=$1 AND voucher_id=$2`,
    [tenantId, voucherId],
  );
  await emitSourceEvent(db, tenantId, FINANCE_VOUCHER_POSTED, voucherId, {
    ...procedureStepOf(source),
    voucherId,
    code: String(posted.code),
    voucherCode: String(posted.code),
    amount: num(posted.total_amount),
    postedAt: iso(posted.posted_at),
    postedBy: actor.userId,
    postedByName: actor.displayName,
    ...fields,
    ...allocationRef(source),
  });
}

/**
 * HUỶ GHI SỔ phiếu từ hồ sơ Quy trình đã ghi sổ: ghi bút toán đảo (hôm nay), đưa phiếu về nháp, nguồn về chờ ghi sổ với lần kích
 * hoạt MỚI (`activation + 1`) rồi báo Quy trình mở lại hồ sơ về bước Tài chính. Mã phiếu chính thức giữ nguyên (ghi sổ lại không cấp
 * mã mới). Lần kích hoạt mới là khoá để lần ghi sổ lại không bị khoá idempotency của lần cũ chặn. Chỉ nguồn Quy trình: nguồn Bán
 * hàng đảo theo luồng riêng. Người gọi đã kiểm quyền và đã hỏi Procedure (`unpost-check`) NGOÀI giao dịch.
 */
export async function unpostSourcedVoucher(
  db: Db,
  tenantId: string,
  actor: FinanceActor,
  voucherId: string,
  input: SourcedAction & { reason: string },
): Promise<{ newActivation: number }> {
  const row = (await db.query(`SELECT * FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [tenantId, voucherId])).rows[0] as
    | Row
    | undefined;
  if (!row || !canViewVoucher(actor, row)) throw notFound('phiếu');
  const source = await loadSourceRow(db, tenantId, voucherId, true);
  if (row.approval_mode !== 'INHERITED' || !source || !isProcedureSource(source))
    throw conflict('FINANCE_VOUCHER_STATE', 'Chỉ huỷ ghi sổ được phiếu tạo từ hồ sơ quy trình.');
  const kind = row.kind as FinanceVoucherKind;
  if (!canApprove(actor, kind) || !can(actor, 'finance.voucher.source.unpost')) throw forbidden('Bạn không có quyền huỷ ghi sổ phiếu có nguồn.');
  if (row.status !== 'APPROVED' || source.status !== 'POSTED')
    throw conflict('FINANCE_SOURCE_STATE', row.status === 'CANCELLED' ? 'Phiếu đã huỷ.' : 'Phiếu chưa ghi sổ hoặc đã được huỷ ghi sổ trước đó.');
  if (num(source.activation) !== input.activation)
    throw conflict('FINANCE_SOURCE_STALE', 'Hồ sơ đã chuyển sang lần xử lý khác; tải lại phiếu.');
  if (input.revision !== undefined && input.revision !== num(row.revision))
    throw conflict('FINANCE_REVISION_CONFLICT', 'Phiếu đã được thay đổi bởi lần lưu khác; tải lại trước khi thao tác.');

  await reverseLedgerForUnpost(db, tenantId, row, actor);
  const newActivation = input.activation + 1;
  await db.query(
    `UPDATE finance_schema.vouchers SET status='DRAFT', decided_by=NULL, decided_by_name=NULL, decided_at=NULL, decision_note=NULL, posted_at=NULL,
            revision=revision+1, updated_at=now()
      WHERE tenant_id=$1 AND id=$2`,
    [tenantId, voucherId],
  );
  await db.query(
    `UPDATE finance_schema.voucher_sources SET status='OPEN', activation=$3, handling_by=NULL, handling_by_name=NULL, handling_since=NULL, updated_at=now()
      WHERE tenant_id=$1 AND voucher_id=$2`,
    [tenantId, voucherId, newActivation],
  );
  await addEvent(db, tenantId, voucherId, 'REVERSED', actor, `Huỷ ghi sổ, phiếu về chờ ghi sổ: ${input.reason}`.slice(0, 2000));
  if (allocationOfSource(source)) {
    // Hồ sơ nhiều dự án: bước Tài chính sang lần kích hoạt mới cho cả hồ sơ, nên các phiếu anh em còn hiệu lực theo cùng lần
    // kích hoạt (phiếu đã ghi sổ giữ nguyên trạng thái, phiếu đang chờ vẫn ghi sổ/huỷ ghi sổ được ở lần mới).
    await db.query(
      `UPDATE finance_schema.voucher_sources SET activation=$4, updated_at=now()
        WHERE tenant_id=$1 AND instance_id=$2 AND voucher_id<>$3 AND status IN ('OPEN','RETURNED','POSTED')`,
      [tenantId, String(source.instance_id), voucherId, newActivation],
    );
  }
  await emitSourceEvent(db, tenantId, FINANCE_VOUCHER_UNPOSTED, voucherId, {
    instanceId: String(source.instance_id),
    stepInstanceId: String(source.step_instance_id),
    activation: input.activation,
    newActivation,
    voucherId,
    code: String(row.code),
    reason: input.reason.slice(0, 1000),
    actorId: actor.userId,
    actorName: actor.displayName,
    ...allocationRef(source),
  });
  return { newActivation };
}

/** Bước quy trình mà sự kiện nhắm tới; nguồn khác để null (Quy trình bỏ qua sự kiện đó). */
function procedureStepOf(source: Row): { instanceId: string | null; stepInstanceId: string | null; activation: number | null } {
  if (!isProcedureSource(source)) return { instanceId: null, stepInstanceId: null, activation: null };
  return { instanceId: String(source.instance_id), stepInstanceId: String(source.step_instance_id), activation: num(source.activation) };
}

/** Trả hồ sơ về: phiếu vẫn là nháp, chỉ xem được cho tới khi hồ sơ quay lại bước Tài chính. Bắt buộc lý do. */
export async function returnSourcedVoucher(
  db: Db,
  tenantId: string,
  actor: FinanceActor,
  voucherId: string,
  action: SourcedAction,
  reason: string | undefined,
): Promise<void> {
  const text = reason?.trim();
  if (!text) throw invalid('Nhập lý do trả hồ sơ.');
  const { source } = await lockSourced(db, tenantId, actor, voucherId, action, true);
  await db.query(
    `UPDATE finance_schema.voucher_sources SET status='RETURNED', handling_by=NULL, handling_by_name=NULL, handling_since=NULL, updated_at=now()
      WHERE tenant_id=$1 AND voucher_id=$2`,
    [tenantId, voucherId],
  );
  await addEvent(db, tenantId, voucherId, 'RETURNED', actor, text.slice(0, 2000));
  if (isProcedureSource(source) && allocationOfSource(source)) {
    // Hồ sơ nhiều dự án: trả hồ sơ về là trả CẢ hồ sơ (như phiếu đơn), nên các phiếu anh em đang chờ ghi sổ cũng chờ hồ sơ quay
    // lại. Phiếu đã ghi sổ giữ nguyên.
    const siblings = (
      await db.query(
        `UPDATE finance_schema.voucher_sources SET status='RETURNED', handling_by=NULL, handling_by_name=NULL, handling_since=NULL, updated_at=now()
          WHERE tenant_id=$1 AND instance_id=$2 AND voucher_id<>$3 AND status='OPEN' RETURNING voucher_id`,
        [tenantId, String(source.instance_id), voucherId],
      )
    ).rows as Row[];
    const code = String((await db.query(`SELECT code FROM finance_schema.vouchers WHERE id=$1`, [voucherId])).rows[0]?.code ?? '');
    for (const sibling of siblings)
      await addEvent(db, tenantId, String(sibling.voucher_id), 'RETURNED', actor, `Hồ sơ bị trả về theo phiếu ${code}: ${text}`.slice(0, 2000));
  }
  await emitSourceEvent(db, tenantId, FINANCE_VOUCHER_RETURNED, voucherId, {
    ...procedureStepOf(source),
    voucherId,
    reason: text.slice(0, 2000),
    actorId: actor.userId,
    actorName: actor.displayName,
    ...sourceEventFields(source),
    ...allocationRef(source),
  });
}

/** Ứng viên cho bộ lọc "Chờ tôi ghi sổ": phiếu nháp có nguồn đang chờ của một loại phiếu, mới nhất trước. */
export async function openSourceCandidates(db: Db, tenantId: string, kind: FinanceVoucherKind, limit: number): Promise<Row[]> {
  return (
    await db.query(
      `SELECT s.voucher_id, s.instance_id, s.step_instance_id, s.activation, s.assignee_ids, s.assignee_subjects, s.source_module, s.snapshot,
              v.created_by, v.created_by_name
         FROM finance_schema.voucher_sources s JOIN finance_schema.vouchers v ON v.id = s.voucher_id
        WHERE s.tenant_id=$1 AND v.kind=$2 AND s.status='OPEN' AND v.status='DRAFT'
        ORDER BY s.updated_at DESC LIMIT $3`,
      [tenantId, kind, limit],
    )
  ).rows as Row[];
}

/* ------------------------- Hồ sơ huỷ, từ chối, huỷ hiệu lực ------------------------- */

export type SourceInstanceOutcome = 'applied' | 'conflict' | 'ignored';

/** Tài khoản Procedure dùng khi không có người cụ thể; thay bằng tài khoản hệ thống của Tài chính. */
const PROCEDURE_SYSTEM_ACTOR_ID = '00000000-0000-4000-8000-000000000001';
const SOURCE_DECIDER_NAME = 'Quy trình';

function deciderOf(actorId: string | null | undefined, actorName: string | null | undefined): Decider {
  const userId = typeof actorId === 'string' && UUID.test(actorId) && actorId !== PROCEDURE_SYSTEM_ACTOR_ID ? actorId : FINANCE_SYSTEM_ACTOR_ID;
  return { userId, displayName: (userId !== FINANCE_SYSTEM_ACTOR_ID && actorName?.trim()) || SOURCE_DECIDER_NAME };
}

/** Nguồn phiếu của một hồ sơ (phiếu đơn: dòng duy nhất; hồ sơ nhiều dự án: dòng đầu). */
export async function sourceOfInstance(db: Db, tenantId: string, instanceId: string, lock = false): Promise<Row | undefined> {
  return (await sourcesOfInstance(db, tenantId, instanceId, lock))[0];
}

/** Mọi nguồn phiếu của một hồ sơ (một phiếu, hoặc mỗi dự án một phiếu), theo thứ tự tạo. */
export async function sourcesOfInstance(db: Db, tenantId: string, instanceId: string, lock = false): Promise<Row[]> {
  return (
    await db.query(
      `SELECT * FROM finance_schema.voucher_sources WHERE tenant_id=$1 AND instance_id=$2 ORDER BY created_at, voucher_id${lock ? ' FOR UPDATE' : ''}`,
      [tenantId, instanceId.toLowerCase()],
    )
  ).rows as Row[];
}

/** Gộp kết quả của nhiều phiếu: có xung đột thì xung đột, có phiếu đã áp thì đã áp. */
function mergeOutcomes(outcomes: readonly SourceInstanceOutcome[]): SourceInstanceOutcome {
  if (outcomes.includes('conflict')) return 'conflict';
  return outcomes.includes('applied') ? 'applied' : 'ignored';
}

async function closeSource(db: Db, tenantId: string, voucherId: string): Promise<void> {
  await db.query(
    `UPDATE finance_schema.voucher_sources SET status='CLOSED', reversal_error=NULL, handling_by=NULL, handling_by_name=NULL, handling_since=NULL,
            updated_at=now()
      WHERE tenant_id=$1 AND voucher_id=$2`,
    [tenantId, voucherId],
  );
}

/**
 * Thử ghi bút toán đảo cho phiếu đã ghi sổ của một nguồn. Lỗi nghiệp vụ (khoá sổ, số dư) không ném ra: hoàn tác phần đã làm
 * trong savepoint, chuyển nguồn REVERSAL_PENDING kèm lỗi để thử lại sau. Lỗi hạ tầng vẫn ném để người gọi thử lại.
 */
async function attemptSourceReversal(db: Db, tenantId: string, source: Row, voucher: Row, decider: Decider, reason: string): Promise<SourceInstanceOutcome> {
  const voucherId = String(voucher.id);
  await db.query('SAVEPOINT finance_source_reversal');
  try {
    await postReversal(db, tenantId, voucher, decider, reason);
    await db.query('RELEASE SAVEPOINT finance_source_reversal');
  } catch (error) {
    if (!(error instanceof FinanceError)) throw error;
    await db.query('ROLLBACK TO SAVEPOINT finance_source_reversal');
    const firstTime = source.status !== 'REVERSAL_PENDING';
    await db.query(
      `UPDATE finance_schema.voucher_sources SET status='REVERSAL_PENDING', reversal_reason=$3, reversal_by=$4, reversal_by_name=$5,
              reversal_error=$6, reversal_attempts=reversal_attempts+1, handling_by=NULL, handling_by_name=NULL, handling_since=NULL, updated_at=now()
        WHERE tenant_id=$1 AND voucher_id=$2`,
      [tenantId, voucherId, reason, decider.userId, decider.displayName, error.message],
    );
    if (firstTime) await addEvent(db, tenantId, voucherId, 'UPDATED', null, `Chưa đảo được phiếu theo hồ sơ ${String(source.instance_code)}: ${error.message}`);
    return 'conflict';
  }
  await closeSource(db, tenantId, voucherId);
  return 'applied';
}

/**
 * Hồ sơ bị huỷ hiệu lực: phiếu nháp chuyển ĐÃ HUỶ (không bút toán); phiếu đã ghi sổ được đảo vào hôm nay. Không đảo được
 * thì nguồn chuyển REVERSAL_PENDING (xung đột cần xử lý), sự kiện vẫn coi là đã nhận.
 */
export async function applySourceInstanceReversed(
  db: Db,
  tenantId: string,
  instanceId: string,
  input: { reason: string | null; actorId: string | null; actorName: string | null },
): Promise<SourceInstanceOutcome> {
  const outcomes: SourceInstanceOutcome[] = [];
  for (const source of await sourcesOfInstance(db, tenantId, instanceId, true)) outcomes.push(await reverseSourceOfInstance(db, tenantId, source, input));
  return mergeOutcomes(outcomes);
}

async function reverseSourceOfInstance(
  db: Db,
  tenantId: string,
  source: Row,
  input: { reason: string | null; actorId: string | null; actorName: string | null },
): Promise<SourceInstanceOutcome> {
  const voucher = (await db.query(`SELECT * FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [tenantId, String(source.voucher_id)]))
    .rows[0] as Row | undefined;
  if (!voucher) return 'ignored';
  const reason = `Hồ sơ ${String(source.instance_code)} bị huỷ hiệu lực${input.reason?.trim() ? `: ${input.reason.trim()}` : ''}`.slice(0, 2000);
  const decider = deciderOf(input.actorId, input.actorName);
  if (voucher.status === 'DRAFT') {
    await closeWithoutPosting(db, tenantId, String(voucher.id), 'CANCELLED', decider, reason);
    await closeSource(db, tenantId, String(voucher.id));
    return 'applied';
  }
  if (voucher.status === 'APPROVED') return attemptSourceReversal(db, tenantId, source, voucher, decider, reason);
  return 'ignored';
}

/** Hồ sơ kết thúc mà không qua bước Tài chính thành công (bị huỷ hoặc từ chối): phiếu nháp chuyển ĐÃ HUỶ, nguồn đóng. */
export async function applySourceInstanceClosed(
  db: Db,
  tenantId: string,
  instanceId: string,
  result: 'rejected' | 'cancelled',
  input: { actorId: string | null; actorName: string | null },
): Promise<SourceInstanceOutcome> {
  const outcomes: SourceInstanceOutcome[] = [];
  for (const source of await sourcesOfInstance(db, tenantId, instanceId, true)) outcomes.push(await closeSourceOfInstance(db, tenantId, source, result, input));
  return mergeOutcomes(outcomes);
}

async function closeSourceOfInstance(
  db: Db,
  tenantId: string,
  source: Row,
  result: 'rejected' | 'cancelled',
  input: { actorId: string | null; actorName: string | null },
): Promise<SourceInstanceOutcome> {
  const voucher = (await db.query(`SELECT * FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [tenantId, String(source.voucher_id)]))
    .rows[0] as Row | undefined;
  if (!voucher || voucher.status !== 'DRAFT') return 'ignored';
  const note = `Hồ sơ ${String(source.instance_code)} ${result === 'rejected' ? 'bị từ chối' : 'đã huỷ'}`;
  await closeWithoutPosting(db, tenantId, String(voucher.id), 'CANCELLED', deciderOf(input.actorId, input.actorName), note);
  await closeSource(db, tenantId, String(voucher.id));
  return 'applied';
}

/** Thử đảo lại phiếu đang chờ đảo (thủ công: người có quyền ghi sổ bấm "Đảo lại"). Không có tiến trình nền tự thử lại. */
export async function retrySourceReversal(db: Db, tenantId: string, voucherId: string, by?: Decider): Promise<SourceInstanceOutcome> {
  const source = await loadSourceRow(db, tenantId, voucherId, true);
  if (!source || source.status !== 'REVERSAL_PENDING') throw conflict('FINANCE_SOURCE_STATE', 'Phiếu không chờ đảo theo hồ sơ.');
  const voucher = (await db.query(`SELECT * FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [tenantId, voucherId])).rows[0] as
    | Row
    | undefined;
  if (!voucher || voucher.status !== 'APPROVED') {
    await closeSource(db, tenantId, voucherId);
    return 'ignored';
  }
  const decider = by ?? deciderOf(optStr(source.reversal_by), optStr(source.reversal_by_name));
  return attemptSourceReversal(db, tenantId, source, voucher, decider, optStr(source.reversal_reason) ?? `Hồ sơ ${String(source.instance_code)} bị huỷ hiệu lực`);
}

/**
 * Procedure hỏi trước khi huỷ hiệu lực hồ sơ có bước Tài chính (chỉ đọc). Không có phiếu, hoặc phiếu chưa ghi sổ: cho phép.
 * Phiếu đã ghi sổ: chỉ cho phép khi đảo được ngay hôm nay (kỳ chưa khoá, đủ số dư), để hồ sơ không bị huỷ hiệu lực trong khi
 * tiền vẫn nằm trên sổ.
 */
export async function sourceReversalCheck(db: Db, tenantId: string, instanceId: string): Promise<FinanceInstanceReversalCheck> {
  if (!UUID.test(instanceId)) return { allowed: true };
  if (!(await financeVoucherSourcesReady(db))) return { allowed: true };
  // Hồ sơ nhiều dự án: mọi phiếu đã ghi sổ đều phải đảo được ngay; một phiếu vướng là chặn cả hồ sơ.
  for (const source of await sourcesOfInstance(db, tenantId, instanceId)) {
    const voucher = (await db.query(`SELECT * FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2`, [tenantId, String(source.voucher_id)]))
      .rows[0] as Row | undefined;
    if (!voucher || voucher.status !== 'APPROVED') continue;
    const blocker = await reversalBlocker(db, tenantId, voucher);
    // Quy trình hiện lý do cho người huỷ hồ sơ, chưa chắc được xem số dư.
    if (blocker)
      return {
        allowed: false,
        reason: `${allocationOfSource(source) ? `Phiếu ${String(voucher.code)}: ` : ''}${withoutBalances(blocker)} Mở khoá sổ hoặc bổ sung số dư rồi huỷ hiệu lực lại.`,
      };
  }
  return { allowed: true };
}
