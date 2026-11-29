'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { loadAssetTasks, type AssetTaskList } from '../maintenance-api';
import { describeError } from '../maintenance-messages';
import { Button } from '../ui/button';
import { DataTable, type DataColumn } from '../ui/data-table';

/** Template lấy từ Kho không có kiểu chặt, nên chấp nhận vài cách đặt tên thường gặp. */
function taskLabel(entry: Record<string, unknown>, index: number): string {
  for (const key of ['name', 'title', 'step', 'label']) {
    const value = entry[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return `Đầu việc ${index + 1}`;
}

function taskKey(entry: Record<string, unknown>): string | undefined {
  const value = entry['key'];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function taskMinutes(entry: Record<string, unknown>): number | undefined {
  const value = entry['durationMinutes'];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

interface TaskRow {
  readonly order: number;
  readonly name: string;
  readonly key?: string;
  readonly minutes?: number;
}

const COLUMNS: readonly DataColumn<TaskRow>[] = [
  { key: 'order', header: 'Bước', width: 96, sortValue: (row) => row.order, render: (row) => row.order },
  { key: 'name', header: 'Đầu việc', width: 320, sortValue: (row) => row.name, render: (row) => <span className="font-medium text-slate-800">{row.name}</span> },
  {
    key: 'minutes',
    header: 'Thời lượng',
    width: 110,
    align: 'right',
    sortValue: (row) => row.minutes,
    render: (row) => (row.minutes ? `${row.minutes} phút` : '—'),
  },
  { key: 'stepKey', header: 'Mã bước', width: 140, sortValue: (row) => row.key, render: (row) => (row.key ? <span className="font-mono text-xs text-slate-500">{row.key}</span> : '—') },
];

/**
 * Đầu việc bảo trì của một thiết bị, xem ngay trong module Bảo trì (thẻ "Đầu việc" của ngăn chi tiết thiết bị).
 *
 * Đọc thẳng từ Kho qua endpoint của Bảo trì; Bảo trì không giữ bản sao nào. Sửa đầu việc vẫn là việc của Kho: link
 * `#assets/<mã>` mở Kho với đúng thiết bị này được chọn sẵn.
 */
export function AssetTaskPanel({
  assetCode,
  onLoaded,
}: {
  readonly assetCode: string;
  /** Báo số đầu việc đọc được, để nơi chứa hiện con số trên nhãn thẻ. */
  readonly onLoaded?: (count: number) => void;
}) {
  const [data, setData] = useState<AssetTaskList>();
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setData(undefined);
    setError(undefined);
    loadAssetTasks(assetCode)
      .then((result) => {
        if (cancelled) return;
        setData(result);
        onLoaded?.(result.tasks.length);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(describeError(cause, 'Không đọc được đầu việc từ Kho.'));
      });
    return () => {
      cancelled = true;
    };
    // `onLoaded` cố ý không nằm trong danh sách: chỉ nạp lại khi đổi thiết bị hoặc bấm Thử lại.
  }, [assetCode, attempt]);

  const rows = useMemo<TaskRow[]>(
    () =>
      (data?.tasks ?? []).map((entry, index) => ({
        order: index + 1,
        name: taskLabel(entry, index),
        key: taskKey(entry),
        minutes: taskMinutes(entry),
      })),
    [data],
  );
  const total = rows.reduce((sum, row) => sum + (row.minutes ?? 0), 0);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const inventoryHref = `/modules/inventory#assets/${encodeURIComponent(assetCode)}`;

  if (error) {
    return (
      <div role="alert" className="flex flex-col items-start gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">
        <span className="break-words">{error}</span>
        <Button type="button" variant="outline" size="sm" onClick={retry}>
          Thử lại
        </Button>
      </div>
    );
  }
  if (!data) return <p className="m-0 text-sm text-slate-500">Đang đọc đầu việc từ Kho…</p>;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-600">
        <span>
          {rows.length === 0
            ? 'Thiết bị này chưa khai báo đầu việc nào trong hồ sơ Kho.'
            : `${rows.length} đầu việc${total > 0 ? `, khoảng ${total} phút` : ''}.`}
        </span>
        <a className="font-medium text-blue-700 hover:underline" href={inventoryHref} target="_blank" rel="noreferrer">
          {rows.length === 0 ? 'Khai báo đầu việc trong Kho' : 'Sửa trong Kho'}
        </a>
      </div>
      {rows.length > 0 ? (
        <DataTable
          tableId="maintenance.matrix.asset-tasks"
          aria-label={`Đầu việc của ${data.assetName ?? assetCode}`}
          columns={COLUMNS}
          rows={rows}
          rowKey={(row) => String(row.order)}
          className="rounded-md border border-slate-200"
        />
      ) : null}
    </div>
  );
}
