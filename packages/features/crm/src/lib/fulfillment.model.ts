import {
  CONTRACT_STATUS_TRANSITIONS,
  DELIVERY_ISSUE_CANCELLED_LABEL,
  DELIVERY_STATUS_LABELS,
  SALES_ORDER_STATUS_LABELS,
  SALES_ORDER_STATUS_TRANSITIONS,
  canRequestDeliveryReturn,
  deliveriesToReturn,
  deliveryReturnLabel,
  contractMaterialMissingWarning,
  lineWarehouseCode,
  missingMaterialLines,
  orderMaterialMissingWarning,
  type ContractDetail,
  type ContractStatus,
  type CrmCapabilities,
  type CrmWarehouseOption,
  type DeliveryPlan,
  type DeliveryStatus,
  type PaymentTerm,
  type SalesOrderDetail,
  type SalesOrderStatus,
} from '@enterprise-platform/contracts-crm';

/**
 * Logic thuần của màn hợp đồng, đơn bán (không React): nút nào hiện theo trạng
 * thái và quyền, số còn có thể lập đợt giao. Server kiểm lại mọi thao tác.
 */

type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export const CONTRACT_STATUS_TONE: Readonly<Record<ContractStatus, Tone>> = {
  DRAFT: 'neutral',
  ACTIVE: 'success',
  COMPLETED: 'info',
  EXPIRED: 'warning',
  LIQUIDATED: 'neutral',
  CANCELLED: 'danger',
};

export const ORDER_STATUS_TONE: Readonly<Record<SalesOrderStatus, Tone>> = {
  DRAFT: 'neutral',
  CREDIT_PENDING: 'warning',
  CONFIRMED: 'info',
  DELIVERING: 'info',
  PARTIAL: 'warning',
  DELIVERED: 'success',
  DONE: 'success',
  CANCELLED: 'danger',
};

export const DELIVERY_STATUS_TONE: Readonly<Record<DeliveryStatus, Tone>> = {
  PLANNED: 'neutral',
  REQUESTED: 'info',
  ISSUED: 'success',
  CANCELLED: 'danger',
  REVERSED: 'warning',
};

/** Nhãn thao tác trên hợp đồng, đơn (nhật ký, dòng thời gian). */
export const FULFILLMENT_ACTION_LABELS: Readonly<Record<string, string>> = {
  create: 'Lập',
  confirm: 'Xác nhận',
  cancel: 'Huỷ',
  complete: 'Hoàn thành',
  liquidate: 'Thanh lý',
  expire: 'Hết hạn',
  close: 'Đóng đơn',
  'auto-complete': 'Tự hoàn tất',
  'credit-check': 'Chờ duyệt hạn mức',
  'credit-approve': 'Duyệt vượt hạn mức',
  'credit-reject': 'Từ chối vượt hạn mức',
  'credit-unreserved': 'Đã duyệt hạn mức nhưng chưa giữ được hàng',
  'credit-redirect': 'Chuyển sang duyệt hạn mức trực tiếp',
  'release-reservation': 'Nhả phần giữ hàng còn lại',
  'payment-term-due': 'Đợt thanh toán đến hạn',
  'request-issue': 'Yêu cầu xuất kho',
  'plan-issue-all': 'Lập đợt theo kho để xuất toàn bộ',
  'issue-cancelled': 'Huỷ yêu cầu xuất',
  'issued-unaccounted': 'Kho xuất cho đơn đã huỷ (cần xử lý tay)',
  deliver: 'Kho đã xuất',
  'deliver-service': 'Ghi nhận giao dịch vụ',
  'reverse-delivery': 'Đảo chứng từ xuất',
  'reservation-expired': 'Phần giữ hàng hết hạn',
  'return-requested': 'Yêu cầu Kho nhập trả',
  'return-drafted': 'Kho lập phiếu nhập trả nháp',
  'delivery-returned': 'Kho đã nhập trả',
  'return-cancelled': 'Kho huỷ phiếu nhập trả',
  'return-settled': 'Kho không lập phiếu nhập trả',
  'return-reversed': 'Kho đảo phiếu nhập trả (cần xử lý tay)',
};

export type ContractUiAction = 'edit' | 'confirm' | 'cancel' | 'complete' | 'liquidate';

export function contractActions(detail: Pick<ContractDetail, 'status'>, capabilities: CrmCapabilities): ContractUiAction[] {
  if (!(capabilities.isTenantAdmin || capabilities.canWriteContract)) return [];
  const next = CONTRACT_STATUS_TRANSITIONS[detail.status];
  const actions: ContractUiAction[] = [];
  if (detail.status === 'DRAFT') actions.push('edit');
  if (next.includes('ACTIVE')) actions.push('confirm');
  if (next.includes('COMPLETED')) actions.push('complete');
  if (next.includes('LIQUIDATED')) actions.push('liquidate');
  if (next.includes('CANCELLED')) actions.push('cancel');
  return actions;
}

/** Đợt ghi nhận bằng tay được: nghiệm thu, và giao đủ khi còn đơn treo không giao (T8-08). */
const MANUAL_TRIGGER_CONDITIONS: readonly PaymentTerm['condition'][] = ['ACCEPTANCE', 'FULL_DELIVERY'];

/**
 * Nút "Ghi nhận" của đợt thanh toán điều kiện nghiệm thu (T5-18) hoặc giao đủ
 * hàng (T8-08): hợp đồng Hiệu lực hoặc Hoàn thành, đợt chưa đến hạn, người có
 * quyền hợp đồng.
 */
export function canTriggerPaymentTerm(
  contract: Pick<ContractDetail, 'status'>,
  term: Pick<PaymentTerm, 'condition' | 'status'>,
  capabilities: CrmCapabilities,
): boolean {
  if (!(capabilities.isTenantAdmin || capabilities.canWriteContract)) return false;
  if (contract.status !== 'ACTIVE' && contract.status !== 'COMPLETED') return false;
  return MANUAL_TRIGGER_CONDITIONS.includes(term.condition) && term.status === 'PENDING';
}

/** Chữ nút, tiêu đề hộp thoại và ô ngày khi ghi nhận đợt bằng tay, theo điều kiện của đợt. */
export function paymentTermTriggerLabels(term: Pick<PaymentTerm, 'condition'>): { action: string; dateLabel: string } {
  return term.condition === 'FULL_DELIVERY'
    ? { action: 'Ghi nhận giao đủ', dateLabel: 'Ngày giao đủ' }
    : { action: 'Ghi nhận nghiệm thu', dateLabel: 'Ngày nghiệm thu' };
}

/** Tuỳ chọn ô chọn kho (T4-19): kho đang hoạt động; kho đang chọn luôn có mặt (kể cả đã ngừng hay Kho không trả). */
export function warehouseOptions(
  warehouses: readonly CrmWarehouseOption[],
  current: string | null | undefined,
): { value: string; label: string; badge?: string }[] {
  const options = warehouses
    .filter((warehouse) => warehouse.isActive || warehouse.code === current)
    .map((warehouse) => ({ value: warehouse.code, label: warehouse.name, badge: warehouse.isActive ? warehouse.code : `${warehouse.code} · ngừng` }));
  if (current && !options.some((option) => option.value === current)) options.unshift({ value: current, label: current, badge: current });
  return options;
}

export type OrderUiAction = 'edit' | 'confirm' | 'plan' | 'cancel' | 'close';

function canCancelShippedOrder(capabilities: CrmCapabilities): boolean {
  return capabilities.isTenantAdmin || capabilities.canCancelShippedOrder === true;
}

export function orderActions(
  detail: Pick<SalesOrderDetail, 'status' | 'lines'> & Partial<Pick<SalesOrderDetail, 'deliveries'>>,
  capabilities: CrmCapabilities,
): OrderUiAction[] {
  if (!(capabilities.isTenantAdmin || capabilities.canWriteOrder)) return [];
  const next = SALES_ORDER_STATUS_TRANSITIONS[detail.status];
  const actions: OrderUiAction[] = [];
  if (detail.status === 'DRAFT') actions.push('edit');
  // Chờ duyệt hạn mức chỉ sang Đã xác nhận qua quyết định duyệt (D5), không xác nhận tay.
  if (next.includes('CONFIRMED') && detail.lines.length && detail.status !== 'CREDIT_PENDING') actions.push('confirm');
  if (['DRAFT', 'CREDIT_PENDING', 'CONFIRMED', 'DELIVERING', 'PARTIAL'].includes(detail.status)) actions.push('plan');
  // Đơn đã có hàng xuất kho (phải nhập trả): chỉ quản lý kinh doanh huỷ được (server kiểm lại).
  const hasReturns = deliveriesToReturn({ deliveries: detail.deliveries ?? [] }).length > 0;
  if (next.includes('CANCELLED') && (!hasReturns || canCancelShippedOrder(capabilities))) actions.push('cancel');
  if (next.includes('DONE') && (capabilities.isTenantAdmin || capabilities.canCloseOrder === true)) actions.push('close');
  return actions;
}

/** Một dòng của bảng "Phiếu nhập trả sẽ tạo" trong hộp huỷ đơn. */
export interface CancelReturnRow {
  readonly key: string;
  readonly deliveryCode: string;
  readonly issueDocumentCode: string | null;
  readonly materialCode: string;
  readonly materialName: string;
  readonly unit: string;
  readonly quantity: number;
  readonly serials: readonly string[];
}

/** Những gì huỷ đơn sẽ làm, tính tại chỗ từ chi tiết đơn (server làm và kiểm lại). */
export interface OrderCancelPlan {
  /** Đợt Kế hoạch sẽ bỏ. */
  readonly dropped: readonly string[];
  /** Đợt đang chờ Kho xuất: huỷ yêu cầu xuất ở Kho (Kho đã ghi sổ thì tự lập phiếu nhập trả). */
  readonly cancelledRequests: readonly { readonly deliveryCode: string; readonly documentCode: string | null }[];
  /** Hàng đã xuất sẽ được yêu cầu nhập trả. */
  readonly returns: readonly CancelReturnRow[];
  /** Mã các đợt sẽ có phiếu nhập trả. */
  readonly returnDeliveries: readonly string[];
  /** Dịch vụ đã giao giữ công nợ. */
  readonly keptServices: readonly { readonly materialName: string; readonly quantity: number; readonly unit: string }[];
  /** Công nợ ước tính sẽ ghi bút đảo khi Kho ghi sổ đủ các phiếu nhập trả (gồm VAT, theo đơn giá của dòng). */
  readonly receivableReversal: number;
  /** Đã thu của đơn: huỷ không tự hoàn tiền. */
  readonly collected: number;
  /** Đơn thuộc hợp đồng: công nợ theo đợt thanh toán của hợp đồng không tự đảo. */
  readonly underContract: boolean;
  /** Cần quản lý kinh doanh và xác nhận nhập trả. */
  readonly needsReturn: boolean;
}

export function orderCancelPlan(
  order: Pick<SalesOrderDetail, 'lines' | 'deliveries' | 'contractId'> & { readonly receivable?: SalesOrderDetail['receivable'] },
): OrderCancelPlan {
  const byId = new Map(order.lines.map((line) => [line.id, line]));
  const toReturn = deliveriesToReturn(order);
  const returns: CancelReturnRow[] = [];
  let reversal = 0;
  for (const delivery of toReturn) {
    for (const line of delivery.lines) {
      if (line.materialKind === 'SERVICE' || line.deliveredQuantity <= 0) continue;
      returns.push({
        key: `${delivery.id}:${line.id}`,
        deliveryCode: delivery.code,
        issueDocumentCode: delivery.issueDocumentCode,
        materialCode: line.materialCode,
        materialName: line.materialName,
        unit: line.unit,
        quantity: line.deliveredQuantity,
        serials: line.serials,
      });
      const orderLine = byId.get(line.orderLineId);
      if (orderLine && orderLine.quantity > 0) reversal += (orderLine.lineTotal / orderLine.quantity) * line.deliveredQuantity;
    }
  }
  const keptServices = order.deliveries
    .filter((delivery) => delivery.status === 'ISSUED' || delivery.status === 'REVERSED')
    .flatMap((delivery) => delivery.lines)
    .filter((line) => line.materialKind === 'SERVICE' && line.deliveredQuantity > 0)
    .map((line) => ({ materialName: line.materialName, quantity: line.deliveredQuantity, unit: line.unit }));
  return {
    dropped: order.deliveries.filter((delivery) => delivery.status === 'PLANNED').map((delivery) => delivery.code),
    cancelledRequests: order.deliveries
      .filter((delivery) => delivery.status === 'REQUESTED')
      .map((delivery) => ({ deliveryCode: delivery.code, documentCode: delivery.issueDocumentCode })),
    returns,
    returnDeliveries: toReturn.map((delivery) => delivery.code),
    keptServices,
    receivableReversal: Math.round(reversal),
    collected: order.receivable?.collected ?? 0,
    underContract: Boolean(order.contractId),
    needsReturn: toReturn.length > 0,
  };
}

/** Nút "Yêu cầu nhập trả phần còn lại" của đợt: đơn đã huỷ, đợt còn hàng, quản lý kinh doanh. */
export function canRequestReturn(
  order: Pick<SalesOrderDetail, 'status'>,
  delivery: Pick<DeliveryPlan, 'status' | 'issueDocumentId' | 'returnStatus' | 'lines'>,
  capabilities: CrmCapabilities,
): boolean {
  return (capabilities.isTenantAdmin || capabilities.canWriteOrder) && canCancelShippedOrder(capabilities) && canRequestDeliveryReturn(order, delivery);
}

/**
 * Nhãn trạng thái đợt: đợt Kế hoạch mà yêu cầu xuất gần nhất bị Kho huỷ thì "Kho đã huỷ"; đợt có nhập trả (đơn huỷ
 * sau khi xuất) thì "Chờ nhập trả", "Đã nhập trả", "Đã nhập trả một phần", "Kho huỷ phiếu nhập trả".
 */
export function deliveryStatusLabel(delivery: Pick<DeliveryPlan, 'status' | 'lastIssueCancel'> & Partial<Pick<DeliveryPlan, 'returnStatus'>>): string {
  if (delivery.status === 'PLANNED' && delivery.lastIssueCancel?.by === 'INVENTORY') return DELIVERY_ISSUE_CANCELLED_LABEL;
  return deliveryReturnLabel({ status: delivery.status, returnStatus: delivery.returnStatus ?? null }) ?? DELIVERY_STATUS_LABELS[delivery.status];
}

/** Màu nhãn trạng thái đợt (cùng quy tắc với `deliveryStatusLabel`). */
export function deliveryStatusTone(delivery: Pick<DeliveryPlan, 'status' | 'lastIssueCancel'> & Partial<Pick<DeliveryPlan, 'returnStatus'>>): Tone {
  if (delivery.status === 'PLANNED' && delivery.lastIssueCancel?.by === 'INVENTORY') return 'warning';
  if (deliveryReturnLabel({ status: delivery.status, returnStatus: delivery.returnStatus ?? null })) {
    if (delivery.returnStatus === 'CANCELLED') return 'danger';
    if (delivery.returnStatus === 'POSTED' && delivery.status === 'REVERSED') return 'neutral';
    return 'warning';
  }
  return DELIVERY_STATUS_TONE[delivery.status];
}

/** Rút được yêu cầu xuất: đợt đang chờ Kho xuất (có chứng từ), người có quyền ghi đơn. */
export function canCancelIssue(order: Pick<SalesOrderDetail, 'status'>, delivery: Pick<DeliveryPlan, 'status' | 'issueDocumentId'>): boolean {
  return ['DELIVERING', 'PARTIAL', 'CONFIRMED'].includes(order.status) && delivery.status === 'REQUESTED' && !!delivery.issueDocumentId;
}

/** Một nhóm trong bản tóm tắt "Yêu cầu xuất kho toàn bộ". */
export interface IssueAllWarehouse {
  /** Kho giữ hàng (đơn cũ); rỗng khi chưa chọn kho (đơn không giữ hàng: Kho chọn kho xuất) hoặc là phần dịch vụ. */
  readonly warehouseCode: string | null;
  /** Phần chỉ có dịch vụ (không qua Kho). */
  readonly service: boolean;
  readonly lines: number;
  readonly quantity: number;
}

/**
 * Tóm tắt những gì "Yêu cầu xuất kho toàn bộ" sẽ gửi: đợt Kế hoạch có sẵn và phần chưa lập đợt. Đơn cũ đã giữ hàng chia
 * theo kho giữ hàng của dòng; đơn không giữ hàng chỉ có một nhóm hàng chưa chọn kho (Kho chọn kho xuất). Server chia đợt
 * và kiểm lại; đây chỉ để người dùng xem trước. Rỗng là không còn gì để yêu cầu xuất.
 */
export function issueAllSummary(order: Pick<SalesOrderDetail, 'warehouseCode' | 'lines' | 'deliveries'>): IssueAllWarehouse[] {
  const byId = new Map(order.lines.map((line) => [line.id, line]));
  const SERVICE_KEY = '\u0000service';
  const totals = new Map<string, { lines: Set<string>; quantity: number }>();
  const add = (key: string, lineId: string, quantity: number) => {
    if (quantity <= 0) return;
    const entry = totals.get(key) ?? { lines: new Set<string>(), quantity: 0 };
    entry.lines.add(lineId);
    entry.quantity = Math.round((entry.quantity + quantity) * 1000) / 1000;
    totals.set(key, entry);
  };
  const keyOf = (lineId: string, deliveryWarehouse: string | null) => {
    const line = byId.get(lineId);
    if (!line || line.materialKind === 'SERVICE') return SERVICE_KEY;
    return deliveryWarehouse ?? lineWarehouseCode(line, order.warehouseCode) ?? '';
  };
  for (const delivery of order.deliveries) {
    if (delivery.status !== 'PLANNED') continue;
    for (const line of delivery.lines) add(keyOf(line.orderLineId, delivery.warehouseCode), line.orderLineId, line.plannedQuantity);
  }
  for (const line of order.lines) add(keyOf(line.id, null), line.id, line.quantity - line.plannedQuantity);
  const rank = (key: string) => (key === SERVICE_KEY ? 2 : key === '' ? 1 : 0);
  return [...totals.entries()]
    .map(([key, entry]) => ({ key, warehouseCode: key === SERVICE_KEY || key === '' ? null : key, service: key === SERVICE_KEY, lines: entry.lines.size, quantity: entry.quantity }))
    .sort((left, right) => rank(left.key) - rank(right.key) || (left.warehouseCode ?? '').localeCompare(right.warehouseCode ?? ''))
    .map((entry) => ({ warehouseCode: entry.warehouseCode, service: entry.service, lines: entry.lines, quantity: entry.quantity }));
}

/** Nút "Yêu cầu xuất kho toàn bộ": đơn đã xác nhận, chưa giao đủ, còn số lượng để gửi Kho. */
export function canRequestIssueAll(order: Pick<SalesOrderDetail, 'status' | 'warehouseCode' | 'lines' | 'deliveries'>): boolean {
  return ['CONFIRMED', 'DELIVERING', 'PARTIAL'].includes(order.status) && issueAllSummary(order).length > 0;
}

/** Đợt yêu cầu xuất được: đợt Kế hoạch của đơn đã xác nhận, chưa giao đủ. */
export function canRequestDelivery(order: Pick<SalesOrderDetail, 'status'>, delivery: Pick<DeliveryPlan, 'status'>): boolean {
  return ['CONFIRMED', 'DELIVERING', 'PARTIAL'].includes(order.status) && delivery.status === 'PLANNED';
}

/**
 * Số còn lập đợt được của từng dòng đơn (để điền sẵn khi thêm đợt). Sửa một
 * đợt thì cộng lại phần của chính đợt đó.
 */
export function remainingToPlan(order: Pick<SalesOrderDetail, 'lines' | 'deliveries'>, editing?: DeliveryPlan): Map<string, number> {
  const remaining = new Map<string, number>();
  for (const line of order.lines) {
    const own = editing?.lines.find((entry) => entry.orderLineId === line.id)?.plannedQuantity ?? 0;
    remaining.set(line.id, Math.max(0, Math.round((line.quantity - line.plannedQuantity + own) * 1000) / 1000));
  }
  return remaining;
}

/** Tổng phần trăm và số tiền của lưới đợt thanh toán đang nhập (đợt phần trăm quy ra tiền). */
export function paymentTermTotals(
  terms: readonly { percent?: number | null; amount?: number | null }[],
  value: number,
): { percent: number; amount: number; balanced: boolean } {
  let percent = 0;
  let amount = 0;
  for (const term of terms) {
    if (term.percent !== undefined && term.percent !== null) {
      percent += term.percent;
      amount += Math.round((value * term.percent) / 100);
    } else if (term.amount !== undefined && term.amount !== null) {
      amount += term.amount;
      percent += value > 0 ? (term.amount / value) * 100 : 0;
    }
  }
  const roundedPercent = Math.round(percent * 10_000) / 10_000;
  return { percent: roundedPercent, amount, balanced: terms.length === 0 || Math.abs(amount - value) <= terms.length };
}

/** `YYYY-MM-DD` thành `DD/MM/YYYY`. */
export function formatDay(value: string | null | undefined): string {
  return value ? value.split('-').reverse().join('/') : '';
}

/** Số lượng kiểu Việt Nam, tối đa 3 chữ số thập phân. */
export function formatQuantity(value: number | null | undefined): string {
  return value === null || value === undefined ? '' : value.toLocaleString('vi-VN', { maximumFractionDigits: 3 });
}

/** Cảnh báo "dòng dùng vật tư đã bị xoá khỏi Kho" ở đầu trang chi tiết đơn bán, hợp đồng. */
export interface MaterialMissingNotice {
  /** Số dòng bị đánh dấu. */
  readonly count: number;
  /** "Có n dòng dùng vật tư đã bị xoá khỏi Kho. ..." */
  readonly text: string;
  /** Mã vật tư các dòng bị đánh dấu, đúng thứ tự dòng. */
  readonly lines: readonly string[];
  /** Cách xử lý khi không đổi vật tư ngay trên trang được (luật hiện hành không cho sửa dòng); rỗng nếu đổi được. */
  readonly help: string | null;
}

/**
 * Đơn có dòng mất vật tư: lời cảnh báo và hướng xử lý. `canEditLines`: đổi vật tư, bỏ dòng ngay trên trang được (đơn
 * Nháp, không lập từ báo giá, có quyền ghi đơn). Không đổi dòng được thì nói rõ vì sao và cách xử lý (huỷ, lập đơn mới);
 * không đụng các luật khoá dòng, giá của đơn.
 */
export function orderMaterialMissingNotice(
  order: Pick<SalesOrderDetail, 'status' | 'source' | 'lines'>,
  canEditLines: boolean,
  canWrite: boolean,
): MaterialMissingNotice | null {
  const missing = missingMaterialLines(order.lines);
  if (!missing.length) return null;
  let help: string | null = null;
  if (!canEditLines) {
    if (order.status === 'DONE' || order.status === 'CANCELLED') {
      help = `Đơn đã ở trạng thái "${SALES_ORDER_STATUS_LABELS[order.status]}", chỉ để tra cứu; không cần xử lý.`;
    } else if (!canWrite) {
      help = 'Bạn không có quyền sửa đơn; nhờ người có quyền lập đơn bán đổi vật tư hoặc xoá dòng.';
    } else if (order.status === 'DRAFT') {
      help = 'Đơn lập từ báo giá giữ đúng dòng của báo giá nên không đổi vật tư tại đây: huỷ đơn này, đổi vật tư ở báo giá rồi lập đơn mới.';
    } else if (order.status === 'CREDIT_PENDING' || order.status === 'CONFIRMED') {
      help = `Đơn đang "${SALES_ORDER_STATUS_LABELS[order.status]}" nên không sửa dòng được: huỷ đơn (phần giữ hàng được nhả) rồi lập đơn mới với vật tư thay thế.`;
    } else {
      help =
        'Đơn đã có hoặc đang xuất kho nên không sửa dòng được: nhờ quản lý kinh doanh huỷ đơn (hàng đã xuất được nhập trả) rồi lập đơn mới với vật tư thay thế.';
    }
  }
  return {
    count: missing.length,
    text: orderMaterialMissingWarning(missing.length),
    lines: missing.map((line) => `Dòng ${line.lineNo}: ${line.materialCode}`),
    help,
  };
}

/** Như `orderMaterialMissingNotice` cho hợp đồng: chỉ hợp đồng Nháp không lập từ báo giá mới sửa được dòng. */
export function contractMaterialMissingNotice(
  contract: Pick<ContractDetail, 'status' | 'quoteId' | 'lines'>,
  canEditLines: boolean,
  canWrite: boolean,
): MaterialMissingNotice | null {
  const missing = missingMaterialLines(contract.lines);
  if (!missing.length) return null;
  let help: string | null = null;
  if (!canEditLines) {
    if (contract.status === 'DRAFT' && contract.quoteId) {
      help = 'Hợp đồng lập từ báo giá giữ đúng dòng của báo giá: đổi vật tư ở báo giá rồi lập lại hợp đồng.';
    } else if (!canWrite) {
      help = 'Bạn không có quyền sửa hợp đồng; nhờ người có quyền quản lý hợp đồng đổi vật tư hoặc xoá dòng.';
    } else if (contract.status === 'ACTIVE') {
      help =
        'Hợp đồng đã hiệu lực nên không sửa dòng được: nếu chưa có đơn giao hàng thì huỷ hợp đồng rồi lập hợp đồng mới với vật tư thay thế; đơn bán mới nên chọn vật tư thay thế.';
    } else {
      help = 'Hợp đồng không còn ở trạng thái Nháp nên không sửa dòng được; chỉ để tra cứu.';
    }
  }
  return {
    count: missing.length,
    text: contractMaterialMissingWarning(missing.length),
    lines: missing.map((line) => `Dòng ${line.lineNo}: ${line.materialCode}`),
    help,
  };
}
