/** Một dòng của thẻ báo: việc đang chờ người dùng ở một chỗ. */
export interface AssistantReportRow {
  readonly label: string;
  readonly count: number;
  readonly unit: string;
  readonly href: string;
  /** Các nhóm Trợ lý đã gom trong phần này. */
  readonly note?: string;
}

export interface AssistantReport {
  readonly status: 'ready';
  readonly rows: readonly AssistantReportRow[];
  /** Việc nên làm trước; `due` là `YYYY-MM-DD` hoặc `YYYY-MM-DD HH:mm` giờ Việt Nam. */
  readonly first?: { readonly title: string; readonly due: string; readonly href: string };
  /** Mã của từng việc trong thẻ. Có mã chưa từng hiện thì mới báo lại. */
  readonly marks: readonly string[];
  /** Trợ lý còn đang gom một phần: hỏi lại sau chừng này. */
  readonly retryAfterMs?: number;
}

/** Phản hồi 200 của `GET /api/assistant/v1/report`. */
export type AssistantReportResponse = AssistantReport | { readonly status: 'unavailable' };
