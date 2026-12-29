import type { QuoteStatus } from '@enterprise-platform/contracts-crm';
import type { TestinghubProposal } from './quote-volume.js';

/**
 * Báo giá ERP ↔ phiếu khối lượng Testinghub: dựng nội dung gửi sang (`POST /integrations/erp/volume-lists`) từ phiên bản
 * hiện tại của báo giá, và đổi lỗi Testinghub trả về thành câu tiếng Việt ghi lên báo giá.
 *
 * Phiếu có ngay từ lúc lập báo giá: khách, hạng mục, số báo giá, ngày; dịch vụ và tổng tiền nằm ở ghi chú. Nhà máy, thiết
 * bị, chỉ tiêu do bên thí nghiệm nhập trên phiếu hoặc duyệt từ đề xuất (`quote-volume.ts`), nên mã dịch vụ ERP không cần
 * trùng mã giá Testinghub.
 */

export interface TestinghubQuoteLine {
  readonly materialCode: string;
  readonly materialName: string;
  readonly unit: string | null;
  readonly quantity: number;
  readonly plantName: string | null;
  readonly voltageKv: number | null;
  readonly deviceName: string | null;
}

export interface TestinghubQuote {
  /** Id báo giá: nối phiếu với báo giá, vì mã báo giá đổi được. */
  readonly id: string;
  readonly code: string;
  readonly status: QuoteStatus;
  readonly quoteName: string | null;
  readonly customerName: string;
  readonly customerAddress: string | null;
  readonly quoteDate: string | null;
  readonly note: string | null;
  readonly totalAmount: number;
  readonly lines: readonly TestinghubQuoteLine[];
}

export interface TestinghubVolumeContent {
  readonly external_ref: string;
  /** `declined`: khách từ chối, Testinghub huỷ phiếu nếu chưa chốt. */
  readonly quote_state: 'open' | 'declined';
  readonly volume_code: string;
  readonly customer_name: string;
  readonly customer_address: string | null;
  readonly scope_name: string;
  readonly received_date: string | null;
  readonly volume_note: string | null;
  /** Nhà máy, thiết bị, hạng mục đề xuất; rỗng là báo giá không có. Vắng khi Testinghub chưa nhận đề xuất. */
  readonly proposal?: TestinghubProposal | null;
}

/** Báo giá đã xoá ở ERP: Testinghub xoá phiếu còn trống, huỷ phiếu đã nhập thiết bị. */
export interface TestinghubVolumeRemoval {
  readonly external_ref: string;
  readonly quote_state: 'deleted';
}

export type TestinghubVolumePayload = TestinghubVolumeContent | TestinghubVolumeRemoval;

/** Giới hạn của Testinghub cho tên khách, hạng mục và số phiếu. */
const TEXT_MAX = 500;
const CODE_MAX = 64;
/** Số dòng dịch vụ ghi vào ghi chú; nhiều hơn thì ghi số dòng còn lại. */
const NOTE_LINES_MAX = 100;

const clean = (value: string | null | undefined): string => (value ?? '').replace(/\s+/g, ' ').trim();
const amount = (value: number) => new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 3 }).format(value);

/** Nội dung phiếu từ báo giá. */
export function buildTestinghubVolume(quote: TestinghubQuote): TestinghubVolumeContent {
  return {
    external_ref: quote.id,
    quote_state: quote.status === 'DECLINED' ? 'declined' : 'open',
    volume_code: quote.code.slice(0, CODE_MAX),
    customer_name: (clean(quote.customerName) || quote.code).slice(0, TEXT_MAX),
    customer_address: clean(quote.customerAddress) || null,
    scope_name: (clean(quote.quoteName) || `Báo giá ${quote.code}`).slice(0, TEXT_MAX),
    received_date: quote.quoteDate,
    volume_note: volumeNote(quote) || null,
  };
}

/** Ghi chú phiếu: từng dịch vụ (mã, số lượng, thiết bị nếu có), tổng tiền, ghi chú của báo giá. */
function volumeNote(quote: TestinghubQuote): string {
  const rows = quote.lines.slice(0, NOTE_LINES_MAX).map((line, index) => {
    const device = [clean(line.plantName), line.voltageKv === null ? '' : `${amount(line.voltageKv)} kV`, clean(line.deviceName)];
    const place = device.filter(Boolean).join(' · ');
    const quantity = [amount(line.quantity), clean(line.unit)].filter(Boolean).join(' ');
    return `${index + 1}. ${clean(line.materialName)} (${clean(line.materialCode)}): ${quantity}${place ? ` – ${place}` : ''}`;
  });
  if (quote.lines.length > NOTE_LINES_MAX) rows.push(`Còn ${quote.lines.length - NOTE_LINES_MAX} dòng khác trên báo giá`);
  if (rows.length) rows.push(`Tổng tiền: ${amount(quote.totalAmount)} đ`);
  const note = quote.note?.trim();
  if (note) rows.push(`Ghi chú báo giá: ${note}`);
  return rows.join('\n');
}

/** Câu tiếng Việt ghi lên báo giá từ lỗi 400 của Testinghub (một chuỗi hoặc danh sách lỗi kiểm dữ liệu). */
export function testinghubRejectionText(message: unknown): string {
  const text = Array.isArray(message) ? message.map(String).join('; ') : typeof message === 'string' ? message : '';
  return `Testinghub từ chối phiếu: ${text.trim() || 'không rõ lý do'}.`.slice(0, 1000);
}
