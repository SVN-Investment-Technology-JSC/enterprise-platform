/**
 * Auto Refresh Interceptor for browser client requests.
 *
 * Automatically intercepts HTTP 401 Unauthorized responses, attempts a single
 * deduplicated token refresh via `/api/auth/v1/refresh`, and retries the original
 * request transparently.
 */

import { reportTenantLimitResponse } from './tenant-limit-notice';

let inFlightRefresh: Promise<boolean> | undefined;
/** Lần làm mới gần nhất bị máy chủ TỪ CHỐI (có trả lời nhưng không hợp lệ, hoặc không có CSRF) chứ không phải lỗi mạng. */
let lastRefreshRejected = false;

/**
 * Sự kiện phát trên `window` khi phiên chắc chắn đã hết: API trả 401 và làm mới phiên bị máy chủ từ chối (không phát khi chỉ mất
 * mạng). Trang chat của trợ lý máy tính nghe để báo app xin phiên mới; các trang khác không cần nghe.
 */
export const SESSION_EXPIRED_EVENT = 'ep-auth:session-expired';

function announceSessionExpired(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
  } catch {
    // Môi trường không hỗ trợ sự kiện: bỏ qua, các trang vẫn xử lý 401 như cũ.
  }
}

/** Cookie (không httpOnly) do máy chủ ghi cùng access token: thời điểm hết hạn, tính bằng epoch ms. */
const ACCESS_EXPIRY_COOKIE = 'ep_access_exp';
/** Còn nhiều hơn mức này tức là vừa có nơi khác (tab khác) làm mới xong, không cần làm mới nữa. */
const FRESH_REMAINING_MS = 30 * 60_000;

/** Thời điểm access token hết hạn (epoch ms); `undefined` nếu chưa biết (phiên đăng nhập trước khi có cookie này). */
export function readAccessExpiry(): number | undefined {
  if (typeof document === 'undefined') return undefined;
  const raw = document.cookie
    .split('; ')
    .find((entry) => entry.startsWith(`${ACCESS_EXPIRY_COOKIE}=`))
    ?.slice(ACCESS_EXPIRY_COOKIE.length + 1);
  const value = raw ? Number(raw) : NaN;
  return Number.isFinite(value) ? value : undefined;
}

/**
 * Extracts a cookie value by name from document.cookie safely.
 */
export function getCsrfToken(): string | undefined {
  if (typeof document === 'undefined') return undefined;
  const encoded = document.cookie
    .split('; ')
    .find((entry) => entry.startsWith('ep_csrf='))
    ?.slice('ep_csrf='.length);

  if (!encoded) return undefined;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
}

/**
 * Attempts to refresh the current session by calling `/api/auth/v1/refresh`.
 * Concurrent callers share the same in-flight promise to avoid multiple simultaneous refresh requests.
 */
export function refreshSession(): Promise<boolean> {
  if (inFlightRefresh) return inFlightRefresh;

  inFlightRefresh = withRefreshLock(async () => {
    try {
      // Refresh token bị xoay vòng sau mỗi lần dùng: nếu tab khác vừa làm mới xong thì dùng lại kết quả đó.
      const expiry = readAccessExpiry();
      if (expiry && expiry - Date.now() > FRESH_REMAINING_MS) return true;

      const csrfToken = getCsrfToken();
      if (!csrfToken) {
        lastRefreshRejected = true;
        return false;
      }

      const response = await fetch('/api/auth/v1/refresh', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'x-csrf-token': csrfToken,
        },
      });

      lastRefreshRejected = !response.ok;
      return response.ok;
    } catch {
      lastRefreshRejected = false;
      return false;
    } finally {
      inFlightRefresh = undefined;
    }
  });

  return inFlightRefresh;
}

/** Tuần tự hóa việc làm mới giữa các tab cùng trình duyệt (Web Locks); không hỗ trợ thì chạy thẳng. */
function withRefreshLock(task: () => Promise<boolean>): Promise<boolean> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks) return task();
  return locks.request('ep-auth-refresh', task);
}

/**
 * Wrapper around `window.fetch` that automatically:
 * 1. Attaches `x-csrf-token` header on mutation requests (POST/PUT/PATCH/DELETE) if omitted.
 * 2. Uses `credentials: 'include'` by default so session cookies are forwarded.
 * 3. Catches HTTP 401 responses, performs a single shared refresh, and replays the original request.
 */
export async function authFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
): Promise<Response> {
  const url =
    typeof input === 'string'
      ? input
      : input instanceof URL
      ? input.toString()
      : (input as Request).url;

  const method = (init.method || 'GET').toUpperCase();
  const isMutation = !['GET', 'HEAD', 'OPTIONS'].includes(method);

  const headers = new Headers(init.headers);
  if (isMutation && !headers.has('x-csrf-token')) {
    const csrfToken = getCsrfToken();
    if (csrfToken) headers.set('x-csrf-token', csrfToken);
  }

  const requestInit: RequestInit = {
    ...init,
    credentials: init.credentials ?? 'include',
    headers,
  };

  const response = await fetch(input, requestInit);

  // Lỗi 402/403 do hạn mức hoặc tính năng bị tắt: phát sự kiện để hiện thông báo chung (không chặn, không đụng thân gốc).
  if (response.status === 402 || response.status === 403) void reportTenantLimitResponse(response);

  const isAuthEndpoint =
    url.includes('/api/auth/v1/refresh') ||
    url.includes('/api/auth/v1/login') ||
    url.includes('/api/auth/v1/logout');

  if (response.status === 401 && !isAuthEndpoint) {
    const refreshed = await refreshSession();
    if (refreshed) {
      const retryHeaders = new Headers(init.headers);
      if (isMutation) {
        const newCsrf = getCsrfToken();
        if (newCsrf) retryHeaders.set('x-csrf-token', newCsrf);
      }
      const retried = await fetch(input, {
        ...init,
        credentials: init.credentials ?? 'include',
        headers: retryHeaders,
      });
      if (retried.status === 401) announceSessionExpired();
      if (retried.status === 402 || retried.status === 403) void reportTenantLimitResponse(retried);
      return retried;
    }
    if (lastRefreshRejected) announceSessionExpired();
  }

  return response;
}
