/**
 * Báo giá ERP ↔ phiếu khối lượng Testinghub: dựng nội dung gửi sang (`POST /integrations/erp/volume-lists`) từ báo giá
 * khách đã chấp nhận, và đổi lỗi Testinghub trả về thành câu tiếng Việt ghi lên báo giá.
 *
 * Quy tắc:
 * - chỉ dòng có thiết bị (nhà máy và ký hiệu thiết bị) sang; dòng phí, công tác không gắn thiết bị ở lại ERP;
 * - dòng cùng nhà máy, cấp áp, thiết bị (so không phân biệt hoa thường, khoảng trắng) gộp thành một thiết bị, mỗi dòng
 *   là một chỉ tiêu: mã giá = mã dịch vụ ERP, số lượng = số lượng dòng, đơn giá = đơn giá sau chiết khấu dòng, trước VAT;
 * - chiết khấu tổng đơn thành `discount_percent` (phần trăm nhập, hoặc số tiền chia cho thành tiền các dòng);
 * - VAT, phí vận chuyển, phí khác không sang (Testinghub tính trước thuế).
 */

export interface TestinghubQuoteLine {
  readonly materialCode: string;
  readonly materialName: string;
  readonly quantity: number;
  /** Đơn giá sau chiết khấu dòng, trước VAT. */
  readonly unitPrice: number;
  readonly lineAmount: number;
  readonly plantName: string | null;
  readonly voltageKv: number | null;
  readonly deviceName: string | null;
}

export interface TestinghubQuote {
  readonly code: string;
  readonly quoteName: string | null;
  readonly customerName: string;
  readonly customerAddress: string | null;
  readonly ownerName: string | null;
  readonly quoteDate: string | null;
  readonly note: string | null;
  readonly orderDiscountPercent: number | null;
  readonly orderDiscountTotal: number;
  readonly lines: readonly TestinghubQuoteLine[];
}

export interface TestinghubIndicatorPayload {
  readonly price_code: string;
  readonly quantity: number;
  readonly unit_price: number;
  readonly price_note: string | null;
}

export interface TestinghubDevicePayload {
  readonly plant_name: string;
  readonly voltage_kv: number | null;
  readonly device_name: string;
  readonly quantity: number;
  readonly indicators: readonly TestinghubIndicatorPayload[];
}

export interface TestinghubVolumePayload {
  readonly external_ref: string;
  readonly customer_name: string;
  readonly customer_address: string | null;
  readonly scope_name: string;
  readonly received_date: string | null;
  readonly in_charge_name: string | null;
  readonly discount_percent: number;
  readonly volume_note: string | null;
  readonly devices: readonly TestinghubDevicePayload[];
}

/** Giới hạn của Testinghub cho một phiếu. */
const TEXT_MAX = 500;
const DEVICES_MAX = 1000;
const INDICATORS_MAX = 200;

const clean = (value: string | null | undefined): string => (value ?? '').replace(/\s+/g, ' ').trim();
const deviceKey = (line: TestinghubQuoteLine) =>
  [clean(line.plantName).toLowerCase(), line.voltageKv ?? '', clean(line.deviceName).toLowerCase()].join('\u0000');

/** Dòng có đủ thiết bị để sang Testinghub. */
export function isTestinghubLine(line: Pick<TestinghubQuoteLine, 'plantName' | 'deviceName' | 'materialCode'>): boolean {
  return Boolean(clean(line.plantName) && clean(line.deviceName) && clean(line.materialCode));
}

/** Phần trăm chiết khấu tổng đơn áp cho phiếu (0–100, 4 chữ số thập phân). */
export function orderDiscountPercent(quote: Pick<TestinghubQuote, 'orderDiscountPercent' | 'orderDiscountTotal' | 'lines'>): number {
  if (quote.orderDiscountPercent !== null && quote.orderDiscountPercent > 0) return Math.min(100, round(quote.orderDiscountPercent, 4));
  const base = quote.lines.reduce((sum, line) => sum + line.lineAmount, 0);
  if (quote.orderDiscountTotal <= 0 || base <= 0) return 0;
  return Math.min(100, round((quote.orderDiscountTotal / base) * 100, 4));
}

/**
 * Nội dung phiếu từ báo giá. Rỗng khi báo giá không có dòng nào gắn thiết bị (không phải báo giá thí nghiệm). Ném lỗi
 * khi vượt giới hạn của Testinghub (để ghi lên báo giá, không gửi).
 */
export function buildTestinghubVolume(quote: TestinghubQuote): TestinghubVolumePayload | null {
  const groups = new Map<string, { first: TestinghubQuoteLine; lines: TestinghubQuoteLine[] }>();
  for (const line of quote.lines) {
    if (!isTestinghubLine(line)) continue;
    const key = deviceKey(line);
    const group = groups.get(key);
    if (group) group.lines.push(line);
    else groups.set(key, { first: line, lines: [line] });
  }
  if (!groups.size) return null;
  if (groups.size > DEVICES_MAX) throw new TestinghubPayloadError(`Báo giá có quá ${DEVICES_MAX} thiết bị.`);
  const devices = [...groups.values()].map(({ first, lines }): TestinghubDevicePayload => {
    const label = `${clean(first.plantName)} › ${clean(first.deviceName)}`;
    if (lines.length > INDICATORS_MAX) throw new TestinghubPayloadError(`Thiết bị ${label} có quá ${INDICATORS_MAX} dòng.`);
    if (clean(first.plantName).length > TEXT_MAX || clean(first.deviceName).length > TEXT_MAX) {
      throw new TestinghubPayloadError(`Tên nhà máy, thiết bị của ${label.slice(0, 80)} quá ${TEXT_MAX} ký tự.`);
    }
    return {
      plant_name: clean(first.plantName),
      voltage_kv: first.voltageKv,
      device_name: clean(first.deviceName),
      quantity: 1,
      indicators: lines.map((line) => ({
        price_code: clean(line.materialCode),
        quantity: line.quantity,
        unit_price: round(line.unitPrice, 2),
        price_note: null,
      })),
    };
  });
  const customer = clean(quote.customerName).slice(0, TEXT_MAX) || quote.code;
  return {
    external_ref: quote.code,
    customer_name: customer,
    customer_address: clean(quote.customerAddress) || null,
    scope_name: (clean(quote.quoteName) || `Báo giá ${quote.code}`).slice(0, TEXT_MAX),
    received_date: quote.quoteDate,
    in_charge_name: clean(quote.ownerName).slice(0, 255) || null,
    discount_percent: orderDiscountPercent(quote),
    volume_note: clean(quote.note) || null,
    devices,
  };
}

/** Nội dung báo giá vượt giới hạn của Testinghub: ghi lên báo giá, không gửi. */
export class TestinghubPayloadError extends Error {}

const REJECTION_MESSAGES: Readonly<Record<string, string>> = {
  'ERR_VOLUME::INVALID_PRICE_CODE': 'Mã dịch vụ chưa có trong bảng mã giá Testinghub',
  'ERR_VOLUME::INVALID_CATEGORY': 'Mã dịch vụ chưa gắn hạng mục thí nghiệm, hoặc một thiết bị có hai dòng cùng hạng mục',
  'ERR_VOLUME::INVALID_DEVICE_TYPE': 'Không xác định được loại thiết bị từ các mã dịch vụ của thiết bị',
};

/** Câu tiếng Việt ghi lên báo giá từ lỗi 400 của Testinghub (`"<mã> [chi tiết]"` hoặc danh sách lỗi kiểm dữ liệu). */
export function testinghubRejectionText(message: unknown): string {
  const text = Array.isArray(message) ? message.map(String).join('; ') : typeof message === 'string' ? message : '';
  const match = /^(ERR_[A-Z_]+::[A-Z_]+)(?:\s*\[(.*)\])?$/s.exec(text.trim());
  if (match) {
    const label = REJECTION_MESSAGES[match[1]];
    if (label) return `${label}: ${match[2] ?? ''}`.replace(/:\s*$/, '.').slice(0, 1000);
  }
  return `Testinghub từ chối phiếu: ${text || 'không rõ lý do'}.`.slice(0, 1000);
}

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}
