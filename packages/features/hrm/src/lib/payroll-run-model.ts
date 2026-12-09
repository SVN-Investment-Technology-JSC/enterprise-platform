/**
 * Luật thuần của màn "Bảng lương" (tab Tiền lương → Bảng lương): bước của lần tính, nhãn trạng thái, lần tính đang làm của
 * kỳ, số liệu danh sách, bảng nhập phát sinh (thay đổi, nhập/xuất Excel) và bảng kết quả. Không gọi API để kiểm bằng spec.
 */
import {
  HRM_PAYROLL_RUN_STATUS_LABELS,
  type HrmPayrollItem,
  type HrmPayrollPeriodOverview,
  type HrmPayrollRunSummary,
  type HrmPayrollVariableInputCell,
  type HrmPayrollVariableInputSheet,
  type SaveHrmPayrollVariableInputsPayload,
} from '@enterprise-platform/contracts-hrm';
import { parseVnNumber } from '@enterprise-platform/shared-ui';
import type { PayrollRunTotal } from './hrm-payroll-runs-api';

// ---- Bước và trạng thái ----

export type PayrollRunStepId = 'check' | 'inputs' | 'calculate' | 'review' | 'finalize';

export const PAYROLL_RUN_STEPS: readonly { id: PayrollRunStepId; label: string; hint: string }[] = [
  { id: 'check', label: 'Kiểm tra', hint: 'Bất thường trước khi tính' },
  { id: 'inputs', label: 'Nhập phát sinh', hint: 'KPI, số tiền thực tế' },
  { id: 'calculate', label: 'Tính lương', hint: 'Tính và xem kết quả' },
  { id: 'review', label: 'Duyệt', hint: 'Gửi duyệt, duyệt' },
  { id: 'finalize', label: 'Chốt và phát hành', hint: 'Chốt, phiếu, chi trả' },
];

export type PayrollTone = 'slate' | 'blue' | 'amber' | 'violet' | 'green' | 'red';

const STATUS_TONE: Record<string, PayrollTone> = {
  DRAFT: 'slate',
  CALCULATED: 'blue',
  IN_REVIEW: 'amber',
  APPROVED: 'violet',
  REJECTED: 'red',
  FINALIZED: 'green',
  CANCELLED: 'slate',
};

export function runStatusLabel(status: string): string {
  return HRM_PAYROLL_RUN_STATUS_LABELS[status] ?? status;
}

export function runStatusTone(status: string): PayrollTone {
  return STATUS_TONE[status] ?? 'slate';
}

const OPEN = (status: string) => !['FINALIZED', 'CANCELLED'].includes(status);

/** Bước đang làm của lần tính. `requireReview = false`: tính xong là sang bước chốt. */
export function currentRunStep(status: string | null | undefined, requireReview: boolean): PayrollRunStepId {
  switch (status) {
    case 'CALCULATED':
      return requireReview ? 'review' : 'finalize';
    case 'IN_REVIEW':
      return 'review';
    case 'APPROVED':
    case 'FINALIZED':
      return 'finalize';
    case 'REJECTED':
      return 'calculate';
    default:
      return 'check';
  }
}

export type StepState = 'done' | 'current' | 'todo';

export function runStepState(step: PayrollRunStepId, status: string | null | undefined, requireReview: boolean): StepState {
  if (status === 'FINALIZED') return 'done';
  const order = PAYROLL_RUN_STEPS.map((s) => s.id);
  const current = order.indexOf(currentRunStep(status, requireReview));
  const index = order.indexOf(step);
  // Không bắt buộc duyệt: bước Duyệt coi như xong khi đã tính.
  if (step === 'review' && !requireReview && status === 'CALCULATED') return 'done';
  return index < current ? 'done' : index === current ? 'current' : 'todo';
}

/** Lần tính của kỳ mà người dùng đang làm: lần chưa chốt mới nhất, nếu không có thì bản chốt mới nhất. */
export function activeRun(runs: readonly HrmPayrollRunSummary[]): HrmPayrollRunSummary | null {
  const sorted = [...runs].sort((a, b) => b.runNo - a.runNo);
  return sorted.find((r) => OPEN(r.status)) ?? latestFinalized(sorted) ?? null;
}

export function latestFinalized(runs: readonly HrmPayrollRunSummary[]): HrmPayrollRunSummary | null {
  return (
    [...runs]
      .filter((r) => r.status === 'FINALIZED')
      .sort((a, b) => (b.finalizedAt ?? '').localeCompare(a.finalizedAt ?? '') || b.runNo - a.runNo)[0] ?? null
  );
}

export function openAdjustmentRun(runs: readonly HrmPayrollRunSummary[]): HrmPayrollRunSummary | null {
  return runs.find((r) => r.runKind === 'ADJUSTMENT' && OPEN(r.status)) ?? null;
}

/** "Tháng 12/2026" từ "2026-12". */
export function payrollMonthText(month: string): string {
  return /^\d{4}-\d{2}$/.test(month) ? `Tháng ${month.slice(5, 7)}/${month.slice(0, 4)}` : month;
}

export interface PeriodListRow {
  readonly period: HrmPayrollPeriodOverview;
  readonly month: string;
  readonly statusLabel: string;
  readonly statusTone: PayrollTone;
  /** Lần tính dùng cho số người, tổng thực lĩnh và người tính/duyệt/chốt. */
  readonly run: HrmPayrollRunSummary | null;
  readonly employeeCount: number;
  readonly totalNet: number | null;
  readonly adjustments: number;
}

/** Một dòng của danh sách kỳ theo tháng. */
export function periodListRow(period: HrmPayrollPeriodOverview): PeriodListRow {
  const runs = period.runs.filter((r) => r.status !== 'CANCELLED');
  const finalized = latestFinalized(runs);
  const adjusting = openAdjustmentRun(runs);
  const open = runs.filter((r) => OPEN(r.status)).sort((a, b) => b.runNo - a.runNo)[0] ?? null;
  const run = finalized ?? open;
  let statusLabel = 'Chưa tính';
  let statusTone: PayrollTone = 'slate';
  if (adjusting) {
    statusLabel = `Đang điều chỉnh: ${runStatusLabel(adjusting.status).toLowerCase()}`;
    statusTone = 'amber';
  } else if (finalized) {
    statusLabel = period.status === 'PAID' ? 'Đã chốt, đã chi trả' : 'Đã chốt';
    statusTone = 'green';
  } else if (open) {
    statusLabel = runStatusLabel(open.status);
    statusTone = runStatusTone(open.status);
  }
  return {
    period,
    month: period.month,
    statusLabel,
    statusTone,
    run,
    employeeCount: run?.employeeCount ?? 0,
    totalNet: run && run.status !== 'DRAFT' && run.employeeCount > 0 ? run.totalNet : null,
    adjustments: runs.filter((r) => r.runKind === 'ADJUSTMENT').length,
  };
}

// ---- Bảng nhập phát sinh ----

export const cellKey = (employeeId: string, payItemId: string) => `${employeeId}|${payItemId}`;

/** Chuỗi chuẩn (`1234.5`) của số đã lưu, rỗng nếu chưa nhập. */
export function canonicalValue(value: number | null | undefined): string {
  return value === null || value === undefined ? '' : String(value);
}

export function findCell(
  sheet: HrmPayrollVariableInputSheet,
  employeeId: string,
  payItemId: string,
): HrmPayrollVariableInputCell | undefined {
  return sheet.rows.find((r) => r.employeeId === employeeId)?.cells.find((c) => c.payItemId === payItemId);
}

/** Các ô đã đổi so với số đã lưu, thành payload lưu theo lô (ô xoá trắng gửi `null`). */
export function variableInputChanges(
  sheet: HrmPayrollVariableInputSheet,
  edits: Readonly<Record<string, string>>,
): SaveHrmPayrollVariableInputsPayload['rows'] {
  const rows: { employeeId: string; payItemId: string; value: number | null; note?: string | null }[] = [];
  for (const [key, text] of Object.entries(edits)) {
    const [employeeId, payItemId] = key.split('|');
    const cell = findCell(sheet, employeeId, payItemId);
    const before = cell?.value ?? null;
    const value = text.trim() === '' ? null : Number(text);
    if (value !== null && !Number.isFinite(value)) continue;
    if (value === before) continue;
    rows.push({ employeeId, payItemId, value, ...(cell?.note ? { note: cell.note } : {}) });
  }
  return rows;
}

const KPI_SUFFIX = ' (%KPI)';

/** Tiêu đề cột của khoản trong tệp Excel. */
export function inputColumnTitle(item: HrmPayrollVariableInputSheet['items'][number]): string {
  return item.kind === 'KPI' ? `${item.payItemName}${KPI_SUFFIX}` : item.payItemName;
}

/** Bảng xuất Excel: Mã NV để nhập lại đúng người (chỉ có trong tệp), Nhân viên, Đơn vị, mỗi khoản một cột. */
export function variableInputExportRows(
  sheet: HrmPayrollVariableInputSheet,
  edits: Readonly<Record<string, string>> = {},
): unknown[][] {
  const header = ['Mã NV', 'Nhân viên', 'Đơn vị', ...sheet.items.map(inputColumnTitle)];
  const body = sheet.rows.map((row) => [
    row.employeeCode,
    row.employeeName,
    row.departmentName ?? '',
    ...sheet.items.map((item) => {
      const key = cellKey(row.employeeId, item.payItemId);
      const cell = row.cells.find((c) => c.payItemId === item.payItemId);
      const text = key in edits ? edits[key] : canonicalValue(cell?.value);
      return text === '' ? '' : Number(text);
    }),
  ]);
  return [header, ...body];
}

const fold = (value: unknown) =>
  String(value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .trim()
    .toLowerCase();

export interface VariableInputImport {
  /** Ô đọc được: khoá `cellKey` → chuỗi chuẩn (rỗng = xoá). */
  readonly edits: Record<string, string>;
  readonly errors: string[];
  readonly matched: number;
}

/**
 * Đọc các dòng của tệp Excel (`sheet_to_json` với `defval: ''`). Nhận người theo Mã NV, không có mã thì theo đúng họ tên;
 * nhận khoản theo tiêu đề cột. Chỉ nhận ô của khoản đang áp cho người đó; số viết kiểu Việt Nam (1.000.000 hoặc 80,5).
 */
export function parseVariableInputImport(
  sheet: HrmPayrollVariableInputSheet,
  records: readonly Record<string, unknown>[],
): VariableInputImport {
  const edits: Record<string, string> = {};
  const errors: string[] = [];
  let matched = 0;
  const columns = new Map(sheet.items.map((item) => [fold(inputColumnTitle(item)), item]));
  for (const item of sheet.items) if (!columns.has(fold(item.payItemName))) columns.set(fold(item.payItemName), item);
  records.forEach((record, index) => {
    const line = index + 2;
    const code = fold(record['Mã NV']);
    const name = fold(record['Nhân viên']);
    if (!code && !name) return;
    const row =
      (code ? sheet.rows.find((r) => fold(r.employeeCode) === code) : undefined) ??
      (name ? sheet.rows.filter((r) => fold(r.employeeName) === name) : []).find((_, __, all) => all.length === 1);
    if (!row) {
      errors.push(`Dòng ${line}: không tìm thấy nhân viên "${String(record['Nhân viên'] || record['Mã NV'])}" trong bảng nhập tháng này`);
      return;
    }
    for (const [title, raw] of Object.entries(record)) {
      const item = columns.get(fold(title));
      if (!item) continue;
      const cell = row.cells.find((c) => c.payItemId === item.payItemId);
      const text = String(raw ?? '').trim();
      if (!cell?.applicable) {
        if (text) errors.push(`Dòng ${line}: khoản "${item.payItemName}" không áp dụng cho ${row.employeeName}`);
        continue;
      }
      if (!text) {
        edits[cellKey(row.employeeId, item.payItemId)] = '';
        continue;
      }
      const value = typeof raw === 'number' ? raw : parseVnNumber(text);
      if (value === null || !Number.isFinite(value) || value < 0) {
        errors.push(`Dòng ${line}: "${text}" ở cột "${title}" không phải số hợp lệ`);
        continue;
      }
      edits[cellKey(row.employeeId, item.payItemId)] = String(Math.round(value * 10_000) / 10_000);
      matched++;
    }
  });
  return { edits, errors, matched };
}

// ---- Bảng kết quả ----

const n = (value: unknown) => {
  const x = Number(value ?? 0);
  return Number.isFinite(x) ? x : 0;
};
const r2 = (value: number) => Math.round(value * 100) / 100;

export interface PayrollResultRow {
  readonly totalId: string;
  readonly employeeId: string;
  readonly name: string;
  readonly unit: string;
  /** Công hưởng lương (công), null nếu không có số liệu (xem theo đơn vị). */
  readonly workdays: number | null;
  readonly basePay: number;
  readonly allowance: number;
  readonly overtime: number;
  readonly gross: number;
  readonly deductions: number;
  readonly net: number;
  /** Lần điều chỉnh: chênh lệch thực lĩnh so với bản chốt trước. */
  readonly delta: number | null;
  readonly paid: boolean;
}

/**
 * Dòng bảng kết quả. `baseNet`: thực lĩnh của bản chốt trước theo nhân viên (lần điều chỉnh chưa chốt tự tính chênh lệch;
 * đã chốt thì dùng `adjustment_delta` máy chủ đã lưu).
 */
export function payrollResultRows(
  totals: readonly PayrollRunTotal[],
  items: readonly HrmPayrollItem[],
  baseNet: ReadonlyMap<string, number> | null,
): PayrollResultRow[] {
  const workdays = new Map<string, number>();
  for (const item of items) {
    if (workdays.has(item.employeeId)) continue;
    const inputs = (item.calculationSnapshot?.['inputs'] ?? null) as Record<string, unknown> | null;
    if (inputs && inputs['WORKDAY_UNITS'] !== undefined) workdays.set(item.employeeId, n(inputs['WORKDAY_UNITS']));
  }
  return totals.map((t) => {
    const gross = n(t.gross_salary);
    const allowance = n(t.total_allowance);
    const overtime = n(t.total_ot_pay);
    const net = n(t.net_salary);
    const stored = t.adjustment_delta?.netSalary;
    const delta = baseNet ? (stored !== undefined && stored !== null ? n(stored) : r2(net - (baseNet.get(t.employee_id) ?? 0))) : null;
    return {
      totalId: t.id,
      employeeId: t.employee_id,
      name: t.full_name,
      unit: t.department_name ?? '',
      workdays: workdays.has(t.employee_id) ? (workdays.get(t.employee_id) ?? null) : null,
      basePay: r2(gross - allowance - overtime),
      allowance,
      overtime,
      gross,
      deductions: r2(n(t.total_statutory_deductions) + n(t.personal_income_tax) + n(t.advance_deductions) + n(t.other_deductions)),
      net,
      delta,
      paid: t.payment_status === 'PAID',
    };
  });
}

/** Người còn phải ghi nhận chi trả: chưa trả; lần điều chỉnh chỉ người có chênh lệch. */
export function payableRows(rows: readonly PayrollResultRow[], adjustment: boolean): PayrollResultRow[] {
  return rows.filter((r) => !r.paid && (!adjustment || (r.delta ?? 0) !== 0));
}

// ---- Diễn giải ----

export const PAYROLL_ITEM_TYPE_LABELS: Readonly<Record<string, string>> = {
  EARNING: 'Thu nhập',
  ALLOWANCE: 'Phụ cấp',
  OVERTIME: 'Làm thêm',
  STATUTORY_DEDUCTION: 'Bảo hiểm',
  TAX_DEDUCTION: 'Thuế TNCN',
  ADVANCE_DEDUCTION: 'Thu hồi tạm ứng',
  OTHER_DEDUCTION: 'Khấu trừ khác',
  NET_PAY: 'Thực lĩnh',
};

export const isDeductionType = (type: string) => type.includes('DEDUCTION');

export interface ExplainedItem {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly amount: number;
  readonly manual: boolean;
  /** Cách tính bằng lời (chính sách) hoặc công thức (công thức cũ). */
  readonly explanation: string | null;
  /** Nguồn chính sách theo đoạn ngày: "01/12–15/12: Toàn công ty · Chính sách chung (bản 1)". */
  readonly sources: readonly string[];
  readonly item: HrmPayrollItem;
}

const vnDate = (iso: unknown) =>
  typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : '';

/** Các khoản của một nhân viên, thu nhập trước, khấu trừ sau, thực lĩnh cuối. */
export function explainItems(items: readonly HrmPayrollItem[], employeeId: string): ExplainedItem[] {
  const order = (type: string) => (type === 'NET_PAY' ? 2 : isDeductionType(type) ? 1 : 0);
  return items
    .filter((i) => i.employeeId === employeeId)
    .map((i) => {
      const snap = (i.calculationSnapshot ?? {}) as Record<string, unknown>;
      const explanation =
        typeof snap['explanation'] === 'string' && snap['explanation']
          ? (snap['explanation'] as string)
          : typeof snap['formula'] === 'string' && snap['formula']
            ? `Công thức: ${snap['formula'] as string}`
            : null;
      const sources = Array.isArray(snap['policySources'])
        ? (snap['policySources'] as Record<string, unknown>[]).map((s) => {
            const range = s['from'] ? `${vnDate(s['from'])}–${vnDate(s['to'])}: ` : '';
            const version = s['versionNo'] ? ` (bản ${String(s['versionNo'])})` : '';
            return `${range}${String(s['scopeLabel'] ?? '')}${s['policyName'] ? ` · ${String(s['policyName'])}` : ''}${version}`;
          })
        : [];
      return {
        id: i.id,
        name: i.description || PAYROLL_ITEM_TYPE_LABELS[i.itemType] || i.itemCode,
        type: i.itemType,
        amount: i.amount,
        manual: i.sourceType === 'MANUAL_ADJUSTMENT',
        explanation: i.sourceType === 'MANUAL_ADJUSTMENT' ? 'Điều chỉnh tay' : i.sourceType === 'LEAVE_RECOVERY' ? 'Thu hồi phép dùng vượt' : explanation,
        sources,
        item: i,
      };
    })
    .sort((a, b) => order(a.type) - order(b.type));
}

export interface SnapshotSegment {
  readonly from: string;
  readonly to: string;
  readonly position: string | null;
  readonly unit: string | null;
}

/** Đoạn ngày của kỳ (đổi lương / chính sách / chức vụ giữa kỳ) lưu trong snapshot của khoản. */
export function snapshotSegments(items: readonly HrmPayrollItem[], employeeId: string): SnapshotSegment[] {
  for (const item of items) {
    if (item.employeeId !== employeeId) continue;
    const segments = (item.calculationSnapshot ?? {})['segments'];
    if (Array.isArray(segments) && segments.length)
      return (segments as Record<string, unknown>[]).map((s) => ({
        from: String(s['from'] ?? ''),
        to: String(s['to'] ?? ''),
        position: (s['positionName'] as string | null) ?? null,
        unit: (s['unitName'] as string | null) ?? null,
      }));
  }
  return [];
}

/** Số liệu công đã dùng để tính (biến hệ thống trong snapshot), đã đổi sang tiếng Việt. */
const INPUT_FACTS: readonly [string, string, 'minutes' | 'number' | 'money'][] = [
  ['WORKDAY_UNITS', 'Công hưởng lương', 'number'],
  ['STANDARD_WORKDAYS', 'Công chuẩn', 'number'],
  ['PAID_MINUTES', 'Giờ hưởng lương', 'minutes'],
  ['WORKED_MINUTES', 'Giờ làm thực tế', 'minutes'],
  ['OT_MINUTES', 'Giờ tăng ca', 'minutes'],
  ['LATE_TIMES', 'Số lần đi muộn', 'number'],
  ['UNPAID_LEAVE_DAYS', 'Ngày nghỉ không lương', 'number'],
  ['ANNUAL_LEAVE_DAYS', 'Ngày nghỉ phép năm', 'number'],
  ['BASE_SALARY', 'Lương theo hồ sơ (bình quân kỳ)', 'money'],
  ['TRIP_ALLOWANCE_AMOUNT', 'Công tác phí', 'money'],
  ['ADVANCE_DUE', 'Thu hồi tạm ứng', 'money'],
];

export function snapshotFacts(items: readonly HrmPayrollItem[], employeeId: string): { label: string; value: string }[] {
  const inputs = items.find((i) => i.employeeId === employeeId && i.calculationSnapshot?.['inputs'])?.calculationSnapshot?.[
    'inputs'
  ] as Record<string, unknown> | undefined;
  if (!inputs) return [];
  return INPUT_FACTS.filter(([key]) => inputs[key] !== undefined && inputs[key] !== null).map(([key, label, kind]) => {
    const value = n(inputs[key]);
    const text =
      kind === 'minutes'
        ? `${(Math.round((value / 60) * 100) / 100).toLocaleString('vi-VN')} giờ`
        : kind === 'money'
          ? `${value.toLocaleString('vi-VN')} đ`
          : value.toLocaleString('vi-VN');
    return { label, value: text };
  });
}

/** Thông báo lỗi từ API, kèm danh sách lỗi từng nhân viên nếu có (`errors` của lỗi gộp khi tính lương). */
export function apiErrorDetail(error: unknown, fallback: string): { message: string; details: string[] } {
  const message = error instanceof Error && error.message ? error.message : fallback;
  const body = (error as { body?: { errors?: unknown } } | null)?.body;
  const details = Array.isArray(body?.errors)
    ? (body.errors as { message?: unknown }[]).map((e) => String(e?.message ?? '')).filter(Boolean)
    : [];
  return { message: details.length > 1 ? `Không tính được lương cho ${details.length} nhân viên:` : message, details: details.length > 1 ? details : [] };
}
