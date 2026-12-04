import { itemProblems, withModule, type AssistantItem } from './assistant-common.js';

/**
 * Chuẩn khai báo tóm tắt một hồ sơ cho Trợ lý Savina: trao đổi của một công việc, diễn biến của một hồ sơ quy trình.
 *
 * Màn hình gửi đúng phần chữ người xem đang thấy; Trợ lý viết vài câu và chỉ ra việc còn chờ, mỗi việc kèm dòng trao đổi làm
 * căn cứ. Tên người, ngày giờ và số liệu do màn hình hiện từ dữ liệu của nó.
 */
export interface AssistantSummaryDefinition extends AssistantItem {
  /** Điều người đọc cần nắm, một hai câu. */
  readonly rule: string;
  /** Tổng phần chữ ngắn hơn mức này thì đọc thẳng nhanh hơn: không hiện nút. */
  readonly minChars: number;
}

export type AssistantSummary = AssistantSummaryDefinition & { readonly module: string };
export type AssistantSummaryCatalog = Readonly<Record<string, AssistantSummary>>;
export type AssistantSummaryItem = Omit<AssistantSummary, 'permission'>;

export const defineAssistantSummaries = <TItems extends Record<string, AssistantSummaryDefinition>>(
  module: string,
  summaries: TItems,
) => withModule(module, summaries);

const SUMMARY_KEY = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*\.summary$/;

/** Lỗi trong danh mục tóm tắt; mảng rỗng là hợp lệ. Mỗi phân hệ gọi trong spec của mình. */
export function assistantSummaryProblems(catalog: AssistantSummaryCatalog): string[] {
  return itemProblems(catalog, SUMMARY_KEY, '<tiền tố>.<đối tượng>.summary', (summary) => [
    ...(summary.rule.trim() ? [] : ['thiếu rule.']),
    ...(summary.minChars >= 200 ? [] : ['minChars phải từ 200 trở lên.']),
  ]);
}

/** Một dòng trao đổi người xem đang thấy, theo thứ tự thời gian. */
export interface AssistantSummaryNote {
  /** ISO 8601. */
  readonly at: string;
  readonly by: string;
  readonly text: string;
}

/** Thân của `POST /api/assistant/v1/summaries/{key}`: 1 đến 200 dòng, mới nhất ở cuối. */
export interface AssistantSummaryRequest {
  /** Tên hồ sơ, ví dụ tên công việc. */
  readonly subject: string;
  readonly notes: readonly AssistantSummaryNote[];
}

/** Việc còn chờ; `note` là vị trí của dòng làm căn cứ trong `notes` đã gửi. */
export interface AssistantSummaryPoint {
  readonly text: string;
  readonly note: number;
}

/** Phản hồi 200 của `POST /api/assistant/v1/summaries/{key}`. */
export type AssistantSummaryResponse =
  | { readonly status: 'ready'; readonly text: string; readonly open: readonly AssistantSummaryPoint[] }
  /** Đang soạn: hỏi lại sau `retryAfterMs` với cùng thân. */
  | { readonly status: 'pending'; readonly retryAfterMs: number }
  /** Máy AI lỗi hoặc bận quá lâu. */
  | { readonly status: 'unavailable' };
