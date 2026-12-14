import { formatRequestPeriod } from '../../request-time-format';
import { leaveGroupSummary, isLeaveGroupFollower } from '../../leave-group-view';
import { otPeriodCompact } from '../../ot-request-view';
import { reasonColumns, type Raw, type Source } from './approvals-model';

/** Một đơn trong danh sách "Trong phạm vi xem": chỉ đọc, không có thao tác duyệt. */
export interface ScopeRow {
  readonly key: string;
  readonly kind: string;
  readonly kindLabel: string;
  readonly employeeName: string;
  readonly department: string;
  readonly period: string;
  readonly reason: string;
  readonly description: string;
  readonly status: string;
  readonly created: string;
}

export interface ScopePerson {
  readonly name: string;
  readonly department: string;
}

/** Gộp các danh sách đơn (mỗi loại một danh sách) thành các dòng, mới nhất trước. Đơn rút/hủy ẩn như ở màn duyệt. */
export function buildScopeRows(
  lists: readonly { readonly source: Source; readonly items: readonly Raw[] }[],
  people: ReadonlyMap<string, ScopePerson>,
): ScopeRow[] {
  const text = (value: unknown) => (typeof value === 'string' && value ? value : '');
  return lists
    .flatMap(({ source, items }) =>
      items
        .filter((r) => !isLeaveGroupFollower(r) && r.status !== 'CANCELLED')
        .map((r): ScopeRow => {
          const employeeId = r.employeeId || r.employee_id || '';
          const person = people.get(employeeId);
          const group = source.kind === 'LEAVE' ? leaveGroupSummary(r) : null;
          const otPeriod = source.kind === 'OT' ? otPeriodCompact(r) : null;
          const columns = reasonColumns(source.kind, r);
          return {
            key: `${source.kind}:${r.id}`,
            kind: source.kind,
            kindLabel: source.label,
            employeeName: text(r.employee_name) || text(r.employeeName) || person?.name || employeeId || '—',
            department: person?.department ?? '',
            period: group ? group.periods.join('\n') : otPeriod ? otPeriod.lines.join('\n') : formatRequestPeriod(r),
            reason: columns.reasonLabel,
            description: columns.descriptionText,
            status: r.status,
            created: r.createdAt || r.created_at || '',
          };
        }),
    )
    .sort((a, b) => (Date.parse(b.created) || 0) - (Date.parse(a.created) || 0));
}

export interface ScopeFilter {
  readonly search: string;
  readonly kind: string;
  readonly status: string;
  readonly department: string;
}

export const EMPTY_SCOPE_FILTER: ScopeFilter = { search: '', kind: '', status: '', department: '' };

const fold = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();

/** Lọc danh sách đơn: từ khoá (tên, phòng ban, lý do; không phân biệt dấu), loại đơn, trạng thái, phòng ban. */
export function filterScopeRows(rows: readonly ScopeRow[], filter: ScopeFilter): ScopeRow[] {
  const needle = fold(filter.search.trim());
  return rows.filter((row) => {
    if (filter.kind && row.kind !== filter.kind) return false;
    if (filter.status && row.status !== filter.status) return false;
    if (filter.department && row.department !== filter.department) return false;
    if (!needle) return true;
    return fold(`${row.employeeName} ${row.department} ${row.reason} ${row.description}`).includes(needle);
  });
}
