'use client';
import type { HrmPayslipPenaltyEvent } from '@enterprise-platform/contracts-hrm';
import { penaltyEventDate } from '../payslip-view';

const vnd = (value: number) => `${value.toLocaleString('vi-VN')} đ`;

/**
 * Chi tiết từng lần bị phạt (đi muộn theo khung phút, quên chấm công) dưới một khoản lương: mặc định thu gọn, bấm
 * "Xem chi tiết" để mở bảng ngày / số phút / lần thứ / số tiền. Cột "Phút muộn" chỉ có khi có ít nhất một lần ghi số phút.
 */
export function PenaltyEventsDetails({ events, label }: { events: readonly HrmPayslipPenaltyEvent[]; label: string }) {
  if (!events.length) return null;
  const withMinutes = events.some((e) => typeof e.minutes === 'number');
  return (
    <details className="group mt-1 text-[12px]" data-testid="penalty-events">
      <summary className="inline-flex cursor-pointer select-none items-center gap-1 text-blue-700 hover:underline print:hidden">
        <span className="group-open:hidden">Xem chi tiết</span>
        <span className="hidden group-open:inline">Thu gọn</span>
        <span className="text-slate-500">({events.length} lần)</span>
      </summary>
      <table className="mt-1 w-full max-w-sm border-collapse text-[12px]" aria-label={`Chi tiết ${label}`}>
        <thead className="text-left text-slate-500">
          <tr>
            <th className="py-0.5 pr-3 font-medium">Ngày</th>
            {withMinutes ? <th className="py-0.5 pr-3 text-right font-medium">Phút muộn</th> : null}
            <th className="py-0.5 pr-3 text-right font-medium">Lần</th>
            <th className="py-0.5 text-right font-medium">Số tiền</th>
          </tr>
        </thead>
        <tbody className="tabular-nums text-slate-700">
          {events.map((e, i) => (
            <tr key={`${e.date}-${i}`} className="border-t border-slate-100">
              <td className="py-0.5 pr-3">{penaltyEventDate(e.date)}</td>
              {withMinutes ? <td className="py-0.5 pr-3 text-right">{typeof e.minutes === 'number' ? e.minutes : ''}</td> : null}
              <td className="py-0.5 pr-3 text-right">{e.occurrence}</td>
              <td className="py-0.5 text-right">{vnd(e.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
