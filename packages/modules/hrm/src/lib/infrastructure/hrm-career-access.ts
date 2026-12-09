import type { HrmAction } from '@enterprise-platform/contracts-identity';

export interface CareerAccessInput {
  /** Người xem có quyền này không (đã gồm quyền suy ra và quản trị HRM). */
  readonly has: (action: HrmAction) => boolean;
  /** Người xem chính là nhân viên được xem. */
  readonly isSelf: boolean;
  /** Bên gọi muốn kèm mốc lương. */
  readonly wantsSalary: boolean;
  /** Nhân viên thuộc cấp của người xem theo sơ đồ tổ chức; chỉ gọi khi cần. */
  readonly inTeam: () => Promise<boolean>;
}

export interface CareerAccess {
  /** Được xem quá trình công tác của nhân viên này. */
  readonly allowed: boolean;
  /** Được kèm mốc thay đổi lương. */
  readonly salary: boolean;
}

/**
 * Ai xem được quá trình công tác của một nhân viên, và có kèm mốc lương hay không.
 * - Xem: chính mình (`hrm.self.read`), toàn công ty (`hrm.career.read`), hoặc nhân viên thuộc cấp
 *   (`hrm.career.read.unit`). Người có `hrm.employee.read`, `hrm.appointment.read` hay `hrm.appointment.read.unit` tự có
 *   quyền tương ứng (suy ra ở danh mục quyền) nên hành vi cũ giữ nguyên.
 * - Mốc lương: lương của mình cần `hrm.self.salary`; người khác cần `hrm.salary.read`, hoặc `hrm.salary.read.unit` với
 *   nhân viên thuộc cấp. Không có quyền thì không trả mốc lương (không báo lỗi).
 */
export async function resolveCareerAccess(input: CareerAccessInput): Promise<CareerAccess> {
  const { has, isSelf } = input;
  let team: boolean | undefined;
  const inTeam = async () => (team ??= await input.inTeam());
  const allowed =
    (isSelf && has('hrm.self.read')) ||
    has('hrm.career.read') ||
    (has('hrm.career.read.unit') && (await inTeam()));
  if (!allowed || !input.wantsSalary) return { allowed, salary: false };
  const salary =
    has('hrm.salary.read') ||
    (isSelf && has('hrm.self.salary')) ||
    (!isSelf && has('hrm.salary.read.unit') && (await inTeam()));
  return { allowed, salary };
}

/** Đọc tham số `include` (ví dụ `pending,salary`) của API quá trình công tác. */
export function careerIncludes(value: unknown): { pending: boolean; salary: boolean } {
  const parts = new Set(
    String(value ?? '')
      .split(',')
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean),
  );
  return { pending: parts.has('pending'), salary: parts.has('salary') };
}
