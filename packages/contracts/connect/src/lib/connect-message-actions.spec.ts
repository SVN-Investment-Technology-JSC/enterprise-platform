import {
  CONNECT_MESSAGE_SETTINGS_BOUNDS,
  CONNECT_RECALLED_TEXT,
  DEFAULT_CONNECT_MESSAGE_SETTINGS,
  connectReceiptOf,
  expandQuickReply,
  filterQuickReplies,
  foldQuickReplyText,
  normalizeQuickReplyShortcut,
  recallWindowText,
  withinRecallWindow,
  type CustomerMessageSettingsView,
} from './connect-message-actions.js';

describe('thời hạn thu hồi (mẫu màn 12: "Thu hồi trong 15 phút sau khi gửi")', () => {
  const sent = new Date('2026-12-23T10:00:00Z');
  it('mặc định 15 phút, chữ hiển thị theo mẫu', () => {
    expect(DEFAULT_CONNECT_MESSAGE_SETTINGS.recallWindowMinutes).toBe(15);
    expect(recallWindowText(15)).toBe('Thu hồi trong 15 phút sau khi gửi');
    expect(recallWindowText(120)).toBe('Thu hồi trong 2 giờ sau khi gửi');
    expect(recallWindowText(2880)).toBe('Thu hồi trong 2 ngày sau khi gửi');
    expect(recallWindowText(0)).toBe('Thu hồi không giới hạn thời gian');
    expect(CONNECT_RECALLED_TEXT).toBe('Tin nhắn đã bị thu hồi');
  });
  it('trong hạn / quá hạn / 0 = không giới hạn', () => {
    expect(withinRecallWindow(sent.toISOString(), 15, new Date('2026-12-23T10:15:00Z'))).toBe(true);
    expect(withinRecallWindow(sent, 15, new Date('2026-12-23T10:15:01Z'))).toBe(false);
    expect(withinRecallWindow(sent, 0, new Date('2030-01-01T00:00:00Z'))).toBe(true);
    expect(withinRecallWindow('không phải ngày', 15)).toBe(false);
  });
  it('mặc định nằm trong khoảng cho phép', () => {
    for (const [key, bounds] of Object.entries(CONNECT_MESSAGE_SETTINGS_BOUNDS)) {
      const value = DEFAULT_CONNECT_MESSAGE_SETTINGS[key as keyof typeof DEFAULT_CONNECT_MESSAGE_SETTINGS];
      expect(value).toBeGreaterThanOrEqual(bounds.min);
      expect(value).toBeLessThanOrEqual(bounds.max);
    }
  });
  it('DTO cấu hình phía khách chỉ có thời hạn thu hồi (không hạn mức, không quyền nhân viên)', () => {
    const view: CustomerMessageSettingsView = { recallWindowMinutes: 15 };
    expect(Object.keys(view)).toEqual(['recallWindowMinutes']);
  });
});

describe('mẫu trả lời nhanh', () => {
  const now = new Date(2026, 11, 23);
  it('thay biến, biến chưa biết dùng chữ thay thế, tên lạ giữ nguyên', () => {
    expect(expandQuickReply('Chào {ten_khach}, em là {ten_nhan_vien} bên {ten_cong_ty} ({ngay}).', { ten_khach: 'Anh Nam', ten_nhan_vien: 'Lan', ten_cong_ty: 'Minh Phát' }, now)).toBe(
      'Chào Anh Nam, em là Lan bên Minh Phát (23/12/2026).',
    );
    expect(expandQuickReply('Chào {ten_khach} {la}', {}, now)).toBe('Chào anh/chị {la}');
    expect(expandQuickReply('{ten_nhan_vien}', { ten_nhan_vien: '   ' }, now)).toBe('');
  });
  it('chuẩn hoá từ gõ tắt: không dấu, chữ thường, bỏ "/" đầu', () => {
    expect(normalizeQuickReplyShortcut('/Chào Anh')).toBe('chao-anh');
    expect(normalizeQuickReplyShortcut('Báo_giá!')).toBe('bao_gia');
    expect(normalizeQuickReplyShortcut('   ')).toBeNull();
    expect(normalizeQuickReplyShortcut(12)).toBeNull();
    expect(normalizeQuickReplyShortcut('a'.repeat(50))).toHaveLength(30);
    expect(foldQuickReplyText('Đơn HÀNG')).toBe('don hang');
  });
  it('lọc theo chữ sau "/": khớp đầu từ gõ tắt trước, không phân biệt dấu và khoảng trắng', () => {
    const items = [
      { title: 'Cảm ơn', body: 'Cảm ơn {ten_khach}', shortcut: 'camon', scope: 'shared' as const },
      { title: 'Báo giá', body: 'Em gửi báo giá', shortcut: 'baogia', scope: 'personal' as const },
      { title: 'Chào hỏi', body: 'Xin chào, cảm ơn đã liên hệ', shortcut: null, scope: 'personal' as const },
    ];
    expect(filterQuickReplies(items, 'bao').map((i) => i.title)).toEqual(['Báo giá']);
    expect(filterQuickReplies(items, 'cảm ơn').map((i) => i.title)).toEqual(['Cảm ơn', 'Chào hỏi']);
    expect(filterQuickReplies(items, 'chao').map((i) => i.title)).toEqual(['Chào hỏi']);
    // Rỗng: mẫu riêng trước, rồi mẫu chung.
    expect(filterQuickReplies(items, '').map((i) => i.scope)).toEqual(['personal', 'personal', 'shared']);
    expect(filterQuickReplies(items, 'zzz')).toEqual([]);
  });
});

describe('trạng thái tin của mình (10:42 ✔ / ✔✔ / ✔✔ Đã xem)', () => {
  const message = { createdAt: '2026-12-23T10:42:00.000Z' };
  const member = (userId: string, lastReadAt: string | null, lastDeliveredAt: string | null) => ({ userId, role: 'member' as const, lastReadAt, lastDeliveredAt });
  it('đã gửi khi chưa ai nhận', () => {
    expect(connectReceiptOf(message, [member('a', null, null)], 'me')).toEqual({ state: 'sent', readers: [] });
  });
  it('đã nhận khi có thiết bị nhận sau lúc gửi', () => {
    expect(connectReceiptOf(message, [member('a', '2026-12-23T10:00:00.000Z', '2026-12-23T10:43:00.000Z')], 'me').state).toBe('delivered');
  });
  it('đã xem khi có người đọc sau lúc gửi; bỏ chính mình', () => {
    expect(connectReceiptOf(message, [member('ME', '2026-12-23T11:00:00.000Z', null), member('a', '2026-12-23T10:44:00.000Z', null)], 'me')).toEqual({ state: 'seen', readers: ['a'] });
  });
  it('người tắt "Đã xem" (cài đặt riêng tư) chỉ tính là đã nhận', () => {
    const receipt = connectReceiptOf(message, [member('a', '2026-12-23T10:44:00.000Z', null)], 'me', { showsReadReceipts: (m) => m.userId !== 'a' });
    expect(receipt).toEqual({ state: 'delivered', readers: [] });
  });
});
