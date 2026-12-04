import { assistantSummaryProblems, defineAssistantSummaries } from './assistant-summaries.js';

describe('assistantSummaryProblems', () => {
  const task = {
    key: 'workspace.task.summary',
    title: 'Tóm tắt trao đổi',
    permission: 'workspace.read',
    rule: 'Nêu kết luận gần nhất và việc còn chờ.',
    minChars: 600,
  } as const;

  it('khai báo hợp lệ', () => {
    expect(assistantSummaryProblems(defineAssistantSummaries('workspace', { task }))).toEqual([]);
  });

  it('báo key, rule và minChars sai', () => {
    expect(
      assistantSummaryProblems(defineAssistantSummaries('workspace', { task: { ...task, key: 'workspace.task', rule: ' ', minChars: 10 } })),
    ).toEqual([
      'workspace/task: key "workspace.task" phải có dạng <tiền tố>.<đối tượng>.summary, chữ thường.',
      'workspace/task: thiếu rule.',
      'workspace/task: minChars phải từ 200 trở lên.',
    ]);
  });
});
