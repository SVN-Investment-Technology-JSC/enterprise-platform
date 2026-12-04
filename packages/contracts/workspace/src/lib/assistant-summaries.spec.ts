import { assistantSummaryProblems } from '@enterprise-platform/contracts-assistant';
import { WORKSPACE_ASSISTANT_SUMMARIES } from './assistant-summaries.js';

it('đúng chuẩn khai báo tóm tắt hồ sơ', () => {
  expect(assistantSummaryProblems(WORKSPACE_ASSISTANT_SUMMARIES)).toEqual([]);
});
