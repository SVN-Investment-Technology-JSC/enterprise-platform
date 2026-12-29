import type { VolumeReadingState } from '../domain/quote-volume.js';

/** Port của khối lượng đọc từ tệp đính kèm báo giá (`quote_volume_readings`). */
export const CRM_QUOTE_VOLUME_STORE = Symbol('CRM_QUOTE_VOLUME_STORE');

export interface QuoteVolumeReadingRecord extends VolumeReadingState {
  readonly versionNo: number;
  readonly parts: number | null;
  readonly nextPart: number;
  /** Lý do Trợ lý không đọc tệp. */
  readonly skipped: string | null;
  readonly ignored: boolean;
}

export interface QuoteVolumeDocument {
  readonly documentId: string;
  readonly fileName: string;
  /** Phiên bản hiện hành, đã tải lên xong. */
  readonly versionNo: number;
  readonly audience: 'internal' | 'customer';
  /** Phần đã đọc của đúng phiên bản này; bản đọc của phiên bản cũ coi như chưa đọc. */
  readonly reading: QuoteVolumeReadingRecord | null;
}

export interface QuoteVolumeStore {
  /**
   * Loại thiết bị của Testinghub khi báo giá này còn gửi đề xuất sang: báo giá lập ở ERP từ lúc bật đồng bộ, phiếu chưa chốt.
   * Rỗng khi không.
   */
  deviceTypes(tenantId: string, quoteId: string): Promise<readonly string[] | null>;
  /** Tài liệu của báo giá có phiên bản tải lên xong, cũ trước. */
  documents(tenantId: string, quoteId: string): Promise<QuoteVolumeDocument[]>;
  /**
   * Khoá dòng của tài liệu rồi ghi kết quả của `change`; `change` trả `null` thì không ghi. Trả `false` khi tài liệu không còn, không
   * thuộc báo giá hoặc đã có phiên bản khác `versionNo`.
   */
  update(
    tenantId: string,
    target: { readonly quoteId: string; readonly documentId: string; readonly versionNo: number; readonly actorId: string },
    change: (current: QuoteVolumeReadingRecord) => QuoteVolumeReadingRecord | null,
  ): Promise<boolean>;
}
