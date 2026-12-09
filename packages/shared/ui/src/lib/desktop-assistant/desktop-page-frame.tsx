'use client';

import { Loader2, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { authFetch } from '../auth-fetch';
import { getDesktopHost, postToHost, useDesktopLinkGuard, useDesktopSessionExpired, type DesktopHost } from './desktop-bridge';
import { DESKTOP_EMBED_ATTRIBUTE } from './desktop-embed';
import styles from './desktop-page-frame.module.css';

/** Phần của `GET /api/auth/v1/me` mà các khu nhúng cần (quyền do chính màn hình con quyết định, frame chỉ chuyển giao). */
export interface DesktopPrincipal {
  readonly kind: string;
  readonly userId?: string;
  readonly roles?: readonly string[];
  readonly permissions?: readonly string[];
}

export interface DesktopPageContext {
  readonly principal: DesktopPrincipal;
  /** `null` khi mở bằng trình duyệt thường (để thử). */
  readonly host: DesktopHost | null;
}

export interface DesktopPageFrameProps {
  /** Đường dẫn đầy đủ của trang (gồm basePath của app), để nút "Đăng nhập lại" quay về đúng trang. */
  readonly path: string;
  /** Chuỗi truy vấn của trang, dạng `?embed=1` hoặc rỗng. */
  readonly search: string;
  /** Tên khu, dùng trong câu "Đang mở …" / "Không mở được …". */
  readonly title: string;
  /** Trả câu báo (tiếng Việt) khi người dùng không được dùng khu này, hoặc `null` nếu được. */
  readonly allow?: (principal: DesktopPrincipal) => string | null;
  /**
   * `true`: khung tự lo cầu nối với app (chặn liên kết, báo `ready`, `session-expired`). `false`: màn con đã có `ModuleShell` (tự lo các việc
   * đó trong chế độ nhúng), khung không đăng ký trùng để một cú bấm không gửi hai lần.
   */
  readonly ownsBridge?: boolean;
  /** Bỏ khoảng đệm của khung (màn con có khung riêng). */
  readonly flush?: boolean;
  readonly children: (context: DesktopPageContext) => ReactNode;
}

type Phase =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly principal: DesktopPrincipal }
  | { readonly kind: 'expired' }
  | { readonly kind: 'error'; readonly message: string };

/**
 * Khung dùng chung của các khu nhúng trong trợ lý máy tính (Lịch, Đơn từ, Công văn): xác nhận phiên (`/api/auth/v1/me`), gắn dấu nhúng lên
 * `<html>` (ẩn thanh bên của khung phân hệ ngay từ lần vẽ đầu), báo `session-expired`, và hiện trạng thái đang mở / hết phiên / lỗi gọn trong
 * khung hẹp. Trình duyệt thường (không có `window.chrome.webview`) dùng được để thử: hết phiên thì có nút đăng nhập lại.
 */
export function DesktopPageFrame({ path, search, title, allow, ownsBridge = true, flush = false, children }: DesktopPageFrameProps) {
  const [host, setHost] = useState<DesktopHost | null | undefined>(undefined);
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const expiredSent = useRef(false);
  const readySent = useRef(false);
  const allowRef = useRef(allow);
  allowRef.current = allow;

  const expire = useCallback((currentHost: DesktopHost | null | undefined) => {
    setPhase({ kind: 'expired' });
    if (expiredSent.current) return;
    expiredSent.current = true;
    postToHost(currentHost ?? undefined, { type: 'session-expired' });
  }, []);

  const load = useCallback(
    async (currentHost: DesktopHost | null) => {
      setPhase({ kind: 'loading' });
      try {
        const response = await authFetch('/api/auth/v1/me', { cache: 'no-store' });
        if (response.status === 401) {
          expire(currentHost);
          return;
        }
        if (!response.ok) throw new Error('Không tải được thông tin đăng nhập.');
        const principal = (await response.json()) as DesktopPrincipal;
        if (principal.kind !== 'tenant-user') {
          setPhase({ kind: 'error', message: 'Khu này dành cho người dùng doanh nghiệp.' });
          return;
        }
        const denied = allowRef.current?.(principal) ?? null;
        if (denied) {
          setPhase({ kind: 'error', message: denied });
          return;
        }
        setPhase({ kind: 'ready', principal });
      } catch (cause) {
        if ((cause as { message?: string } | undefined)?.message === 'unauthenticated') {
          expire(currentHost);
          return;
        }
        setPhase({ kind: 'error', message: (cause as { message?: string } | undefined)?.message || 'Không mở được khu này.' });
      }
    },
    [expire],
  );

  // Gắn dấu nhúng lúc mount: màn con chỉ được dựng sau khi phiên xác nhận xong (sau hiệu ứng này), nên `useDesktopEmbed` của khung phân hệ trong
  // màn con đọc đúng dấu ở hiệu ứng mount của nó.
  useEffect(() => {
    const found = getDesktopHost() ?? null;
    if (found) document.documentElement.setAttribute(DESKTOP_EMBED_ATTRIBUTE, '1');
    setHost(found);
    if (new URLSearchParams(search).get('expired') === '1') {
      expire(found);
      return;
    }
    void load(found);
  }, [expire, load, search]);

  const bridge = ownsBridge ? host : null;
  useDesktopLinkGuard(bridge);
  useDesktopSessionExpired(bridge, () => expire(host));

  useEffect(() => {
    if (!ownsBridge || phase.kind !== 'ready' || readySent.current) return;
    readySent.current = true;
    postToHost(host ?? undefined, { type: 'ready' });
  }, [host, ownsBridge, phase.kind]);

  if (host === undefined || phase.kind === 'loading') {
    return (
      <main className={styles['root']}>
        <div className={styles['state']} role="status">
          <Loader2 className={styles['spin']} aria-hidden="true" />
          Đang mở {title}…
        </div>
      </main>
    );
  }
  if (phase.kind === 'expired') {
    return (
      <main className={styles['root']}>
        <div className={styles['state']} role="alert">
          <strong>Phiên đăng nhập đã hết hạn</strong>
          {host ? (
            'Đang đăng nhập lại…'
          ) : (
            <a className={styles['action']} href={`/login?next=${encodeURIComponent(`${path}${search}`)}`}>
              Đăng nhập lại
            </a>
          )}
        </div>
      </main>
    );
  }
  if (phase.kind === 'error') {
    return (
      <main className={styles['root']}>
        <div className={styles['state']} role="alert">
          <strong>Không mở được {title}</strong>
          {phase.message}
          <button type="button" className={styles['action']} onClick={() => void load(host)}>
            <RefreshCw aria-hidden="true" />
            Thử lại
          </button>
        </div>
      </main>
    );
  }
  return (
    <main className={styles['root']}>
      <div className={`${styles['content']} ${flush ? styles['flush'] : ''}`}>{children({ principal: phase.principal, host })}</div>
    </main>
  );
}
