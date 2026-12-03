'use client';

import { useEffect } from 'react';

/** Cấu hình giao diện của công ty như API `GET /api/platform/v1/theme` trả về (CSS đã dựng sẵn, đã kiểm ở máy chủ). */
export interface TenantThemeCss {
  readonly vars: Readonly<Record<string, string>>;
  readonly flags: readonly string[];
}

export const TENANT_THEME_CACHE_KEY = 'ep_ui_theme_v1';
export const TENANT_THEME_CHANGED_EVENT = 'ep:ui-theme-changed';
export const TENANT_THEME_ENDPOINT = '/api/platform/v1/theme';

let appliedVars: string[] = [];
let appliedFlags: string[] = [];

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
  if (!css) return;
  for (const [name, value] of Object.entries(css.vars ?? {})) {
    if (!VAR_NAME.test(name) || typeof value !== 'string' || !VAR_VALUE.test(value)) continue;
    root.style.setProperty(name, value);
    appliedVars.push(name);
  }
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
