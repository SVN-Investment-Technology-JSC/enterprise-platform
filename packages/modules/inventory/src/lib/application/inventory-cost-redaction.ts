/**
 * Che giá vốn khỏi câu trả lời của API Kho cho người KHÔNG có `inventory.cost.read`.
 *
 * Giá vốn nằm rải ở nhiều câu trả lời (báo cáo tồn, báo cáo xuất nhập, dòng chứng từ, kiểm kê, danh mục vật tư, tra cứu...), nên che ở một
 * chỗ tập trung theo TÊN TRƯỜNG thay vì sửa từng mapper. Trường bị che bị BỎ HẲN khỏi JSON (giao diện coi như "không có": cột trống hoặc "—").
 */
export const INVENTORY_COST_FIELDS: ReadonlySet<string> = new Set([
  'avgCost',
  'unitCost',
  'costAmount',
  'totalCostAmount',
  'purchasePrice',
  'stockValue',
  'valueIn',
  'valueOut',
  'differenceValue',
  'totalVarianceValue',
]);

/** Một dòng có `unitCost` thì `value` của nó là thành tiền theo giá vốn (dòng sổ kho trong báo cáo xuất nhập). */
const VALUE_NEEDS_SIBLING = 'unitCost';

// Object thuần của MỌI realm (vm, structuredClone cũng ra object có prototype khác `Object.prototype` của ta): prototype của nó là gốc chuỗi
// (không còn prototype nào nữa). Instance của class (stream, StreamableFile, Buffer, Date...) có prototype cấp 2 nên không bị đụng tới.
const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
};

/** Trả bản sao đã bỏ trường giá vốn; không đụng Buffer, stream, Date... (chỉ đi qua mảng và object thuần). */
export function redactInventoryCost<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => redactInventoryCost(item)) as unknown as T;
  if (!isPlainObject(value)) return value;
  const hasUnitCost = Object.prototype.hasOwnProperty.call(value, VALUE_NEEDS_SIBLING);
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (INVENTORY_COST_FIELDS.has(key)) continue;
    if (key === 'value' && hasUnitCost) continue;
    out[key] = redactInventoryCost(child);
  }
  return out as T;
}
