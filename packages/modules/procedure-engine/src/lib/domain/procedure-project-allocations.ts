/**
 * Hồ sơ nhiều dự án (mẫu bật "Tách phiếu theo dự án" ở bước Tài chính).
 *
 * - Một luồng duyệt như mọi hồ sơ; chỉ khác là hồ sơ mang bảng phân bổ `projectAllocations` (mỗi dòng một dự án, một số tiền).
 * - Số tiền của hồ sơ (thuộc tính số tiền cấp quy trình mà bước Tài chính đọc) luôn bằng tổng các dòng (`syncAllocationAmount`),
 *   nên điều kiện rẽ nhánh theo số tiền và màn hồ sơ vẫn đúng như hồ sơ một dự án.
 * - Workspace: dòng đầu là `workspaceLink` như cũ; mỗi dòng sau một `extraWorkspaceLinks` (công việc ở dự án đó, trỏ về cùng hồ sơ).
 * - Bước Tài chính: mỗi dòng một phiếu (`financeVoucher.vouchers`), bước đóng khi mọi phiếu còn hiệu lực đã ghi sổ.
 */
import {
  FINANCE_VOUCHER_SOURCE_ATTRIBUTE_CODES,
  FINANCE_VOUCHER_SOURCE_FIELD_TYPES,
  definitionMaxProjects,
  definitionSplitsByProject,
  normalizeProjectAllocations,
  projectAllocationIssues,
  projectAllocationTotal,
  type ProcedureExtraWorkspaceLink,
  type ProcedureFinanceVoucherAllocation,
  type ProcedureFinanceVoucherRequestedValues,
  type ProcedureInstance,
  type ProcedureInstanceStep,
  type ProcedureProjectAllocation,
  type ProcedureProjectAllocationInput,
  type ProcedureStepFinanceVoucherItem,
  type ProcedureStepIntegration,
  type ProcedureAttributeDefinition,
} from '@enterprise-platform/contracts-procedure-engine';
import { ProcedureEngineError } from './procedure-engine.error.js';

/** Bước Tài chính tách phiếu theo dự án của hồ sơ (bản chụp lúc mở hồ sơ). */
export function splitFinanceStepOf(instance: Pick<ProcedureInstance, 'steps'>): ProcedureInstanceStep | undefined {
  return instance.steps.find(
    (step) => step.integration?.module === 'finance' && step.integration.action === 'voucher' && step.integration.splitByProject === true,
  );
}

/** Hồ sơ theo mẫu tách phiếu theo dự án. */
export function instanceSplitsByProject(instance: Pick<ProcedureInstance, 'steps'>): boolean {
  return Boolean(splitFinanceStepOf(instance));
}

/** Bước này là bước Tài chính tách phiếu và hồ sơ có bảng phân bổ. */
export function isSplitFinanceStep(instance: Pick<ProcedureInstance, 'projectAllocations'>, step: ProcedureInstanceStep | undefined): boolean {
  return Boolean(step?.integration?.splitByProject && instance.projectAllocations?.length);
}

/** Kiểm + chuẩn hoá bảng phân bổ; lỗi gộp thành một câu (form web đã kiểm theo dòng trước khi gửi). */
export function validateAllocations(
  input: readonly ProcedureProjectAllocationInput[] | undefined,
  maxProjects: number | undefined,
  newKey: () => string,
): ProcedureProjectAllocation[] {
  const issues = projectAllocationIssues(input, { maxProjects });
  if (issues.length) throw new ProcedureEngineError('validation', issues.map((issue) => issue.message).join(' '));
  return normalizeProjectAllocations(input ?? [], newKey);
}

export { definitionMaxProjects, definitionSplitsByProject };

/**
 * Khoá thuộc tính số tiền cấp quy trình mà bước Tài chính tách phiếu đọc: ánh xạ `process:<mã>` của bước, không có thì tự khớp
 * theo mã chuẩn (so_tien, amount, tong_tien) trên thuộc tính cấp quy trình đúng kiểu. Không có (mẫu cũ, ánh xạ cấp bước) thì
 * undefined — số tiền gửi Tài chính vẫn lấy tổng các dòng.
 */
export function allocationAmountAttribute(
  instance: Pick<ProcedureInstance, 'steps' | 'flow'>,
): { key: string; type: 'money' | 'number' } | undefined {
  const step = splitFinanceStepOf(instance);
  return step?.integration ? amountAttributeFor(step.integration, instance.flow?.attributes ?? []) : undefined;
}

/** Như `allocationAmountAttribute`, theo cấu hình bước và thuộc tính cấp quy trình (dùng lúc công bố). */
export function amountAttributeFor(
  integration: ProcedureStepIntegration,
  attributes: readonly ProcedureAttributeDefinition[],
): { key: string; type: 'money' | 'number' } | undefined {
  const accepts = FINANCE_VOUCHER_SOURCE_FIELD_TYPES.amount;
  const mapped = integration.mapping?.amount;
  if (mapped) {
    if (!mapped.startsWith('process:')) return undefined;
    const attribute = attributes.find((item) => `process:${item.code}` === mapped);
    return attribute && accepts.includes(attribute.type) ? { key: mapped, type: attribute.type as 'money' | 'number' } : undefined;
  }
  for (const code of FINANCE_VOUCHER_SOURCE_ATTRIBUTE_CODES.amount) {
    const attribute = attributes.find((item) => item.code.toLowerCase() === code && accepts.includes(item.type));
    if (attribute) return { key: `process:${attribute.code}`, type: attribute.type as 'money' | 'number' };
  }
  return undefined;
}

/** Ghi số tiền của hồ sơ = tổng các dòng. Trả true khi giá trị đổi. */
export function syncAllocationAmount(instance: ProcedureInstance, userId: string, now: string): boolean {
  if (!instance.projectAllocations?.length) return false;
  const target = allocationAmountAttribute(instance);
  if (!target) return false;
  const total = projectAllocationTotal(instance.projectAllocations);
  const current = instance.attributeValues?.[target.key]?.value;
  if (current && (current.type === 'money' || current.type === 'number') && current.value === total) return false;
  instance.attributeValues = {
    ...(instance.attributeValues ?? {}),
    [target.key]: { value: { type: target.type, value: total }, enteredBy: userId, enteredAt: now },
  };
  return true;
}

/** Công việc Workspace của dòng phân bổ (đã tạo xong), để Tài chính hiện ở mục "Liên quan". */
function workItemOfAllocation(instance: ProcedureInstance, key: string): string | undefined {
  const link = instance.workspaceLink;
  if (link?.allocationKey === key) return link.status === 'linked' ? link.workItemId : undefined;
  const extra = instance.extraWorkspaceLinks?.find((item) => item.allocationKey === key && !item.removedAt);
  return extra?.status === 'linked' ? extra.workItemId : undefined;
}

/**
 * Các dòng của yêu cầu tạo phiếu: giá trị riêng của dòng, không có thì giá trị chung của hồ sơ ("Áp dụng cho toàn bộ phiếu").
 */
export function buildFinanceAllocations(
  instance: ProcedureInstance,
  shared: ProcedureFinanceVoucherRequestedValues,
): ProcedureFinanceVoucherAllocation[] {
  return (instance.projectAllocations ?? []).map((row, index) => {
    const workItemId = workItemOfAllocation(instance, row.key);
    return {
      key: row.key,
      index: index + 1,
      projectId: row.projectId,
      projectCode: row.projectCode,
      ...(row.projectName ? { projectName: row.projectName } : {}),
      amount: row.amount,
      content: row.content ?? shared.content,
      counterpartyName: row.counterpartyName ?? shared.counterpartyName,
      counterpartyAccountNo: row.counterpartyAccountNo ?? shared.counterpartyAccountNo,
      counterpartyBank: row.counterpartyBank ?? shared.counterpartyBank,
      voucherDate: row.voucherDate ?? shared.voucherDate,
      ...(workItemId ? { workItemId } : {}),
    };
  });
}

/**
 * Phiếu theo dòng cho một lần kích hoạt mới của bước Tài chính tách phiếu: theo bảng phân bổ HIỆN TẠI. Phiếu đã ghi sổ của lần
 * trước giữ nguyên (hồ sơ bị trả về rồi quay lại: Tài chính báo lại `posted`); phiếu khác về "chờ tạo/cập nhật". Phiếu đã huỷ
 * riêng cũng về chờ: hồ sơ được duyệt lại thì dòng còn trong bảng phân bổ có phiếu mới.
 */
export function voucherItemsForActivation(
  instance: Pick<ProcedureInstance, 'projectAllocations'>,
  previous: readonly ProcedureStepFinanceVoucherItem[] | undefined,
): ProcedureStepFinanceVoucherItem[] {
  const before = new Map((previous ?? []).map((item) => [item.allocationKey, item]));
  return (instance.projectAllocations ?? []).map((row) => {
    const prior = before.get(row.key);
    const base = {
      allocationKey: row.key,
      projectId: row.projectId,
      projectCode: row.projectCode,
      ...(row.projectName ? { projectName: row.projectName } : {}),
      requestedAmount: row.amount,
    };
    if (prior?.state === 'posted') return { ...prior, ...base };
    return {
      ...base,
      state: 'requested' as const,
      ...(prior?.voucherId && prior.state !== 'cancelled' ? { voucherId: prior.voucherId } : {}),
      ...(prior?.code && prior.state !== 'cancelled' ? { code: prior.code } : {}),
    };
  });
}

/** Phiếu còn hiệu lực (chưa huỷ riêng). */
export function liveVoucherItems(items: readonly ProcedureStepFinanceVoucherItem[] | undefined): ProcedureStepFinanceVoucherItem[] {
  return (items ?? []).filter((item) => item.state !== 'cancelled');
}

/** Bước đóng được: còn ít nhất một phiếu hiệu lực và mọi phiếu hiệu lực đã ghi sổ. */
export function allLiveVouchersPosted(items: readonly ProcedureStepFinanceVoucherItem[] | undefined): boolean {
  const live = liveVoucherItems(items);
  return live.length > 0 && live.every((item) => item.state === 'posted');
}

/** Tổng tiền các phiếu còn hiệu lực (số trên phiếu nếu Tài chính đã báo, không thì số hồ sơ đề nghị). */
export function liveVoucherAmount(items: readonly ProcedureStepFinanceVoucherItem[] | undefined): number {
  return Math.round(liveVoucherItems(items).reduce((sum, item) => sum + (item.amount ?? item.requestedAmount ?? 0), 0));
}

/** Nhãn "Phiếu i/N · dự án" cho nhật ký. */
export function voucherItemLabel(items: readonly ProcedureStepFinanceVoucherItem[], key: string, code?: string): string {
  const index = items.findIndex((item) => item.allocationKey === key);
  const item = items[index];
  const project = item ? item.projectCode : '';
  return `${code ?? item?.code ?? 'phiếu'}${index >= 0 ? ` (${index + 1}/${items.length}${project ? `, dự án ${project}` : ''})` : ''}`;
}

/** Liên kết công việc chờ Workspace tạo cho các dòng `rows` (dự án phụ: dòng 2..N, hoặc dòng mới thêm). */
export function extraLinksFor(
  rows: readonly ProcedureProjectAllocation[],
  requestedBy: string,
  requestedByIsTenantAdmin: boolean,
  now: string,
): ProcedureExtraWorkspaceLink[] {
  return rows.map((row) => ({
    allocationKey: row.key,
    status: 'pending' as const,
    projectId: row.projectId,
    projectCode: row.projectCode,
    ...(row.projectName ? { projectName: row.projectName } : {}),
    requestedBy,
    requestedByIsTenantAdmin,
    requestedAt: now,
  }));
}

export interface AllocationChange {
  readonly allocations: ProcedureProjectAllocation[];
  readonly added: ProcedureProjectAllocation[];
  readonly removed: ProcedureProjectAllocation[];
  readonly changed: ProcedureProjectAllocation[];
}

/**
 * Sửa bảng phân bổ của hồ sơ đang chạy (trước bước Tài chính, hoặc đã bị kế toán trả về).
 *
 * Không được: bỏ dòng hay đổi dự án/số tiền của dòng đã có phiếu GHI SỔ; bỏ dòng đầu (dự án gắn công việc chính của hồ sơ, đổi
 * bằng "Đổi dự án"); đổi dự án của một dòng đã có (xoá dòng rồi thêm dòng mới để Workspace/Tài chính tạo lại đúng chỗ).
 */
export function planAllocationChange(
  instance: ProcedureInstance,
  input: readonly ProcedureProjectAllocationInput[],
  maxProjects: number | undefined,
  newKey: () => string,
): AllocationChange {
  const current = instance.projectAllocations ?? [];
  const next = validateAllocations(input, maxProjects, newKey);
  const before = new Map(current.map((row) => [row.key, row]));
  const after = new Map(next.map((row) => [row.key, row]));
  const posted = new Map(
    (splitFinanceStepOf(instance)?.financeVoucher?.vouchers ?? [])
      .filter((item) => item.state === 'posted')
      .map((item) => [item.allocationKey, item]),
  );
  const primaryKey = instance.workspaceLink?.allocationKey ?? current[0]?.key;
  for (const row of next) {
    const prior = before.get(row.key);
    if (!prior && current.length && input.some((item) => item.key?.trim().toLowerCase() === row.key)) {
      throw new ProcedureEngineError('validation', `Dòng ${row.projectCode} không thuộc hồ sơ này; tải lại hồ sơ.`);
    }
    if (prior && prior.projectId !== row.projectId) {
      throw new ProcedureEngineError(
        'validation',
        `Không đổi dự án của dòng ${prior.projectCode}; hãy xoá dòng đó rồi thêm dòng mới cho dự án ${row.projectCode}.`,
      );
    }
    const done = posted.get(row.key);
    if (prior && done && prior.amount !== row.amount) {
      throw new ProcedureEngineError(
        'conflict',
        `Phiếu ${done.code ?? ''} của dự án ${prior.projectCode} đã ghi sổ; không sửa số tiền dòng này được.`.replace('  ', ' '),
      );
    }
  }
  if (primaryKey && next[0]?.key !== primaryKey && after.has(primaryKey)) {
    throw new ProcedureEngineError('validation', 'Dòng đầu là dự án gắn công việc chính của hồ sơ; giữ dòng đó ở đầu bảng.');
  }
  const removed = current.filter((row) => !after.has(row.key));
  for (const row of removed) {
    if (row.key === primaryKey && instance.workspaceLink && instance.workspaceLink.status !== 'rejected') {
      throw new ProcedureEngineError(
        'validation',
        `Dự án ${row.projectCode} là dự án chính của hồ sơ (gắn công việc chính); không bỏ được. Dùng “Đổi dự án” nếu cần.`,
      );
    }
    const done = posted.get(row.key);
    if (done) {
      throw new ProcedureEngineError('conflict', `Phiếu ${done.code ?? ''} của dự án ${row.projectCode} đã ghi sổ; không bỏ dòng này được.`);
    }
  }
  const added = next.filter((row) => !before.has(row.key));
  const changed = next.filter((row) => {
    const prior = before.get(row.key);
    return prior && JSON.stringify(prior) !== JSON.stringify(row);
  });
  return { allocations: next, added, removed, changed };
}
