import type { AuthenticatedPrincipal } from '@enterprise-platform/contracts-identity';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { DesktopAssistantWorkspace } from './desktop-assistant-workspace';

/**
 * Trang cài, liên kết và quản lý trợ lý máy tính. Cũng là đích của `verifyUrl` mà trợ lý mở bằng trình duyệt
 * (`/account/desktop-assistant?code=WXYZ-2345`): người dùng đã đăng nhập chỉ cần bấm "Đồng ý liên kết".
 */
export default async function DesktopAssistantPage({
  searchParams,
}: {
  searchParams: Promise<{ code?: string | string[] }>;
}) {
  const api = process.env.API_BASE_URL ?? 'http://localhost:3333';
  const cookieHeader = (await cookies()).toString();
  const me = await fetch(`${api}/api/auth/v1/me`, { headers: { cookie: cookieHeader }, cache: 'no-store' });
  if (!me.ok) redirect('/');
  const principal = (await me.json()) as AuthenticatedPrincipal;
  // Máy liên kết thuộc người dùng của công ty; quản trị nền tảng không có thông báo công ty để nhận.
  if (principal.kind !== 'tenant-user') redirect('/account');
  const { code } = await searchParams;
  return <DesktopAssistantWorkspace initialCode={Array.isArray(code) ? code[0] : code} />;
}
