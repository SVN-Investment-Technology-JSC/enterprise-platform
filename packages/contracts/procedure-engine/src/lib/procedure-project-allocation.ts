/**
 * Hồ sơ nhiều dự án: một hồ sơ (một luồng duyệt) chia số tiền cho NHIỀU dự án; bước Tài chính sinh mỗi dự án một phiếu.
 *
 * Chỉ bật khi mẫu quy trình có bước Tài chính bật `splitByProject` (công tắc "Tách phiếu theo dự án" ở bước Tài chính).
 * Mẫu không bật thì hồ sơ vẫn một dự án (`workspaceLink`), một phiếu như cũ.
 *
 * - Mỗi dòng có `key` cố định (uuid) suốt đời hồ sơ: phiếu bên Tài chính, công việc bên Workspace bám theo key này, nên
 *   sửa số tiền/nội dung của dòng thì cập nhật đúng phiếu/công việc đó; bỏ dòng thì gỡ phiếu nháp/công việc của dòng.
 * - Số tiền của hồ sơ (thuộc tính số tiền cấp quy trình mà bước Tài chính đọc) TỰ BẰNG tổng các dòng: server ghi đè mỗi
 *   khi lưu phân bổ, người dùng không nhập riêng nên không bao giờ lệch.
 * - Người nhận, số tài khoản, ngân hàng, nội dung, ngày lập: mặc định dùng chung của hồ sơ ("Áp dụng cho toàn bộ phiếu").
 *   Dòng nào có giá trị riêng thì phiếu của dòng đó dùng giá trị riêng.
 * - Không giới hạn số dòng; mẫu có thể đặt `maxProjects` để chặn lạm dụng (bỏ trống = không giới hạn).
 */
import type { ProcedureStepIntegration } from './procedure-finance-step.js';

/** Một dòng phân bổ đã lưu trên hồ sơ. */
export interface ProcedureProjectAllocation {
  /** Uuid cố định của dòng. */
  key: string;
  projectId: string;
  projectCode: string;
  projectName?: string;
  /** Số tiền của dự án (VNĐ, > 0). Vắng khi server che số tiền với người xem thiếu quyền. */
  amount: number;
  /** Nội dung riêng của phiếu dự án này; vắng = nội dung chung của hồ sơ. */
  content?: string;
  /** Người nhận/nộp riêng; vắng = dùng chung của hồ sơ. */
  counterpartyName?: string;
  counterpartyAccountNo?: string;
  counterpartyBank?: string;
  /** YYYY-MM-DD; vắng = ngày chung của hồ sơ. */
  voucherDate?: string;
}

/** Dòng gửi lên khi mở/sửa hồ sơ; `key` vắng là dòng mới (server cấp). */
export interface ProcedureProjectAllocationInput {
  key?: string;
  projectId: string;
  projectCode: string;
  projectName?: string;
  amount: number;
  content?: string;
  counterpartyName?: string;
  counterpartyAccountNo?: string;
  counterpartyBank?: string;
  voucherDate?: string;
}

/** `PUT /v1/instances/:id/project-allocations`: sửa bảng phân bổ khi hồ sơ còn ở bước trước bước Tài chính. */
export interface SaveProcedureProjectAllocationsRequest {
  readonly allocations: readonly ProcedureProjectAllocationInput[];
  readonly idempotencyKey: string;
}

/** Trường người nhận/nội dung/ngày có thể ghi đè theo dòng. */
export const PROJECT_ALLOCATION_OVERRIDE_FIELDS = [
  'content',
  'counterpartyName',
  'counterpartyAccountNo',
  'counterpartyBank',
  'voucherDate',
] as const;
export type ProjectAllocationOverrideField = (typeof PROJECT_ALLOCATION_OVERRIDE_FIELDS)[number];

const OVERRIDE_MAX_LENGTH: Readonly<Record<ProjectAllocationOverrideField, number>> = {
  content: 500,
  counterpartyName: 255,
  counterpartyAccountNo: 60,
  counterpartyBank: 120,
  voucherDate: 10,
};

/** Số tiền tối đa của một dòng (cùng giới hạn của phiếu Tài chính). */
export const PROJECT_ALLOCATION_MAX_AMOUNT = 999_999_999_999_999;

/** Câu báo cho ứng dụng cũ (chưa biết bảng phân bổ) khi mở hồ sơ theo mẫu đã bật tách phiếu theo dự án. */
export const PROJECT_ALLOCATION_UPDATE_APP_MESSAGE =
  'Quy trình này chia số tiền cho nhiều dự án (mỗi dự án một phiếu). Ứng dụng của bạn chưa hỗ trợ; hãy cập nhật ứng dụng lên bản mới nhất hoặc mở hồ sơ trên web.';

/** Mẫu quy trình có bước Tài chính bật "Tách phiếu theo dự án" không. */
export function definitionSplitsByProject(definition: {
  readonly steps: readonly { readonly integration?: ProcedureStepIntegration }[];
}): boolean {
  return definition.steps.some(
    (step) => step.integration?.module === 'finance' && step.integration.action === 'voucher' && step.integration.splitByProject === true,
  );
}

/** Giới hạn số dự án của mẫu (nhỏ nhất trong các bước tách phiếu có đặt); `undefined` = không giới hạn. */
export function definitionMaxProjects(definition: {
  readonly steps: readonly { readonly integration?: ProcedureStepIntegration }[];
}): number | undefined {
  const limits = definition.steps
    .map((step) => (step.integration?.splitByProject ? step.integration.maxProjects : undefined))
    .filter((value): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0);
  return limits.length ? Math.min(...limits) : undefined;
}

/** Tổng tiền các dòng, làm tròn đồng. */
export function projectAllocationTotal(allocations: readonly { readonly amount?: number }[] | undefined): number {
  return Math.round((allocations ?? []).reduce((sum, item) => sum + (Number.isFinite(item.amount) ? Number(item.amount) : 0), 0));
}

/** Dòng có ghi đè người nhận/nội dung/ngày riêng không (để form biết bỏ tick "Áp dụng cho toàn bộ phiếu"). */
export function hasAllocationOverrides(allocations: readonly ProcedureProjectAllocation[] | undefined): boolean {
  return (allocations ?? []).some((item) => PROJECT_ALLOCATION_OVERRIDE_FIELDS.some((field) => Boolean(item[field]?.trim())));
}

export interface ProjectAllocationIssue {
  /** Chỉ số dòng (0-based); vắng là lỗi chung của bảng. */
  readonly row?: number;
  readonly message: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Khoá dòng: uuid do server cấp (chấp nhận mọi chuỗi chữ/số/gạch, tối đa 100 ký tự, cùng luật bên Tài chính). */
const ALLOCATION_KEY = /^[A-Za-z0-9_-]{1,100}$/;

/**
 * Kiểm bảng phân bổ (dùng chung cho form web và server): ít nhất một dòng, mỗi dòng có dự án, không trùng dự án, số tiền
 * là số nguyên dương, không vượt giới hạn số dự án của mẫu (nếu có). Trả danh sách lỗi theo dòng để form tô đỏ đúng chỗ.
 */
export function projectAllocationIssues(
  allocations: readonly ProcedureProjectAllocationInput[] | undefined,
  options: { readonly maxProjects?: number } = {},
): ProjectAllocationIssue[] {
  const issues: ProjectAllocationIssue[] = [];
  const rows = allocations ?? [];
  if (!rows.length) return [{ message: 'Thêm ít nhất một dự án vào bảng phân bổ.' }];
  if (options.maxProjects && rows.length > options.maxProjects) {
    issues.push({ message: `Quy trình này cho tối đa ${options.maxProjects} dự án trong một hồ sơ (đang có ${rows.length}).` });
  }
  const seen = new Map<string, number>();
  const keys = new Set<string>();
  rows.forEach((row, index) => {
    const projectId = typeof row?.projectId === 'string' ? row.projectId.trim().toLowerCase() : '';
    if (!projectId || !UUID.test(projectId) || !row.projectCode?.trim()) {
      issues.push({ row: index, message: `Dòng ${index + 1}: chọn dự án.` });
    } else if (seen.has(projectId)) {
      issues.push({ row: index, message: `Dòng ${index + 1}: dự án ${row.projectCode} đã có ở dòng ${(seen.get(projectId) as number) + 1}.` });
    } else {
      seen.set(projectId, index);
    }
    const amount = Number(row?.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      issues.push({ row: index, message: `Dòng ${index + 1}: số tiền phải lớn hơn 0.` });
    } else if (!Number.isInteger(amount)) {
      issues.push({ row: index, message: `Dòng ${index + 1}: số tiền phải là số nguyên đồng.` });
    } else if (amount > PROJECT_ALLOCATION_MAX_AMOUNT) {
      issues.push({ row: index, message: `Dòng ${index + 1}: số tiền quá lớn.` });
    }
    if (row?.key !== undefined && row.key !== '') {
      if (typeof row.key !== 'string' || !ALLOCATION_KEY.test(row.key)) issues.push({ row: index, message: `Dòng ${index + 1}: mã dòng không hợp lệ.` });
      else if (keys.has(row.key.toLowerCase())) issues.push({ row: index, message: `Dòng ${index + 1}: mã dòng bị trùng.` });
      else keys.add(row.key.toLowerCase());
    }
    for (const field of PROJECT_ALLOCATION_OVERRIDE_FIELDS) {
      const value = row?.[field];
      if (value === undefined || value === null || value === '') continue;
      if (typeof value !== 'string' || value.trim().length > OVERRIDE_MAX_LENGTH[field]) {
        issues.push({ row: index, message: `Dòng ${index + 1}: giá trị “${field}” không hợp lệ.` });
      } else if (field === 'voucherDate' && !/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
        issues.push({ row: index, message: `Dòng ${index + 1}: ngày lập phiếu phải dạng YYYY-MM-DD.` });
      }
    }
  });
  return issues;
}

/**
 * Chuẩn hoá các dòng đã qua kiểm: cắt khoảng trắng, bỏ trường ghi đè rỗng, cấp `key` cho dòng mới bằng `newKey`, giữ thứ
 * tự người dùng nhập.
 */
export function normalizeProjectAllocations(
  allocations: readonly ProcedureProjectAllocationInput[],
  newKey: () => string,
): ProcedureProjectAllocation[] {
  return allocations.map((row) => {
    const normalized: ProcedureProjectAllocation = {
      key: row.key?.trim() ? row.key.trim().toLowerCase() : newKey(),
      projectId: row.projectId.trim().toLowerCase(),
      projectCode: row.projectCode.trim().slice(0, 64),
      ...(row.projectName?.trim() ? { projectName: row.projectName.trim().slice(0, 255) } : {}),
      amount: Number(row.amount),
    };
    for (const field of PROJECT_ALLOCATION_OVERRIDE_FIELDS) {
      const value = row[field]?.trim();
      if (value) normalized[field] = value;
    }
    return normalized;
  });
}
