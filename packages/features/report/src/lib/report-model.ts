import {
  REPORT_CATEGORIES,
  type ReportBlock,
  type ReportBlockKind,
  type ReportQuery,
  type ReportResult,
  type ReportResultColumn,
  type ReportSourceDescriptor,
  type ReportSourceModule,
  type ReportSummary,
} from '@enterprise-platform/contracts-report';

/** Phân hệ của nguồn suy từ tiền tố khoá (`hrm.trips` → `hrm`). */
export function moduleOf(sourceKey: string): ReportSourceModule {
  return sourceKey.split('.')[0] as ReportSourceModule;
}

/** Đơn vị đã chọn cùng mọi đơn vị con. */
export function expandUnits(selected: readonly string[], units: readonly { id: string; parentId: string | null }[]): string[] {
  const children = new Map<string, string[]>();
  for (const unit of units) {
    if (!unit.parentId) continue;
    children.set(unit.parentId, [...(children.get(unit.parentId) ?? []), unit.id]);
  }
  const result = new Set<string>();
  const stack = [...selected];
  while (stack.length) {
    const id = stack.pop() as string;
    if (result.has(id)) continue;
    result.add(id);
    stack.push(...(children.get(id) ?? []));
  }
  return [...result];
}

export interface PageFilters {
  readonly period: { from?: string; to?: string };
  /** Đơn vị đã gồm đơn vị con. */
  readonly unitIds: readonly string[];
  readonly person?: { readonly userId: string; readonly employeeId: string | null };
}

/** Ghép bộ lọc chung của trang vào câu hỏi của khối, theo đúng bộ lọc nguồn nhận. */
export function withPageFilters(query: ReportQuery, page: PageFilters, source?: ReportSourceDescriptor): ReportQuery {
  const accepts = source?.pageFilters;
  const personId = page.person ? (accepts?.person === 'user' ? page.person.userId : page.person.employeeId) : undefined;
  return {
    ...query,
    ...(accepts?.period && (page.period.from || page.period.to) ? { period: page.period } : {}),
    ...(accepts?.unit && page.unitIds.length ? { unitIds: page.unitIds } : {}),
    ...(accepts?.person && page.person ? { personIds: personId ? [personId] : ['00000000-0000-0000-0000-000000000000'] } : {}),
  };
}

const numberFormat = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 });
const moneyFormat = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 0 });

/** Giá trị một ô để hiện và xuất: danh mục ra nhãn, có/không, số theo kiểu Việt Nam (10.000), ngày dd/mm/yyyy. */
export function formatCell(value: unknown, column: Pick<ReportResultColumn, 'type' | 'options'>): string {
  if (value === null || value === undefined || value === '') return '';
  switch (column.type) {
    case 'enum':
      return column.options?.find((o) => o.value === String(value))?.label ?? String(value);
    case 'bool':
      return value === true || value === 'true' ? 'Có' : 'Không';
    case 'number':
      return typeof value === 'number' ? numberFormat.format(value) : String(value);
    case 'money':
      return typeof value === 'number' ? moneyFormat.format(value) : String(value);
    case 'date': {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
      return m ? `${m[3]}/${m[2]}/${m[1]}` : String(value);
    }
    case 'datetime': {
      const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}:\d{2})$/.exec(String(value));
      return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}` : String(value);
    }
    default:
      return String(value);
  }
}

/** Bảng để xuất Excel: dòng tiêu đề rồi các dòng giá trị (số giữ là số để cộng được trong Excel). */
export function exportRows(result: ReportResult): unknown[][] {
  return [
    result.columns.map((c) => c.label),
    ...result.rows.map((row) =>
      row.map((value, i) => {
        const column = result.columns[i];
        if ((column.type === 'number' || column.type === 'money') && typeof value === 'number') return value;
        return formatCell(value, column);
      }),
    ),
  ];
}

/** Cặp nhãn – giá trị cho biểu đồ: cột nhóm (ghép nếu nhiều) và chỉ số đầu tiên. */
export function chartSlices(result: ReportResult): { label: string; value: number }[] {
  const measure = result.columns.findIndex((c) => /^m\d+$/.test(c.key));
  if (measure < 0) return [];
  return result.rows.map((row) => ({
    label:
      row
        .slice(0, measure)
        .map((v, i) => formatCell(v, result.columns[i]))
        .filter(Boolean)
        .join(' · ') || '(trống)',
    value: typeof row[measure] === 'number' ? (row[measure] as number) : Number(row[measure]) || 0,
  }));
}

/** Câu hỏi mặc định khi đổi kiểu hiển thị hoặc nguồn: giữ được gì thì giữ. */
export function defaultQuery(kind: ReportBlockKind, source: ReportSourceDescriptor | undefined, previous?: ReportQuery): ReportQuery {
  const usable = (source?.fields ?? []).filter((f) => !f.locked);
  const filters = previous?.filters ?? [];
  if (kind === 'kpi') return { measures: previous?.measures?.slice(0, 1) ?? [{ agg: 'count' }], filters };
  if (kind === 'bar' || kind === 'donut') {
    const group = previous?.groupBy?.[0] ?? usable.find((f) => f.type === 'enum' || f.type === 'text')?.key;
    return { groupBy: group ? [group] : [], measures: previous?.measures?.slice(0, 1) ?? [{ agg: 'count' }], filters };
  }
  if (previous?.columns?.length || previous?.measures?.length) return { ...previous, filters };
  return { columns: usable.slice(0, 6).map((f) => f.key), filters };
}

let seq = 0;
export function newBlockId(): string {
  seq += 1;
  return `b${Date.now().toString(36)}${seq}`;
}

export function newBlock(kind: ReportBlockKind, source: ReportSourceDescriptor | undefined): ReportBlock {
  return {
    id: newBlockId(),
    title: source ? source.label : 'Khối mới',
    kind,
    source: source?.key ?? '',
    query: defaultQuery(kind, source),
  };
}

export type ReportNav = 'all' | 'pinned' | 'mine' | 'shared' | 'templates' | (typeof REPORT_CATEGORIES)[number]['key'];

/** Lọc danh sách báo cáo theo mục bên trái và ô tìm (không dấu). */
export function filterReports(reports: readonly ReportSummary[], nav: ReportNav, search: string): ReportSummary[] {
  const needle = plain(search.trim());
  return reports.filter((r) => {
    const inNav =
      nav === 'all'
        ? true
        : nav === 'pinned'
          ? r.pinned
          : nav === 'mine'
            ? r.mine
            : nav === 'shared'
              ? !r.mine && !r.isTemplate
              : nav === 'templates'
                ? r.isTemplate
                : r.category === nav;
    return inNav && (!needle || plain(`${r.name} ${r.description} ${r.ownerName}`).includes(needle));
  });
}

export function plain(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}
