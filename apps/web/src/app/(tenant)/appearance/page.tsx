import { canManageAssistantIdentity, hasTenantAction, isTenantAdmin, type AuthenticatedPrincipal } from '@enterprise-platform/contracts-identity';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { AppearanceWorkspace } from './appearance-workspace';

export default async function AppearancePage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const api = process.env.API_BASE_URL ?? 'http://localhost:3333';
  const cookieHeader = (await cookies()).toString();
  const me = await fetch(`${api}/api/auth/v1/me`, { headers: { cookie: cookieHeader }, cache: 'no-store' });
  if (!me.ok) redirect('/');
  const principal = (await me.json()) as AuthenticatedPrincipal;
  if (principal.kind === 'platform-admin') redirect('/platform');
  // Quản trị tenant, hoặc người được cấp quyền "core.appearance.manage" trong Vai trò & phân quyền.
  const canManage = isTenantAdmin(principal.roles) || hasTenantAction(principal.permissions, 'core.appearance.manage');
  const { tab } = await searchParams;
  return (
    <div className="mx-auto max-w-7xl space-y-4 p-4 md:p-6">
      <div className="flex flex-col gap-0.5">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">{canManage ? 'Giao diện' : 'Giao diện của tôi'}</h1>
        <p className="text-sm text-slate-600">
          {canManage
            ? 'Giao diện hệ thống áp dụng cho mọi phân hệ của công ty; khối chào Trang chủ là tuỳ chỉnh riêng của bạn.'
            : 'Tuỳ chỉnh khối chào ở Trang chủ theo ý bạn; lưu theo tài khoản nên đồng bộ trên mọi thiết bị.'}
        </p>
      </div>
      <AppearanceWorkspace
        canManage={canManage}
        canManageAssistant={canManageAssistantIdentity(principal)}
        displayName={principal.displayName || 'Quản trị viên'}
        initialView={tab}
      />
    </div>
  );
}
