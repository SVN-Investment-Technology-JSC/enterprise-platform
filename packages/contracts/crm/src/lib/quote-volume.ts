import type { AssistantOutlineEntry, AssistantOutlineInput, AssistantOutlineResponse, AssistantOutlineResult } from '@enterprise-platform/contracts-assistant';

/**
 * Khối lượng thí nghiệm đọc từ tệp đính kèm báo giá (bảng khối lượng, yêu cầu báo giá của khách). Màn báo giá nhờ Trợ lý đọc
 * từng phần theo khai báo `CRM_ASSISTANT_OUTLINES.quoteVolume`, gửi từng phần về đây; máy chủ ghép dần nên đóng trang giữa chừng
 * thì lần sau đọc tiếp. Đọc xong, job đồng bộ gửi sang Testinghub làm đề xuất nhà máy, thiết bị, hạng mục.
 */
export const QUOTE_VOLUME_FILE_STATUSES = ['PENDING', 'READY', 'EMPTY', 'UNREADABLE', 'IGNORED'] as const;
/** EMPTY: tệp không có thiết bị; UNREADABLE: Trợ lý không đọc được tệp này; IGNORED: người dùng bỏ qua. */
export type QuoteVolumeFileStatus = (typeof QUOTE_VOLUME_FILE_STATUSES)[number];

/** Một phần Trợ lý vừa đọc, một mục trong đó, và điều gửi kèm lượt đọc. */
export type QuoteVolumeReading = AssistantOutlineResult;
export type QuoteVolumeReadingEntry = AssistantOutlineEntry;
export type QuoteVolumeReadingInput = AssistantOutlineInput & { readonly part: number };

/** Loại tệp Trợ lý đọc được. */
export const QUOTE_VOLUME_FILE_PATTERN = /\.(?:xlsx|xls|docx|doc|pdf|png|jpe?g|webp)$/i;

export interface QuoteVolumeFile {
  readonly documentId: string;
  readonly fileName: string;
  readonly versionNo: number;
  readonly status: QuoteVolumeFileStatus;
  /** Số phần đã đọc và tổng số phần; tổng số chỉ biết sau phần đầu. */
  readonly readParts: number;
  readonly parts: number | null;
  readonly plantCount: number;
  readonly deviceCount: number;
  /** Lượt đọc tiếp theo, chỉ có khi `PENDING`. */
  readonly next?: QuoteVolumeReadingInput;
}

export interface QuoteVolumeFiles {
  /** Báo giá này có gửi đề xuất sang Testinghub không; `false` thì màn hình không đọc và không hiện gì. */
  readonly enabled: boolean;
  readonly files: readonly QuoteVolumeFile[];
}

/** `POST /quotes/:id/volume-files/:documentId/parts`: một phần Trợ lý vừa đọc, hoặc lý do Trợ lý không đọc. */
export interface SaveQuoteVolumePartRequest {
  readonly versionNo: number;
  readonly part: number;
  readonly reading: Extract<AssistantOutlineResponse, { readonly status: 'ready' | 'skipped' }>;
}

/** `PUT /quotes/:id/volume-files/:documentId/ignored`. */
export interface SetQuoteVolumeIgnoredRequest {
  readonly versionNo: number;
  readonly ignored: boolean;
}
