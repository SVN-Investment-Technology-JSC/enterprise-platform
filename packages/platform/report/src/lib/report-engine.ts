import {
  REPORT_AGGREGATE_LABELS,
  REPORT_MAX_ROWS,
  type ReportAggregate,
  type ReportCategory,
  type ReportFieldDescriptor,
  type ReportFieldType,
  type ReportFilter,
  type ReportQuery,
  type ReportResult,
  type ReportResultColumn,
  type ReportSourceDescriptor,
  type ReportSourceModule,
} from '@enterprise-platform/contracts-report';

/** Một trường của nguồn: `sql` là biểu thức trên các bảng ở `from` (do phân hệ viết, không bao giờ lấy từ người dùng). */
export interface ReportSourceField {
  readonly key: string;
  readonly label: string;
  readonly type: ReportFieldType;
  readonly sql: string;
  readonly options?: ReportFieldDescriptor['options'];
  /** Cần MỘT trong các quyền này mới thấy giá trị (ví dụ số tiền). Vắng = ai dùng được nguồn đều thấy. */
  readonly requires?: readonly string[];
  readonly lockedReason?: string;
  /**
   * Giá trị SQL là mã người dùng hoặc mã đơn vị; phân hệ đổi thành tên sau khi chạy (`applyReportLookups`). Không lọc được
   * theo trường này (dùng bộ lọc Đơn vị / Nhân viên của trang).
   */
  readonly lookup?: 'user' | 'unit';
}

/** Định nghĩa nguồn ở phía phân hệ. */
export interface ReportSourceDefinition {
  readonly key: string;
  readonly module: ReportSourceModule;
  readonly category: ReportCategory;
  readonly label: string;
  readonly description: string;
  /** Phần `FROM ... JOIN ...` (không có WHERE). */
  readonly from: string;
  readonly fields: readonly ReportSourceField[];
  /** Kỳ của trang: dữ liệu có [fromSql, toSql] giao với kỳ (toSql vắng = một ngày). */
  readonly period?: { readonly label: string; readonly fromSql: string; readonly toSql?: string };
  readonly unitSql?: string;
  readonly personSql?: string;
  readonly personKind?: 'employee' | 'user';
}

/** Phạm vi dữ liệu người xem, do phân hệ tính theo đúng luật quyền của màn gốc. */
export interface ReportRunContext {
  /** Quyền hiệu lực của người xem (đã bung bao hàm). */
  readonly permissions: readonly string[];
  /** Điều kiện giới hạn dòng; `param(v)` trả `$n` cho giá trị. Trả `TRUE` khi xem được tất cả. */
  readonly scope: (param: (value: unknown) => string) => string;
  /** Mô tả phạm vi để hiện cho người xem. */
  readonly scopeLabel: string;
}

export class ReportQueryError extends Error {
  readonly status = 400;
  readonly code = 'REPORT_QUERY_INVALID';
}

export interface Queryable {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

const NUMERIC: ReadonlySet<ReportFieldType> = new Set(['number', 'money']);
const ORDERED: ReadonlySet<ReportFieldType> = new Set(['number', 'money', 'date', 'datetime']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function canSee(field: ReportSourceField, permissions: readonly string[]): boolean {
  if (!field.requires?.length) return true;
  if (permissions.includes('tenant.manage')) return true;
  return field.requires.some((p) => permissions.includes(p));
}

/** Danh mục nguồn gửi cho giao diện: trường người xem không có quyền bị đánh dấu khoá. */
export function describeReportSource(def: ReportSourceDefinition, permissions: readonly string[]): ReportSourceDescriptor {
  return {
    key: def.key,
    module: def.module,
    category: def.category,
    label: def.label,
    description: def.description,
    fields: def.fields.map((f) => ({
      key: f.key,
      label: f.label,
      type: f.type,
      ...(f.options ? { options: f.options } : {}),
      ...(f.lookup ? { filterable: false } : {}),
      ...(canSee(f, permissions) ? {} : { locked: true, lockedReason: f.lockedReason ?? 'Bạn không có quyền xem trường này' }),
    })),
    pageFilters: {
      ...(def.period ? { period: def.period.label } : {}),
      ...(def.unitSql ? { unit: true } : {}),
      ...(def.personSql ? { person: def.personKind ?? 'employee' } : {}),
    },
  };
}

/** Biểu thức trả về của một trường: ngày đưa về chuỗi để không lệch múi giờ. */
function output(field: ReportSourceField): string {
  if (field.type === 'date') return `to_char((${field.sql})::date, 'YYYY-MM-DD')`;
  if (field.type === 'datetime') return `to_char((${field.sql}) AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI')`;
  return `(${field.sql})`;
}

function measureLabel(agg: ReportAggregate, field?: ReportSourceField, label?: string): string {
  if (label?.trim()) return label.trim().slice(0, 120);
  if (agg === 'count' && !field) return 'Số dòng';
  return `${REPORT_AGGREGATE_LABELS[agg]} ${field?.label.toLowerCase() ?? ''}`.trim();
}

function text(value: unknown, what: string): string {
  if (typeof value !== 'string' && typeof value !== 'number') throw new ReportQueryError(`Giá trị lọc của "${what}" không hợp lệ.`);
  const s = String(value);
  if (s.length > 500) throw new ReportQueryError(`Giá trị lọc của "${what}" quá dài.`);
  return s;
}

function typed(field: ReportSourceField, value: unknown): unknown {
  if (NUMERIC.has(field.type)) {
    const n = typeof value === 'number' ? value : Number(String(value).replace(/\./g, '').replace(',', '.'));
    if (!Number.isFinite(n)) throw new ReportQueryError(`"${field.label}" cần giá trị số.`);
    return n;
  }
  if (field.type === 'date' || field.type === 'datetime') {
    const s = text(value, field.label);
    if (!DATE_RE.test(s)) throw new ReportQueryError(`"${field.label}" cần ngày dạng YYYY-MM-DD.`);
    return s;
  }
  if (field.type === 'bool') {
    if (value === true || value === 'true') return true;
    if (value === false || value === 'false') return false;
    throw new ReportQueryError(`"${field.label}" cần giá trị có/không.`);
  }
  return text(value, field.label);
}

function cast(field: ReportSourceField): string {
  if (NUMERIC.has(field.type)) return 'numeric';
  if (field.type === 'date' || field.type === 'datetime') return 'date';
  if (field.type === 'bool') return 'boolean';
  return 'text';
}

function filterSql(field: ReportSourceField, filter: ReportFilter, param: (v: unknown) => string): string {
  const expr = field.type === 'datetime' ? `((${field.sql}) AT TIME ZONE 'Asia/Ho_Chi_Minh')::date` : `(${field.sql})`;
  const c = cast(field);
  switch (filter.op) {
    case 'empty':
      return `(${expr} IS NULL OR (${expr})::text = '')`;
    case 'not_empty':
      return `(${expr} IS NOT NULL AND (${expr})::text <> '')`;
    case 'eq':
      return `${expr}::${c} = ${param(typed(field, filter.value))}::${c}`;
    case 'neq':
      return `${expr}::${c} IS DISTINCT FROM ${param(typed(field, filter.value))}::${c}`;
    case 'in':
    case 'not_in': {
      const list = Array.isArray(filter.value) ? filter.value : [filter.value];
      if (!list.length || list.length > 200) throw new ReportQueryError(`Danh sách lọc của "${field.label}" phải có 1–200 giá trị.`);
      const values = list.map((v) => typed(field, v));
      const sql = `${expr}::${c} = ANY(${param(values)}::${c}[])`;
      return filter.op === 'in' ? sql : `NOT COALESCE(${sql}, false)`;
    }
    case 'contains': {
      const needle = text(filter.value, field.label).replace(/[\\%_]/g, (m) => `\\${m}`);
      return `(${expr})::text ILIKE '%' || ${param(needle)} || '%'`;
    }
    case 'gte':
    case 'lte':
      if (!ORDERED.has(field.type)) throw new ReportQueryError(`"${field.label}" không lọc theo khoảng được.`);
      return `${expr}::${c} ${filter.op === 'gte' ? '>=' : '<='} ${param(typed(field, filter.value))}::${c}`;
    default:
      throw new ReportQueryError('Điều kiện lọc không hợp lệ.');
  }
}

export interface BuiltReportQuery {
  readonly text: string;
  readonly values: unknown[];
  readonly columns: ReportResultColumn[];
  readonly limit: number;
}

/** Dựng câu SQL từ câu hỏi của người dùng. Mọi định danh lấy từ định nghĩa nguồn; giá trị luôn là tham số. */
export function buildReportQuery(def: ReportSourceDefinition, query: ReportQuery, ctx: ReportRunContext): BuiltReportQuery {
  const values: unknown[] = [];
  const param = (value: unknown) => {
    values.push(value);
    return `$${values.length}`;
  };
  const byKey = new Map(def.fields.map((f) => [f.key, f]));
  const field = (key: unknown, purpose: string): ReportSourceField => {
    const f = typeof key === 'string' ? byKey.get(key) : undefined;
    if (!f) throw new ReportQueryError(`Trường "${String(key)}" không có trong nguồn "${def.label}".`);
    if (!canSee(f, ctx.permissions)) throw new ReportQueryError(`Bạn không có quyền ${purpose} trường "${f.label}".`);
    return f;
  };

  const where: string[] = [`(${ctx.scope(param)})`];
  for (const filter of query.filters ?? []) {
    const f = field(filter.field, 'lọc theo');
    if (f.lookup) throw new ReportQueryError(`Lọc "${f.label}" bằng bộ lọc ${f.lookup === 'unit' ? 'Đơn vị' : 'Nhân viên'} của trang.`);
    where.push(filterSql(f, filter, param));
  }
  if (def.period && (query.period?.from || query.period?.to)) {
    const from = query.period.from;
    const to = query.period.to;
    if ((from && !DATE_RE.test(from)) || (to && !DATE_RE.test(to))) throw new ReportQueryError('Kỳ báo cáo không hợp lệ.');
    const start = `(${def.period.fromSql})::date`;
    const end = `(${def.period.toSql ?? def.period.fromSql})::date`;
    if (to) where.push(`${start} <= ${param(to)}::date`);
    if (from) where.push(`COALESCE(${end}, ${start}) >= ${param(from)}::date`);
  }
  if (def.unitSql && query.unitIds?.length) {
    if (query.unitIds.length > 500) throw new ReportQueryError('Chọn quá nhiều đơn vị.');
    where.push(`(${def.unitSql})::text = ANY(${param(query.unitIds.map(String))}::text[])`);
  }
  if (def.personSql && query.personIds?.length) {
    if (query.personIds.length > 500) throw new ReportQueryError('Chọn quá nhiều nhân viên.');
    where.push(`(${def.personSql})::text = ANY(${param(query.personIds.map(String))}::text[])`);
  }

  const limit = Math.min(Math.max(Math.trunc(Number(query.limit) || 1000), 1), REPORT_MAX_ROWS);
  const columns: ReportResultColumn[] = [];
  const select: string[] = [];
  const sortable = new Map<string, number>();
  let groupClause = '';

  if (query.measures?.length) {
    const groups = [...new Set(query.groupBy ?? [])];
    if (groups.length > 3) throw new ReportQueryError('Nhóm tối đa theo 3 trường.');
    if (query.measures.length > 6) throw new ReportQueryError('Tối đa 6 chỉ số tổng hợp.');
    groups.forEach((key) => {
      const f = field(key, 'nhóm theo');
      select.push(`${output(f)} AS "g${select.length}"`);
      columns.push({ key: f.key, label: f.label, type: f.type, ...(f.options ? { options: f.options } : {}) });
      sortable.set(f.key, select.length);
    });
    if (groups.length) groupClause = ` GROUP BY ${groups.map((_, i) => i + 1).join(', ')}`;
    query.measures.forEach((m, i) => {
      const agg = m.agg;
      if (!Object.prototype.hasOwnProperty.call(REPORT_AGGREGATE_LABELS, agg)) throw new ReportQueryError('Phép tổng hợp không hợp lệ.');
      let expr: string;
      let type: ReportFieldType = 'number';
      if (agg === 'count' && !m.field) expr = 'count(*)';
      else {
        const f = field(m.field, 'tổng hợp');
        if ((agg === 'sum' || agg === 'avg') && !NUMERIC.has(f.type))
          throw new ReportQueryError(`"${f.label}" không phải số nên không tính ${REPORT_AGGREGATE_LABELS[agg].toLowerCase()} được.`);
        if ((agg === 'min' || agg === 'max') && !ORDERED.has(f.type))
          throw new ReportQueryError(`"${f.label}" không so sánh lớn nhỏ được.`);
        if (agg === 'count') expr = `count(${output(f)})`;
        else if (agg === 'count_distinct') expr = `count(DISTINCT ${output(f)})`;
        else if (agg === 'min' || agg === 'max') expr = `${agg}(${NUMERIC.has(f.type) ? `(${f.sql})` : output(f)})`;
        else expr = `${agg}((${f.sql})::numeric)`;
        if ((agg === 'min' || agg === 'max' || agg === 'sum' || agg === 'avg') && f.type === 'money') type = 'money';
        if ((agg === 'min' || agg === 'max') && (f.type === 'date' || f.type === 'datetime')) type = f.type;
      }
      select.push(`${expr} AS "m${i}"`);
      columns.push({ key: `m${i}`, label: measureLabel(agg, m.field ? byKey.get(m.field) : undefined, m.label), type });
      sortable.set(`m${i}`, select.length);
    });
  } else {
    const keys = query.columns?.length
      ? [...new Set(query.columns)]
      : def.fields.filter((f) => canSee(f, ctx.permissions)).map((f) => f.key);
    if (keys.length > 40) throw new ReportQueryError('Tối đa 40 cột.');
    keys.forEach((key) => {
      const f = field(key, 'xem');
      select.push(`${output(f)} AS "c${select.length}"`);
      columns.push({ key: f.key, label: f.label, type: f.type, ...(f.options ? { options: f.options } : {}) });
      sortable.set(f.key, select.length);
    });
  }
  if (!select.length) throw new ReportQueryError('Chọn ít nhất một cột.');

  const order = (query.sort ?? [])
    .filter((s) => sortable.has(s.key))
    .slice(0, 3)
    .map((s) => `${sortable.get(s.key)} ${s.dir === 'desc' ? 'DESC' : 'ASC'} NULLS LAST`);
  if (!order.length) order.push(query.measures?.length && !query.groupBy?.length ? '1' : '1 ASC NULLS LAST');

  return {
    text: `SELECT ${select.join(', ')} ${def.from} WHERE ${where.join(' AND ')}${groupClause} ORDER BY ${order.join(', ')} LIMIT ${limit + 1}`,
    values,
    columns,
    limit,
  };
}

/** Đổi mã người dùng / đơn vị trong các cột tra tên thành tên hiển thị (mã lạ giữ nguyên). */
export function applyReportLookups(
  def: ReportSourceDefinition,
  result: ReportResult,
  names: { readonly user: (id: string) => string | undefined; readonly unit: (id: string) => string | undefined },
): ReportResult {
  const lookups = result.columns.map((c) => def.fields.find((f) => f.key === c.key)?.lookup);
  if (!lookups.some(Boolean)) return result;
  return {
    ...result,
    rows: result.rows.map((row) =>
      row.map((value, i) => {
        const kind = lookups[i];
        if (!kind || typeof value !== 'string') return value;
        return names[kind](value) ?? value;
      }),
    ),
  };
}

/** Chạy câu hỏi và trả bảng kết quả (số về kiểu number, cắt ở giới hạn dòng). */
export async function runReportQuery(
  db: Queryable,
  def: ReportSourceDefinition,
  query: ReportQuery,
  ctx: ReportRunContext,
): Promise<ReportResult> {
  const built = buildReportQuery(def, query, ctx);
  const result = await db.query(built.text, built.values);
  const numeric = built.columns.map((c) => c.type === 'number' || c.type === 'money');
  const rows = result.rows.slice(0, built.limit).map((row) =>
    Object.values(row).map((value, i) => (numeric[i] && value !== null && value !== undefined ? Number(value) : value)),
  );
  return { columns: built.columns, rows, truncated: result.rows.length > built.limit, scope: ctx.scopeLabel };
}
