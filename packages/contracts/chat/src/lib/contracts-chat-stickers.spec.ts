import {
  CHAT_STICKER_FALLBACK_BODY,
  CHAT_STICKER_PACKS,
  CHAT_STICKERS,
  chatStickerEmoji,
  chatStickerIdForEmoji,
  chatStickerPath,
  isChatStickerId,
  normalizeChatStickerText,
  searchChatStickers,
  suggestChatStickers,
} from './contracts-chat-stickers.js';

const cp = (...points: number[]) => String.fromCodePoint(...points);

describe('nhãn dán chat', () => {
  it('mỗi nhãn dán thuộc đúng một bộ, id đúng dạng, có từ khoá có dấu và không dấu', () => {
    const seen = new Set<string>();
    for (const pack of CHAT_STICKER_PACKS) {
      expect(pack.label.length).toBeGreaterThan(0);
      expect(pack.stickerIds.length).toBeGreaterThan(10);
      for (const id of pack.stickerIds) {
        expect(id).toMatch(/^noto-[0-9a-f]+(_[0-9a-f]+)*$/);
        expect(seen.has(id)).toBe(false);
        seen.add(id);
        expect(CHAT_STICKERS[id]?.pack).toBe(pack.id);
        expect(CHAT_STICKERS[id]?.keywords.length).toBeGreaterThan(0);
      }
    }
    expect(Object.keys(CHAT_STICKERS).sort()).toEqual([...seen].sort());
    expect(seen.size).toBeGreaterThanOrEqual(100);
    expect(CHAT_STICKERS['noto-1f602']?.keywords).toEqual(expect.arrayContaining(['buồn cười', 'buon cuoi']));
  });

  it('chỉ nhận id trong danh sách (không nhận khoá của Object, đường dẫn, chuỗi lạ)', () => {
    expect(isChatStickerId('noto-1f600')).toBe(true);
    expect(isChatStickerId('noto-2764_fe0f')).toBe(true);
    for (const bad of ['', 'noto-zzzz', '../etc/passwd', 'noto-1f600/../x', '__proto__', 'constructor', 'toString', 'hasOwnProperty', 7, null, undefined, {}]) {
      expect(isChatStickerId(bad)).toBe(false);
    }
  });

  it('đường tới tệp, emoji dự phòng và chữ dự phòng', () => {
    expect(chatStickerPath('noto-1f600')).toBe('/stickers/noto/1f600.json');
    expect(chatStickerPath('noto-2764_fe0f')).toBe('/stickers/noto/2764_fe0f.json');
    expect(chatStickerEmoji('noto-1f600')).toBe(cp(0x1f600));
    expect(chatStickerEmoji('noto-2764_fe0f')).toBe(cp(0x2764, 0xfe0f));
    expect(CHAT_STICKER_FALLBACK_BODY).toBe('[Nhãn dán]');
  });

  it('bỏ dấu tiếng Việt khi so khớp', () => {
    expect(normalizeChatStickerText('  Cảm  ƠN Đẹp ')).toBe('cam on dep');
  });

  it('emoji gõ vào khớp nhãn dán, có hoặc không có ký tự biến thể', () => {
    expect(chatStickerIdForEmoji(cp(0x1f600))).toBe('noto-1f600');
    expect(chatStickerIdForEmoji(cp(0x2764))).toBe('noto-2764_fe0f');
    expect(chatStickerIdForEmoji(cp(0x2764, 0xfe0f))).toBe('noto-2764_fe0f');
    expect(chatStickerIdForEmoji('x')).toBeNull();
    expect(chatStickerIdForEmoji(cp(0x1f600, 0x1f600))).toBeNull();
  });

  it('gợi ý theo từ khoá ngắn, không phân biệt dấu; chữ dài hoặc nhiều dòng thì không gợi ý', () => {
    expect(suggestChatStickers('haha')).toEqual(expect.arrayContaining(['noto-1f602', 'noto-1f923']));
    expect(suggestChatStickers('Cảm ơn')).toEqual(expect.arrayContaining(['noto-1f64f']));
    expect(suggestChatStickers('cam on')).toEqual(suggestChatStickers('Cảm ơn'));
    expect(suggestChatStickers('ok')).toEqual(expect.arrayContaining(['noto-1f44d', 'noto-1f44c']));
    expect(suggestChatStickers('buồn')).toContain('noto-1f622');
    expect(suggestChatStickers('yêu')).toContain('noto-1f970');
    expect(suggestChatStickers(cp(0x1f602))).toEqual(['noto-1f602']);
    expect(suggestChatStickers('xin chào các bạn buổi họp bắt đầu lúc chín giờ')).toEqual([]);
    expect(suggestChatStickers('haha\nhaha')).toEqual([]);
    expect(suggestChatStickers('')).toEqual([]);
    expect(suggestChatStickers('h')).toEqual([]);
    expect(suggestChatStickers('haha', 2)).toHaveLength(2);
  });

  it('tìm trong bảng khớp một phần từ khoá', () => {
    expect(searchChatStickers('khoc')).toEqual(expect.arrayContaining(['noto-1f622', 'noto-1f62d']));
    expect(searchChatStickers('   ')).toEqual([]);
  });
});
