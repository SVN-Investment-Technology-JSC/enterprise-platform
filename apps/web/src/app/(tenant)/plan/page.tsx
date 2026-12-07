import type { AuthenticatedPrincipal } from '@enterprise-platform/contracts-identity';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { PlanLimitsWorkspace } from './plan-limits-workspace';

export default async function PlanPage() {
  const api = process.env.API_BASE_URL ?? 'http://localhost:3333';
  const cookieHeader = (await cookies()).toString();
  const me = await fetch(`${api}/api/auth/v1/me`, { headers: { cookie: cookieHeader }, cache: 'no-store' });
  if (!me.ok) redirect('/');
  const principal = (await me.json()) as AuthenticatedPrincipal;
  if (principal.kind === 'platform-admin') redirect('/platform');
  // Chỉ quản trị công ty xem gói và hạn mức; người khác về Trang chủ.
  if (!principal.permissions.includes('tenant.manage')) redirect('/dashboard');
  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4 md:p-6">
      <div className="flex flex-col gap-0.5">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Gói & hạn mức</h1>
        <p className="text-sm text-slate-600">
          Gói dịch vụ của công ty, mức đang dùng so với hạn mức và các tính năng được bật. Hết hạn mức thì không thêm mới được.
        </p>
      </div>
      <PlanLimitsWorkspace />
    </div>
  );
}
