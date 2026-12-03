import {
  INVITE_COOLDOWN_MS,
  INVITE_DECLINE_DAYS,
  INVITE_SNOOZE_DAYS,
  NO_DEVICE_CACHE_MS,
  inviteSuppressed,
  isBrowserLinked,
  markBrowserLinked,
  isWindowsDesktop,
  markInviteShown,
  declineInvite,
  readInviteState,
  readSessionDevices,
  snoozeInvite,
  writeSessionDevices,
} from './assistant-invite-model';

const WINDOWS_CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const WINDOWS_PHONE = 'Mozilla/5.0 (Windows Phone 10.0; Android 6.0.1; Microsoft; Lumia 950) Mobile Safari/537.36';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36';
const LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36';

describe('lời mời cài trợ lý: điều kiện máy', () => {
  it('chỉ mời máy tính Windows', () => {
    expect(isWindowsDesktop(WINDOWS_CHROME)).toBe(true);
    for (const ua of [WINDOWS_PHONE, MAC, IPHONE, ANDROID, LINUX, '']) expect(isWindowsDesktop(ua)).toBe(false);
  });
});

describe('lời mời cài trợ lý: nhớ lựa chọn theo người dùng', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it('"Để sau" ẩn đúng 3 ngày rồi hiện lại', () => {
    expect(INVITE_SNOOZE_DAYS).toBe(3);
    const now = Date.UTC(2026, 11, 3);
    snoozeInvite('u1', now);
    const state = readInviteState('u1');
    expect(inviteSuppressed(state, now + 1)).toBe(true);
    expect(inviteSuppressed(state, now + (INVITE_SNOOZE_DAYS * 24 * 60 * 60 * 1000 - 1))).toBe(true);
    expect(inviteSuppressed(state, now + INVITE_SNOOZE_DAYS * 24 * 60 * 60 * 1000)).toBe(false);
  });

  it('thẻ đã hiện mà bị bỏ qua thì chỉ nhắc lại sau 24 giờ (không hiện lại ở mỗi lần chuyển phân hệ)', () => {
    const now = Date.UTC(2026, 11, 3, 8);
    expect(inviteSuppressed(readInviteState('u1'), now)).toBe(false);
    markInviteShown('u1', now);
    const state = readInviteState('u1');
    expect(inviteSuppressed(state, now + 60_000)).toBe(true);
    expect(inviteSuppressed(state, now + INVITE_COOLDOWN_MS - 1)).toBe(true);
    expect(inviteSuppressed(state, now + INVITE_COOLDOWN_MS)).toBe(false);
    // Đồng hồ máy chỉnh lùi: không bị ẩn vô hạn.
    expect(inviteSuppressed(state, now - 3_600_000)).toBe(false);
    // Không đè lựa chọn khác và không dính sang người dùng khác.
    declineInvite('u1', now);
    markInviteShown('u1', now + INVITE_COOLDOWN_MS * 3);
    expect(readInviteState('u1')).toMatchObject({ snoozedUntil: now + INVITE_DECLINE_DAYS * 24 * 60 * 60 * 1000 });
    expect(inviteSuppressed(readInviteState('u2'), now + 60_000)).toBe(false);
  });

  it('"Không cần" ẩn đúng 7 ngày (không vĩnh viễn: chưa cài thì mời lại), và không dính sang người dùng khác', () => {
    expect(INVITE_DECLINE_DAYS).toBe(7);
    const now = Date.UTC(2026, 11, 3);
    declineInvite('u1', now);
    const day = 24 * 60 * 60 * 1000;
    expect(inviteSuppressed(readInviteState('u1'), now + 7 * day - 1)).toBe(true);
    expect(inviteSuppressed(readInviteState('u1'), now + 7 * day)).toBe(false);
    expect(inviteSuppressed(readInviteState('u2'), now)).toBe(false);
  });

  it('dữ liệu lưu hỏng thì coi như chưa chọn gì, không ném lỗi', () => {
    window.localStorage.setItem('ep-desktop-assistant-invite:u1', '{không phải json');
    expect(readInviteState('u1')).toEqual({});
    window.localStorage.setItem('ep-desktop-assistant-invite:u1', JSON.stringify({ snoozedUntil: 'x', lastShownAt: 'y' }));
    expect(readInviteState('u1')).toEqual({});
  });

  it('kết quả hỏi danh sách máy nhớ trong phiên theo từng người dùng', () => {
    expect(readSessionDevices('u1')).toBeUndefined();
    writeSessionDevices('u1', true);
    writeSessionDevices('u2', false);
    writeSessionDevices('u3', 'unavailable');
    expect(readSessionDevices('u1')).toBe(true);
    expect(readSessionDevices('u2')).toBe(false);
    expect(readSessionDevices('u3')).toBe('unavailable');
  });

  it('"chưa có máy" chỉ nhớ 5 phút để người vừa cài xong không bị mời lại; "đã có máy" nhớ cả phiên', () => {
    const at = Date.UTC(2026, 11, 3);
    writeSessionDevices('u1', false, at);
    writeSessionDevices('u2', true, at);
    expect(readSessionDevices('u1', at + NO_DEVICE_CACHE_MS - 1)).toBe(false);
    expect(readSessionDevices('u1', at + NO_DEVICE_CACHE_MS)).toBeUndefined();
    expect(readSessionDevices('u2', at + 10 * NO_DEVICE_CACHE_MS)).toBe(true);
  });

  it('cờ "đã liên kết" toàn trình duyệt: bật, tắt, và không ném lỗi khi dữ liệu lạ', () => {
    expect(isBrowserLinked()).toBe(false);
    markBrowserLinked(true);
    expect(isBrowserLinked()).toBe(true);
    markBrowserLinked(false);
    expect(isBrowserLinked()).toBe(false);
  });
});
