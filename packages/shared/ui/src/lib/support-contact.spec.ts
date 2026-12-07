import {
  buildContactItems,
  emailHref,
  hasContactInfo,
  loadSupportContact,
  phoneHref,
  resetSupportContactCache,
  supportContextTitle,
  webHref,
  zaloHref,
} from './support-contact';

jest.mock('./auth-fetch', () => ({ authFetch: jest.fn() }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { authFetch } = require('./auth-fetch') as { authFetch: jest.Mock };

describe('liên kết liên hệ', () => {
  it('điện thoại: bỏ ký tự phân cách, giữ dấu + đầu, cần từ 6 chữ số', () => {
    expect(phoneHref('0909 123.456')).toBe('tel:0909123456');
    expect(phoneHref('+84 (90) 912-3456')).toBe('tel:+84909123456');
    expect(phoneHref('123')).toBeNull();
    expect(phoneHref('gọi lễ tân')).toBeNull();
  });

  it('email: chỉ liên kết khi hợp lệ', () => {
    expect(emailHref('ql@congty.vn')).toBe('mailto:ql@congty.vn');
    expect(emailHref('khong hop le')).toBeNull();
  });

  it('website: thêm https, loại lược đồ nguy hiểm', () => {
    expect(webHref('savina.vn')).toBe('https://savina.vn/');
    expect(webHref('http://savina.vn/lien-he')).toBe('http://savina.vn/lien-he');
    expect(webHref('javascript:alert(1)')).toBeNull();
    expect(webHref('ftp://x.vn')).toBeNull();
  });

  it('Zalo: số điện thoại hoặc đường dẫn zalo; giá trị khác chỉ hiện chữ', () => {
    expect(zaloHref('0909 123 456')).toBe('https://zalo.me/0909123456');
    expect(zaloHref('https://zalo.me/savina')).toBe('https://zalo.me/savina');
    expect(zaloHref('zalo.me/g/abc')).toBe('https://zalo.me/g/abc');
    expect(zaloHref('Nhóm hỗ trợ')).toBeNull();
    expect(zaloHref('https://evil.example/zalo.me/x')).toBeNull();
  });
});

describe('buildContactItems và hasContactInfo', () => {
  it('thứ tự cố định, bỏ trường trống, giờ làm việc không sao chép', () => {
    const items = buildContactItems({
      website: 'savina.vn',
      phone: ' 0909123456 ',
      email: '',
      workingHours: '8h-17h, thứ Hai đến thứ Sáu',
      zalo: null,
    });
    expect(items.map((item) => item.kind)).toEqual(['phone', 'website', 'hours']);
    expect(items[0]).toMatchObject({ value: '0909123456', href: 'tel:0909123456', copyable: true });
    expect(items[2]).toMatchObject({ href: null, copyable: false });
  });

  it('chưa cấu hình gì thì rỗng và hasContactInfo là false', () => {
    expect(buildContactItems(null)).toEqual([]);
    expect(buildContactItems(undefined)).toEqual([]);
    expect(hasContactInfo(null)).toBe(false);
    expect(hasContactInfo({ phone: ' ', email: null, message: '  ' })).toBe(false);
  });

  it('chỉ có lời nhắn hoặc tên vẫn coi là đã cấu hình', () => {
    expect(hasContactInfo({ message: 'Gọi trong giờ hành chính' })).toBe(true);
    expect(hasContactInfo({ displayName: 'Phòng chăm sóc khách hàng' })).toBe(true);
  });
});

describe('supportContextTitle', () => {
  it('tiêu đề theo ngữ cảnh', () => {
    expect(supportContextTitle('limit')).toBe('Đã hết hạn mức của gói');
    expect(supportContextTitle('feature')).toBe('Tính năng chưa được bật cho công ty');
    expect(supportContextTitle('trial_expired')).toBe('Đã hết thời gian dùng thử');
    expect(supportContextTitle('general')).toBe('Liên hệ quản trị');
  });
});

describe('loadSupportContact', () => {
  beforeEach(() => {
    authFetch.mockReset();
    resetSupportContactCache();
  });

  it('cache ngắn: gọi một lần, hết hạn cache thì gọi lại', async () => {
    authFetch.mockResolvedValue({ ok: true, json: async () => ({ phone: '0909123456' }) });
    await expect(loadSupportContact({ now: 1000 })).resolves.toEqual({ phone: '0909123456' });
    await loadSupportContact({ now: 2000 });
    expect(authFetch).toHaveBeenCalledTimes(1);
    await loadSupportContact({ now: 1000 + 61_000 });
    expect(authFetch).toHaveBeenCalledTimes(2);
  });

  it('lỗi thì trả null và không giữ cache', async () => {
    authFetch.mockRejectedValueOnce(new Error('mạng'));
    await expect(loadSupportContact({ now: 1000 })).resolves.toBeNull();
    await Promise.resolve();
    authFetch.mockResolvedValue({ ok: true, json: async () => ({ email: 'a@b.vn' }) });
    await expect(loadSupportContact({ now: 1001 })).resolves.toEqual({ email: 'a@b.vn' });
  });
});
