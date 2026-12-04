'use client';

import type { AssistantSummary as SummaryDeclaration, AssistantSummaryNote } from '@enterprise-platform/contracts-assistant';

export interface AssistantSummaryProps {
  /** Khai báo của phân hệ, ví dụ `WORKSPACE_ASSISTANT_SUMMARIES.task`. */
  readonly summary: Pick<SummaryDeclaration, 'key' | 'title' | 'minChars'>;
  /** Tên hồ sơ, ví dụ tên công việc. */
  readonly subject: string;
  /** Phần trao đổi người xem đang thấy, mới nhất ở cuối. */
  readonly notes: readonly AssistantSummaryNote[];
  /** Cuộn tới dòng trao đổi (vị trí trong `notes`) làm căn cứ của một việc còn chờ. */
  readonly onOpenNote?: (index: number) => void;
}

/** Nút tóm tắt một hồ sơ. */
export function AssistantSummary(_props: AssistantSummaryProps) {
  return null;
}
