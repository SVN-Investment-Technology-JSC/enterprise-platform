import type { PurchaseOrderReceiptRef, PurchaseOrderStatus, StockDocument } from '@enterprise-platform/contracts-inventory';

/** Sai số so sánh số lượng thập phân (số lượng lưu tối đa 4 chữ số thập phân). */
export const RECEIPT_EPSILON = 1e-6;

const round = (value: number): number => Math.round(value * 10_000) / 10_000;

/** Trạng thái đơn đã duyệt trở đi mà việc nhập kho có thể làm đổi. */
export const RECEIVABLE_STATUSES: readonly PurchaseOrderStatus[] = ['APPROVED', 'PARTIALLY_RECEIVED'];
const RECEIPT_TRACKED_STATUSES: readonly PurchaseOrderStatus[] = ['APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED'];

export const tracksReceipts = (status: PurchaseOrderStatus): boolean => RECEIPT_TRACKED_STATUSES.includes(status);

/** Số đã nhập theo mã vật tư của đơn: phiếu đã ghi sổ cộng, phiếu đảo (cùng nguồn, đổi chiều dòng) trừ. */
export function receivedByMaterialOfOrder(documents: readonly StockDocument[], orderId: string): Map<string, number> {
  const received = new Map<string, number>();
  for (const document of documents) {
    if (document.status !== 'POSTED' || document.sourceId?.toLowerCase() !== orderId.toLowerCase()) continue;
    for (const line of document.lines) {
      const sign = line.direction === 'OUT' ? -1 : 1;
      received.set(line.materialCode, (received.get(line.materialCode) ?? 0) + sign * Number(line.quantity));
    }
  }
  return received;
}

export interface ReceiptLineProgress {
  readonly id: string;
  readonly received: number;
  readonly remaining: number;
}

/**
 * Số đã nhập theo từng dòng đơn. Phiếu nhập chỉ ghi nhớ nhập từ đơn nào (không chia hàng theo dòng), nên số nhập của một
 * mã vật tư được chia lần lượt cho các dòng cùng mã theo thứ tự dòng, mỗi dòng nhận tối đa số đặt của dòng đó.
 */
export function receiptProgress(
  lines: readonly { readonly id: string; readonly materialCode: string; readonly quantity: number }[],
  received: ReadonlyMap<string, number>,
): ReceiptLineProgress[] {
  const pool = new Map<string, number>();
  for (const [code, quantity] of received) pool.set(code, Math.max(0, quantity));
  return lines.map((line) => {
    const take = Math.min(line.quantity, pool.get(line.materialCode) ?? 0);
    pool.set(line.materialCode, (pool.get(line.materialCode) ?? 0) - take);
    return { id: line.id, received: round(take), remaining: Math.max(0, round(line.quantity - take)) };
  });
}

/** Trạng thái đơn theo số đã nhập: đủ mọi dòng -> RECEIVED, có nhập -> PARTIALLY_RECEIVED, chưa nhập -> APPROVED. */
export function receiptStatus(progress: readonly ReceiptLineProgress[]): 'APPROVED' | 'PARTIALLY_RECEIVED' | 'RECEIVED' {
  if (progress.length > 0 && progress.every((line) => line.remaining <= RECEIPT_EPSILON)) return 'RECEIVED';
  return progress.some((line) => line.received > RECEIPT_EPSILON) ? 'PARTIALLY_RECEIVED' : 'APPROVED';
}

export function receiptRef(document: StockDocument): PurchaseOrderReceiptRef {
  return {
    id: document.id,
    code: document.code,
    status: document.status,
    warehouseCode: document.warehouseCode,
    documentDate: document.documentDate,
    postedAt: document.postedAt ?? null,
  };
}
