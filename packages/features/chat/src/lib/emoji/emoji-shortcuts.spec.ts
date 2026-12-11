import { emoticonChar, expandEmoticonAt, expandTrailingEmoticon, findClosedShortcode, findShortcodeQuery, replaceRange } from './emoji-shortcuts';

const cp = (...points: number[]) => String.fromCodePoint(...points);

describe('gõ tắt emoji', () => {
  it('biểu tượng gõ tắt phổ biến đổi thành emoji', () => {
    expect(emoticonChar(':)')).toBe(cp(0x1f642));
    expect(emoticonChar(':D')).toBe(cp(0x1f603));
    expect(emoticonChar(':(')).toBe(cp(0x1f641));
    expect(emoticonChar('<3')).toBe(cp(0x2764, 0xfe0f));
    expect(emoticonChar(';)')).toBe(cp(0x1f609));
    expect(emoticonChar('hello')).toBeNull();
    expect(emoticonChar('constructor')).toBeNull();
    expect(emoticonChar('__proto__')).toBeNull();
  });

  it('chỉ đổi khi đứng riêng (đầu dòng hoặc sau khoảng trắng) và ngay trước con trỏ', () => {
    expect(expandEmoticonAt('xin chào :)', 11)).toEqual({ text: `xin chào ${cp(0x1f642)}`, caret: 9 + 2 });
    expect(expandEmoticonAt(':D', 2)).toEqual({ text: cp(0x1f603), caret: 2 });
    expect(expandEmoticonAt('a:)', 3)).toBeNull();
    expect(expandEmoticonAt('http://x', 8)).toBeNull();
    expect(expandEmoticonAt('lúc 10:30', 9)).toBeNull();
    expect(expandEmoticonAt('ok :)  tiếp', 5)).toEqual({ text: `ok ${cp(0x1f642)}  tiếp`, caret: 3 + 2 });
    expect(expandEmoticonAt('abc', 3)).toBeNull();
  });

  it('biểu tượng ở cuối tin cũng được đổi khi gửi', () => {
    expect(expandTrailingEmoticon('cảm ơn <3')).toBe(`cảm ơn ${cp(0x2764, 0xfe0f)}`);
    expect(expandTrailingEmoticon('không đổi')).toBe('không đổi');
    expect(expandTrailingEmoticon('a:)')).toBe('a:)');
  });

  it('nhận ra `:tên` đang gõ và `:tên:` đã đóng', () => {
    expect(findShortcodeQuery('xin :smi', 8)).toEqual({ start: 4, end: 8, query: 'smi' });
    expect(findShortcodeQuery(':ok', 3)).toEqual({ start: 0, end: 3, query: 'ok' });
    expect(findShortcodeQuery('xin :s', 6)).toBeNull();
    expect(findShortcodeQuery('lúc 10:30', 9)).toBeNull();
    expect(findShortcodeQuery('a:smile', 7)).toBeNull();
    const lookup = (code: string) => (code === 'smile' ? cp(0x1f604) : null);
    expect(findClosedShortcode('hi :smile:', 10, lookup)).toEqual({ text: `hi ${cp(0x1f604)}`, caret: 3 + 2 });
    expect(findClosedShortcode('hi :nope:', 9, lookup)).toBeNull();
    expect(findClosedShortcode('hi :SMILE:', 10, lookup)?.text).toBe(`hi ${cp(0x1f604)}`);
  });

  it('thay đoạn chữ', () => {
    expect(replaceRange('abcdef', 1, 3, 'XY')).toEqual({ text: 'aXYdef', caret: 3 });
  });
});
