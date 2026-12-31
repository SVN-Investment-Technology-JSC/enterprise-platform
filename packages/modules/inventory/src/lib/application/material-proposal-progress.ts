import type {
  MaterialProposalLine,
  MaterialProposalLineProgress,
  MaterialProposalProgress,
} from '@enterprise-platform/contracts-inventory';

/** Số đặt mua và số đã nhập theo mã vật tư của một hồ sơ mua đã gắn vào đề xuất. */
export interface LinkedPurchaseQuantities {
  readonly ordered: ReadonlyMap<string, number>;
  readonly received: ReadonlyMap<string, number>;
}

/** Sai số so sánh số lượng thập phân (lưu tối đa 4 chữ số thập phân). */
const EPSILON = 1e-6;

const round = (value: number): number => Math.round(value * 10_000) / 10_000;

/**
 * Tiến độ của đề xuất: mỗi dòng cần bao nhiêu, đã đặt mua và đã nhập bao nhiêu từ các hồ sơ mua đã gắn.
 *
 * Số đặt và số nhập cộng theo mã vật tư rồi chia lần lượt cho các dòng cùng mã (theo thứ tự dòng), mỗi dòng nhận tối đa
 * số cần của dòng đó, nên hồ sơ mua dư không làm dòng báo vượt. Chưa gắn hồ sơ mua nào là `WAITING`; mọi dòng nhập đủ
 * là `RECEIVED`; còn lại là `PURCHASING`.
 */
export function proposalProgress(
  lines: readonly Pick<MaterialProposalLine, 'id' | 'materialCode' | 'quantity'>[],
  purchases: readonly LinkedPurchaseQuantities[],
): MaterialProposalProgress {
  const orderedPool = new Map<string, number>();
  const receivedPool = new Map<string, number>();
  for (const purchase of purchases) {
    for (const [code, quantity] of purchase.ordered) orderedPool.set(code, (orderedPool.get(code) ?? 0) + quantity);
    for (const [code, quantity] of purchase.received) receivedPool.set(code, (receivedPool.get(code) ?? 0) + Math.max(0, quantity));
  }
  const progress: MaterialProposalLineProgress[] = lines.map((line) => {
    const takeOrdered = Math.min(line.quantity, orderedPool.get(line.materialCode) ?? 0);
    orderedPool.set(line.materialCode, (orderedPool.get(line.materialCode) ?? 0) - takeOrdered);
    const takeReceived = Math.min(line.quantity, receivedPool.get(line.materialCode) ?? 0);
    receivedPool.set(line.materialCode, (receivedPool.get(line.materialCode) ?? 0) - takeReceived);
    return {
      lineId: line.id,
      materialCode: line.materialCode,
      needed: round(line.quantity),
      ordered: round(takeOrdered),
      received: round(takeReceived),
      remaining: Math.max(0, round(line.quantity - takeReceived)),
    };
  });
  if (!purchases.length) return { stage: 'WAITING', lines: progress };
  const done = progress.length > 0 && progress.every((line) => line.remaining <= EPSILON);
  return { stage: done ? 'RECEIVED' : 'PURCHASING', lines: progress };
}
