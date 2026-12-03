/**
 * Mở link ERP bằng ứng dụng di động Savina (docs/mobile-open-app.md). Trình duyệt trong Zalo, Messenger, Facebook… tự chặn Universal
 * Links / App Links, nên web hỏi "Xem trên ứng dụng Savina?" rồi gọi custom scheme `savinaerp://open?url=<đường dẫn>` (iOS) hoặc
 * Android Intent (có app thì mở app, chưa cài thì ở lại web).
 */

export const APP_SCHEME = 'savinaerp';
export const ANDROID_PACKAGE = 'com.savina.enterprise.platform';
/** Đường dẫn (pathname + search + hash) cần mở trong app, ghi lại trước khi bị chuyển sang trang đăng nhập. */
export const APP_TARGET_KEY = 'savina_app_target';
/** Đã bấm "BỎ QUA" trong phiên này. */
export const APP_PROMPT_SKIP_KEY = 'savina_skip_app_prompt';

const LOGIN_PATHS = ['/login'];

export function isMobileDevice(userAgent: string): boolean {
  return /Android|iPhone|iPad|iPod/i.test(userAgent);
}

export function isAndroid(userAgent: string): boolean {
  return /Android/i.test(userAgent);
}

/** Đang chạy BÊN TRONG chính ứng dụng Savina (WebView của app): không hỏi mở app nữa. */
export function isInsideSavinaApp(userAgent: string, win?: { ReactNativeWebView?: unknown }): boolean {
  return /SavinaApp|SavinaERP/i.test(userAgent) || Boolean(win?.ReactNativeWebView);
}

const isLoginPath = (pathname: string) => LOGIN_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`));

/** Chỉ nhận đường dẫn tương đối cùng nguồn: bắt đầu bằng một `/`, không `//`, không ký tự điều khiển, không quá dài. */
export function safeAppTarget(value: string | null | undefined): string | undefined {
  if (!value || value.length > 2000 || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return undefined;
  if ([...value].some((char) => char.charCodeAt(0) < 32)) return undefined;
  return value;
}

type Loc = Pick<Location, 'pathname' | 'search' | 'hash'>;
type Store = Pick<Storage, 'getItem' | 'setItem'>;

/** Ghi lại trang đang mở (trừ trang đăng nhập) để nếu bị đẩy sang /login vẫn mở đúng trang trong app. */
export function rememberAppTarget(location: Loc, storage: Store | undefined): void {
  if (!storage || isLoginPath(location.pathname)) return;
  const target = safeAppTarget(`${location.pathname}${location.search}${location.hash}`);
  if (!target) return;
  try {
    storage.setItem(APP_TARGET_KEY, target);
  } catch {
    // Trình duyệt chặn bộ nhớ phiên: mở app ở trang hiện tại.
  }
}

/** Đường dẫn sẽ mở trong app: trang hiện tại, hoặc ở trang đăng nhập thì trang đã ghi lại / `?next=`, không có gì thì về trang chủ. */
export function appTargetFor(location: Loc, storage: Store | undefined): string {
  if (!isLoginPath(location.pathname)) {
    return safeAppTarget(`${location.pathname}${location.search}${location.hash}`) ?? '/';
  }
  let stored: string | null = null;
  try {
    stored = storage?.getItem(APP_TARGET_KEY) ?? null;
  } catch {
    stored = null;
  }
  const next = new URLSearchParams(location.search).get('next');
  return safeAppTarget(stored) ?? safeAppTarget(next) ?? '/';
}

/** URL mở app: Android Intent (chưa cài app thì trình duyệt quay về `fallbackHref`), iOS dùng thẳng custom scheme. */
export function appOpenUrl(target: string, userAgent: string, fallbackHref: string): string {
  const encoded = encodeURIComponent(target);
  if (isAndroid(userAgent)) {
    return (
      `intent://open?url=${encoded}` +
      `#Intent;scheme=${APP_SCHEME};package=${ANDROID_PACKAGE};` +
      `S.browser_fallback_url=${encodeURIComponent(fallbackHref)};end`
    );
  }
  return `${APP_SCHEME}://open?url=${encoded}`;
}

export function appPromptSkipped(storage: Store | undefined): boolean {
  try {
    return storage?.getItem(APP_PROMPT_SKIP_KEY) === '1';
  } catch {
    return false;
  }
}

export function skipAppPrompt(storage: Store | undefined): void {
  try {
    storage?.setItem(APP_PROMPT_SKIP_KEY, '1');
  } catch {
    // Không ghi được: popup có thể hỏi lại khi tải lại trang, không hại gì.
  }
}
