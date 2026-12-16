import { isImportantMessage } from './mail-watcher.js';

describe('thư quan trọng cho chế độ báo chỉ thư quan trọng', () => {
  it('gắn cờ hoặc độ quan trọng cao thì quan trọng', () => {
    expect(isImportantMessage(new Set(['\\Flagged']), '')).toBe(true);
    expect(isImportantMessage(new Set(), 'Importance: High\r\n')).toBe(true);
    expect(isImportantMessage(new Set(), 'X-Priority: 1 (Highest)\r\n')).toBe(true);
    expect(isImportantMessage(new Set(), 'X-Priority: 2\r\n')).toBe(true);
    expect(isImportantMessage(undefined, 'Priority: urgent\r\n')).toBe(true);
  });

  it('thư thường, ưu tiên thấp hoặc bình thường thì không', () => {
    expect(isImportantMessage(new Set(['\\Seen']), '')).toBe(false);
    expect(isImportantMessage(new Set(), 'Importance: normal\r\nX-Priority: 3\r\n')).toBe(false);
    expect(isImportantMessage(new Set(), 'X-Priority: 5\r\n')).toBe(false);
    expect(isImportantMessage(undefined, 'Subject: Importance: high\r\n')).toBe(false);
  });
});
