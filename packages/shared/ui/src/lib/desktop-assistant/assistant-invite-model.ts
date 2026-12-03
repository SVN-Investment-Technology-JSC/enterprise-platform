/**
 * Logic thuần của lời mời cài trợ lý (không React, không mạng): máy nào được mời và trạng thái "để sau / không cần"
 * lưu theo từng người dùng để đổi tài khoản trên cùng máy không dính nhau.
 */

/**
 * Thẻ mời chỉ hỏi "cài không": "Để sau" hoặc bỏ qua không bấm gì đều hỏi lại sau chừng này ngày (một mốc duy nhất). Mỗi phân hệ là
 * một ứng dụng web riêng nên chuyển phân hệ là tải lại trang; mốc này cũng chặn thẻ hiện lại ở mọi lần chuyển.
 */
export const INVITE_SNOOZE_DAYS = 2;
/** Thẻ đã hiện mà người dùng không bấm gì: hỏi lại sau đúng mốc của "Để sau". */
export const INVITE_COOLDOWN_MS = INVITE_SNOOZE_DAYS * 24 * 60 * 60 * 1000;

const STORAGE_PREFIX = 'ep-desktop-assistant-invite:';
const SESSION_PREFIX = 'ep-desktop-assistant-devices:';
const DAY_MS = 24 * 60 * 60 * 1000;

export interface InviteState {
  /** Ẩn tới mốc này (epoch ms). */
  readonly snoozedUntil?: number;
  /** Lần gần nhất thẻ được hiện ra (epoch ms), dù người dùng có bấm gì hay không. */
  readonly lastShownAt?: number;
  /**
   * Lúc người dùng bấm "Cài trợ lý" (epoch ms). Chỉ ẩn thẻ một lúc ngắn (đang cài, khỏi nhắc ở trang kế tiếp); KHÔNG tính là ẩn 2 ngày:
   * cài xong thì đã có máy nên thẻ tự thôi, còn chưa có máy thì sau đó mời lại.
   */
  readonly installStartedAt?: number;
  /** Lần hỏi gần nhất tài khoản này có máy liên kết: để biết khi máy vừa bị gỡ hết (mời lại ngay). */
  readonly hadDevice?: boolean;
}

/** Bấm "Cài trợ lý" rồi thì ẩn thẻ chừng này (đang cài); quá mà vẫn chưa có máy thì mời lại. */
export const INVITE_INSTALL_PENDING_MS = 30 * 60 * 1000;

/** Máy tính Windows (không phải điện thoại hay máy tính bảng): trợ lý chỉ có bản Windows. */
export function isWindowsDesktop(userAgent: string): boolean {
  if (!/Windows NT/i.test(userAgent)) return false;
  return !/Windows Phone|Mobile|Android|iPhone|iPad/i.test(userAgent);
}

export function inviteSuppressed(state: InviteState, now: number): boolean {
  if (typeof state.snoozedUntil === 'number' && state.snoozedUntil > now) return true;
  if (typeof state.installStartedAt === 'number' && now >= state.installStartedAt && now - state.installStartedAt < INVITE_INSTALL_PENDING_MS) {
    return true;
  }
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
      ...(typeof value['installStartedAt'] === 'number' ? { installStartedAt: value['installStartedAt'] } : {}),
      ...(value['hadDevice'] === true ? { hadDevice: true } : {}),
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

/**
 * Bấm "Cài trợ lý": bỏ mốc "đã hiện" (không coi là bỏ qua thẻ) và chỉ ẩn ngắn trong lúc cài (`INVITE_INSTALL_PENDING_MS`).
 */
export function markInstallStarted(userId: string, now: number): void {
  const next: { -readonly [K in keyof InviteState]: InviteState[K] } = { ...readInviteState(userId), installStartedAt: now };
  delete next.lastShownAt;
  writeInviteState(userId, next);
}

/** Ghi nhận tài khoản này hiện có (hoặc không có) máy liên kết. */
export function recordHadDevice(userId: string, had: boolean): void {
  const next: { -readonly [K in keyof InviteState]: InviteState[K] } = { ...readInviteState(userId) };
  if (had) next.hadDevice = true;
  else delete next.hadDevice;
  writeInviteState(userId, next);
}

/** Máy vừa bị gỡ hết: xoá mọi mốc ẩn (2 ngày, đã hiện, đang cài) để mời lại ngay. */
export function clearInviteSuppression(userId: string): void {
  const { hadDevice } = readInviteState(userId);
  writeInviteState(userId, hadDevice ? { hadDevice } : {});
}

export function snoozeInvite(userId: string, now: number): void {
  writeInviteState(userId, { ...readInviteState(userId), snoozedUntil: now + INVITE_SNOOZE_DAYS * DAY_MS });
}


/** Kết quả hỏi danh sách máy trong phiên này: `true` đã có máy, `false` chưa có, `'unavailable'` hỏi không được. */
export type SessionDevices = boolean | 'unavailable';

/** "Chưa có máy" chỉ nhớ vài phút: người vừa cài xong ở trang khác không bị mời lại, còn người chưa cài không bị hỏi máy chủ mỗi lần đổi trang. */
export const NO_DEVICE_CACHE_MS = 5 * 60_000;

export function readSessionDevices(userId: string, now: number = Date.now()): SessionDevices | undefined {
  const raw = storage('session')?.getItem(SESSION_PREFIX + userId);
  if (raw === 'unavailable') return 'unavailable';
  // Cả "có máy" lẫn "chưa có máy" chỉ nhớ vài phút: máy có thể vừa được cài hay vừa bị gỡ ở nơi khác.
  const match = raw ? /^(yes|no):(\d+)$/.exec(raw) : null;
  if (!match) return undefined;
  const at = Number(match[2]);
  if (!Number.isFinite(at) || now - at >= NO_DEVICE_CACHE_MS) return undefined;
  return match[1] === 'yes';
}

export function writeSessionDevices(userId: string, value: SessionDevices, now: number = Date.now()): void {
  try {
    storage('session')?.setItem(SESSION_PREFIX + userId, value === 'unavailable' ? 'unavailable' : `${value ? 'yes' : 'no'}:${now}`);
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
