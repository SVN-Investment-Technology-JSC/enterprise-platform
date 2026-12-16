import type { ReactNode } from 'react';
import { ErpProviders } from '@/app/_components/erp-providers';
import type { AuthenticatedPrincipal } from '@enterprise-platform/contracts-identity';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { PlatformShell } from './platform-shell';

/**
 * Khung sườn quản trị nền tảng (Platform Superadmin):
 * Đồng bộ hoàn toàn UI/UX và tính năng với Tenant Portal qua ModuleShell (khung sáng, tìm nhanh Ctrl+K, thu gọn thanh bên).
 */
export default async function PlatformLayout({
  children,
}: {
  children: ReactNode;
}) {
  const cookieHeader = (await cookies()).toString();
  const api = process.env.API_BASE_URL ?? 'http://localhost:3333';

  let principal: AuthenticatedPrincipal | undefined;
  let authServiceUnreachable = false;
  try {
    const meResponse = await fetch(`${api}/api/auth/v1/me`, {
      headers: { cookie: cookieHeader },
      cache: 'no-store',
    });
    if (meResponse.ok) principal = (await meResponse.json()) as AuthenticatedPrincipal;
  } catch {
    authServiceUnreachable = true;
  }
  // `redirect()` ném lỗi đặc biệt của Next nên phải gọi NGOÀI try/catch; trước đây catch rỗng nuốt mất lệnh chuyển hướng và
  // khung quản trị vẫn dựng cho người không phải quản trị nền tảng. Chỉ bản phát triển không có dịch vụ xác thực mới được bỏ qua.
  if (!principal) {
    if (!authServiceUnreachable || process.env.NODE_ENV === 'production') redirect('/login/admin');
  } else if (principal.kind !== 'platform-admin') {
    redirect('/dashboard');
  }

  const displayName = principal?.displayName ?? 'Platform Admin';

  return (
    <ErpProviders>
      <PlatformShell displayName={displayName} principal={principal}>
        {children}
      </PlatformShell>
    </ErpProviders>
  );
}
