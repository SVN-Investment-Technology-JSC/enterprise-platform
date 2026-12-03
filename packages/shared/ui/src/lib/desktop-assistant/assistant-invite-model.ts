/**
 * Logic thuần của lời mời cài trợ lý (không React, không mạng).
 *
 * Nhắc theo MÁY, không theo tài khoản: trình duyệt nhớ "dấu máy" (id máy trợ lý đã liên kết trên chính máy này, toàn trình duyệt).
 * Không có dấu → máy này chưa có trợ lý → nhắc cài ngay (kể cả khi tài khoản đã có máy ở nơi khác). Có dấu → hỏi máy chủ máy đó giờ
 * thuộc ai: của mình thì thôi, của người khác thì nhắc chuyển tài khoản, đã gỡ thì xoá dấu và nhắc cài.
 *
 * "Để sau" ẩn 2 ngày THEO NGƯỜI DÙNG (người khác đăng nhập cùng trình duyệt vẫn được hỏi ngay). Bỏ qua không bấm gì thì lần tải trang
 * sau vẫn hỏi; đóng bằng X thì thôi trong phiên tab đó.
 */

/** "Để sau" ẩn chừng này ngày, theo từng người dùng. */
export const INVITE_SNOOZE_DAYS = 2;
/** Bấm "Cài trợ lý" hoặc "Chuyển sang tài khoản này" rồi thì không nhắc chồng trong chừng này (đang cài/chuyển). */
export const INVITE_INSTALL_PENDING_MS = 30 * 60 * 1000;
/** Kết quả hỏi máy chủ về dấu máy nhớ chừng này trong phiên (mỗi phân hệ là một ứng dụng web riêng, chuyển phân hệ là tải lại trang). */
export const DEVICE_CHECK_CACHE_MS = 5 * 60_000;

const STORAGE_PREFIX = 'ep-desktop-assistant-invite:';
const CHECK_PREFIX = 'ep-desktop-assistant-check:';
const CLOSED_PREFIX = 'ep-desktop-assistant-closed:';
const DEVICE_MARK_KEY = 'ep-desktop-assistant-device';
/** Cờ cũ (xấp xỉ, theo tài khoản): chỉ đọc để xoá. */
const LEGACY_LINKED_KEY = 'ep-desktop-assistant-linked';
const DAY_MS = 24 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface InviteState {
  /** "Để sau": ẩn tới mốc này (epoch ms). */
  readonly snoozedUntil?: number;
  /** Lúc bấm cài/chuyển (epoch ms): không nhắc chồng trong `INVITE_INSTALL_PENDING_MS`. */
  readonly installStartedAt?: number;
}

/** Máy tính Windows (không phải điện thoại hay máy tính bảng): trợ lý chỉ có bản Windows. */
export function isWindowsDesktop(userAgent: string): boolean {
  if (!/Windows NT/i.test(userAgent)) return false;
  return !/Windows Phone|Mobile|Android|iPhone|iPad/i.test(userAgent);
}

export function inviteSuppressed(state: InviteState, now: number): boolean {
  if (typeof state.snoozedUntil === 'number' && state.snoozedUntil > now) return true;
  return (
    typeof state.installStartedAt === 'number' &&
    now >= state.installStartedAt &&
    now - state.installStartedAt < INVITE_INSTALL_PENDING_MS
  );
}

function storage(kind: 'local' | 'session'): Storage | undefined {
  try {
    return kind === 'local' ? window.localStorage : window.sessionStorage;
  } catch {
    return undefined;
  }
}

function readJson(kind: 'local' | 'session', key: string): Record<string, unknown> | undefined {
  try {
    const raw = storage(kind)?.getItem(key);
    if (!raw) return undefined;
    const value = JSON.parse(raw) as unknown;
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function write(kind: 'local' | 'session', key: string, value: string | undefined): void {
  try {
    if (value === undefined) storage(kind)?.removeItem(key);
    else storage(kind)?.setItem(key, value);
  } catch {
    // Trình duyệt chặn bộ nhớ: chỉ ảnh hưởng việc nhớ lựa chọn, không làm hỏng trang.
  }
}

export function readInviteState(userId: string): InviteState {
  const value = readJson('local', STORAGE_PREFIX + userId);
  if (!value) return {};
  return {
    ...(typeof value['snoozedUntil'] === 'number' ? { snoozedUntil: value['snoozedUntil'] } : {}),
    ...(typeof value['installStartedAt'] === 'number' ? { installStartedAt: value['installStartedAt'] } : {}),
  };
}

function writeInviteState(userId: string, state: InviteState): void {
  write('local', STORAGE_PREFIX + userId, JSON.stringify(state));
}

/** "Để sau": ẩn 2 ngày cho riêng người dùng này. */
export function snoozeInvite(userId: string, now: number): void {
  writeInviteState(userId, { ...readInviteState(userId), snoozedUntil: now + INVITE_SNOOZE_DAYS * DAY_MS });
}

/** Bấm cài hoặc chuyển: không nhắc chồng trong lúc đang làm (không tính là "Để sau"). */
export function markInstallStarted(userId: string, now: number): void {
  writeInviteState(userId, { ...readInviteState(userId), installStartedAt: now });
}

/** Đóng thẻ bằng X: thôi trong phiên tab này (tải trang khác của cùng tab không hiện lại). */
export function markInviteClosed(userId: string): void {
  write('session', CLOSED_PREFIX + userId, '1');
}

export function inviteClosedThisSession(userId: string): boolean {
  try {
    return storage('session')?.getItem(CLOSED_PREFIX + userId) === '1';
  } catch {
    return false;
  }
}

/** Dấu máy: máy trợ lý đã liên kết TRÊN chính máy này (toàn trình duyệt, không theo người dùng). */
export interface DeviceMark {
  readonly deviceId: string;
  /** Lúc ghi (epoch ms). */
  readonly at: number;
}

export function readDeviceMark(): DeviceMark | undefined {
  const value = readJson('local', DEVICE_MARK_KEY);
  const deviceId = value?.['deviceId'];
  const at = value?.['at'];
  if (typeof deviceId !== 'string' || !UUID.test(deviceId)) return undefined;
  return { deviceId: deviceId.toLowerCase(), at: typeof at === 'number' ? at : 0 };
}

/**
 * Ghi dấu máy khi trình duyệt này thấy một máy MỚI xuất hiện sau luồng cài / chuyển tài khoản / liên kết bằng mã mở từ chính trợ lý
 * (id mới so với danh sách trước khi bắt đầu). Xoá kết quả kiểm cũ để lần tải trang sau hỏi lại theo dấu mới.
 */
export function writeDeviceMark(deviceId: string, now: number = Date.now()): void {
  if (!UUID.test(deviceId)) return;
  write('local', DEVICE_MARK_KEY, JSON.stringify({ deviceId: deviceId.toLowerCase(), at: now }));
  clearDeviceChecks();
}

export function clearDeviceMark(): void {
  write('local', DEVICE_MARK_KEY, undefined);
  clearDeviceChecks();
}

/** Cờ cũ `ep-desktop-assistant-linked` (xấp xỉ theo tài khoản, không có id máy nên không chuyển thành dấu được): xoá một lần. */
export function dropLegacyLinkedFlag(): void {
  write('local', LEGACY_LINKED_KEY, undefined);
}

/** Kết quả hỏi máy chủ về dấu máy (`mine`/`other`) hoặc `unavailable` khi hỏi lỗi; nhớ 5 phút theo người dùng và đúng id máy. */
export type DeviceCheck = 'mine' | 'other' | 'unavailable';

export function readDeviceCheck(userId: string, deviceId: string, now: number = Date.now()): DeviceCheck | undefined {
  const value = readJson('session', CHECK_PREFIX + userId);
  if (!value || value['deviceId'] !== deviceId) return undefined;
  const at = value['at'];
  const state = value['state'];
  if (typeof at !== 'number' || now - at >= DEVICE_CHECK_CACHE_MS || now < at) return undefined;
  return state === 'mine' || state === 'other' || state === 'unavailable' ? state : undefined;
}

export function writeDeviceCheck(userId: string, deviceId: string, state: DeviceCheck, now: number = Date.now()): void {
  write('session', CHECK_PREFIX + userId, JSON.stringify({ deviceId, state, at: now }));
}

function clearDeviceChecks(): void {
  try {
    const session = storage('session');
    if (!session) return;
    for (let index = session.length - 1; index >= 0; index -= 1) {
      const key = session.key(index);
      if (key?.startsWith(CHECK_PREFIX)) session.removeItem(key);
    }
  } catch {
    // Không xoá được: kết quả cũ hết hạn sau 5 phút.
  }
}

/** Mã dùng cho khách chưa đăng nhập (trang đăng nhập): lựa chọn nhớ theo trình duyệt, không theo người dùng. */
export const GUEST_INVITE_ID = 'guest';
