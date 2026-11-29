'use client';

import type { Material, Reservation, Warehouse } from '@enterprise-platform/contracts-inventory';
import { useMemo } from 'react';
import type { ProcedureWorkOrder } from '../inventory-api';
import { formatNumber } from '../inventory-labels';

/** Phiếu giữ chỗ còn hiệu lực — phần chưa giao vẫn đang chờ hàng. */
const OPEN_STATUSES: ReadonlySet<Reservation['status']> = new Set([
  'PENDING',
  'RESERVED',
  'PARTIALLY_ISSUED',
]);

/**
 * Nhu cầu đang chờ của một mã vật tư: ai cần, bao nhiêu, cho work order nào.
 *
 * Thủ kho đứng trước phiếu nhập/xuất cần biết số mình sắp ghi có ăn vào phần đã
 * hứa cho một work order khác hay không. Con số tồn khả dụng một mình không trả
 * lời được điều đó — nó chỉ nói còn bao nhiêu, không nói bao nhiêu trong đó đã
 * có người chờ.
 *
 * Chỉ tính phần CHƯA giao (`quantityReserved - quantityIssued`): phiếu đã giao
 * xong không còn là nhu cầu, để lại chỉ làm nhiễu.
 */
export function MaterialDemandPanel({
  materialCode,
  materials,
  warehouses,
  reservations,
  workOrders,
}: {
  materialCode: string;
  materials: readonly Material[];
  warehouses: readonly Warehouse[];
  reservations: readonly Reservation[];
  /** Hồ sơ bên Quy trình, để đổi id tham chiếu thành mã người đọc hiểu được. */
  workOrders: readonly ProcedureWorkOrder[];
}) {
  const rows = useMemo(() => {
    const material = materials.find((item) => item.code === materialCode);
    if (!material) return [];

    const warehouseById = new Map(warehouses.map((item) => [item.id, item]));
    const orderById = new Map(workOrders.map((item) => [item.id, item]));

    return reservations
      .filter((reservation) => OPEN_STATUSES.has(reservation.status))
      .flatMap((reservation) =>
        (reservation.items ?? [])
          .filter((item) => item.materialId === material.id)
          .map((item) => ({
            key: item.id,
            outstanding: item.quantityReserved - item.quantityIssued,
            warehouse: warehouseById.get(item.warehouseId)?.code ?? '—',
            order: reservation.referenceId ? orderById.get(reservation.referenceId) : undefined,
            reservationCode: reservation.reservationCode,
            unit: material.unit ?? '',
          })),
      )
      .filter((row) => row.outstanding > 0);
  }, [materialCode, materials, warehouses, reservations, workOrders]);

  if (!materialCode) return null;

  if (rows.length === 0) {
    return <p className="m-0 mb-1 text-sm leading-normal text-slate-500">Không có nhà kho nào có tồn món hàng này.</p>;
  }

  const total = rows.reduce((sum, row) => sum + row.outstanding, 0);
  const totalUnit = new Set(rows.map((row) => row.unit)).size === 1 ? rows[0].unit : '';

  return (
    <div className="flex flex-col gap-1.5">
      <header className="flex items-baseline justify-between gap-2 text-sm text-slate-700">
        <strong>Đang có người chờ</strong>
        <span className="tabular-nums">
          <strong className="text-slate-900">{formatNumber(total)}</strong>
          {totalUnit ? <span className="ml-1.5 text-slate-600">{totalUnit}</span> : null}
        </span>
      </header>
      <table className="w-full table-fixed border-collapse text-sm">
        <colgroup>
          <col className="w-20" />
          <col className="w-16" />
          <col className="w-24" />
          <col />
        </colgroup>
        <thead>
          <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-600">
            <th className="px-2 py-1.5 text-right">Số lượng</th>
            <th className="px-2 py-1.5 text-left">ĐVT</th>
            <th className="px-2 py-1.5 text-left">Kho</th>
            <th className="px-2 py-1.5 text-left">Đơn chờ</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className="border-b border-slate-100 align-top text-slate-800">
              <td className="px-2 py-1.5 text-right font-semibold tabular-nums text-slate-900">{formatNumber(row.outstanding)}</td>
              <td className="px-2 py-1.5 text-left text-slate-600">{row.unit || '—'}</td>
              <td className="break-words px-2 py-1.5 text-left text-slate-600">{row.warehouse}</td>
              {/* Quy trình không đọc được thì vẫn hiện mã phiếu giữ chỗ: thà một mã tra cứu được còn hơn một dòng trống. */}
              <td className="break-words px-2 py-1.5 text-left text-slate-700">
                {row.order ? `${row.order.code} · ${row.order.title}` : row.reservationCode}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
