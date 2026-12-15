'use client';

import {
  defaultLoginTheme,
  type LoginCaptchaOptions,
  type LoginPortal,
  type LoginResponse,
  type LoginThemeResponse,
} from '@enterprise-platform/contracts-identity';
import { DesktopAssistantLoginInvite, OpenInAppPrompt } from '@enterprise-platform/shared-ui';
import { AlertCircle, ArrowRight, Eye, EyeOff, Loader2, Lock, User } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { LoginBrand, LoginScreen } from './login/login-screen';
import { MobileAppLinks } from './login/mobile-app-links';
import styles from './login/login-screen.module.css';
import { TurnstileWidget, type TurnstileHandle } from './login/turnstile-widget';
import { SessionRecovery } from './session-recovery';

/** Bấm đăng nhập khi ô Turnstile chưa có mã (vừa mở trang): chờ tối đa chừng này rồi gửi, có mã hay không do API quyết định. */
const CAPTCHA_WAIT_MS = 5_000;

interface LoginFormProps {
  portal: LoginPortal;
  /** Chỉ dùng khi muốn đè chữ của giao diện đăng nhập (giữ để nơi gọi cũ vẫn biên dịch). */
  eyebrow?: string;
  title?: string;
  /** Không còn hiển thị; giữ để nơi gọi cũ vẫn biên dịch. */
  description?: string;
  /** Hiện lời mời cài trợ lý thông báo (Windows) dưới form. Chỉ trang đăng nhập doanh nghiệp bật. */
  assistantInvite?: boolean;
  /** Giao diện đăng nhập chung của nền tảng (máy chủ đã đọc sẵn để có màu ngay từ HTML đầu tiên); vắng thì dùng mặc định trong code. */
  theme?: LoginThemeResponse;
  /** Bản xem trước trong trang cấu hình: không gọi gì, không chạy hiệu ứng phiên, chiều cao cố định, không thao tác được. */
  previewHeight?: number;
  /** Ô Cloudflare Turnstile (máy chủ đọc từ API ở mỗi lần mở trang); vắng hoặc `null` thì không có ô xác minh. */
  captcha?: LoginCaptchaOptions | null;
}

/** Chỉ quay lại đúng trang liên kết trợ lý (đường dẫn cùng nguồn, không nhận địa chỉ ngoài hay trang khác). */
/**
 * Trang được phép quay lại sau khi đăng nhập (đường dẫn cùng nguồn, không nhận địa chỉ ngoài hay trang khác): trang liên kết trợ lý,
 * trang chat của trợ lý (`/desktop/chat`), trang họp bằng link (`/meet/<mã>`), trang xử lý một hồ sơ của trợ lý ở app của module Quy trình
 * (`/modules/procedure/desktop/xu-ly/<id hồ sơ>`) và trang chi tiết một công việc ở app của module Dự án & Công việc
 * (`/modules/workspace/desktop/cong-viec/<id công việc>`).
 */
const NEXT_PAGES: readonly RegExp[] = [/^\/meet\/[A-Za-z0-9][A-Za-z0-9_-]{5,39}\/?$/, /^\/account\/desktop-assistant(?:\?.*)?$/, /^\/desktop\/chat(?:\?.*)?$/, /^\/modules\/procedure\/desktop\/xu-ly\/[0-9a-f-]{36}(?:\?.*)?$/i, /^\/modules\/workspace\/desktop\/cong-viec\/[0-9a-f-]{36}(?:\?.*)?$/i];

/**
 * Liên kết Kho NAS (`/modules/shared/nas?share=…&path=…`, dán trong chat): chưa đăng nhập thì đăng nhập xong quay lại đúng liên kết. Đường dẫn tiếng
 * Việt mã hoá % dài hơn 200 ký tự của các trang khác nên có trần riêng; chỉ ký tự ASCII in được, không `//`, không `\`.
 */
const NAS_NEXT_PAGE = /^\/modules\/shared\/nas\?[\x21-\x7e]{1,2400}$/;

export function safeNextPath(value: string | null): string | undefined {
  if (!value || value.includes('//') || value.includes('\\')) return undefined;
  if (NAS_NEXT_PAGE.test(value)) return value;
  if (value.length > 200) return undefined;
  return NEXT_PAGES.some((pattern) => pattern.test(value)) ? value : undefined;
}

/**
 * Đích sau khi đăng nhập. Trang của app module khác (đường `/modules/...`) không thuộc app này nên phải điều hướng HẲN qua cổng
 * (`hard`), không chuyển trang mềm bằng router của app này.
 */
export function loginDestination(next: string | undefined, fallback: string): { readonly path: string; readonly hard: boolean } {
  if (next) return { path: next, hard: next.startsWith('/modules/') };
  return { path: fallback, hard: false };
}

/**
 * Trang đăng nhập hiện ra BÊN TRONG cửa sổ của trợ lý máy tính (phiên của app hết hạn): báo app xin phiên mới bằng khoá máy (hợp
 * đồng 5b) thay vì bắt người dùng gõ mật khẩu trong cửa sổ nhỏ. Ngoài trợ lý thì không làm gì.
 */
function useAssistantSessionExpired(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    const webview = (window as Window & { chrome?: { webview?: { postMessage?: (message: unknown) => void } } }).chrome?.webview;
    const next = new URLSearchParams(window.location.search).get('next');
    if (!webview?.postMessage || !(next?.startsWith('/desktop/') || next?.startsWith('/modules/procedure/desktop/') || next?.startsWith('/modules/workspace/desktop/'))) return;
    try {
      webview.postMessage({ type: 'session-expired' });
    } catch {
      // App đóng cầu nối: người dùng vẫn đăng nhập tay được.
    }
  }, [enabled]);
}

export function LoginForm({ portal, eyebrow, title, assistantInvite = false, theme: themeProp, previewHeight, captcha }: LoginFormProps) {
  const router = useRouter();
  const preview = previewHeight !== undefined;
  useAssistantSessionExpired(!preview);
  const theme = useMemo(() => themeProp ?? defaultLoginTheme(), [themeProp]);
  const ids = useId();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [showForgot, setShowForgot] = useState(false);
  const captchaOptions = preview ? null : (captcha ?? null);
  const captchaWidget = useRef<TurnstileHandle>(null);
  const captchaToken = useRef<string | undefined>(undefined);
  const captchaWaiters = useRef<Array<(token: string | undefined) => void>>([]);

  const receiveCaptchaToken = useCallback((token: string | undefined) => {
    captchaToken.current = token;
    if (token) for (const resolve of captchaWaiters.current.splice(0)) resolve(token);
  }, []);

  /** Mã cho lần gửi này. Ô xác minh thường có mã sau khoảng một giây kể từ lúc mở trang. */
  function nextCaptchaToken(): Promise<string | undefined> {
    if (!captchaOptions || captchaToken.current) return Promise.resolve(captchaToken.current);
    return new Promise((resolve) => {
      captchaWaiters.current.push(resolve);
      window.setTimeout(() => resolve(captchaToken.current), CAPTCHA_WAIT_MS);
    });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (preview) return;
    setBusy(true);
    setError(undefined);
    try {
      const captchaValue = await nextCaptchaToken();
      // Mã chỉ dùng được một lần, kể cả khi đăng nhập không thành công.
      captchaToken.current = undefined;
      const response = await fetch('/api/auth/v1/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password, portal, ...(captchaValue ? { captchaToken: captchaValue } : {}) }),
      });
      if (response.status >= 500) {
        throw new Error('Dịch vụ đăng nhập tạm thời chưa sẵn sàng. Vui lòng thử lại sau.');
      }
      const text = await response.text();
      let payload: (LoginResponse & { message?: string }) | null = null;
      try {
        payload = text ? JSON.parse(text) : null;
      } catch {
        // Response trả về HTML thay vì JSON (ví dụ: trang lỗi của proxy)
      }

      if (!response.ok) {
        throw new Error(
          payload?.message ??
            `Đăng nhập không thành công (${response.status}: ${response.statusText || 'Lỗi kết nối máy chủ'}).`,
        );
      }
      if (!payload?.redirectTo) {
        throw new Error('Phản hồi đăng nhập không hợp lệ. Vui lòng thử lại sau.');
      }
      const next = portal === 'tenant' ? safeNextPath(new URLSearchParams(window.location.search).get('next')) : undefined;
      const destination = loginDestination(next, payload.redirectTo);
      if (destination.hard) window.location.assign(destination.path);
      else router.replace(destination.path);
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Đăng nhập không thành công.');
      captchaWidget.current?.reset();
    } finally {
      setBusy(false);
    }
  }

  const isPlatform = portal === 'platform';
  const eyebrowText = eyebrow ?? (isPlatform ? theme.texts.adminEyebrow : theme.texts.eyebrow);
  const titleText = title ?? (isPlatform ? theme.texts.adminTitle : theme.texts.title);
  const emailId = `${ids}-email`;
  const passwordId = `${ids}-password`;
  const titleId = `${ids}-title`;

  return (
    <main style={preview ? { pointerEvents: 'none' } : undefined} aria-hidden={preview ? true : undefined} {...(preview ? { inert: true } : {})}>
      {preview ? null : <SessionRecovery />}
      <LoginScreen theme={theme} portal={portal} previewHeight={previewHeight}>
        <div className={styles['card']} role="group" aria-labelledby={titleId}>
          <div className={styles['cardBrand']}>
            <LoginBrand name={theme.texts.brandName} />
          </div>
          <p className={styles['eyebrow']}>{eyebrowText}</p>
          <h1 id={titleId} className={styles['title']}>
            {titleText}
          </h1>

          <form className={styles['form']} onSubmit={submit}>
            <div className={styles['field']}>
              <label htmlFor={emailId} className={styles['label']}>
                Tên đăng nhập hoặc email
              </label>
              <div className={styles['control']}>
                <span className={styles['lead']}>
                  <User size={20} strokeWidth={1.7} aria-hidden />
                </span>
                <input
                  id={emailId}
                  name="email"
                  className={styles['input']}
                  autoComplete="username"
                  autoFocus={!preview}
                  inputMode="email"
                  autoCapitalize="none"
                  spellCheck={false}
                  onChange={(event) => setEmail(event.currentTarget.value)}
                  placeholder="Nhập tên đăng nhập hoặc email"
                  required
                  type="text"
                  value={email}
                />
              </div>
            </div>

            <div className={styles['field']}>
              <label htmlFor={passwordId} className={styles['label']}>
                Mật khẩu
              </label>
              <div className={styles['control']}>
                <span className={styles['lead']}>
                  <Lock size={20} strokeWidth={1.7} aria-hidden />
                </span>
                <input
                  id={passwordId}
                  name="password"
                  className={`${styles['input']} ${styles['inputWithTail']}`}
                  autoComplete="current-password"
                  onChange={(event) => setPassword(event.currentTarget.value)}
                  placeholder="Nhập mật khẩu"
                  required
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                />
                <button
                  type="button"
                  className={styles['eye']}
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                  aria-pressed={showPassword}
                >
                  {showPassword ? <EyeOff size={20} strokeWidth={1.7} aria-hidden /> : <Eye size={20} strokeWidth={1.7} aria-hidden />}
                </button>
              </div>
            </div>

            <div className={styles['row']}>
              <label className={styles['check']}>
                <input name="rememberMe" type="checkbox" checked={rememberMe} onChange={(event) => setRememberMe(event.target.checked)} />
                <span>Ghi nhớ đăng nhập</span>
              </label>
              <button type="button" className={styles['link']} aria-expanded={showForgot} onClick={() => setShowForgot((open) => !open)}>
                Quên mật khẩu?
              </button>
            </div>

            {showForgot ? (
              <p className={styles['note']} role="status">
                Liên hệ quản trị viên doanh nghiệp để được cấp liên kết đặt lại mật khẩu.
              </p>
            ) : null}

            {error ? (
              <div role="alert" className={styles['error']}>
                <AlertCircle size={18} aria-hidden />
                <span>{error}</span>
              </div>
            ) : null}

            <div className={styles['actions']}>
              {captchaOptions ? (
                <TurnstileWidget
                  ref={captchaWidget}
                  siteKey={captchaOptions.siteKey}
                  action={captchaOptions.action}
                  onToken={receiveCaptchaToken}
                />
              ) : null}
              <button type="submit" disabled={busy} className={styles['submit']}>
                {busy ? (
                  <>
                    <Loader2 size={20} className={styles['spin']} aria-hidden />
                    <span>Đang xác minh…</span>
                  </>
                ) : (
                  <>
                    <span>Đăng nhập</span>
                    <ArrowRight size={20} aria-hidden />
                  </>
                )}
              </button>
            </div>
          </form>

          {isPlatform ? null : <MobileAppLinks />}

          {isPlatform ? null : <p className={styles['footer']}>{theme.texts.footer}</p>}
        </div>

        {assistantInvite && !preview ? <DesktopAssistantLoginInvite /> : null}
        {portal === 'tenant' && !preview ? <OpenInAppPrompt /> : null}
      </LoginScreen>
    </main>
  );
}
