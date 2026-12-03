/**
 * Logic thuần của lời mời cài trợ lý (không React, không mạng): máy nào được mời và trạng thái "để sau / không cần"
 * lưu theo từng người dùng để đổi tài khoản trên cùng máy không dính nhau.
 */

/** Số ngày ẩn sau khi bấm "Để sau". */
export const INVITE_SNOOZE_DAYS = 3;
/** Số ngày ẩn sau khi bấm "Không cần". Hết hạn mà vẫn chưa cài thì mời lại một lần nữa. */
export const INVITE_DECLINE_DAYS = 7;
/**
 * Thẻ đã hiện mà người dùng KHÔNG bấm gì (bỏ qua) thì chỉ nhắc lại sau chừng này. Mỗi phân hệ là một ứng dụng web riêng nên chuyển
 * phân hệ là tải lại trang; không có mốc này thẻ sẽ hiện lại ở mọi lần chuyển.
 */
export const INVITE_COOLDOWN_MS = 24 * 60 * 60 * 1000;

const STORAGE_PREFIX = 'ep-desktop-assistant-invite:';
const SESSION_PREFIX = 'ep-desktop-assistant-devices:';
const DAY_MS = 24 * 60 * 60 * 1000;

export interface InviteState {
  /** Ẩn tới mốc này (epoch ms). */
  readonly snoozedUntil?: number;
  /** Lần gần nhất thẻ được hiện ra (epoch ms), dù người dùng có bấm gì hay không. */
  readonly lastShownAt?: number;
}

/** Máy tính Windows (không phải điện thoại hay máy tính bảng): trợ lý chỉ có bản Windows. */
export function isWindowsDesktop(userAgent: string): boolean {
  if (!/Windows NT/i.test(userAgent)) return false;
  return !/Windows Phone|Mobile|Android|iPhone|iPad/i.test(userAgent);
}

export function inviteSuppressed(state: InviteState, now: number): boolean {
  if (typeof state.snoozedUntil === 'number' && state.snoozedUntil > now) return true;
  return typeof state.lastShownAt === 'number' && now >= state.lastShownAt && now - state.lastShownAt < INVITE_COOLDOWN_MS;
}

function storage(kind: 'local' | 'session'): Storage | undefined {
  try {
    return kind === 'local' ? window.localStorage : window.sessionStorage;
  } catch {
    return undefined;
  }
}

export function readInviteState(userId: string): InviteState {
  try {
    const raw = storage('local')?.getItem(STORAGE_PREFIX + userId);
    if (!raw) return {};
    const value = JSON.parse(raw) as Record<string, unknown>;
    return {
      ...(typeof value['snoozedUntil'] === 'number' ? { snoozedUntil: value['snoozedUntil'] } : {}),
      ...(typeof value['lastShownAt'] === 'number' ? { lastShownAt: value['lastShownAt'] } : {}),
    };
  } catch {
    return {};
  }
}

function writeInviteState(userId: string, state: InviteState): void {
  try {
    storage('local')?.setItem(STORAGE_PREFIX + userId, JSON.stringify(state));
  } catch {
    // Trình duyệt chặn bộ nhớ cục bộ: lời mời chỉ ẩn trong lần xem này.
  }
}

/** Ghi nhận thẻ vừa hiện ra: trong 24 giờ tới không hiện lại ở các lần tải trang khác (trừ khi người dùng bấm lựa chọn riêng). */
export function markInviteShown(userId: string, now: number): void {
  writeInviteState(userId, { ...readInviteState(userId), lastShownAt: now });
}

export function snoozeInvite(userId: string, now: number): void {
  writeInviteState(userId, { ...readInviteState(userId), snoozedUntil: now + INVITE_SNOOZE_DAYS * DAY_MS });
}

/** "Không cần": ẩn lâu hơn "Để sau", nhưng không vĩnh viễn: người dùng vẫn chưa cài thì sau chừng này sẽ được mời lại. */
export function declineInvite(userId: string, now: number): void {
  writeInviteState(userId, { ...readInviteState(userId), snoozedUntil: now + INVITE_DECLINE_DAYS * DAY_MS });
}

/** Kết quả hỏi danh sách máy trong phiên này: `true` đã có máy, `false` chưa có, `'unavailable'` hỏi không được. */
export type SessionDevices = boolean | 'unavailable';

/** "Chưa có máy" chỉ nhớ vài phút: người vừa cài xong ở trang khác không bị mời lại, còn người chưa cài không bị hỏi máy chủ mỗi lần đổi trang. */
export const NO_DEVICE_CACHE_MS = 5 * 60_000;

export function readSessionDevices(userId: string, now: number = Date.now()): SessionDevices | undefined {
  const raw = storage('session')?.getItem(SESSION_PREFIX + userId);
  if (raw === 'yes') return true;
  if (raw === 'unavailable') return 'unavailable';
  if (raw?.startsWith('no:')) {
    const at = Number(raw.slice(3));
    return Number.isFinite(at) && now - at < NO_DEVICE_CACHE_MS ? false : undefined;
  }
  return undefined;
}

export function writeSessionDevices(userId: string, value: SessionDevices, now: number = Date.now()): void {
  try {
    storage('session')?.setItem(SESSION_PREFIX + userId, value === 'unavailable' ? 'unavailable' : value ? 'yes' : `no:${now}`);
  } catch {
    // Không nhớ được trong phiên: lần mở trang sau hỏi lại, không hại gì.
  }
}

/** Mã dùng cho khách chưa đăng nhập (trang đăng nhập): lựa chọn nhớ theo trình duyệt, không theo người dùng. */
export const GUEST_INVITE_ID = 'guest';

const LINKED_FLAG_KEY = 'ep-desktop-assistant-linked';

/**
 * Cờ toàn trình duyệt "đã có người liên kết trợ lý ở trình duyệt này": thẻ ở trang đăng nhập (chưa biết là ai) dựa vào đó để
 * không mời nữa. CHỈ XẤP XỈ: cờ ghi khi một người đã đăng nhập thấy mình có máy liên kết, không chắc máy đang dùng chính là máy
 * đã liên kết (có thể họ liên kết ở máy khác, hoặc người khác đăng nhập sau). Sai theo hướng ít làm phiền, chấp nhận được.
 */
export function markBrowserLinked(linked: boolean): void {
  try {
    if (linked) storage('local')?.setItem(LINKED_FLAG_KEY, '1');
    else storage('local')?.removeItem(LINKED_FLAG_KEY);
  } catch {
    // Không ghi được: thẻ ở trang đăng nhập có thể mời lại, không hại gì.
  }
}

export function isBrowserLinked(): boolean {
  try {
    return storage('local')?.getItem(LINKED_FLAG_KEY) === '1';
  } catch {
    return false;
  }
}
