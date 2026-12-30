import { isTenantAdmin, type AuthenticatedPrincipal } from '@enterprise-platform/contracts-identity';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { AuditLogView } from '../../_components/audit/audit-log-view';

export const metadata = { title: 'Nhật ký hoạt động · SVN ERP' };

/** Nhật ký hoạt động của mọi người trong doanh nghiệp (docs/nhat-ky-hoat-dong.md). Chỉ quản trị doanh nghiệp (vai trò hệ thống). */
export default async function AuditPage({ searchParams }: { searchParams: Promise<{ actorId?: string | string[] }> }) {
  const api = process.env.API_BASE_URL ?? 'http://localhost:3333';
  const cookieHeader = (await cookies()).toString();
  const me = await fetch(`${api}/api/auth/v1/me`, { headers: { cookie: cookieHeader }, cache: 'no-store' });
  if (!me.ok) redirect('/');
  const principal = (await me.json()) as AuthenticatedPrincipal;
  if (principal.kind === 'platform-admin') redirect('/platform/audit');
  if (!isTenantAdmin(principal.roles)) {
    return <p role="alert" className="p-6">Chỉ quản trị doanh nghiệp được xem nhật ký hoạt động của mọi người. Lịch sử của bạn ở Tài khoản của tôi.</p>;
  }
  const { actorId } = await searchParams;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <h1 className="m-0 text-xl font-bold text-slate-900">Nhật ký hoạt động</h1>
      <AuditLogView mode="admin" initialActorId={(Array.isArray(actorId) ? actorId[0] : actorId) ?? ''} />
    </div>
  );
}
