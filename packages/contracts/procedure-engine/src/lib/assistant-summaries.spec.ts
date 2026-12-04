import { assistantSummaryProblems } from '@enterprise-platform/contracts-assistant';
import { PROCEDURE_ASSISTANT_SUMMARIES } from './assistant-summaries.js';

describe('PROCEDURE_ASSISTANT_SUMMARIES', () => {
  it('khai báo hợp lệ theo chuẩn của Trợ lý', () => {
    expect(assistantSummaryProblems(PROCEDURE_ASSISTANT_SUMMARIES)).toEqual([]);
  });
});
