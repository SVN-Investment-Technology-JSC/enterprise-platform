import type { CrmPage } from '@enterprise-platform/contracts-crm';
import type { Pool, QueryResultRow } from 'pg';
import type { CrmDataScope } from '../application/data-scope.js';
import type { KeysetCursor } from '../domain/pagination.js';
import { encodeCursor } from '../domain/pagination.js';
import { opportunityScopeSql } from './opportunity-scope-sql.js';
import { ownerScopeSql } from './owner-scope-sql.js';

/**
 * Bộ dựng mệnh đề WHERE có tham số đánh số tự động: mỗi `param` trả `$n` kế
 * tiếp. Giá trị người dùng chỉ đi qua tham số, không bao giờ ghép vào chuỗi SQL.
 */
export class SqlConditions {
  private readonly conditions: string[] = [];

  /**
   * `params` truyền vào khi nhiều mệnh đề WHERE (các nhánh UNION) dùng chung
   * một mảng tham số của cùng một câu gọi.
   */
  constructor(readonly params: unknown[] = []) {}

  param(value: unknown): string {
    this.params.push(value);
    return `$${this.params.length}`;
  }

  add(condition: string): void {
    this.conditions.push(condition);
  }

  /** Điều kiện phạm vi dữ liệu trên một hay nhiều cột người phụ trách (nối OR). */
  scope(scope: CrmDataScope, ...columns: string[]): void {
    if (scope.kind === 'all') return;
    const index = this.params.length + 1;
    const fragments = columns.map((column) => ownerScopeSql(scope, column, index));
    this.params.push(...fragments[0].params);
    this.add(fragments.length === 1 ? fragments[0].sql : `(${fragments.map((fragment) => fragment.sql).join(' OR ')})`);
  }

  /**
   * Phạm vi cho đối tượng gắn với cơ hội: theo người phụ trách hoặc cơ hội được giao một giai đoạn cho
   * người gọi (xem `opportunityScopeSql`).
   */
  opportunityScope(scope: CrmDataScope, ownerColumn: string, opportunityColumn: string, quoteIdColumn?: string): void {
    if (scope.kind === 'all') return;
    const fragment = opportunityScopeSql(scope, ownerColumn, opportunityColumn, this.params.length + 1, quoteIdColumn);
    this.params.push(...fragment.params);
    this.add(fragment.sql);
  }

  /** Vị trí sau con trỏ theo thứ tự `(at DESC, id DESC)`. */
  after(cursor: KeysetCursor | undefined, atColumn: string, idColumn: string): void {
    if (!cursor) return;
    this.add(`(${atColumn}, ${idColumn}) < (${this.param(cursor.at)}::timestamptz, ${this.param(cursor.id)}::uuid)`);
  }

  where(): string {
    return this.conditions.length ? `WHERE ${this.conditions.join(' AND ')}` : '';
  }
}

/** `abc` → `abc%` cho `LIKE`, thoát `%`, `_`, `\` mà người dùng gõ. */
export function prefixPattern(text: string): string {
  return `${text.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
}

/** `abc` → `%abc%` cho `LIKE`, thoát `%`, `_`, `\` mà người dùng gõ. */
export function containsPattern(text: string): string {
  return `%${prefixPattern(text)}`;
}

/**
 * Truy vấn full-text khớp đầu từ: `minh anh` → `minh:* & anh:*`. Chỉ giữ chữ
 * và số (mọi ký tự khác thành dấu cách), nên chuỗi đưa vào `to_tsquery` không
 * bao giờ có toán tử lạ. Không còn từ nào thì trả `undefined`.
 */
export function prefixTsQuery(text: string): string | undefined {
  const words = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(' ')
    .filter(Boolean)
    .slice(0, 8);
  return words.length ? words.map((word) => `${word}:*`).join(' & ') : undefined;
}

/**
 * Điều kiện tìm theo tên: khớp đầu từ (full-text `simple`). Chuỗi không có chữ
 * hay số (ví dụ `%`, `_`) thì khớp đầu tên như chuỗi thường qua `prefixPattern`
 * (đã thoát ký tự đại diện), không bỏ điều kiện tìm.
 */
export function nameSearchCondition(where: SqlConditions, column: string, q: string): string {
  const tsQuery = prefixTsQuery(q);
  return tsQuery
    ? `to_tsvector('simple'::regconfig, ${column}) @@ to_tsquery('simple'::regconfig, ${where.param(tsQuery)})`
    : `${column} ILIKE ${where.param(prefixPattern(q))}`;
}

/** Biểu thức SQL đọc thời điểm đủ micro giây theo UTC, để làm con trỏ. */
export function cursorAt(column: string): string {
  return `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

/** Cắt dòng thừa (đọc `limit + 1`) và dựng con trỏ trang sau. */
export function keysetPage<TRow extends { cursor_at: string; id: string }, TItem>(
  rows: readonly TRow[],
  limit: number,
  map: (row: TRow) => TItem,
): { items: TItem[]; nextCursor: string | null } {
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map(map),
    nextCursor: rows.length > limit && last ? encodeCursor({ at: last.cursor_at, id: last.id }) : null,
  };
}

/** Câu danh sách dùng chung cho hai cách phân trang. `columns`, `from`, `orderBy`, cột keyset là SQL cố định của store. */
export interface PagedListQuery {
  readonly columns: string;
  readonly from: string;
  readonly orderBy: string;
  readonly atColumn: string;
  readonly idColumn: string;
  /** Khoá sắp xếp người gọi được chọn (khi phân trang theo số trang) → biểu thức SQL cố định của store. */
  readonly sortColumns?: Readonly<Record<string, string>>;
}

/** Biểu thức sắp xếp chữ không phân biệt hoa thường, dùng cho mọi cột chữ trong `sortColumns`. */
export function textSort(expression: string): string {
  return `lower(${expression})`;
}

/**
 * `sort` dạng `key` (tăng) hoặc `-key` (giảm) → mệnh đề `ORDER BY` theo biểu thức đã khai trong `sortColumns`, kèm
 * `idColumn` cùng chiều để thứ tự ổn định giữa các trang; rỗng luôn cuối. Khoá lạ hoặc rỗng trả `undefined` (giữ thứ
 * tự mặc định). Chuỗi người dùng chỉ dùng để tra khoá, không bao giờ ghép vào SQL.
 */
export function resolveSort(
  sort: string | undefined,
  sortColumns: Readonly<Record<string, string>> | undefined,
  idColumn: string,
): string | undefined {
  if (!sort || !sortColumns) return undefined;
  const descending = sort.startsWith('-');
  const key = descending ? sort.slice(1) : sort;
  if (!key || !Object.prototype.hasOwnProperty.call(sortColumns, key)) return undefined;
  const direction = descending ? 'DESC' : 'ASC';
  return `${sortColumns[key]} ${direction} NULLS LAST, ${idColumn} ${direction}`;
}

/**
 * Chạy câu danh sách: có `page` thì phân trang theo số trang (OFFSET, kèm tổng số dòng để chọn trang bất kỳ), sắp theo
 * `filter.sort` nếu khoá có trong `sortColumns`; không thì keyset theo `cursor` như cũ (luôn thứ tự mặc định). Tổng đếm bằng `count(*) OVER ()` trong cùng câu nên dùng được mọi tham số của `where`.
 */
export async function pagedList<TRow extends QueryResultRow & { cursor_at: string; id: string }, TItem>(
  pool: Pick<Pool, 'query'>,
  where: SqlConditions,
  query: PagedListQuery,
  filter: { readonly cursor?: KeysetCursor; readonly page?: number; readonly limit: number; readonly sort?: string },
  map: (row: TRow) => TItem,
): Promise<CrmPage<TItem>> {
  if (filter.page === undefined) {
    where.after(filter.cursor, query.atColumn, query.idColumn);
    const result = await pool.query<TRow>(
      `SELECT ${query.columns} ${query.from} ${where.where()}
        ORDER BY ${query.orderBy}
        LIMIT ${where.param(filter.limit + 1)}`,
      where.params,
    );
    return keysetPage(result.rows, filter.limit, map);
  }
  const whereSql = where.where();
  const orderBy = resolveSort(filter.sort, query.sortColumns, query.idColumn) ?? query.orderBy;
  const run = (offset: number) =>
    pool.query<TRow & { page_total: number }>(
      `SELECT ${query.columns}, count(*) OVER ()::int AS page_total ${query.from} ${whereSql}
        ORDER BY ${orderBy}
        LIMIT ${filter.limit} OFFSET ${offset}`,
      where.params,
    );
  const result = await run((filter.page - 1) * filter.limit);
  // Trang vượt quá số trang (dữ liệu vừa bị xoá bớt): không có dòng nào để đọc tổng, đếm lại từ đầu.
  const total = result.rows.length ? Number(result.rows[0].page_total) : Number((await run(0)).rows[0]?.page_total ?? 0);
  return { items: result.rows.map(map), nextCursor: null, page: filter.page, total };
}

/** Lỗi vi phạm ràng buộc của PostgreSQL (unique, khoá ngoại, check). */
export function constraintViolation(error: unknown, code: '23505' | '23503' | '23514', constraint?: string): boolean {
  const pgError = error as { code?: string; constraint?: string } | null;
  return pgError?.code === code && (!constraint || pgError.constraint === constraint);
}

export function toIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/** `numeric` của pg đọc ra chuỗi. */
export function toNumber(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  return Number(value);
}

/** `date` đọc ra chuỗi `YYYY-MM-DD` (pool đặt type parser), phòng khi là Date. */
export function toDateOnly(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}
