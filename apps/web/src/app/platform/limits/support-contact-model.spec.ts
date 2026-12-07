import {
  contactDraftFrom,
  contactDraftToRequest,
  contactPreviewLines,
  describeSubscriptionState,
  isContactConfigured,
  isValidEmail,
  isValidPhone,
  isValidWebsite,
  resolveSubscriptionState,
  sameContactDraft,
  trialDaysLeft,
  validateContactDraft,
} from './support-contact-model';

const NOW = new Date('2026-12-07T05:00:00Z');

describe('kiểm thông tin liên hệ', () => {
  it('số điện thoại', () => {
    expect(isValidPhone('0901 234 567')).toBe(true);
    expect(isValidPhone('+84 90 123-4567')).toBe(true);
    // Backend không nhận ngoặc đơn.
    expect(isValidPhone('+84 (90) 123-4567')).toBe(false);
    expect(isValidPhone('12345')).toBe(false);
    expect(isValidPhone('09012345abc')).toBe(false);
  });

  it('email', () => {
    expect(isValidEmail('hotro@svn.vn')).toBe(true);
    expect(isValidEmail('hotro@svn')).toBe(false);
    expect(isValidEmail('hotro svn.vn')).toBe(false);
  });

  it('website chỉ nhận http hoặc https', () => {
    expect(isValidWebsite('https://svn.vn')).toBe(true);
    expect(isValidWebsite('http://svn.vn/lien-he')).toBe(true);
    expect(isValidWebsite('svn.vn')).toBe(false);
    expect(isValidWebsite('javascript:alert(1)')).toBe(false);
    expect(isValidWebsite('ftp://svn.vn')).toBe(false);
  });

  it('trường trống không báo lỗi, trường sai báo đúng chỗ', () => {
    expect(validateContactDraft(contactDraftFrom(null))).toEqual({});
    const errors = validateContactDraft({
      ...contactDraftFrom(null),
      phone: '12',
      email: 'sai',
      website: 'svn.vn',
      message: 'x'.repeat(501),
    });
    expect(Object.keys(errors).sort()).toEqual(['email', 'message', 'phone', 'website']);
  });
});

describe('dựng thân yêu cầu', () => {
  it('cắt khoảng trắng, rỗng thành null', () => {
    const body = contactDraftToRequest({ ...contactDraftFrom(null), displayName: '  Hỗ trợ SVN ', phone: '0901234567' });
    expect(body).toMatchObject({ displayName: 'Hỗ trợ SVN', phone: '0901234567', email: null, website: null, message: null });
  });

  it('nhận biết thay đổi bỏ qua khoảng trắng thừa', () => {
    const a = contactDraftFrom({ phone: '0901234567' });
    expect(sameContactDraft(a, { ...a, phone: ' 0901234567 ' })).toBe(true);
    expect(sameContactDraft(a, { ...a, phone: '0909' })).toBe(false);
  });

  it('chưa cấu hình khi chưa có cách liên hệ nào', () => {
    expect(isContactConfigured(null)).toBe(false);
    expect(isContactConfigured({ displayName: 'SVN', phone: null, email: null, zalo: null, website: null })).toBe(false);
    expect(isContactConfigured({ phone: '0901234567' })).toBe(true);
  });

  it('xem trước chỉ gồm dòng có dữ liệu, đúng thứ tự', () => {
    const lines = contactPreviewLines({ ...contactDraftFrom(null), email: 'a@svn.vn', phone: '0901234567' });
    expect(lines.map((line) => line.label)).toEqual(['Điện thoại', 'Email']);
  });
});

describe('trạng thái gói', () => {
  it('đếm số ngày dùng thử còn lại, làm tròn lên', () => {
    expect(trialDaysLeft('2026-12-10T05:00:00Z', NOW)).toBe(3);
    expect(trialDaysLeft('2026-12-10T06:00:00Z', NOW)).toBe(4);
    expect(trialDaysLeft('2026-12-01T00:00:00Z', NOW)).toBe(0);
    expect(trialDaysLeft(null, NOW)).toBeNull();
  });

  it('ưu tiên trạng thái do máy chủ trả, thiếu thì suy ra', () => {
    expect(resolveSubscriptionState({ planKey: 'a', trialEndsAt: null, subscriptionState: 'trial_expired' }, NOW)).toBe('trial_expired');
    expect(resolveSubscriptionState({ planKey: 'a', trialEndsAt: '2026-12-20T00:00:00Z' }, NOW)).toBe('trial');
    expect(resolveSubscriptionState({ planKey: 'a', trialEndsAt: '2026-12-01T00:00:00Z' }, NOW)).toBe('trial_expired');
    expect(resolveSubscriptionState({ planKey: 'a', trialEndsAt: null }, NOW)).toBe('active');
    expect(resolveSubscriptionState({ planKey: null, trialEndsAt: null }, NOW)).toBe('none');
  });

  it('nhãn tiếng Việt, hết hạn dùng thử chỉ cảnh báo', () => {
    expect(describeSubscriptionState('trial', '2026-12-12T05:00:00Z', NOW).label).toBe('Dùng thử còn 5 ngày');
    expect(describeSubscriptionState('trial', '2026-12-08T05:00:00Z', NOW).tone).toBe('amber');
    const expired = describeSubscriptionState('trial_expired', null, NOW);
    expect(expired.label).toBe('Hết hạn dùng thử');
    expect(expired.note).toContain('không tự chặn');
    expect(describeSubscriptionState('active', null, NOW).label).toBe('Đang hoạt động');
  });
});
