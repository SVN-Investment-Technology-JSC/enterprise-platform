import { EMOJI_GROUPS } from './emoji-data.generated';
import {
  buildEmojiCatalog,
  charOfHex,
  emojiWithTone,
  loadEmojiTone,
  recentEmoji,
  rememberEmoji,
  saveEmojiTone,
  searchEmoji,
  stripVariation,
  suggestShortcodes,
  EMOJI_RECENT_LIMIT,
} from './emoji-model';

const catalog = buildEmojiCatalog(EMOJI_GROUPS);
const cp = (...points: number[]) => String.fromCodePoint(...points);

describe('danh mục emoji', () => {
  it('đủ bộ (hơn 1.500 biểu tượng) chia nhóm, mỗi mục có tên tiếng Việt', () => {
    expect(catalog.all.length).toBeGreaterThan(1500);
    expect(catalog.groups.map((group) => group.id)).toEqual(['smileys', 'people', 'animals', 'food', 'travel', 'activities', 'objects', 'symbols', 'flags']);
    expect(catalog.all.every((entry) => entry.label.length > 0 && entry.char.length > 0)).toBe(true);
    expect(catalog.byChar.get(cp(0x1f600))?.label).toContain('cười');
  });

  it('ẩn emoji của bản Unicode mới hơn mức máy vẽ được, và ẩn nhóm cờ khi được yêu cầu', () => {
    const old = buildEmojiCatalog(EMOJI_GROUPS, { maxVersion: 12, hideFlags: true });
    expect(old.all.length).toBeLessThan(catalog.all.length);
    expect(old.all.every((entry) => entry.version <= 12)).toBe(true);
    expect(old.groups.some((group) => group.id === 'flags')).toBe(false);
  });

  it('tìm theo tên tiếng Việt, kể cả bỏ dấu và hoa thường', () => {
    const hits = searchEmoji(catalog, 'Trái TIM');
    expect(hits.length).toBeGreaterThan(5);
    expect(hits[0]?.label).toContain('trái tim');
    expect(searchEmoji(catalog, 'trai tim').map((entry) => entry.hex)).toEqual(hits.map((entry) => entry.hex));
    expect(searchEmoji(catalog, 'mat cuoi').some((entry) => entry.hex === '1f600' || entry.group === 'smileys')).toBe(true);
    expect(searchEmoji(catalog, 'zzzzzqqq')).toEqual([]);
    expect(searchEmoji(catalog, '   ')).toEqual([]);
  });

  it('nhiều từ phải khớp hết; tên có từ nguyên xếp trước chỗ chỉ chứa chuỗi con', () => {
    const hits = searchEmoji(catalog, 'tim');
    expect(hits[0]?.nameWords).toContain('tim');
    const narrow = searchEmoji(catalog, 'trai tim mau do');
    expect(narrow.length).toBeGreaterThan(0);
    expect(narrow.length).toBeLessThan(searchEmoji(catalog, 'trai tim').length);
  });

  it('màu da: emoji có 5 biến thể đổi theo tông, emoji khác giữ nguyên', () => {
    const wave = catalog.byChar.get(cp(0x1f44b));
    expect(wave?.skins).toHaveLength(5);
    expect(emojiWithTone(wave!, 0)).toBe(cp(0x1f44b));
    expect(emojiWithTone(wave!, 1)).toBe(cp(0x1f44b, 0x1f3fb));
    expect(emojiWithTone(wave!, 5)).toBe(cp(0x1f44b, 0x1f3ff));
    const face = catalog.byChar.get(cp(0x1f600));
    expect(face?.skins).toBeNull();
    expect(emojiWithTone(face!, 3)).toBe(cp(0x1f600));
    // Biến thể màu da cũng tra ngược về emoji gốc.
    expect(catalog.byChar.get(cp(0x1f44b, 0x1f3fd))).toBe(wave);
  });

  it('mã gõ tắt: tra đúng và gợi ý theo phần đầu', () => {
    expect(catalog.byShortcode.get('heart')?.char).toBeTruthy();
    const hits = suggestShortcodes(catalog, 'smi');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.length).toBeLessThanOrEqual(8);
    expect(suggestShortcodes(catalog, 's')).toEqual([]);
  });

  it('charOfHex nối đúng chuỗi mã điểm; stripVariation bỏ fe0f', () => {
    expect(charOfHex('2764-fe0f')).toBe(cp(0x2764, 0xfe0f));
    expect(stripVariation(cp(0x2764, 0xfe0f))).toBe(cp(0x2764));
  });
});

describe('tuỳ chọn đã lưu', () => {
  beforeEach(() => window.localStorage.clear());

  it('dùng gần đây: mới nhất đứng đầu, không trùng, tối đa giới hạn', () => {
    rememberEmoji('a');
    rememberEmoji('b');
    expect(rememberEmoji('a')).toEqual(['a', 'b']);
    for (let index = 0; index < EMOJI_RECENT_LIMIT + 5; index += 1) rememberEmoji(`e${index}`);
    expect(recentEmoji()).toHaveLength(EMOJI_RECENT_LIMIT);
    expect(recentEmoji()[0]).toBe(`e${EMOJI_RECENT_LIMIT + 4}`);
  });

  it('dữ liệu lưu hỏng thì bỏ qua êm', () => {
    window.localStorage.setItem('ep-chat-emoji-recent-v2', '{không phải json');
    expect(recentEmoji()).toEqual([]);
    window.localStorage.setItem('ep-chat-emoji-recent-v2', JSON.stringify([1, 'x', null, '']));
    expect(recentEmoji()).toEqual(['x']);
  });

  it('tông da được giữ; giá trị lạ về mặc định', () => {
    expect(loadEmojiTone()).toBe(0);
    saveEmojiTone(3);
    expect(loadEmojiTone()).toBe(3);
    window.localStorage.setItem('ep-chat-emoji-tone', '9');
    expect(loadEmojiTone()).toBe(0);
  });
});
