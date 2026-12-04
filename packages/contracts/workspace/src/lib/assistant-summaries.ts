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
  project: {
    key: 'workspace.project.summary',
    title: 'Tóm tắt dự án',
    permission: 'workspace.read',
    rule: 'Dự án đang tới đâu, việc nào đang kẹt và vì sao, đã chốt điều gì. Việc còn chờ là yêu cầu hoặc câu hỏi chưa thấy ai làm hay trả lời.',
    minChars: 600,
  },
  result: {
    key: 'workspace.result.summary',
    title: 'Tóm tắt kết quả',
    permission: 'workspace.read',
    rule: 'Dòng đầu là yêu cầu khi giao việc, các dòng sau là kết quả người làm báo. Nêu phần đã làm so với yêu cầu. Việc còn chờ là điều yêu cầu có nêu mà các dòng sau chưa nhắc tới.',
    minChars: 300,
  },
});
