import type { HrmSalaryColumnDef, HrmSalaryTableAllowance, HrmSalaryTableRow } from '@enterprise-platform/contracts-hrm';
import { formatDateVn } from './personnel-decision-rules';
import type { SortValue } from './my-leave-model';

/**
 * Mô hình dữ liệu của lưới "Mức lương nhân viên": dựng cột (cột cố định + cột theo mẫu), lọc, sắp xếp, tổng và dòng xuất Excel.
 * Thuần hàm, không phụ thuộc giao diện.
 */

export const SALARY_TYPE_SHORT: Record<string, string> = { GROSS: 'Gross', NET: 'Net' };

export const EMPLOYMENT_STATUS_LABELS: Record<string, string> = {
  PROBATION: 'Thử việc',
  OFFICIAL: 'Chính thức',
  ON_LEAVE: 'Tạm nghỉ',
  RESIGNED: 'Đã nghỉ việc',
  TERMINATED: 'Chấm dứt hợp đồng',
};

export interface GridColumn {
  readonly id: string;
  readonly label: string;
  /** Tiêu đề nhóm gộp phía trên; các cột liền nhau cùng nhóm được gộp. */
  readonly group: string;
  readonly width: number;
  readonly align?: 'right';
  readonly sort: (row: HrmSalaryTableRow) => SortValue;
  /** Giá trị dạng chữ (hiển thị mặc định, xuất Excel khi không có `number`). */
  readonly text: (row: HrmSalaryTableRow) => string;
  /** Giá trị số (cột tiền / số): dùng cho dòng tổng và Excel. */
  readonly number?: (row: HrmSalaryTableRow) => number | null;
  /** Dòng tổng cộng giá trị số của cột. */
  readonly total?: boolean;
  /** Cột tính bằng công thức (chỉ đọc). */
  readonly formula?: boolean;
  /** Cột sửa được ngay trên bảng. */
  readonly edit?: { readonly kind: 'base' } | { readonly kind: 'allowance'; readonly payItemId: string };
  /** Từ khoá cột của mẫu (cột theo mẫu). */
  readonly key?: string;
  /** Không cho ẩn (cột Nhân viên). */
  readonly pinned?: boolean;
  readonly sticky?: boolean;
  readonly source?: HrmSalaryColumnDef['source'];
}

/** Số hiển thị của một ô phụ cấp: số hàng tháng, hoặc đơn giá khi tính theo công, giờ, KPI. */
export function allowanceValue(a: HrmSalaryTableAllowance | undefined): number | null {
  if (!a) return null;
  return a.monthlyAmount ?? a.rate;
}

const UNIT: Record<string, string> = {
  PER_WORKDAY: '/công',
  PER_HOUR: '/giờ',
  KPI: 'x KPI',
  ATTENDANCE_RULE: 'có điều kiện',
  ACTUAL_INPUT: 'nhập mỗi kỳ',
  FORMULA: 'công thức',
};
/** Hậu tố giải thích số của ô phụ cấp ("/công"); rỗng khi là số cố định theo tháng. */
export function allowanceUnit(a: HrmSalaryTableAllowance | undefined): string {
  if (!a) return '';
  if (a.method === 'PERCENT') return a.percent !== null ? `${a.percent}% lương` : '';
  return UNIT[a.method] ?? '';
}

const num = (n: number | null | undefined): SortValue => (n === null || n === undefined ? null : n);

export const grid = (n: number | null | undefined): string => (n === null || n === undefined ? '' : n.toLocaleString('vi-VN'));

/** Dựng toàn bộ cột của lưới theo mẫu cột. Cột theo tháng (chưa dùng ở bảng này) bị bỏ qua. */
export function buildGridColumns(columns: readonly HrmSalaryColumnDef[]): GridColumn[] {
  const dept: GridColumn = { id: 'dept', label: 'Phòng ban', group: 'Nhân viên', width: 140, sort: (r) => r.departmentName ?? '', text: (r) => r.departmentName ?? '' };
  const position: GridColumn = { id: 'position', label: 'Chức danh', group: 'Nhân viên', width: 140, sort: (r) => r.positionName ?? '', text: (r) => r.positionName ?? '' };
  const type: GridColumn = {
    id: 'type', label: 'Loại lương', group: 'Lương', width: 90,
    sort: (r) => r.current?.salaryType ?? '', text: (r) => (r.current ? (SALARY_TYPE_SHORT[r.current.salaryType] ?? r.current.salaryType) : ''),
  };
  const configured = columns
    .filter((c) => c.scope === 'EMPLOYEE')
    .map((c): GridColumn => {
      const isBase = c.kind === 'SYSTEM' && c.source === 'BASE_SALARY';
      const value = (r: HrmSalaryTableRow): number | null =>
        c.kind === 'INPUT' ? allowanceValue(r.allowances.find((a) => a.payItemId === c.payItemId)) : (r.values[c.key] ?? null);
      return {
        id: `col:${c.key}`, key: c.key, label: c.title, group: c.group, width: c.source === 'DEPENDENT_COUNT' ? 100 : 130, align: 'right',
        sort: (r) => num(value(r)), number: value, text: (r) => grid(value(r)),
        total: true, formula: c.kind === 'FORMULA', source: c.source, sticky: isBase,
        edit: isBase ? { kind: 'base' } : c.kind === 'INPUT' && c.payItemId ? { kind: 'allowance', payItemId: c.payItemId } : undefined,
      };
    });
  return [
    { id: 'name', label: 'Nhân viên', group: 'Nhân viên', width: 210, pinned: true, sticky: true, sort: (r) => r.fullName, text: (r) => r.fullName },
    dept,
    position,
    type,
    ...configured,
    {
      id: 'from', label: 'Hiệu lực từ', group: 'Hiệu lực', width: 110,
      sort: (r) => r.current?.effectiveFrom ?? null, text: (r) => (r.current ? formatDateVn(r.current.effectiveFrom) : ''),
    },
    {
      id: 'upcoming', label: 'Thay đổi sắp tới', group: 'Hiệu lực', width: 190,
      sort: (r) => r.upcoming?.effectiveFrom ?? null,
      text: (r) => (r.upcoming ? `${grid(r.upcoming.baseSalary)} từ ${formatDateVn(r.upcoming.effectiveFrom)}` : ''),
    },
    {
      id: 'updated', label: 'Cập nhật gần nhất', group: 'Hiệu lực', width: 130,
      sort: (r) => r.lastChangedAt, text: (r) => (r.lastChangedAt ? formatDateVn(r.lastChangedAt.slice(0, 10)) : ''),
    },
  ];
}

/** Nhóm gộp phía trên: các cột liền nhau cùng tên nhóm thành một ô. */
export function groupSpans(columns: readonly { group: string }[]): { group: string; span: number }[] {
  const out: { group: string; span: number }[] = [];
  for (const c of columns) {
    const last = out[out.length - 1];
    if (last && last.group === c.group) last.span += 1;
    else out.push({ group: c.group, span: 1 });
  }
  return out;
}

// ---- Lọc ----

export interface SalaryFilters {
  readonly search: string;
  readonly unitId: string;
  readonly position: string;
  readonly salaryType: string;
  /** `ACTIVE` = đang làm việc (chưa nghỉ), `ALL`, hoặc một trạng thái. */
  readonly status: string;
}

export const DEFAULT_SALARY_FILTERS: SalaryFilters = { search: '', unitId: '', position: '', salaryType: '', status: 'ACTIVE' };

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/đ/g, 'd');

export function filterSalaryRows(rows: readonly HrmSalaryTableRow[], f: SalaryFilters): HrmSalaryTableRow[] {
  const q = fold(f.search.trim());
  return rows.filter((r) => {
    if (q && !fold(r.fullName).includes(q) && !fold(r.employeeCode ?? '').includes(q)) return false;
    if (f.unitId && r.departmentId !== f.unitId) return false;
    if (f.position && (r.positionName ?? '') !== f.position) return false;
    if (f.salaryType && (r.current?.salaryType ?? 'NONE') !== f.salaryType) return false;
    if (f.status === 'ACTIVE') return !['RESIGNED', 'TERMINATED'].includes(r.employmentStatus ?? '');
    if (f.status && f.status !== 'ALL') return r.employmentStatus === f.status;
    return true;
  });
}

// ---- Sắp xếp và tổng ----

export interface GridSort {
  readonly id: string;
  readonly direction: 'asc' | 'desc';
}

export function sortSalaryRows(rows: readonly HrmSalaryTableRow[], columns: readonly GridColumn[], sort: GridSort | null): HrmSalaryTableRow[] {
  const col = sort ? columns.find((c) => c.id === sort.id) : undefined;
  if (!sort || !col) return [...rows];
  const dir = sort.direction === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = col.sort(a);
    const y = col.sort(b);
    if (x === null || x === '') return y === null || y === '' ? 0 : 1; // ô trống luôn xuống cuối
    if (y === null || y === '') return -1;
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'vi', { numeric: true });
    return c * dir || a.fullName.localeCompare(b.fullName, 'vi');
  });
}

/** Tổng từng cột số (id cột → tổng) trên các dòng đang lọc. */
export function salaryTotals(rows: readonly HrmSalaryTableRow[], columns: readonly GridColumn[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of columns)
    if (c.total && c.number) out[c.id] = rows.reduce((sum, r) => sum + (c.number?.(r) ?? 0), 0);
  return out;
}

// ---- Xuất Excel: đúng cột đang hiển thị, kèm dòng tổng ----

export function salaryExportRows(rows: readonly HrmSalaryTableRow[], columns: readonly GridColumn[]): (string | number)[][] {
  const header = columns.map((c) => c.label);
  const body = rows.map((r) =>
    columns.map((c) => {
      if (c.id === 'name') return r.employeeCode ? `${r.fullName} (${r.employeeCode})` : r.fullName;
      const n = c.number?.(r);
      return n !== null && n !== undefined ? n : c.text(r);
    }),
  );
  const totals = salaryTotals(rows, columns);
  const foot = columns.map((c, i) => (i === 0 ? `Tổng (${rows.length} nhân viên)` : c.id in totals ? totals[c.id] : ''));
  return [header, ...body, foot];
}

// ---- Cột ẩn / hiện ----

export const HIDDEN_COLUMNS_KEY = 'hrm.salaryTable.hidden.v1';

export function readHiddenColumns(storage: Pick<Storage, 'getItem'> | null): string[] {
  try {
    const parsed = JSON.parse(storage?.getItem(HIDDEN_COLUMNS_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Danh sách phòng ban và chức danh (đã loại trùng) để lọc. */
export function positionOptions(rows: readonly HrmSalaryTableRow[]): string[] {
  return [...new Set(rows.map((r) => r.positionName).filter((x): x is string => Boolean(x)))].sort((a, b) => a.localeCompare(b, 'vi'));
}

/** Ngày mặc định áp dụng cho số nhập trong bảng: hôm nay. */
export const defaultEffectiveDate = (today: string) => today;
