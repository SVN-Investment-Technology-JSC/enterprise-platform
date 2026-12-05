import { formatMeetingTime, meetingCodeFromHref, meetingPath, meetingShareText, normalizeMeetingCode } from './meeting-link';
import { callWindowUrl } from './call-window-link';

const ORIGIN = 'https://erp.svndts.com';

describe('meeting-link', () => {
  it('chuẩn hoá mã: chữ, số, gạch; 6-40 ký tự; không đổi hoa/thường', () => {
    expect(normalizeMeetingCode(' K7m2x9QP4t ')).toBe('K7m2x9QP4t');
    expect(normalizeMeetingCode('k7m2-x9qp-4t')).toBe('k7m2-x9qp-4t');
    for (const bad of [null, undefined, '', 'abc', '../etc/passwd', 'abc def ghi', 'a'.repeat(41), '-abcdefgh']) expect(normalizeMeetingCode(bad)).toBeNull();
  });

  it('nhận link họp cùng gốc hoặc đúng gốc công khai, từ chối gốc lạ và đường dẫn khác', () => {
    expect(meetingCodeFromHref('https://erp.svndts.com/meet/k7m2x9qp4t', ORIGIN)).toBe('k7m2x9qp4t');
    expect(meetingCodeFromHref('/meet/k7m2x9qp4t/', ORIGIN)).toBe('k7m2x9qp4t');
    expect(meetingCodeFromHref('http://localhost:3000/meet/k7m2x9qp4t', 'http://localhost:3000')).toBe('k7m2x9qp4t');
    // Máy phát triển nhận cả link công khai dán từ nơi khác.
    expect(meetingCodeFromHref('https://erp.svndts.com/meet/k7m2x9qp4t', 'http://localhost:3000')).toBe('k7m2x9qp4t');
    for (const bad of ['https://evil.test/meet/k7m2x9qp4t', 'https://erp.svndts.com/meet/abc', 'https://erp.svndts.com/call/k7m2x9qp4t', 'https://erp.svndts.com/meet/k7m2x9qp4t/x', 'javascript:alert(1)', 'https://erp.svndts.com/meet/%E0%A4%A']) {
      expect(meetingCodeFromHref(bad, ORIGIN)).toBeNull();
    }
  });

  it('đường dẫn cửa sổ họp là /meet/<mã> (mã được mã hoá an toàn)', () => {
    expect(meetingPath('k7m2x9qp4t')).toBe('/meet/k7m2x9qp4t');
    expect(callWindowUrl({ kind: 'meeting', code: 'k7m2x9qp4t' })).toBe('/meet/k7m2x9qp4t');
  });

  it('câu chia sẻ vào chat có tên và link ở dòng riêng; giờ dự kiến sai dạng thì bỏ', () => {
    const text = meetingShareText('Giao ban', 'https://erp.svndts.com/meet/k7m2x9qp4t');
    expect(text).toBe('Mời bạn tham gia cuộc họp "Giao ban":\nhttps://erp.svndts.com/meet/k7m2x9qp4t');
    expect(meetingShareText('Giao ban', 'u', 'khong-phai-gio')).not.toContain('(');
    expect(meetingShareText('Giao ban', 'u', '2026-12-07T02:00:00.000Z')).toContain('(');
    expect(formatMeetingTime('sai')).toBe('');
    expect(formatMeetingTime(undefined)).toBe('');
    expect(formatMeetingTime('2026-12-07T02:00:00.000Z')).toMatch(/2026/);
  });
});
