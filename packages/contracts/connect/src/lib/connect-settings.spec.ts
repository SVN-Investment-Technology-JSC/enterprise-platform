import { CONNECT_DEFAULT_ACCOUNT_PRIVACY } from './connect-account.js';
import {
  applyPrivacyPatch,
  autoDeleteExpiry,
  connectPasswordStrength,
  historyRetentionCutoff,
  isAutoDeleted,
  normalizeAccountPrivacy,
  normalizeCallDevicePrefs,
} from './connect-settings.js';

describe('Quyền riêng tư của khách (mẫu màn 11)', () => {
  it('chuẩn hoá: thiếu/sai kiểu về mặc định, không nhận khoá lạ', () => {
    expect(normalizeAccountPrivacy(null)).toEqual(CONNECT_DEFAULT_ACCOUNT_PRIVACY);
    const value = normalizeAccountPrivacy({ readReceipts: false, historyRetention: '2y', autoDelete: '7d', friendRequests: 'nobody', hacked: true });
    expect(value).toEqual({ ...CONNECT_DEFAULT_ACCOUNT_PRIVACY, readReceipts: false, autoDelete: '7d', friendRequests: 'nobody' });
    expect('hacked' in value).toBe(false);
  });

  it('áp bản sửa một phần: giá trị đúng thì đổi, sai thì báo khoá sai, khoá lạ bỏ qua', () => {
    const ok = applyPrivacyPatch(CONNECT_DEFAULT_ACCOUNT_PRIVACY, { typingIndicator: false, historyRetention: '3m', role: 'admin' });
    expect(ok.invalid).toEqual([]);
    expect(ok.value).toMatchObject({ typingIndicator: false, historyRetention: '3m' });
    const bad = applyPrivacyPatch(CONNECT_DEFAULT_ACCOUNT_PRIVACY, { readReceipts: 'false', autoDelete: '1h' });
    expect(bad.invalid).toEqual(['readReceipts', 'autoDelete']);
    expect(bad.value).toEqual(CONNECT_DEFAULT_ACCOUNT_PRIVACY);
  });

  it('mốc lưu lịch sử theo lịch; mãi mãi = không mốc', () => {
    const now = new Date('2026-12-23T10:00:00Z');
    expect(historyRetentionCutoff('forever', now)).toBeNull();
    expect(historyRetentionCutoff('1y', now)?.toISOString()).toBe('2025-12-23T10:00:00.000Z');
    expect(historyRetentionCutoff('6m', now)?.toISOString()).toBe('2026-06-23T10:00:00.000Z');
    expect(historyRetentionCutoff('3m', now)?.toISOString()).toBe('2026-09-23T10:00:00.000Z');
    expect(historyRetentionCutoff('1m', now)?.toISOString()).toBe('2026-11-23T10:00:00.000Z');
  });

  it('tự xoá: hạn theo lựa chọn; quá hạn mới coi là đã xoá', () => {
    const sent = new Date('2026-12-23T10:00:00Z');
    expect(autoDeleteExpiry('off', sent)).toBeNull();
    expect(autoDeleteExpiry('24h', sent)?.toISOString()).toBe('2026-12-24T10:00:00.000Z');
    expect(autoDeleteExpiry('7d', sent)?.toISOString()).toBe('2026-12-30T10:00:00.000Z');
    expect(autoDeleteExpiry('30d', sent)?.toISOString()).toBe('2027-01-22T10:00:00.000Z');
    expect(isAutoDeleted('2026-12-24T10:00:00Z', new Date('2026-12-24T09:59:59Z'))).toBe(false);
    expect(isAutoDeleted('2026-12-24T10:00:00Z', new Date('2026-12-24T10:00:00Z'))).toBe(true);
    expect(isAutoDeleted(null)).toBe(false);
    expect(isAutoDeleted('rác')).toBe(false);
  });
});

describe('Cài đặt khác', () => {
  it('độ mạnh mật khẩu (màn 10)', () => {
    expect(connectPasswordStrength('')).toMatchObject({ score: 0, ok: false });
    expect(connectPasswordStrength('abcdefgh')).toMatchObject({ label: 'Yếu', ok: true });
    expect(connectPasswordStrength('abcdefg1').label).toBe('Trung bình');
    expect(connectPasswordStrength('Abcdefg1').label).toBe('Khá');
    expect(connectPasswordStrength('Abcdef1!')).toMatchObject({ label: 'Mạnh', score: 4 });
    expect(connectPasswordStrength('Ab1!').ok).toBe(false);
  });

  it('tuỳ chọn cuộc gọi theo máy: thiếu thì mặc định (micro bật, camera tắt, có chuông)', () => {
    expect(normalizeCallDevicePrefs(undefined)).toEqual({ micOnJoin: true, cameraOnJoin: false, ringtone: true });
    expect(normalizeCallDevicePrefs({ cameraOnJoin: true, ringtone: 'x' })).toEqual({ micOnJoin: true, cameraOnJoin: true, ringtone: true });
  });
});
