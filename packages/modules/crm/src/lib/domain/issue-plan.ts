import { DELIVERY_PLANS_MAX, lineWarehouseCode, type DeliveryPlan, type SalesOrderLine } from '@enterprise-platform/contracts-crm';
import { CrmValidationError } from './crm.error.js';
import { round3, type PlanLineInput } from './delivery-plan.js';

/**
 * Yêu cầu xuất kho toàn bộ (hàm thuần): chia phần còn phải giao của đơn thành các đợt mỗi đợt một kho, và kiểm trước
 * phần giữ hàng của từng dòng để không gửi Kho một yêu cầu sẽ xuất sai kho hoặc xuất từ tồn tự do.
 *
 * - Đợt Kế hoạch có sẵn được gửi Kho như đã lập. Đợt chưa chọn kho xuất mà có hàng ở nhiều kho được tách: đợt cũ giữ
 *   hàng của kho đầu tiên (cùng dòng dịch vụ), mỗi kho còn lại thành một đợt mới cùng ngày, địa chỉ, ghi chú.
 * - Số chưa lập đợt (số đơn trừ số các đợt đang chiếm) thành đợt mới theo kho giữ hàng của dòng; dòng dịch vụ còn lại
 *   đi cùng đợt mới đầu tiên có hàng kho (như khi lập đợt bằng tay), không có thì thành một đợt chỉ có dịch vụ.
 */

type PlanLine = Pick<
  SalesOrderLine,
  | 'id'
  | 'lineNo'
  | 'materialCode'
  | 'materialKind'
  | 'quantity'
  | 'plannedQuantity'
  | 'warehouseCode'
  | 'reservationStatus'
  | 'reservationCode'
  | 'reservationId'
  | 'reservedQuantity'
>;

type PlanDelivery = Pick<DeliveryPlan, 'id' | 'code' | 'seq' | 'status' | 'plannedDate' | 'warehouseCode' | 'address' | 'note'> & {
  readonly lines: readonly Pick<DeliveryPlan['lines'][number], 'orderLineId' | 'plannedQuantity' | 'deliveredQuantity'>[];
};

export interface IssuePlanOrder {
  readonly warehouseCode: string | null;
  readonly deliveryAddress: string | null;
  readonly lines: readonly PlanLine[];
  readonly deliveries: readonly PlanDelivery[];
}

/** Một đợt sẽ gửi Kho: đợt có sẵn (`deliveryId`) hoặc đợt mới (`deliveryId` rỗng). */
export interface IssueGroup {
  readonly deliveryId: string | null;
  /** Mã đợt có sẵn (để báo lỗi); đợt mới thì rỗng. */
  readonly deliveryCode: string | null;
  /** Kho xuất; rỗng khi đợt chỉ có dịch vụ. */
  readonly warehouseCode: string | null;
  /** Đợt có sẵn: kho đã chọn tay trên đợt (không phải suy ra từ dòng). */
  readonly explicitWarehouse: boolean;
  /** Đợt có sẵn bị tách: phải ghi lại dòng và kho. */
  readonly changed: boolean;
  readonly plannedDate: string;
  readonly address: string | null;
  readonly note: string | null;
  readonly lines: readonly PlanLineInput[];
}

const isStock = (line: Pick<SalesOrderLine, 'materialKind'> | undefined) => !!line && line.materialKind !== 'SERVICE';

/** Thứ tự kho theo lần xuất hiện đầu tiên của dòng (ổn định giữa các lần gọi). */
function groupByWarehouse<T>(items: readonly T[], warehouseOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = warehouseOf(item);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return groups;
}

export function planIssueAll(order: IssuePlanOrder, options: { readonly plannedDate: string }): IssueGroup[] {
  const byId = new Map(order.lines.map((line) => [line.id, line]));
  const missing = order.lines.filter((line) => isStock(line) && !lineWarehouseCode(line, order.warehouseCode));
  if (missing.length) {
    throw new CrmValidationError(
      'WAREHOUSE_REQUIRED',
      `Chưa có kho cho ${missing.map((line) => `dòng ${line.lineNo} (${line.materialCode})`).join(', ')}; chọn kho của dòng hoặc kho mặc định của đơn.`,
    );
  }
  const warehouseOf = (orderLineId: string) => lineWarehouseCode(byId.get(orderLineId) ?? {}, order.warehouseCode) as string;
  const groups: IssueGroup[] = [];

  for (const delivery of [...order.deliveries].filter((entry) => entry.status === 'PLANNED').sort((a, b) => a.seq - b.seq)) {
    const lines = delivery.lines.map((line) => ({ orderLineId: line.orderLineId, quantity: line.plannedQuantity }));
    const stock = lines.filter((line) => isStock(byId.get(line.orderLineId)));
    const base = {
      deliveryCode: delivery.code,
      plannedDate: delivery.plannedDate,
      address: delivery.address,
      note: delivery.note,
    };
    if (delivery.warehouseCode) {
      groups.push({ ...base, deliveryId: delivery.id, warehouseCode: delivery.warehouseCode, explicitWarehouse: true, changed: false, lines });
      continue;
    }
    const byWarehouse = groupByWarehouse(stock, (line) => warehouseOf(line.orderLineId));
    const warehouses = [...byWarehouse.keys()];
    if (warehouses.length <= 1) {
      groups.push({ ...base, deliveryId: delivery.id, warehouseCode: warehouses[0] ?? null, explicitWarehouse: false, changed: false, lines });
      continue;
    }
    const service = lines.filter((line) => !isStock(byId.get(line.orderLineId)));
    const [first, ...rest] = warehouses;
    groups.push({
      ...base,
      deliveryId: delivery.id,
      warehouseCode: first,
      explicitWarehouse: false,
      changed: true,
      lines: [...(byWarehouse.get(first) ?? []), ...service],
    });
    for (const warehouse of rest) {
      groups.push({ ...base, deliveryId: null, deliveryCode: null, warehouseCode: warehouse, explicitWarehouse: false, changed: true, lines: byWarehouse.get(warehouse) ?? [] });
    }
  }

  // Phần chưa lập đợt: số đơn trừ số các đợt đang chiếm (`plannedQuantity`, gồm cả đợt đã xuất theo số thật).
  const remaining = order.lines
    .map((line) => ({ line, quantity: round3(line.quantity - line.plannedQuantity) }))
    .filter((entry) => entry.quantity > 0);
  const remainingStock = remaining.filter((entry) => isStock(entry.line));
  const remainingService = remaining.filter((entry) => !isStock(entry.line)).map((entry) => ({ orderLineId: entry.line.id, quantity: entry.quantity }));
  const fresh = {
    deliveryId: null,
    deliveryCode: null,
    explicitWarehouse: false,
    changed: true,
    plannedDate: options.plannedDate,
    address: order.deliveryAddress,
    note: null,
  };
  const created: IssueGroup[] = [...groupByWarehouse(remainingStock, (entry) => warehouseOf(entry.line.id))].map(([warehouse, entries]) => ({
    ...fresh,
    warehouseCode: warehouse,
    lines: entries.map((entry) => ({ orderLineId: entry.line.id, quantity: entry.quantity })),
  }));
  if (remainingService.length) {
    if (created.length) created[0] = { ...created[0], lines: [...created[0].lines, ...remainingService] };
    else created.push({ ...fresh, warehouseCode: null, lines: remainingService });
  }
  groups.push(...created);

  const newCount = groups.filter((group) => !group.deliveryId).length;
  if (order.deliveries.length + newCount > DELIVERY_PLANS_MAX) {
    throw new CrmValidationError('TOO_MANY_DELIVERIES', `Mỗi đơn tối đa ${DELIVERY_PLANS_MAX} đợt giao; gộp bớt đợt trước khi yêu cầu xuất toàn bộ.`);
  }
  return groups;
}

/** Một dòng không gửi Kho được, kèm lý do tiếng Việt. */
export interface IssueProblem {
  readonly lineNo: number;
  readonly materialCode: string;
  readonly code: 'RESERVATION_WAREHOUSE_MISMATCH' | 'RESERVATION_INSUFFICIENT' | 'RESERVATION_LOST';
  readonly message: string;
}

/**
 * Kiểm phần giữ hàng của các dòng hàng kho trước khi gửi Kho.
 *
 * - Dòng đang giữ hàng (HELD): đợt phải xuất từ đúng kho giữ hàng, và phần còn giữ (trừ phần các yêu cầu xuất đang
 *   chờ Kho) phải đủ cho số sắp gửi; nếu không, Kho sẽ xuất từ tồn tự do trong khi phần giữ ở kho đúng tự hết hạn.
 * - `strict` (yêu cầu xuất toàn bộ): dòng mất phần giữ (hết hạn, đã nhả) cũng bị chặn, không tự xuất từ tồn tự do.
 *   Yêu cầu xuất từng đợt (không `strict`) giữ cách cũ: dòng mất phần giữ xuất từ tồn khả dụng.
 * - Dòng không có phần giữ (chưa từng giữ) hoặc phần giữ đã xuất đủ thì xuất từ tồn khả dụng như trước.
 */
export function issuePrecheck(
  order: Pick<IssuePlanOrder, 'warehouseCode' | 'lines' | 'deliveries'>,
  groups: readonly Pick<IssueGroup, 'deliveryCode' | 'warehouseCode' | 'lines'>[],
  options: { readonly strict: boolean },
): IssueProblem[] {
  const byId = new Map(order.lines.map((line) => [line.id, line]));
  const needed = new Map<string, number>();
  const mismatched = new Map<string, { group: Pick<IssueGroup, 'deliveryCode' | 'warehouseCode'> }>();
  for (const group of groups) {
    for (const entry of group.lines) {
      const line = byId.get(entry.orderLineId);
      if (!isStock(line)) continue;
      needed.set(entry.orderLineId, round3((needed.get(entry.orderLineId) ?? 0) + entry.quantity));
      const reserved = lineWarehouseCode(line as PlanLine, order.warehouseCode);
      if (group.warehouseCode && reserved && group.warehouseCode !== reserved && !mismatched.has(entry.orderLineId)) {
        mismatched.set(entry.orderLineId, { group });
      }
    }
  }
  // Phần giữ đã dành cho các yêu cầu xuất đang chờ Kho ghi sổ.
  const pending = new Map<string, number>();
  for (const delivery of order.deliveries) {
    if (delivery.status !== 'REQUESTED') continue;
    for (const line of delivery.lines) {
      pending.set(line.orderLineId, round3((pending.get(line.orderLineId) ?? 0) + Math.max(0, line.plannedQuantity - line.deliveredQuantity)));
    }
  }
  const problems: IssueProblem[] = [];
  for (const line of order.lines) {
    const quantity = needed.get(line.id);
    if (!quantity || !isStock(line)) continue;
    const label = `Dòng ${line.lineNo} (${line.materialCode})`;
    const warehouse = lineWarehouseCode(line, order.warehouseCode);
    if (line.reservationStatus === 'HELD' && line.reservationCode) {
      const mismatch = mismatched.get(line.id);
      if (mismatch) {
        problems.push({
          lineNo: line.lineNo,
          materialCode: line.materialCode,
          code: 'RESERVATION_WAREHOUSE_MISMATCH',
          message: `${label}: hàng đang giữ ở kho ${warehouse}, nhưng ${mismatch.group.deliveryCode ? `đợt ${mismatch.group.deliveryCode}` : 'đợt giao'} xuất từ kho ${mismatch.group.warehouseCode}; sửa kho xuất của đợt về ${warehouse} hoặc bỏ trống.`,
        });
        continue;
      }
      const available = round3(line.reservedQuantity - (pending.get(line.id) ?? 0));
      if (available < quantity) {
        problems.push({
          lineNo: line.lineNo,
          materialCode: line.materialCode,
          code: 'RESERVATION_INSUFFICIENT',
          message: `${label}: phần còn giữ ở kho ${warehouse} là ${formatQuantity(Math.max(0, available))}, không đủ ${formatQuantity(quantity)} cần xuất; giảm số lượng đợt giao hoặc chờ Kho xử lý yêu cầu đang chờ.`,
        });
      }
      continue;
    }
    if (options.strict && (line.reservationStatus === 'EXPIRED' || line.reservationStatus === 'RELEASED')) {
      problems.push({
        lineNo: line.lineNo,
        materialCode: line.materialCode,
        code: 'RESERVATION_LOST',
        message: `${label}: phần giữ hàng ${line.reservationStatus === 'EXPIRED' ? 'đã hết hạn' : 'đã được nhả'} ở Kho, hàng không còn được giữ; lập đợt giao và yêu cầu xuất riêng nếu vẫn muốn xuất từ tồn khả dụng.`,
      });
    }
  }
  return problems;
}

function formatQuantity(value: number): string {
  return value.toLocaleString('vi-VN', { maximumFractionDigits: 3 });
}
