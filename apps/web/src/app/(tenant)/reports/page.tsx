import { expandTenantActions, isTenantAdmin, type AuthenticatedPrincipal } from '@enterprise-platform/contracts-identity';
import { ReportScreen } from '@enterprise-platform/feature-report';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

/**
 * Báo cáo tuỳ biến: ứng dụng lõi (như Lịch biểu). Liên kết: `/reports?r=<id>` mở một báo cáo, `/reports?edit=new` tạo mới.
 * Quyền thật kiểm ở API; trang chỉ chặn người không có `report.access`.
 */
export default async function ReportsPage() {
  const api = process.env.API_BASE_URL ?? 'http://localhost:3333';
  const cookieHeader = (await cookies()).toString();
  const me = await fetch(`${api}/api/auth/v1/me`, { headers: { cookie: cookieHeader }, cache: 'no-store' });
  if (!me.ok) redirect('/');
  const principal = (await me.json()) as AuthenticatedPrincipal;
  if (principal.kind === 'platform-admin') redirect('/platform');
  const allowed =
    isTenantAdmin(principal.roles) ||
    principal.permissions.includes('tenant.manage') ||
    expandTenantActions(principal.permissions).includes('report.access');
  if (!allowed)
    return (
      <p role="alert" className="p-6">
        Bạn chưa được dùng ứng dụng Báo cáo. Liên hệ quản trị để được cấp quyền.
      </p>
    );
  return <ReportScreen />;
}
