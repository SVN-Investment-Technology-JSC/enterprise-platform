import type { AuthenticatedPrincipal } from '@enterprise-platform/contracts-identity';
import type { TenantEntitlementOverview } from '@enterprise-platform/contracts-tenancy';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { TenantDetailTabs, type TenantDetailTab } from './tenant-detail-tabs';
import { PageBreadcrumb } from '@/components/ui/page-breadcrumb';

export default async function TenantEntitlementsPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantId: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  const { tenantId } = await params;
  const { tab } = await searchParams;
  const initialTab: TenantDetailTab = tab === 'limits' || tab === 'assistant' || tab === 'audit' ? tab : 'modules';
  const cookieHeader = (await cookies()).toString();
  const api = process.env.API_BASE_URL ?? 'http://localhost:3333';
  const meResponse = await fetch(`${api}/api/auth/v1/me`, {
    headers: { cookie: cookieHeader },
    cache: 'no-store',
  });
  if (!meResponse.ok) redirect('/login/admin');

  const principal = (await meResponse.json()) as AuthenticatedPrincipal;
  if (principal.kind !== 'platform-admin') {
    redirect('/dashboard');
  }

  const overviewResponse = await fetch(
    `${api}/api/platform/v1/tenants/${encodeURIComponent(tenantId)}/modules`,
    { headers: { cookie: cookieHeader }, cache: 'no-store' },
  );
  if (overviewResponse.status === 404) notFound();
  if (!overviewResponse.ok) {
    throw new Error('Không thể tải entitlement của tenant.');
  }
  const overview = (await overviewResponse.json()) as TenantEntitlementOverview;

  return (
    <>
      <PageBreadcrumb
        className="mb-5"
        items={[
          { label: 'Quản trị hệ thống', href: '/platform' },
          { label: 'Khách hàng', href: '/platform/tenants' },
          { label: overview.tenant.name },
        ]}
      />

      <div className="mb-7">
        <h1 className="text-3xl font-bold tracking-tight text-slate-950 sm:text-4xl">
          {overview.tenant.name}
        </h1>
      </div>

      <TenantDetailTabs initialOverview={overview} initialTab={initialTab} />
    </>
  );
}
