import { MEETING_CODE_ALPHABET, MEETING_CODE_LENGTH, normalizeMeetingCode } from '@enterprise-platform/contracts-chat';
import { cleanMeetingDescription, cleanMeetingTitle, cleanScheduledAt } from './meeting.service.js';
import { generateMeetingCode } from './meeting.store.js';

describe('mã cuộc họp', () => {
  it('12 ký tự trong bảng chữ cái 32 ký tự (60 bit), khác nhau giữa các lần sinh', () => {
    const codes = new Set<string>();
    for (let index = 0; index < 500; index += 1) {
      const code = generateMeetingCode();
      expect(code).toHaveLength(MEETING_CODE_LENGTH);
      for (const char of code) expect(MEETING_CODE_ALPHABET).toContain(char);
      expect(normalizeMeetingCode(code)).toBe(code);
      codes.add(code);
    }
    expect(codes.size).toBe(500);
    expect(new Set(MEETING_CODE_ALPHABET).size).toBe(32);
  });

  it('lấy 5 bit thấp của mỗi byte (không lệch): byte 0..255 phủ đều 32 ký tự', () => {
    const bytes = Uint8Array.from({ length: 12 }, (_, index) => index * 21);
    expect(generateMeetingCode(() => bytes)).toBe([...bytes].map((byte) => MEETING_CODE_ALPHABET[byte & 31]).join(''));
  });

  it('chuẩn hoá: chữ hoa, khoảng trắng, gạch nối, i/l -> 1, o -> 0; sai dạng thì null', () => {
    expect(normalizeMeetingCode(' K3M9-X2TQ-7D4H ')).toBe('k3m9x2tq7d4h');
    expect(normalizeMeetingCode('O1l0iaaaaaaa')).toBe('01101aaaaaaa');
    expect(normalizeMeetingCode('abc')).toBeNull();
    expect(normalizeMeetingCode('k3m9x2tq7d4hh')).toBeNull();
    expect(normalizeMeetingCode('k3m9x2tq7d4u')).toBeNull();
    expect(normalizeMeetingCode(undefined)).toBeNull();
    expect(normalizeMeetingCode({})).toBeNull();
  });
});

describe('kiểm dữ liệu tạo cuộc họp', () => {
  it('tên bắt buộc, gọn khoảng trắng, tối đa 120, không ký tự điều khiển', () => {
    expect(cleanMeetingTitle('  Họp   giao ban  ')).toBe('Họp giao ban');
    for (const bad of [undefined, null, 5, '', '   ', 'a\u0007b', 'x'.repeat(121)]) expect(() => cleanMeetingTitle(bad)).toThrow();
    expect(cleanMeetingTitle('x'.repeat(120))).toHaveLength(120);
  });

  it('mô tả tuỳ chọn (rỗng là null), giữ xuống dòng, tối đa 1000', () => {
    expect(cleanMeetingDescription(undefined)).toBeNull();
    expect(cleanMeetingDescription('   ')).toBeNull();
    expect(cleanMeetingDescription('Dòng 1\r\nDòng 2')).toBe('Dòng 1\nDòng 2');
    expect(() => cleanMeetingDescription('x'.repeat(1001))).toThrow();
    expect(() => cleanMeetingDescription(5)).toThrow();
    expect(() => cleanMeetingDescription('a\u0000b')).toThrow();
  });

  it('giờ dự kiến tuỳ chọn, phải là thời điểm hợp lệ', () => {
    expect(cleanScheduledAt(undefined)).toBeNull();
    expect(cleanScheduledAt('')).toBeNull();
    expect(cleanScheduledAt('2026-12-07T09:00:00+07:00')).toBe('2026-12-07T02:00:00.000Z');
    for (const bad of ['không phải ngày', 5, '1999-01-01T00:00:00Z', '2200-01-01T00:00:00Z']) expect(() => cleanScheduledAt(bad)).toThrow();
  });
});
