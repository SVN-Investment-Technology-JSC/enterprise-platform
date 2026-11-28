import type { ReactNode } from 'react';

/**
 * Bảng antd giả cho spec (jsdom không đo được bảng antd thật): một `<table>` với tiêu đề cột, mỗi dòng một `<tr
 * data-testid="table-row">`, ô gọi `render(value, row, index)` như antd. Dùng trong spec:
 * `jest.mock('antd', () => ({ Table: jest.requireActual('../tasks/table.fixtures').FixtureTable }))`.
 */
interface FixtureColumn {
  readonly key?: string;
  readonly title?: ReactNode;
  readonly dataIndex?: string | readonly string[];
  readonly render?: (value: unknown, row: unknown, index: number) => ReactNode;
  readonly sorter?: boolean;
  readonly sortOrder?: 'ascend' | 'descend' | null;
}

function read(row: Record<string, unknown>, index: FixtureColumn['dataIndex']): unknown {
  if (index === undefined) return undefined;
  const path = typeof index === 'string' ? [index] : index;
  return path.reduce<unknown>((value, part) => (value && typeof value === 'object' ? (value as Record<string, unknown>)[part] : undefined), row);
}

export function FixtureTable({
  columns,
  dataSource,
  rowKey,
  onRow,
  locale,
  onChange,
}: {
  columns: readonly FixtureColumn[];
  dataSource: readonly Record<string, unknown>[];
  rowKey: string | ((row: unknown) => string);
  onRow?: (row: unknown, index: number) => Record<string, unknown>;
  locale?: { emptyText?: ReactNode };
  onChange?: (pagination: unknown, filters: unknown, sorter: { columnKey?: string; order?: 'ascend' | 'descend' }, extra: { action: 'sort' }) => void;
}) {
  const keyOf = (row: Record<string, unknown>) => (typeof rowKey === 'function' ? rowKey(row) : String(row[rowKey]));
  return (
    <table>
      <thead>
        <tr>
          {columns.map((column, index) => (
            <th
              key={column.key ?? index}
              aria-sort={column.sortOrder === 'ascend' ? 'ascending' : column.sortOrder === 'descend' ? 'descending' : undefined}
              onClick={
                column.sorter
                  ? () => onChange?.({}, {}, { columnKey: column.key, order: column.sortOrder === 'ascend' ? 'descend' : 'ascend' }, { action: 'sort' })
                  : undefined
              }
            >
              {column.title}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {dataSource.length ? (
          dataSource.map((row, rowIndex) => (
            <tr key={keyOf(row)} data-testid="table-row" {...(onRow?.(row, rowIndex) ?? {})}>
              {columns.map((column, index) => {
                const value = read(row, column.dataIndex);
                return <td key={column.key ?? index}>{(column.render ? column.render(value, row, rowIndex) : value) as ReactNode}</td>;
              })}
            </tr>
          ))
        ) : (
          <tr>
            <td>{locale?.emptyText}</td>
          </tr>
        )}
      </tbody>
    </table>
  );
}
