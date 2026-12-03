import {
  DEVICE_CHECK_CACHE_MS,
  INVITE_INSTALL_PENDING_MS,
  INVITE_SNOOZE_DAYS,
  clearDeviceMark,
  dropLegacyLinkedFlag,
  inviteClosedThisSession,
  inviteSuppressed,
  isWindowsDesktop,
  markInstallStarted,
  markInviteClosed,
  readDeviceCheck,
  readDeviceMark,
  readInviteState,
  snoozeInvite,
  writeDeviceCheck,
  writeDeviceMark,
} from './assistant-invite-model';

const WINDOWS_CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const WINDOWS_PHONE = 'Mozilla/5.0 (Windows Phone 10.0; Android 6.0.1; Microsoft; Lumia 950) Mobile Safari/537.36';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36';
const LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36';
const DEVICE = 'dddddddd-0000-4000-8000-000000000001';
const DAY = 24 * 60 * 60 * 1000;

describe('lời mời cài trợ lý: điều kiện máy', () => {
  it('chỉ mời máy tính Windows', () => {
    expect(isWindowsDesktop(WINDOWS_CHROME)).toBe(true);
    for (const ua of [WINDOWS_PHONE, MAC, IPHONE, ANDROID, LINUX, '']) expect(isWindowsDesktop(ua)).toBe(false);
  });
});

describe('lời mời cài trợ lý: nhớ lựa chọn', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it('"Để sau" ẩn đúng 2 ngày, chỉ cho người dùng đó (người khác cùng trình duyệt vẫn được hỏi)', () => {
    expect(INVITE_SNOOZE_DAYS).toBe(2);
    const now = Date.UTC(2026, 11, 3);
    snoozeInvite('u1', now);
    expect(inviteSuppressed(readInviteState('u1'), now + 2 * DAY - 1)).toBe(true);
    expect(inviteSuppressed(readInviteState('u1'), now + 2 * DAY)).toBe(false);
    expect(inviteSuppressed(readInviteState('u2'), now + 1)).toBe(false);
  });

  it('không có mốc "đã hiện": bỏ qua không bấm thì lần sau vẫn hỏi (mốc cũ lastShownAt bị bỏ qua)', () => {
    window.localStorage.setItem('ep-desktop-assistant-invite:u1', JSON.stringify({ lastShownAt: Date.now() }));
    expect(readInviteState('u1')).toEqual({});
    expect(inviteSuppressed(readInviteState('u1'), Date.now() + 1)).toBe(false);
  });

  it('bấm cài/chuyển: không nhắc chồng 30 phút, không tính là "Để sau"', () => {
    const at = Date.UTC(2026, 11, 3);
    markInstallStarted('u1', at);
    expect(inviteSuppressed(readInviteState('u1'), at + 29 * 60_000)).toBe(true);
    expect(inviteSuppressed(readInviteState('u1'), at + INVITE_INSTALL_PENDING_MS)).toBe(false);
  });

  it('đóng bằng X: chỉ thôi trong phiên tab này, theo người dùng', () => {
    expect(inviteClosedThisSession('u1')).toBe(false);
    markInviteClosed('u1');
    expect(inviteClosedThisSession('u1')).toBe(true);
    expect(inviteClosedThisSession('u2')).toBe(false);
    window.sessionStorage.clear();
    expect(inviteClosedThisSession('u1')).toBe(false);
  });

  it('dữ liệu lưu hỏng thì coi như chưa chọn gì, không ném lỗi', () => {
    window.localStorage.setItem('ep-desktop-assistant-invite:u1', '{không phải json');
    expect(readInviteState('u1')).toEqual({});
  });
});

describe('dấu máy (toàn trình duyệt)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it('ghi, đọc, xoá; id sai dạng thì bỏ', () => {
    expect(readDeviceMark()).toBeUndefined();
    writeDeviceMark(DEVICE.toUpperCase(), 123);
    expect(readDeviceMark()).toEqual({ deviceId: DEVICE, at: 123 });
    writeDeviceMark('khong-phai-uuid');
    expect(readDeviceMark()?.deviceId).toBe(DEVICE);
    clearDeviceMark();
    expect(readDeviceMark()).toBeUndefined();
    window.localStorage.setItem('ep-desktop-assistant-device', '{"deviceId":"x"}');
    expect(readDeviceMark()).toBeUndefined();
  });

  it('kết quả kiểm nhớ 5 phút, theo người dùng và đúng id máy; ghi dấu mới hay xoá dấu thì quên kết quả cũ', () => {
    const at = Date.UTC(2026, 11, 3);
    writeDeviceCheck('u1', DEVICE, 'mine', at);
    writeDeviceCheck('u2', DEVICE, 'other', at);
    expect(readDeviceCheck('u1', DEVICE, at + DEVICE_CHECK_CACHE_MS - 1)).toBe('mine');
    expect(readDeviceCheck('u2', DEVICE, at + 1)).toBe('other');
    expect(readDeviceCheck('u1', DEVICE, at + DEVICE_CHECK_CACHE_MS)).toBeUndefined();
    expect(readDeviceCheck('u1', 'eeeeeeee-0000-4000-8000-000000000002', at + 1)).toBeUndefined();
    writeDeviceMark('eeeeeeee-0000-4000-8000-000000000002');
    expect(readDeviceCheck('u2', DEVICE, at + 1)).toBeUndefined();
  });

  it('cờ cũ ep-desktop-assistant-linked bị xoá', () => {
    window.localStorage.setItem('ep-desktop-assistant-linked', '1');
    dropLegacyLinkedFlag();
    expect(window.localStorage.getItem('ep-desktop-assistant-linked')).toBeNull();
  });
});
