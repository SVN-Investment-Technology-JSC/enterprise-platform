/**
 * Logic thuần của lời mời cài trợ lý (không React, không mạng): máy nào được mời và trạng thái "để sau / không hỏi lại"
 * lưu theo từng người dùng để đổi tài khoản trên cùng máy không dính nhau.
 */

/** Số ngày ẩn sau khi bấm "Để sau". */
export const INVITE_SNOOZE_DAYS = 14;

const STORAGE_PREFIX = 'ep-desktop-assistant-invite:';
const SESSION_PREFIX = 'ep-desktop-assistant-devices:';
const DAY_MS = 24 * 60 * 60 * 1000;

export interface InviteState {
  /** Ẩn tới mốc này (epoch ms). */
  readonly snoozedUntil?: number;
  /** Người dùng đã chọn không hỏi lại. */
  readonly never?: boolean;
}

/** Máy tính Windows (không phải điện thoại hay máy tính bảng): trợ lý chỉ có bản Windows. */
export function isWindowsDesktop(userAgent: string): boolean {
  if (!/Windows NT/i.test(userAgent)) return false;
  return !/Windows Phone|Mobile|Android|iPhone|iPad/i.test(userAgent);
}

export function inviteSuppressed(state: InviteState, now: number): boolean {
  return state.never === true || (typeof state.snoozedUntil === 'number' && state.snoozedUntil > now);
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
      ...(value['never'] === true ? { never: true } : {}),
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

export function snoozeInvite(userId: string, now: number): void {
  writeInviteState(userId, { ...readInviteState(userId), snoozedUntil: now + INVITE_SNOOZE_DAYS * DAY_MS });
}

export function neverInvite(userId: string): void {
  writeInviteState(userId, { ...readInviteState(userId), never: true });
}

/** Kết quả hỏi danh sách máy trong phiên này: `true` đã có máy, `false` chưa có, `'unavailable'` hỏi không được. */
export type SessionDevices = boolean | 'unavailable';

export function readSessionDevices(userId: string): SessionDevices | undefined {
  const raw = storage('session')?.getItem(SESSION_PREFIX + userId);
  if (raw === 'yes') return true;
  if (raw === 'no') return false;
  if (raw === 'unavailable') return 'unavailable';
  return undefined;
}

export function writeSessionDevices(userId: string, value: SessionDevices): void {
  try {
    storage('session')?.setItem(SESSION_PREFIX + userId, value === 'unavailable' ? 'unavailable' : value ? 'yes' : 'no');
  } catch {
    // Không nhớ được trong phiên: lần mở trang sau hỏi lại, không hại gì.
  }
}
