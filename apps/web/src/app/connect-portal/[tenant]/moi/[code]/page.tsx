import { PortalClient } from '../../../portal-client';

export default async function PortalInvite({ params }: { params: Promise<{ tenant: string; code: string }> }) {
  const { tenant, code } = await params;
  return <PortalClient view="invite" tenantCode={tenant} invitationCode={code} />;
}
