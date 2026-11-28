import { CRM_LIST_PAGE_SIZE } from '@enterprise-platform/contracts-crm';
import { useEffect, useMemo, useState } from 'react';
import { sortRows, type DataColumn, type SortState, type TablePagination } from '../ui';

/**
 * Bảng đã tải đủ dữ liệu nhưng dài (tuổi nợ, sổ công nợ): sắp xếp tại chỗ trên toàn bộ dòng rồi mới cắt trang, để bấm
 * tiêu đề cột là sắp cả danh sách chứ không chỉ trang đang xem. `DataTable` tự sắp (`clientSort`) chỉ đúng khi không
 * phân trang.
 */

function columnSortKey<T>(column: DataColumn<T>): string | undefined {
  if (column.sortKey === false) return undefined;
  if (column.sortKey) return column.sortKey;
  const index = column.dataIndex;
  if (Array.isArray(index)) return index.join('.');
  if (typeof index === 'string' || typeof index === 'number') return String(index);
  return column.sortValue && column.key !== undefined ? String(column.key) : undefined;
}

/** Sắp toàn bộ dòng theo cột đang chọn: cột có `sortValue` dùng hàm đó, còn lại đọc theo khoá (đường dẫn có dấu chấm). */
export function sortByColumns<T>(rows: readonly T[], sort: SortState | undefined, columns: readonly DataColumn<T>[]): T[] {
  if (!sort) return [...rows];
  const column = columns.find((item) => columnSortKey(item) === sort.key);
  const read = column?.sortValue;
  return sortRows(rows, sort, read ? (row) => read(row) : undefined);
}

/** Các dòng của trang `page` (từ 1). */
export function pageSlice<T>(rows: readonly T[], page: number, pageSize: number): T[] {
  const start = (Math.max(1, page) - 1) * pageSize;
  return rows.slice(start, start + pageSize);
}

/** Trạng thái sắp xếp và phân trang tại chỗ; đổi dữ liệu hay cách sắp thì về trang 1. */
export function useClientTable<T>(rows: readonly T[], columns: readonly DataColumn<T>[], initialPageSize = CRM_LIST_PAGE_SIZE) {
  const [sort, setSort] = useState<SortState>();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(initialPageSize);
  useEffect(() => setPage(1), [rows, sort, pageSize]);
  const sorted = useMemo(() => sortByColumns(rows, sort, columns), [rows, sort, columns]);
  const pagination: TablePagination = { page, total: rows.length, pageSize, onChange: setPage, onPageSizeChange: setPageSize };
  return { sort, setSort, rows: pageSlice(sorted, page, pageSize), pagination };
}
