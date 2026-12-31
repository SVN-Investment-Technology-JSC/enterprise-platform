import type {
  PurchaseDemandLine,
  PurchaseOrder,
  PurchasePurpose,
  PurchasePurposeRef,
  SavePurchaseOrderLineRequest,
  SavePurchaseOrderRequest,
} from '@enterprise-platform/contracts-inventory';

/** Một dòng đề xuất mà dòng mua đang phục vụ; `remaining` là số tối đa dòng mua được dành cho nó. */
export interface PurchaseDraftSource {
  readonly proposalLineId: string;
  readonly proposalCode: string;
  readonly remaining: number;
  readonly neededOn: string | null;
}

export interface PurchaseDraftLine {
  readonly key: string;
  readonly materialCode: string;
  readonly materialName: string;
  readonly unit: string;
  /** Chuỗi để gõ được dấu thập phân dở dang. */
  readonly quantity: string;
  readonly unitPrice: string;
  readonly vat: string;
  readonly note: string;
  readonly sources: readonly PurchaseDraftSource[];
}

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/** Nhãn loại nguồn của một đề xuất vật tư: Bán hàng gửi sang (`crm_order`), từ phiếu yêu cầu xuất, hoặc thủ kho tự lập. */
export function proposalSourceLabel(sourceType?: string | null): string {
  switch (sourceType) {
    case 'crm_order':
      return 'Đơn bán';
    case 'inventory_issue_request':
      return 'Phiếu yêu cầu xuất';
    case 'inventory_manual':
      return 'Thủ kho tự lập';
    default:
      return sourceType?.trim() ? sourceType : 'Chưa rõ nguồn';
  }
}

export function parseNumber(text: string): number {
  const value = Number(text.trim().replace(',', '.'));
  return Number.isFinite(value) ? value : Number.NaN;
}

/**
 * Chia số lượng của một dòng mua cho các dòng đề xuất nó phục vụ: dòng cần hàng sớm nhất trước (rồi theo mã phiếu),
 * mỗi dòng nhận tối đa phần còn phải mua. Phần dòng mua nhiều hơn tổng nhu cầu là mua dự phòng, không thuộc đề xuất nào.
 */
export function allocateSources(
  sources: readonly PurchaseDraftSource[],
  quantity: number,
): { proposalLineId: string; quantity: number }[] {
  if (!(quantity > 0)) return [];
  const ordered = [...sources].sort(
    (a, b) => (a.neededOn ?? '9999-12-31').localeCompare(b.neededOn ?? '9999-12-31') || a.proposalCode.localeCompare(b.proposalCode),
  );
  let left = quantity;
  const result: { proposalLineId: string; quantity: number }[] = [];
  for (const source of ordered) {
    if (left <= 0) break;
    const take = round3(Math.min(left, source.remaining));
    if (take > 0) result.push({ proposalLineId: source.proposalLineId, quantity: take });
    left = round3(left - take);
  }
  return result;
}

/** Đơn giá gợi ý cho dòng mua: giá của đơn mua đã duyệt gần nhất cùng vật tư (nếu có). */
function suggestedUnitPrice(lines: readonly PurchaseDemandLine[]): string {
  const price = lines.map((line) => line.lastUnitPrice).find((value): value is number => typeof value === 'number' && value > 0);
  return price === undefined ? '' : String(price);
}

/** Nhà cung cấp gợi ý cho đơn: nhà cung cấp gần nhất được nhiều dòng nhu cầu nhắc tới nhất. */
export function suggestedSupplierId(demand: readonly PurchaseDemandLine[]): string {
  const counts = new Map<string, number>();
  for (const line of demand) if (line.lastSupplier) counts.set(line.lastSupplier.id, (counts.get(line.lastSupplier.id) ?? 0) + 1);
  let best = '';
  let bestCount = 0;
  for (const [id, count] of counts) {
    if (count > bestCount) {
      best = id;
      bestCount = count;
    }
  }
  return best;
}

/** Gộp các dòng nhu cầu được chọn theo vật tư: mỗi vật tư một dòng mua, số lượng mặc định bằng tổng còn thiếu. */
export function draftLinesFromDemand(demand: readonly PurchaseDemandLine[]): PurchaseDraftLine[] {
  const byMaterial = new Map<string, PurchaseDemandLine[]>();
  for (const line of demand) {
    const key = line.materialCode.toUpperCase();
    byMaterial.set(key, [...(byMaterial.get(key) ?? []), line]);
  }
  return [...byMaterial.values()].map((lines) => ({
    key: lines[0].materialCode,
    materialCode: lines[0].materialCode,
    materialName: lines[0].materialName,
    unit: lines[0].unit,
    quantity: String(round3(lines.reduce((sum, line) => sum + line.remaining, 0))),
    unitPrice: suggestedUnitPrice(lines),
    vat: '',
    note: '',
    sources: lines.map((line) => ({
      proposalLineId: line.proposalLineId,
      proposalCode: line.proposalCode,
      remaining: line.remaining,
      neededOn: line.neededOn,
    })),
  }));
}

/** Dựng bản nháp để sửa một đơn nháp: nguồn giữ nguyên, mỗi nguồn tối đa bằng số đã dành cho nó. */
export function draftLinesFromOrder(order: PurchaseOrder): PurchaseDraftLine[] {
  return order.lines.map((line) => ({
    key: line.id,
    materialCode: line.materialCode,
    materialName: line.materialName,
    unit: line.unit,
    quantity: String(line.quantity),
    unitPrice: line.unitPrice ? String(line.unitPrice) : '',
    vat: line.vatRate === null ? '' : String(line.vatRate),
    note: line.note ?? '',
    sources: line.sources.map((source) => ({
      proposalLineId: source.proposalLineId,
      proposalCode: source.proposalCode,
      remaining: source.quantity,
      neededOn: null,
    })),
  }));
}

export function lineAmount(line: Pick<PurchaseDraftLine, 'quantity' | 'unitPrice'>): number {
  const quantity = parseNumber(line.quantity);
  const price = line.unitPrice.trim() === '' ? 0 : parseNumber(line.unitPrice);
  return Number.isFinite(quantity) && Number.isFinite(price) ? Math.round(quantity * price * 100) / 100 : 0;
}

export function draftSubtotal(lines: readonly PurchaseDraftLine[]): number {
  return Math.round(lines.reduce((sum, line) => sum + lineAmount(line), 0) * 100) / 100;
}

/** Lỗi đầu tiên của bản nháp (tiếng Việt) hoặc `undefined` nếu gửi được. */
export function draftError(supplierId: string, lines: readonly PurchaseDraftLine[]): string | undefined {
  if (!supplierId) return 'Chọn nhà cung cấp.';
  if (lines.length === 0) return 'Thêm ít nhất một vật tư vào đơn.';
  for (const line of lines) {
    const quantity = parseNumber(line.quantity);
    if (!(quantity > 0)) return `Số lượng của ${line.materialCode} phải lớn hơn 0.`;
    if (line.unitPrice.trim() !== '' && !(parseNumber(line.unitPrice) >= 0)) return `Đơn giá của ${line.materialCode} không hợp lệ.`;
    if (line.vat.trim() !== '') {
      const vat = parseNumber(line.vat);
      if (!(vat >= 0 && vat <= 100)) return `Thuế VAT của ${line.materialCode} phải từ 0 đến 100.`;
    }
  }
  return undefined;
}

export function requestFromDraft(
  header: {
    supplierId: string;
    orderDate?: string;
    expectedOn?: string;
    note: string;
    purpose?: PurchasePurpose;
    purposeRefs?: readonly PurchasePurposeRef[];
  },
  lines: readonly PurchaseDraftLine[],
): SavePurchaseOrderRequest {
  return {
    supplierId: header.supplierId,
    ...(header.purpose ? { purpose: header.purpose } : {}),
    ...(header.purposeRefs ? { purposeRefs: header.purposeRefs } : {}),
    ...(header.orderDate ? { orderDate: header.orderDate } : {}),
    expectedOn: header.expectedOn || null,
    note: header.note.trim() || null,
    lines: lines.map<SavePurchaseOrderLineRequest>((line) => {
      const quantity = parseNumber(line.quantity);
      return {
        materialCode: line.materialCode,
        quantity,
        unitPrice: line.unitPrice.trim() === '' ? 0 : parseNumber(line.unitPrice),
        vatRate: line.vat.trim() === '' ? null : parseNumber(line.vat),
        note: line.note.trim() || null,
        sources: allocateSources(line.sources, quantity),
      };
    }),
  };
}
