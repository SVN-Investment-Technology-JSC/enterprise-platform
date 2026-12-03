import { isTenantAdmin, type AuthenticatedPrincipal } from '@enterprise-platform/contracts-identity';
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
  // Cùng điều kiện với mục "Vai trò & phân quyền": quản trị tenant.
  const canManage = isTenantAdmin(principal.roles) || principal.permissions.includes('tenant.manage');
  if (!canManage) return <p role="alert" className="p-6">Chỉ quản trị viên được đổi giao diện của công ty.</p>;
  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Giao diện hệ thống</h1>
        <p className="text-sm text-slate-600">
          Font chữ, cỡ chữ, màu sắc và bảng dữ liệu dùng chung cho mọi phân hệ của công ty. Chỉ mục nào bạn đổi mới thay mặc định.
        </p>
      </div>
      <AppearanceEditor />
    </div>
  );
}
