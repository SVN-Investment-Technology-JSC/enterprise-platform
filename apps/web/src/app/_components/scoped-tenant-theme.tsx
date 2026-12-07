'use client';

import { applyTenantTheme, TenantTheme } from '@enterprise-platform/shared-ui';
import { usePathname } from 'next/navigation';
import { useEffect } from 'react';

/**
 * Khu vực dùng giao diện riêng của nền tảng, không theo cấu hình giao diện của một công ty: quản trị nền tảng (super admin)
 * và trang đăng nhập chung. Hai nơi này cùng tên miền với ứng dụng của công ty nên trình duyệt có thể còn giữ giao diện của
 * công ty từ lần dùng trước; không được áp nó ở đây.
 */
const PLATFORM_PREFIXES = ['/platform', '/login'] as const;

export function isPlatformScopedPath(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  return PLATFORM_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/** Áp giao diện của công ty cho ứng dụng của công ty; ở khu nền tảng thì gỡ giao diện công ty đang áp (nếu có). */
export function ScopedTenantTheme(): React.ReactElement | null {
  const pathname = usePathname();
  const platformScoped = isPlatformScopedPath(pathname);
  useEffect(() => {
    // Đi từ ứng dụng công ty sang khu nền tảng bằng chuyển trang phía trình duyệt: biến CSS vẫn còn trên <html>, phải gỡ.
    if (platformScoped) applyTenantTheme(null);
  }, [platformScoped]);
  return platformScoped ? null : <TenantTheme />;
}
