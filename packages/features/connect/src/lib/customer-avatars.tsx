'use client';

import { pastelAvatarStyle } from '@enterprise-platform/feature-chat';
import { useEffect, useState, type CSSProperties } from 'react';
import { createGroupApi, customerApi } from './connect-api';
import { initials } from './ui-parts';

/**
 * Ảnh đại diện ở cổng KHÁCH, cùng kiểu ảnh đại diện của chat nội bộ (tròn, chưa có ảnh thì chữ viết tắt trên nền pastel theo người)
 * nhưng không gọi danh bạ nhân viên: ảnh lấy qua API khách (chỉ người đã nhắn trong hội thoại).
 */
export function PeerAvatar({ seed, name, src, size = 36, text }: { seed: string; name: string; src?: string | null; size?: number; /** Chữ thay chữ viết tắt (logo doanh nghiệp). */ text?: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  const showImage = Boolean(src) && !failed;
  const style: CSSProperties = {
    display: 'inline-grid',
    placeItems: 'center',
    flexShrink: 0,
    width: size,
    height: size,
    overflow: 'hidden',
    borderRadius: '9999px',
    fontSize: Math.max(8, Math.round(size * 0.38)),
    fontWeight: 700,
    lineHeight: 1,
    userSelect: 'none',
    ...(showImage ? { background: 'var(--ept-neutral-100, #f1f3f6)' } : pastelAvatarStyle(seed || name || 'khach')),
  };
  return (
    <span style={style} aria-hidden="true" title={name || undefined} data-peer-avatar="">
      {showImage ? <img src={src as string} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} onError={() => setFailed(true)} /> : (text ?? initials(name))}
    </span>
  );
}

/** URL ký có hạn của ảnh, nhớ trong phiên trang (mỗi khoá xin một lần). */
const cache = new Map<string, Promise<string | null>>();

type AvatarTarget =
  | { readonly kind: 'staff'; readonly conversationId: string; readonly staffId: string }
  | { readonly kind: 'group' | 'staff-group'; readonly conversationId: string; readonly version: string };

function fetchAvatar(target: AvatarTarget): Promise<string | null> {
  return Promise.resolve()
    .then(() =>
      target.kind === 'staff' ? customerApi.staffAvatar(target.conversationId, target.staffId) : createGroupApi(target.kind === 'staff-group' ? 'staff' : 'customer').avatarUrl(target.conversationId),
    )
    .then((r) => r.url)
    .catch(() => null);
}

function useCachedUrl(kind: AvatarTarget['kind'] | null, conversationId: string, ref: string): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    if (!kind) return undefined;
    const key = `${kind}:${conversationId}:${ref}`;
    if (!cache.has(key)) cache.set(key, fetchAvatar(kind === 'staff' ? { kind, conversationId, staffId: ref } : { kind, conversationId, version: ref }));
    let live = true;
    void cache.get(key)?.then((value) => live && setUrl(value));
    return () => {
      live = false;
    };
  }, [kind, conversationId, ref]);
  return url;
}

/** Ảnh nhân viên đang chat (API khách chỉ trả ảnh của người đã nhắn trong hội thoại; 404 = không có ảnh). */
export function useStaffAvatar(conversationId: string, staffId: string | null | undefined): string | null {
  return useCachedUrl(staffId ? 'staff' : null, conversationId, staffId ?? '');
}

/** Ảnh nhóm (nếu nhóm có ảnh); đổi phiên bản ảnh thì xin lại. `side: 'staff'`: qua API nhân viên (khung chat khách bên nhân viên). */
export function useGroupAvatar(conversationId: string, enabled: boolean, version?: number | null, side: 'customer' | 'staff' = 'customer'): string | null {
  return useCachedUrl(enabled ? (side === 'staff' ? 'staff-group' : 'group') : null, conversationId, String(version ?? ''));
}

/** Xoá ảnh đã nhớ (dùng trong test). */
export function resetAvatarCacheForTest(): void {
  cache.clear();
}
