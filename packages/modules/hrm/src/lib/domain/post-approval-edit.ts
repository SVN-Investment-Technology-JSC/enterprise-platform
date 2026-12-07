/**
 * Quy tắc thuần của "sửa đơn sau khi đã duyệt" (không đọc DB): ai được sửa, kỳ nào bị khoá, quỹ phép đổi bao nhiêu, tóm tắt thay
 * đổi cho thông báo. Phần đọc DB và áp hậu quả nằm ở infrastructure/hrm-post-approval-edit.ts.
 */

export const MIN_EDIT_REASON = 5;
export const MAX_EDIT_REASON = 2000;

/** Lý do chỉnh sửa: bắt buộc, 5 đến 2000 ký tự sau khi bỏ khoảng trắng đầu / cuối. */
export function checkEditReason(value: unknown): { ok: true; value: string } | { ok: false; message: string } {
  const text = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (!text) return { ok: false, message: 'Cần nhập lý do chỉnh sửa.' };
  if (text.length < MIN_EDIT_REASON)
    return { ok: false, message: `Lý do chỉnh sửa cần ít nhất ${MIN_EDIT_REASON} ký tự.` };
  if (text.length > MAX_EDIT_REASON)
    return { ok: false, message: `Lý do chỉnh sửa tối đa ${MAX_EDIT_REASON} ký tự.` };
  return { ok: true, value: text };
}

// ---------------------------------------------------------------------------------------------------------------------
// Thẩm quyền
// ---------------------------------------------------------------------------------------------------------------------

export type EditBasis = 'APPROVE_ALL' | 'MANAGER_SCOPE' | 'APPROVER_OF_RECORD' | 'EDIT_PERMISSION';

export const EDIT_BASIS_LABEL: Readonly<Record<EditBasis, string>> = {
  EDIT_PERMISSION: 'Nhân sự / quản trị có quyền chỉnh sửa đơn đã duyệt',
  APPROVE_ALL: 'Người duyệt mọi đơn của công ty',
  MANAGER_SCOPE: 'Người có thẩm quyền duyệt đơn (quản lý, người duyệt theo cấu hình)',
  APPROVER_OF_RECORD: 'Người đã duyệt đơn này',
};

export type EditDenyCode =
  | 'SELF_EDIT'
  | 'PROXY_CREATOR'
  | 'APPROVERS_DISABLED'
  | 'NOT_AUTHORIZED';

export interface EditAuthorityFacts {
  /** Người sửa là chủ đơn (đã tính luật tự duyệt: true nghĩa là bị chặn). */
  readonly selfBlocked: boolean;
  /** Người sửa là người tạo hộ đơn và loại đơn bị chặn người tạo hộ tự quyết. */
  readonly proxyCreatorBlocked: boolean;
  /** Giữ quyền hrm.request.edit_approved (hoặc quản trị HRM / tenant): sửa mọi đơn trong phạm vi dữ liệu HRM được xem. */
  readonly hasEditPermission: boolean;
  /** Cấu hình loại đơn cho phép người duyệt tự sửa sau khi duyệt (mặc định bật). */
  readonly approversMayEdit: boolean;
  /** Giữ quyền duyệt toàn tenant của loại đơn. */
  readonly approveAll: boolean;
  /** Giữ quyền duyệt loại đơn và đơn thuộc phạm vi / cấu hình duyệt của người này (quản lý, người duyệt song song, chức danh chỉ định). */
  readonly approverByScope: boolean;
  /** Đã có bản ghi duyệt của người này trong chuỗi duyệt của đơn (hoặc tham gia quy trình duyệt của đơn). */
  readonly approverOfRecord: boolean;
}

export type EditAuthority =
  | { readonly allowed: true; readonly basis: EditBasis }
  | { readonly allowed: false; readonly code: EditDenyCode; readonly message: string };

/**
 * Quyết định ai được sửa đơn đã duyệt:
 *  1. Không ai tự sửa đơn của chính mình (luật không tự duyệt) và người tạo hộ không tự quyết đơn mình tạo hộ.
 *  2. Người có quyền chỉnh sửa đơn đã duyệt (nhân sự, quản trị) sửa mọi đơn, kể cả khi loại đơn tắt công tắc cho người duyệt.
 *  3. Người duyệt hợp lệ của đơn (quản lý, người duyệt cấp trên, mọi người trong nhóm duyệt song song, người đã duyệt) sửa được
 *     khi loại đơn bật công tắc "cho phép sửa sau khi duyệt".
 *  4. Còn lại (kể cả nhân viên chủ đơn) bị từ chối.
 */
export function decideEditAuthority(facts: EditAuthorityFacts): EditAuthority {
  if (facts.selfBlocked)
    return { allowed: false, code: 'SELF_EDIT', message: 'Không được tự sửa đơn của chính mình sau khi duyệt.' };
  if (facts.proxyCreatorBlocked)
    return {
      allowed: false,
      code: 'PROXY_CREATOR',
      message: 'Không được sửa đơn do chính bạn tạo hộ nhân viên.',
    };
  if (facts.hasEditPermission) return { allowed: true, basis: 'EDIT_PERMISSION' };
  const isApprover = facts.approveAll || facts.approverByScope || facts.approverOfRecord;
  if (isApprover && !facts.approversMayEdit)
    return {
      allowed: false,
      code: 'APPROVERS_DISABLED',
      message: 'Loại đơn này không cho người duyệt sửa sau khi duyệt; liên hệ nhân sự để được chỉnh sửa.',
    };
  if (facts.approveAll) return { allowed: true, basis: 'APPROVE_ALL' };
  if (facts.approverByScope) return { allowed: true, basis: 'MANAGER_SCOPE' };
  if (facts.approverOfRecord) return { allowed: true, basis: 'APPROVER_OF_RECORD' };
  return {
    allowed: false,
    code: 'NOT_AUTHORIZED',
    message: 'Chỉ người có thẩm quyền duyệt đơn này hoặc người có quyền chỉnh sửa đơn đã duyệt mới sửa được.',
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Kỳ khoá
// ---------------------------------------------------------------------------------------------------------------------

/** Các tháng (YYYY-MM) mà đoạn ngày [from, to] (YYYY-MM-DD) chạm vào. */
export function monthsOfRange(from: string, to: string): string[] {
  const start = from.slice(0, 7);
  const end = (to < from ? from : to).slice(0, 7);
  const out: string[] = [];
  let [year, month] = start.split('-').map(Number);
  for (let guard = 0; guard < 1200; guard++) {
    const key = `${year}-${String(month).padStart(2, '0')}`;
    out.push(key);
    if (key >= end) break;
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return out;
}

/** YYYY-MM -> MM/YYYY. */
export function monthLabel(month: string): string {
  const [year, mm] = month.split('-');
  return `${mm}/${year}`;
}

/** Thông báo khi tháng bị khoá / chốt (kỳ công hoặc kỳ lương). */
export function lockedMonthsMessage(months: readonly string[]): string {
  const unique = [...new Set(months)].sort();
  const label = unique.map(monthLabel).join(', ');
  return `Kỳ công/lương tháng ${label} đã chốt, cần mở lại kỳ trước khi sửa.`;
}

export interface PeriodSpan {
  readonly from: string;
  readonly to: string;
}

/** Các tháng của đoạn ngày [from, to] nằm trong những kỳ đã chốt (kỳ công khoá, đã chốt đơn từ, kỳ lương khoá / đã trả). */
export function lockedMonthsOf(from: string, to: string, lockedPeriods: readonly PeriodSpan[]): string[] {
  const months = new Set<string>();
  for (const period of lockedPeriods) {
    const start = period.from > from ? period.from : from;
    const end = period.to < to ? period.to : to;
    if (start > end) continue;
    for (const month of monthsOfRange(start, end)) months.add(month);
  }
  return [...months].sort();
}

// ---------------------------------------------------------------------------------------------------------------------
// Quỹ phép
// ---------------------------------------------------------------------------------------------------------------------

export interface LeavePart {
  readonly year: number;
  readonly leaveTypeId: string;
  readonly amount: number;
}

export interface LeaveBalanceDelta {
  readonly year: number;
  readonly leaveTypeId: string;
  /** Dương: đơn dùng thêm quỹ (trừ thêm); âm: trả lại quỹ. */
  readonly used: number;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/** Chênh lệch ngày phép đã dùng theo từng (năm, loại nghỉ) giữa trước và sau khi sửa; bỏ các dòng bằng 0. */
export function leaveBalanceDeltas(
  before: readonly LeavePart[],
  after: readonly LeavePart[],
  /** Loại nghỉ không trừ quỹ (không lương, nghỉ bù theo lô riêng) không có chênh lệch quỹ. */
  deductsBalance: { readonly before: boolean; readonly after: boolean } = { before: true, after: true },
): LeaveBalanceDelta[] {
  const totals = new Map<string, LeaveBalanceDelta>();
  const add = (part: LeavePart, sign: 1 | -1) => {
    const key = `${part.year}:${part.leaveTypeId}`;
    const current = totals.get(key);
    totals.set(key, {
      year: part.year,
      leaveTypeId: part.leaveTypeId,
      used: round2((current?.used ?? 0) + sign * part.amount),
    });
  };
  if (deductsBalance.before) for (const part of before) add(part, -1);
  if (deductsBalance.after) for (const part of after) add(part, 1);
  return [...totals.values()]
    .filter((delta) => Math.abs(delta.used) > 0.0049)
    .sort((a, b) => a.year - b.year || a.leaveTypeId.localeCompare(b.leaveTypeId));
}

const days = (value: number) => String(round2(Math.abs(value))).replace('.', ',');

/** "Năm 2026: trừ thêm 1 ngày phép" / "trả lại 2 ngày phép". */
export function describeLeaveDelta(delta: Pick<LeaveBalanceDelta, 'year' | 'used'>, typeName?: string): string {
  const what = typeName ? `ngày ${typeName.toLowerCase()}` : 'ngày phép';
  return `Năm ${delta.year}: ${delta.used > 0 ? 'trừ thêm' : 'trả lại'} ${days(delta.used)} ${what}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Tóm tắt cho thông báo
// ---------------------------------------------------------------------------------------------------------------------

export interface ChangeLike {
  readonly label: string;
  readonly before: string;
  readonly after: string;
}

const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

/** "Thời gian: 10/12 → 12/12; Nơi công tác: Hà Nội → Đà Nẵng" gọn trong giới hạn ký tự. */
export function summarizeChanges(changes: readonly ChangeLike[], max = 260): string {
  if (!changes.length) return '';
  const parts = changes.map((c) => `${c.label}: ${clip(c.before, 60)} → ${clip(c.after, 60)}`);
  return clip(parts.join('; '), max);
}

/** Người nhận thông báo: bỏ trùng, bỏ người sửa, bỏ giá trị rỗng. */
export function notificationRecipients(actorUserId: string, groups: readonly (readonly (string | null | undefined)[])[]): string[] {
  const out = new Set<string>();
  for (const group of groups) for (const id of group) if (id && id !== actorUserId) out.add(id);
  return [...out];
}
