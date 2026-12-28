import { connectErpLoginUrl } from '../../../lib/connect-erp-login';
import { PortalClient } from '../portal-client';

export default async function PortalTenant({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await params;
  return <PortalClient view="chat" tenantCode={tenant} erpLoginUrl={connectErpLoginUrl()} />;
}
