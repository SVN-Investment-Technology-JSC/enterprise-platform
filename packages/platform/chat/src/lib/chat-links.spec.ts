import { detectChatImage } from './chat-image.js';
import { CHAT_MAX_LINKS_PER_MESSAGE, extractLinks } from './chat-links.js';

describe('extractLinks', () => {
  it('tách liên kết http(s) theo thứ tự xuất hiện, bỏ dấu câu cuối câu', () => {
    expect(extractLinks('Xem https://a.vn/bao-cao. Rồi gửi http://b.com/x?y=1, nhé!')).toEqual([
      'https://a.vn/bao-cao',
      'http://b.com/x?y=1',
    ]);
    expect(extractLinks('Link (https://a.vn/x) và "https://c.vn/y"…')).toEqual(['https://a.vn/x', 'https://c.vn/y']);
  });

  it('giữ ngoặc đóng khi có ngoặc mở tương ứng trong liên kết', () => {
    expect(extractLinks('https://vi.wikipedia.org/wiki/Hà_Nội_(định_hướng).')).toEqual(['https://vi.wikipedia.org/wiki/Hà_Nội_(định_hướng)']);
  });

  it('trùng liên kết trong cùng tin chỉ lấy một', () => {
    expect(extractLinks('https://a.vn/x https://a.vn/x https://A.vn/x')).toEqual(['https://a.vn/x']);
  });

  it('bỏ thứ không phải liên kết hợp lệ: thiếu máy chủ, giao thức khác, dính sau chữ, kèm mật khẩu', () => {
    expect(extractLinks('http:// trống, ftp://a.vn, javascript:alert(1), xhttps://a.vn, mail@https://b.vn')).toEqual([]);
    expect(extractLinks('https://user:pass@a.vn/x')).toEqual([]);
    expect(extractLinks('Không có liên kết nào')).toEqual([]);
  });

  it('dừng ở khoảng trắng, dấu nháy, ngoặc nhọn; tối đa số liên kết mỗi tin', () => {
    expect(extractLinks('<https://a.vn/x>\nhttps://b.vn/y\thttps://c.vn')).toEqual(['https://a.vn/x', 'https://b.vn/y', 'https://c.vn']);
    const many = Array.from({ length: CHAT_MAX_LINKS_PER_MESSAGE + 5 }, (_, i) => `https://a.vn/${i}`).join(' ');
    expect(extractLinks(many)).toHaveLength(CHAT_MAX_LINKS_PER_MESSAGE);
  });
});

describe('detectChatImage', () => {
  const bytes = (...values: number[]) => new Uint8Array(values);
  const text = (value: string) => new Uint8Array(Buffer.from(value));

  it('nhận PNG, JPEG, WebP, GIF theo chữ ký đầu tệp', () => {
    expect(detectChatImage(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0))).toBe('image/png');
    expect(detectChatImage(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('image/jpeg');
    expect(detectChatImage(text('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(detectChatImage(text('GIF89a....'))).toBe('image/gif');
  });

  it('từ chối HTML, SVG hay tệp rỗng dù khai là ảnh', () => {
    expect(detectChatImage(text('<html><script>alert(1)</script>'))).toBeNull();
    expect(detectChatImage(text('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(detectChatImage(new Uint8Array())).toBeNull();
  });
});
