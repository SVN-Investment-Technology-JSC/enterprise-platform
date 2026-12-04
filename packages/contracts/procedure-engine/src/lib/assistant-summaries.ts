import { defineAssistantSummaries } from '@enterprise-platform/contracts-assistant';

/** Tóm tắt diễn biến một hồ sơ quy trình. */
export const PROCEDURE_ASSISTANT_SUMMARIES = defineAssistantSummaries('procedure-engine', {
  instance: {
    key: 'procedure.instance.summary',
    title: 'Tóm tắt hồ sơ',
    permission: 'module.access',
    rule: 'Vì sao hồ sơ bị trả lại hoặc phải sửa (nếu có), các ý kiến đáng chú ý, và điều gì chưa xong.',
    minChars: 1000,
  },
});
