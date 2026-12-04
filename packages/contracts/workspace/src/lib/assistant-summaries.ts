import { defineAssistantSummaries } from '@enterprise-platform/contracts-assistant';

/** Tóm tắt một hồ sơ của Không gian làm việc. */
export const WORKSPACE_ASSISTANT_SUMMARIES = defineAssistantSummaries('workspace', {
  task: {
    key: 'workspace.task.summary',
    title: 'Tóm tắt trao đổi',
    permission: 'workspace.read',
    rule: 'Việc đang tới đâu, đã chốt điều gì. Việc còn chờ là yêu cầu hoặc câu hỏi chưa thấy ai làm hay trả lời.',
    minChars: 600,
  },
});
