import type { ProcedureInstance } from '@enterprise-platform/contracts-procedure-engine';

/**
 * Các bước đã qua và ý kiến của một hồ sơ, mới nhất ở cuối, để Trợ lý tóm tắt. `id` và `tab` là chỗ của dòng đó trên màn hình.
 * Không có ô dữ liệu của quy trình và tóm tắt chứng từ gốc.
 */
export function assistantCaseNotes(instance: Pick<ProcedureInstance, 'steps' | 'activity'>) {
  const stepName = new Map(instance.steps.map((step) => [step.id, step.name]));
  return instance.activity
    .filter((entry) => entry.action !== 'comment' || entry.comment)
    .map((entry) => {
      const step = entry.stepInstanceId && stepName.get(entry.stepInstanceId);
      const isComment = entry.action === 'comment';
      return {
        id: entry.id,
        tab: isComment ? ('chat' as const) : ('history' as const),
        at: entry.createdAt,
        by: entry.actorName,
        text: isComment
          ? (entry.comment ?? '')
          : `${step ? `${step}: ` : ''}${entry.summary}${entry.comment ? ` Ý kiến: ${entry.comment}` : ''}`,
      };
    })
    .reverse();
}
