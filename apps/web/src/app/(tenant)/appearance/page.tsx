import { hasTenantAction, isTenantAdmin, type AuthenticatedPrincipal } from '@enterprise-platform/contracts-identity';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { AppearanceEditor } from './appearance-editor';

export default async function AppearancePage() {
  const api = process.env.API_BASE_URL ?? 'http://localhost:3333';
  const cookieHeader = (await cookies()).toString();
  const me = await fetch(`${api}/api/auth/v1/me`, { headers: { cookie: cookieHeader }, cache: 'no-store' });
  if (!me.ok) redirect('/');
  const principal = (await me.json()) as AuthenticatedPrincipal;
  if (principal.kind === 'platform-admin') redirect('/platform');
  // Quản trị tenant, hoặc người được cấp quyền "core.appearance.manage" trong Vai trò & phân quyền.
  const canManage = isTenantAdmin(principal.roles) || hasTenantAction(principal.permissions, 'core.appearance.manage');
  if (!canManage) return <p role="alert" className="p-6">Bạn không có quyền xem giao diện hệ thống.</p>;
  return (
    <div className="mx-auto max-w-7xl space-y-4 p-4 md:p-6">
      <div className="flex flex-col gap-0.5">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Giao diện hệ thống</h1>
        <p className="text-sm text-slate-600">Áp dụng cho mọi phân hệ của công ty. Mục nào để trống thì dùng mặc định.</p>
      </div>
      <AppearanceEditor />
    </div>
  );
}
