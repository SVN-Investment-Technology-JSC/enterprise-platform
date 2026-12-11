/**
 * Tự tải lại trang chat mở lâu khi máy chủ có bản web mới (docs/desktop-assistant.md, mục "Tự tải lại khi có bản web mới").
 *
 * Phần này không phụ thuộc React để test được: `createBuildWatcher` nhận mọi thứ bên ngoài (mã bản dựng, hàm hỏi máy chủ, đồng hồ, kho
 * tạm của tab, hàm tải lại, hàm cho biết người dùng có đang bận không).
 */

export const WEB_BUILD_ENDPOINT = '/api/web-build';
export const BUILD_CHECK_INTERVAL_MS = 10 * 60_000;
/** Cửa sổ lấy lại focus liên tục thì không hỏi máy chủ dồn dập. */
export const BUILD_CHECK_MIN_GAP_MS = 60_000;
/** Đang bận (hay bị hoãn do giới hạn) thì cứ chừng này thử lại việc tải lại, không hỏi lại máy chủ. */
export const BUILD_RETRY_MS = 60_000;
/** Chống vòng lặp: hook này chỉ tải lại tối đa một lần trong khoảng này (mỗi tab). */
export const BUILD_RELOAD_COOLDOWN_MS = 30 * 60_000;
export const BUILD_RELOAD_GUARD_KEY = 'ep.web-build.reloaded-at';

export interface BuildStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface BuildWatcherDeps {
  /** Mã nhúng trong JS đang chạy (`NEXT_PUBLIC_BUILD_ID`); rỗng thì không làm gì. */
  readonly currentId: string | undefined;
  /** Hỏi máy chủ; lỗi mạng/HTTP thì ném lỗi hoặc trả `null`. */
  readonly fetchServerId: () => Promise<string | null>;
  /** Người dùng đang soạn tin, trong cuộc gọi hay đang tải tệp lên: không được tải lại. */
  readonly isBusy: () => boolean;
  readonly reload: () => void;
  readonly storage: BuildStorage | null;
  readonly now?: () => number;
}

export type BuildCheckResult = 'disabled' | 'skipped' | 'error' | 'same' | 'busy' | 'throttled' | 'reloaded';

export interface BuildWatcher {
  /** Hỏi máy chủ (có giới hạn tần suất, trừ khi `force`), rồi tải lại nếu khác bản và đang rảnh. */
  check(options?: { readonly force?: boolean }): Promise<BuildCheckResult>;
  /** Đã biết máy chủ có bản mới, thử tải lại (không hỏi lại máy chủ). */
  retry(): BuildCheckResult;
  readonly outdated: () => boolean;
}

export async function fetchWebBuildId(fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const response = await fetchImpl(WEB_BUILD_ENDPOINT, { cache: 'no-store', credentials: 'same-origin', headers: { Accept: 'application/json' } });
  if (!response.ok) return null;
  const body = (await response.json()) as { id?: unknown } | null;
  return typeof body?.id === 'string' && body.id.length > 0 ? body.id : null;
}

export function createBuildWatcher(deps: BuildWatcherDeps): BuildWatcher {
  const now = deps.now ?? Date.now;
  let lastCheckAt = Number.NEGATIVE_INFINITY;
  let outdated = false;
  let inflight: Promise<BuildCheckResult> | null = null;

  const lastReloadAt = (): number | null => {
    try {
      const raw = deps.storage?.getItem(BUILD_RELOAD_GUARD_KEY);
      const value = raw ? Number(raw) : Number.NaN;
      return Number.isFinite(value) ? value : null;
    } catch {
      return null;
    }
  };

  const tryReload = (): BuildCheckResult => {
    if (deps.isBusy()) return 'busy';
    // Không ghi nhớ được lần tải lại (kho bị chặn) thì không dám tải lại: không có gì chặn vòng lặp.
    if (!deps.storage) return 'throttled';
    const last = lastReloadAt();
    const at = now();
    // Mốc ở tương lai (đồng hồ chỉnh lại) coi như hết hạn để không kẹt mãi.
    if (last !== null && last <= at && at - last < BUILD_RELOAD_COOLDOWN_MS) return 'throttled';
    try {
      deps.storage.setItem(BUILD_RELOAD_GUARD_KEY, String(at));
    } catch {
      return 'throttled';
    }
    deps.reload();
    return 'reloaded';
  };

  return {
    outdated: () => outdated,
    retry: () => (outdated ? tryReload() : 'same'),
    check(options = {}) {
      if (!deps.currentId) return Promise.resolve('disabled');
      if (inflight) return inflight;
      if (!options.force && now() - lastCheckAt < BUILD_CHECK_MIN_GAP_MS) return Promise.resolve('skipped');
      lastCheckAt = now();
      inflight = (async (): Promise<BuildCheckResult> => {
        let serverId: string | null;
        try {
          serverId = await deps.fetchServerId();
        } catch {
          return 'error';
        }
        if (!serverId) return 'error';
        outdated = serverId !== deps.currentId;
        return outdated ? tryReload() : 'same';
      })().finally(() => {
        inflight = null;
      });
      return inflight;
    },
  };
}

/**
 * Bộ đếm việc "không được tải lại": ô soạn tin có tệp đang tải lên hoặc chờ gửi báo vào đây (chữ đang soạn thì đọc thẳng từ các ô
 * soạn trên trang, xem `hasUnsentText`).
 */
let busyCount = 0;
export function holdReload(): () => void {
  busyCount += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    busyCount -= 1;
  };
}
export const isReloadHeld = (): boolean => busyCount > 0;

/** Có ô soạn nào trên trang đang có chữ chưa gửi (kể cả ô trả lời, ô sửa tin) không. */
export function hasUnsentText(root: ParentNode = document): boolean {
  for (const field of root.querySelectorAll('textarea')) if (field.value.trim().length > 0) return true;
  for (const field of root.querySelectorAll('[contenteditable="true"], [contenteditable=""]')) if ((field.textContent ?? '').trim().length > 0) return true;
  return false;
}
