'use client';

import { useEffect, useSyncExternalStore } from 'react';

/** Cấu hình giao diện của công ty như API `GET /api/platform/v1/theme` trả về (CSS đã dựng sẵn, đã kiểm ở máy chủ). */
export interface TenantThemeCss {
  readonly vars: Readonly<Record<string, string>>;
  readonly flags: readonly string[];
  /** Tệp CSS @font-face của font đã chọn (`/fonts/<id>.css`); vắng với font hệ thống hoặc bản lưu cũ. */
  readonly fonts?: readonly string[];
}

export const TENANT_THEME_CACHE_KEY = 'ep_ui_theme_v1';
export const TENANT_THEME_CHANGED_EVENT = 'ep:ui-theme-changed';
export const TENANT_THEME_ENDPOINT = '/api/platform/v1/theme';

let appliedVars: string[] = [];
/** Giá trị các biến đang áp dụng, để thành phần không đọc được CSS (Ant Design) lấy cùng cấu hình. */
let appliedValues: Readonly<Record<string, string>> = {};
const EMPTY_VALUES: Readonly<Record<string, string>> = {};
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Biến CSS cấu hình công ty đang áp dụng (rỗng khi chưa đổi gì); đổi cấu hình thì thành phần dùng hook này vẽ lại. */
export function useTenantThemeVars(): Readonly<Record<string, string>> {
  return useSyncExternalStore(subscribe, () => appliedValues, () => EMPTY_VALUES);
}

export interface AntdBaseToken {
  readonly colorPrimary: string;
  readonly colorLink: string;
  readonly fontSize: number;
  readonly borderRadius: number;
}

/**
 * Token của Ant Design theo cấu hình công ty. Ant Design tính cả bảng màu từ `colorPrimary` bằng mã chứ không đọc biến CSS, nên
 * lấy giá trị đã dựng sẵn: màu chủ đạo từ họ `family` (mặc định primary) bậc `step`, liên kết từ họ thông tin bậc 700, cỡ chữ từ mốc
 * `fontScale`. Công ty chưa đổi mục nào thì giữ đúng `base`.
 */
export function tenantAntdToken(
  base: AntdBaseToken,
  vars: Readonly<Record<string, string>>,
  options: { readonly family?: 'primary' | 'info'; readonly step?: number; readonly fontScale?: '--fs-small' | '--fs-body' } = {},
): AntdBaseToken {
  const family = options.family ?? 'primary';
  const primary = vars[`--ept-${family}-${options.step ?? 600}`];
  const size = vars[options.fontScale ?? '--fs-small'];
  const fontSize = size ? Number.parseFloat(size) : Number.NaN;
  return {
    ...base,
    colorPrimary: primary ?? base.colorPrimary,
    colorLink: vars['--ept-info-700'] ?? base.colorLink,
    fontSize: Number.isFinite(fontSize) ? fontSize : base.fontSize,
  };
}
let appliedFlags: string[] = [];

/** Chỉ nhận tệp CSS font tự lưu của chính hệ thống: không cho nạp CSS từ nơi khác dù cache bị sửa tay. */
const FONT_CSS = /^\/fonts\/[a-z0-9-]+\.css$/;

/** Nạp CSS của một font (một lần cho mỗi tệp); dùng cho xem trước trong trang Giao diện. */
export function ensureFontCss(href: string, root: Document = document): void {
  if (!FONT_CSS.test(href)) return;
  if (root.head.querySelector(`link[data-ep-font-css="${href}"]`)) return;
  const link = root.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  link.setAttribute('data-ep-font-css', href);
  root.head.appendChild(link);
}

/** Chỉ nhận biến CSS và cờ có tên an toàn (phòng cache localStorage bị sửa tay). */
const VAR_NAME = /^--[a-z][a-z0-9-]*$/;
const FLAG_NAME = /^[a-z][a-z0-9-]*$/;
const VAR_VALUE = /^[#a-zA-Z0-9 ,.'"()%_-]+$/;

/** Áp dụng (thay thế hoàn toàn) giao diện lên `<html>`: biến CSS ở `:root`, cờ `data-ep-*` cho các quy tắc tuỳ chọn. */
export function applyTenantTheme(css: TenantThemeCss | null | undefined, root: HTMLElement = document.documentElement): void {
  for (const name of appliedVars) root.style.removeProperty(name);
  for (const flag of appliedFlags) root.removeAttribute(`data-ep-${flag}`);
  appliedVars = [];
  appliedFlags = [];
  const nextValues: Record<string, string> = {};
  // Font tự lưu: giữ đúng các tệp đang cần (bỏ tệp của font đã đổi đi).
  const wantedFonts = new Set((css?.fonts ?? []).filter((href) => FONT_CSS.test(href)));
  root.ownerDocument.head.querySelectorAll<HTMLLinkElement>('link[data-ep-font-css][data-ep-font-applied]').forEach((link) => {
    if (!wantedFonts.has(link.getAttribute('data-ep-font-css') ?? '')) link.remove();
  });
  for (const href of wantedFonts) {
    ensureFontCss(href, root.ownerDocument);
    root.ownerDocument.head.querySelector(`link[data-ep-font-css="${href}"]`)?.setAttribute('data-ep-font-applied', '');
  }
  if (!css) {
    appliedValues = EMPTY_VALUES;
    for (const listener of [...listeners]) listener();
    return;
  }
  for (const [name, value] of Object.entries(css.vars ?? {})) {
    if (!VAR_NAME.test(name) || typeof value !== 'string' || !VAR_VALUE.test(value)) continue;
    root.style.setProperty(name, value);
    appliedVars.push(name);
    nextValues[name] = value;
  }
  appliedValues = nextValues;
  for (const listener of [...listeners]) listener();
  for (const flag of css.flags ?? []) {
    if (!FLAG_NAME.test(flag)) continue;
    root.setAttribute(`data-ep-${flag}`, '');
    appliedFlags.push(flag);
  }
}

function readCache(): TenantThemeCss | null {
  try {
    const raw = window.localStorage.getItem(TENANT_THEME_CACHE_KEY);
    return raw ? (JSON.parse(raw) as TenantThemeCss) : null;
  } catch {
    return null;
  }
}

function writeCache(css: TenantThemeCss): void {
  try {
    window.localStorage.setItem(TENANT_THEME_CACHE_KEY, JSON.stringify(css));
  } catch {
    /* trình duyệt chặn lưu trữ: bỏ qua */
  }
}

/** Báo cho mọi tab và ứng dụng đang mở nạp lại giao diện (gọi sau khi quản trị lưu cấu hình). */
export function notifyTenantThemeChanged(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(TENANT_THEME_CHANGED_EVENT));
  try {
    const channel = new BroadcastChannel(TENANT_THEME_CHANGED_EVENT);
    channel.postMessage(1);
    channel.close();
  } catch {
    /* môi trường không có BroadcastChannel */
  }
}

async function refresh(): Promise<void> {
  try {
    const response = await fetch(TENANT_THEME_ENDPOINT, { credentials: 'same-origin', cache: 'no-store' });
    // Chưa đăng nhập (trang đăng nhập) hoặc lỗi tạm: giữ nguyên giao diện đang có.
    if (!response.ok) return;
    const body = (await response.json()) as { css?: TenantThemeCss };
    if (!body.css || typeof body.css !== 'object') return;
    applyTenantTheme(body.css);
    writeCache(body.css);
  } catch {
    /* mất mạng: giữ giao diện từ cache */
  }
}

/**
 * Áp dụng giao diện của công ty cho cả ứng dụng: dùng bản lưu trong trình duyệt ngay khi mở (không nháy giao diện mặc định),
 * rồi hỏi máy chủ bản mới nhất; nạp lại khi quản trị đổi cấu hình ở tab hoặc ứng dụng khác. Không vẽ gì.
 */
export function TenantTheme(): null {
  useEffect(() => {
    applyTenantTheme(readCache());
    void refresh();
    const reload = () => void refresh();
    window.addEventListener(TENANT_THEME_CHANGED_EVENT, reload);
    window.addEventListener('focus', reload);
    let channel: BroadcastChannel | undefined;
    try {
      channel = new BroadcastChannel(TENANT_THEME_CHANGED_EVENT);
      channel.onmessage = reload;
    } catch {
      /* không có BroadcastChannel */
    }
    return () => {
      window.removeEventListener(TENANT_THEME_CHANGED_EVENT, reload);
      window.removeEventListener('focus', reload);
      channel?.close();
    };
  }, []);
  return null;
}
