'use client';

import {
  OT_NEXT_DAY_REST_UNKNOWN,
  OT_NEXT_DAY_REST_LABELS,
  type OtRequestView,
} from '../ot-request-view';

/**
 * Bảng gọn các khoảng của đơn làm thêm nhiều khoảng: mỗi khoảng một dòng (ngày, từ giờ - đến giờ, số giờ, sáng hôm sau),
 * cuối bảng là tổng giờ. Ô tự xuống dòng, không cắt chữ.
 */
export function OtRangesTable({ view }: { view: OtRequestView }) {
  return (
    <table
      className="w-full table-fixed border-collapse text-[12px]"
      data-testid="ot-ranges-table"
    >
      <caption className="sr-only">Các khoảng làm thêm của đơn</caption>
      <colgroup>
        <col className="w-[22%]" />
        <col className="w-[30%]" />
        <col className="w-[16%]" />
        <col className="w-[32%]" />
      </colgroup>
      <thead>
        <tr className="border-b border-slate-200 text-left text-slate-500">
          <th
            scope="col"
            className="whitespace-normal break-words py-1 pr-2 font-semibold"
          >
            Ngày
          </th>
          <th
            scope="col"
            className="whitespace-normal break-words py-1 pr-2 font-semibold"
          >
            Từ giờ - Đến giờ
          </th>
          <th
            scope="col"
            className="whitespace-normal break-words py-1 pr-2 text-right font-semibold"
          >
            Số giờ
          </th>
          <th
            scope="col"
            className="whitespace-normal break-words py-1 font-semibold"
          >
            Ngày hôm sau
          </th>
        </tr>
      </thead>
      <tbody>
        {view.ranges.map((g) => (
          <tr
            key={g.id}
            className="border-b border-slate-100 align-top"
            data-testid="ot-range-row"
          >
            <td className="whitespace-normal break-words py-1.5 pr-2 font-medium tabular-nums text-slate-900">
              {g.dateLabel}
            </td>
            <td className="whitespace-normal break-words py-1.5 pr-2 tabular-nums text-slate-900">
              {g.fromTime} - {g.toTime}
              {g.crossesMidnight ? (
                <span className="block text-[11px] text-slate-500">
                  (hôm sau)
                </span>
              ) : null}
            </td>
            <td className="whitespace-normal break-words py-1.5 pr-2 text-right tabular-nums text-slate-900">
              {g.hoursLabel}
            </td>
            <td className="whitespace-normal break-words py-1.5 text-slate-900">
              {g.nextDayRestLabel}
            </td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr className="font-semibold text-slate-900">
          <td className="py-1.5 pr-2" colSpan={2}>
            Tổng ({view.count} khoảng)
          </td>
          <td
            className="py-1.5 pr-2 text-right tabular-nums"
            data-testid="ot-ranges-total"
          >
            {view.totalLabel}
          </td>
          <td className="py-1.5" />
        </tr>
      </tfoot>
    </table>
  );
}

/**
 * Thời gian của đơn làm thêm cho màn "Đơn của tôi": một khoảng hiện dòng "từ -> đến · số giờ" và "Ngày hôm sau" nếu qua đêm;
 * nhiều khoảng hiện bảng gọn.
 */
export function OtPeriodDetail({ view }: { view: OtRequestView }) {
  if (view.multi) return <OtRangesTable view={view} />;
  const only = view.ranges[0];
  if (!only) return <span>—</span>;
  return (
    <span
      className="block whitespace-normal break-words tabular-nums"
      data-testid="ot-period-detail"
    >
      {only.periodText} · {only.hoursLabel}
      {only.nextDayRestLabel !== '—' ? (
        <span
          className="block font-normal text-slate-600"
          data-testid="ot-next-day-rest"
        >
          Ngày hôm sau:{' '}
          {only.nextDayRest
            ? OT_NEXT_DAY_REST_LABELS[only.nextDayRest]
            : OT_NEXT_DAY_REST_UNKNOWN}
        </span>
      ) : null}
    </span>
  );
}
