import { assistantReadProblems } from '@enterprise-platform/contracts-assistant';
import { CORRESPONDENCE_ASSISTANT_READS } from './assistant-reads.js';
import { LETTER_BOXES, type LetterSummary } from './contracts-correspondence.js';

describe('CORRESPONDENCE_ASSISTANT_READS', () => {
  const { letters } = CORRESPONDENCE_ASSISTANT_READS;

  it('khai báo hợp lệ theo chuẩn của Trợ lý', () => {
    expect(assistantReadProblems(CORRESPONDENCE_ASSISTANT_READS)).toEqual([]);
  });

  it('cột là trường có thật của phản hồi, nhóm công văn đúng các nhóm của API', () => {
    const columns: readonly (keyof LetterSummary)[] = Object.keys(letters.columns) as (keyof typeof letters.columns)[];
    expect(columns).toContain('dueOn');
    expect(Object.keys(letters.params.box.values)).toEqual(LETTER_BOXES);
  });
});
