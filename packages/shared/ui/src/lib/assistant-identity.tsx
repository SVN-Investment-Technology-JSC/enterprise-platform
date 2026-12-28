'use client';

import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';

/**
 * Tên + ảnh đại diện của Trợ lý AI theo công ty (`GET /api/platform/v1/assistant-identity`, xem `contracts-identity/assistant-identity`).
 * Mọi chỗ hiện tên/ảnh trợ lý trên web dùng hook này; đọc cache trình duyệt ngay (không nháy tên mặc định), rồi hỏi máy chủ.
 */
export interface AssistantIdentityView {
  readonly name: string;
  /** Đường dẫn ảnh cùng gốc (kèm `?v=`); null thì dùng icon mặc định. */
  readonly avatarUrl: string | null;
}

/** Trùng `ASSISTANT_DEFAULT_NAME` của contracts-identity (shared-ui không phụ thuộc contract). */
export const DEFAULT_ASSISTANT_NAME = 'ERP AI';
export const ASSISTANT_IDENTITY_API = '/api/platform/v1/assistant-identity';
export const ASSISTANT_IDENTITY_CHANGED_EVENT = 'ep:assistant-identity-changed';
const CACHE_KEY = 'ep_assistant_identity_v1';
const DEFAULT_VIEW: AssistantIdentityView = { name: DEFAULT_ASSISTANT_NAME, avatarUrl: null };
/** Chỉ nhận ảnh của chính API này (phòng cache bị sửa tay). */
const AVATAR_URL = /^\/api\/platform\/v1\/(?:tenants\/[0-9a-f-]{36}\/)?assistant-identity\/avatar\?v=\d{1,9}$/i;

/** Chuẩn hoá phản hồi API / cache: tên 1–30 ký tự, ảnh đúng dạng đường dẫn; sai thì về mặc định. */
export function toAssistantIdentityView(raw: unknown): AssistantIdentityView {
  const value = raw && typeof raw === 'object' ? (raw as { name?: unknown; avatarUrl?: unknown }) : {};
  const name = typeof value.name === 'string' ? value.name.trim() : '';
  const avatar = typeof value.avatarUrl === 'string' && AVATAR_URL.test(value.avatarUrl) ? value.avatarUrl : null;
  return { name: name.length > 0 && [...name].length <= 30 ? name : DEFAULT_ASSISTANT_NAME, avatarUrl: avatar };
}

let current: AssistantIdentityView = DEFAULT_VIEW;
let started = false;
let lastFetch = 0;
const listeners = new Set<() => void>();

function publish(next: AssistantIdentityView): void {
  if (next.name === current.name && next.avatarUrl === current.avatarUrl) return;
  current = next;
  for (const listener of [...listeners]) listener();
}

async function refresh(force = false): Promise<void> {
  if (!force && Date.now() - lastFetch < 60_000) return;
  lastFetch = Date.now();
  try {
    const response = await fetch(ASSISTANT_IDENTITY_API, { credentials: 'same-origin', cache: 'no-store' });
    // Chưa đăng nhập / quản trị nền tảng / lỗi tạm: giữ tên đang có.
    if (!response.ok) return;
    const view = toAssistantIdentityView(await response.json());
    publish(view);
    try {
      window.localStorage.setItem(CACHE_KEY, JSON.stringify(view));
    } catch {
      /* trình duyệt chặn lưu trữ */
    }
  } catch {
    /* mất mạng: giữ bản cache */
  }
}

function start(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    if (raw) publish(toAssistantIdentityView(JSON.parse(raw)));
  } catch {
    /* cache hỏng: bỏ qua */
  }
  void refresh(true);
  const reload = () => void refresh(true);
  window.addEventListener(ASSISTANT_IDENTITY_CHANGED_EVENT, reload);
  window.addEventListener('focus', () => void refresh());
  try {
    const channel = new BroadcastChannel(ASSISTANT_IDENTITY_CHANGED_EVENT);
    channel.onmessage = reload;
  } catch {
    /* không có BroadcastChannel */
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  start();
  return () => void listeners.delete(listener);
}

/** Tên + ảnh Trợ lý AI của công ty đang đăng nhập (mặc định "ERP AI", chưa có ảnh). */
export function useAssistantIdentity(): AssistantIdentityView {
  return useSyncExternalStore(subscribe, () => current, () => DEFAULT_VIEW);
}

/** Báo mọi tab / ứng dụng đang mở nạp lại (gọi sau khi quản trị lưu). */
export function notifyAssistantIdentityChanged(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(ASSISTANT_IDENTITY_CHANGED_EVENT));
  try {
    const channel = new BroadcastChannel(ASSISTANT_IDENTITY_CHANGED_EVENT);
    channel.postMessage(1);
    channel.close();
  } catch {
    /* môi trường không có BroadcastChannel */
  }
}

/** Ảnh tròn của trợ lý; chưa có ảnh hoặc ảnh lỗi thì hiện `fallback` (icon mặc định). */
export function AssistantAvatar({
  src,
  size,
  fallback,
  className,
}: {
  readonly src: string | null;
  readonly size: number;
  readonly fallback: ReactNode;
  readonly className?: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => setFailed(null), [src]);
  if (!src || failed === src) return <>{fallback}</>;
  return (
    <img
      src={src}
      alt=""
      width={size}
      height={size}
      className={className}
      style={{ width: size, height: size, borderRadius: '50%', objectFit: 'cover', flex: 'none' }}
      onError={() => setFailed(src)}
    />
  );
}

/** Chỉ cho test: về trạng thái ban đầu. */
export function resetAssistantIdentityForTest(): void {
  current = DEFAULT_VIEW;
  started = false;
  lastFetch = 0;
  listeners.clear();
}
