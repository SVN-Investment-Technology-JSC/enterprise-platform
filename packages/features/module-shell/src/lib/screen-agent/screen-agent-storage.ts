import type { ScreenConfirmMode } from '@enterprise-platform/contracts-assistant';
import type { PendingScreenRun } from './screen-agent-types';

export const PENDING_RUN_KEY = 'savina-screen-agent:pending-run:v1';
export const PENDING_RUN_TTL_MS = 180_000;

const VALID_CONFIRM_MODES: readonly ScreenConfirmMode[] = ['all-mutations', 'destructive-only'];

function getStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function isValidPendingRun(value: unknown): value is PendingScreenRun {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record['runId'] === 'string' &&
    record['runId'].trim().length > 0 &&
    typeof record['task'] === 'string' &&
    record['task'].trim().length > 0 &&
    typeof record['remainingSteps'] === 'number' &&
    Number.isFinite(record['remainingSteps']) &&
    typeof record['maxSteps'] === 'number' &&
    Number.isFinite(record['maxSteps']) &&
    record['maxSteps'] > 0 &&
    VALID_CONFIRM_MODES.includes(record['confirmMode'] as ScreenConfirmMode) &&
    typeof record['originPath'] === 'string' &&
    Array.isArray(record['historySummary']) &&
    record['historySummary'].every((item) => typeof item === 'string') &&
    typeof record['startedAt'] === 'number' &&
    Number.isFinite(record['startedAt']) &&
    typeof record['expiresAt'] === 'number' &&
    Number.isFinite(record['expiresAt'])
  );
}

/** Lưu trạng thái phiên đang chạy vào `sessionStorage` để nối tiếp nếu cú bấm kích hoạt chuyển trang giữa các phân hệ. */
export function savePendingRun(run: PendingScreenRun): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(PENDING_RUN_KEY, JSON.stringify(run));
  } catch {
    // Trình duyệt chế độ riêng tư hoặc đầy bộ nhớ: bỏ qua không làm gián đoạn phiên.
  }
}

/** Đọc và kiểm tra phiên đang chờ nối tiếp; tự xóa nếu hết hạn, hết bước hoặc dữ liệu lỗi. */
export function loadPendingRun(): PendingScreenRun | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(PENDING_RUN_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isValidPendingRun(parsed)) {
      clearPendingRun();
      return null;
    }
    if (Date.now() > parsed.expiresAt || parsed.remainingSteps <= 0) {
      clearPendingRun();
      return null;
    }
    return parsed;
  } catch {
    clearPendingRun();
    return null;
  }
}

/** Xóa trạng thái phiên chờ nối tiếp khỏi `sessionStorage`. */
export function clearPendingRun(): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(PENDING_RUN_KEY);
  } catch {
    // Bỏ qua khi sessionStorage không khả dụng.
  }
}
