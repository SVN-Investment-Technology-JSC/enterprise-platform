import type { QuoteVersion, QuoteLine } from './quotes.js';

/** Các khoản cấu thành một đơn giá bán. Giá vốn không thuộc dữ liệu này. */
export interface QuotePriceParts {
  /** Mã thể hiện trên báo giá, tách biệt mã và ID trong Kho. */
  code?: string;
  material: number | null;
  labor: number | null;
  origin: string;
}

export interface QuoteSheetRow extends QuotePriceParts {
  /** undefined nếu không ánh xạ, null nếu có cột nhưng ô trống. */
  amount?: number | null;
  name: string;
  unit: string;
  quantity: number;
}

export interface QuoteSheetDecision {
  lineId: string | null;
  incoming: QuoteSheetRow | null;
  quantity: boolean;
  price: boolean;
  add: boolean;
  remove: boolean;
  acceptCode?: boolean;
  keyChanged?: boolean;
}

export interface QuoteChangesRequest {
  revision: number;
  /** Excel Lần 1 chỉ nạp vào nháp trống. Phản hồi luôn tạo phiên bản mới từ bản đã gửi. */
  source: 'INITIAL' | 'FEEDBACK' | 'EDIT';
  file?: string;
  sheet?: string;
  rows: QuoteSheetDecision[];
  confirmAmounts?: boolean;
  templateName?: string;
  vat?: number;
}

export type QuoteSignal = 'ACTIVE' | 'LIKELY' | 'HELP' | 'ADVICE' | 'ANSWERED';
export const QUOTE_SIGNALS: Record<QuoteSignal, string> = {
  ACTIVE: 'Đang theo',
  LIKELY: 'Khả thi',
  HELP: 'Cần hỗ trợ',
  ADVICE: 'Quản lý đề xuất',
  ANSWERED: 'Sales đã xử lý',
};

export interface QuoteNoteRequest {
  revision: number;
  signal: QuoteSignal;
  text: string;
  nextAt: string | null;
  reduction?: number | null;
}

export interface QuoteReviewEntry {
  id: string;
  version: number;
  author: string;
  at: string;
  signal: QuoteSignal;
  text: string;
  nextAt: string | null;
  reduction?: number | null;
  /** Bản ghi bất biến tại thời điểm đối chiếu. */
  feedback?: {
    file: string;
    sheet: string;
    base: number;
    previousTotal: number;
    templateName?: string;
    confirmedAmounts?: boolean;
    draftTotal: number;
    rows: (QuoteSheetDecision & { original: QuoteSheetRow | null })[];
  };
}

export type NewQuoteReview = Omit<QuoteReviewEntry, 'id' | 'at' | 'version'>;
export interface QuoteTracking {
  latest: Pick<QuoteReviewEntry, 'signal' | 'text' | 'nextAt' | 'at' | 'version'> | null;
  lastSent: { version: number; total: number } | null;
  feedbackCount: number;
}

export function quoteSheetLine(version: QuoteVersion, line: QuoteLine): QuoteSheetRow {
  const saved = version.priceParts?.[line.id];
  const parts =
    saved && partsTotal(saved) === line.unitPrice
      ? saved
      : {
          material: line.unitPrice,
          labor: null,
          origin: saved?.origin ?? '',
        };
  return {
    ...parts, name: line.materialName, unit: line.unit, quantity: line.quantity,
    code: saved?.code ?? line.materialCode ?? '', amount: line.lineAmount,
  };
}

/** Không nhận trực tiếp số tiền khách gõ. Nếu giá và số lượng giữ nguyên thì tôn trọng làm tròn của bản gửi. */
export function expectedSheetAmount(row: QuoteSheetRow, original?: QuoteSheetRow | null): number {
  if (original?.amount != null && original.quantity === row.quantity && partsTotal(original) === partsTotal(row))
    return original.amount;
  return Math.round(row.quantity * partsTotal(row));
}

export function invalidSheetAmount(row: QuoteSheetRow | null, original?: QuoteSheetRow | null): boolean {
  return !!row && row.amount !== undefined && (row.amount === null || Math.round(row.amount) !== expectedSheetAmount(row, original));
}

export function partsTotal(row: Pick<QuotePriceParts, 'labor' | 'material'>): number {
  return Math.round(((row.material ?? 0) + (row.labor ?? 0)) * 100) / 100;
}
