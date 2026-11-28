import type { StockDocumentLine } from '@enterprise-platform/contracts-inventory';
import { InventoryError } from './inventory.error.js';

/**
 * Nhập trả hàng bán theo chứng từ xuất đã ghi sổ (đơn bán huỷ sau khi đã xuất). Hàm thuần: store đọc số liệu dưới
 * khoá rồi gọi các hàm này.
 */

const round3 = (value: number): number => Math.round(value * 1000) / 1000;
const serialKey = (serial: string): string => serial.trim().toUpperCase();

/** Phần đã nhập trả (hoặc đang chờ nhập trả) của một dòng xuất gốc: cộng các dòng nhập trả tham chiếu nó. */
export interface ReturnedLineUsage {
  readonly sourceLineId: string;
  readonly quantity: number;
  readonly serials: readonly string[];
}

/** Một dòng còn nhập trả được của chứng từ xuất gốc. */
export interface ReturnableLine {
  readonly sourceLineId: string;
  readonly lineNo: number;
  readonly materialCode: string;
  readonly quantity: number;
  /** Serial đã xuất mà chưa nhập trả; rỗng khi dòng không theo serial. */
  readonly serials: readonly string[];
  readonly lotNo?: string;
}

/**
 * Phần còn nhập trả được của từng dòng xuất: số đã xuất trừ số trên các phiếu nhập trả chưa huỷ (chưa bị đảo) cùng
 * `sourceLineId`; serial cũng trừ như vậy. Dòng không còn gì thì bỏ.
 */
export function remainingReturnLines(
  lines: readonly Pick<StockDocumentLine, 'id' | 'lineNo' | 'materialCode' | 'direction' | 'quantity' | 'serials' | 'lotNo'>[],
  returned: readonly ReturnedLineUsage[],
): ReturnableLine[] {
  const usage = new Map<string, { quantity: number; serials: Set<string> }>();
  for (const entry of returned) {
    const current = usage.get(entry.sourceLineId) ?? { quantity: 0, serials: new Set<string>() };
    current.quantity = round3(current.quantity + entry.quantity);
    for (const serial of entry.serials) current.serials.add(serialKey(serial));
    usage.set(entry.sourceLineId, current);
  }
  const result: ReturnableLine[] = [];
  for (const line of lines) {
    if (line.direction !== 'OUT') continue;
    const used = usage.get(line.id);
    const quantity = round3(line.quantity - (used?.quantity ?? 0));
    if (quantity <= 0) continue;
    const serials = (line.serials ?? []).filter((serial) => !used?.serials.has(serialKey(serial)));
    result.push({
      sourceLineId: line.id,
      lineNo: line.lineNo,
      materialCode: line.materialCode,
      quantity,
      // Serial lệch số lượng (dữ liệu cũ): để thủ kho chọn serial khi ghi sổ.
      serials: serials.length === quantity ? serials : [],
      lotNo: line.lotNo,
    });
  }
  return result;
}

/** Dòng xuất gốc mà phiếu nhập trả đang ghi sổ tham chiếu. */
export interface IssuedSourceLine {
  readonly lineId: string;
  readonly documentCode: string;
  readonly lineNo: number;
  readonly materialCode: string;
  readonly quantity: number;
}

/**
 * Lúc ghi sổ phiếu nhập trả: tổng nhập trả của mỗi dòng xuất gốc (các phiếu đã ghi sổ, chưa bị đảo, cộng phiếu này)
 * không vượt số đã xuất. Vượt thì 409 `RETURN_EXCEEDS_ISSUED`.
 */
export function assertReturnWithinIssued(
  sources: readonly IssuedSourceLine[],
  alreadyReturned: ReadonlyMap<string, number>,
  returning: ReadonlyMap<string, number>,
): void {
  for (const source of sources) {
    const now = returning.get(source.lineId) ?? 0;
    if (now <= 0) continue;
    const before = alreadyReturned.get(source.lineId) ?? 0;
    if (round3(before + now) > round3(source.quantity)) {
      const left = Math.max(round3(source.quantity - before), 0);
      throw new InventoryError(
        'RETURN_EXCEEDS_ISSUED',
        `${source.materialCode}: nhập trả ${now} vượt số còn trả được ${left} của dòng ${source.lineNo} chứng từ xuất ${source.documentCode} (đã xuất ${source.quantity}, đã nhập trả ${before}).`,
        409,
        { sourceLineId: source.lineId, remaining: left },
      );
    }
  }
}
