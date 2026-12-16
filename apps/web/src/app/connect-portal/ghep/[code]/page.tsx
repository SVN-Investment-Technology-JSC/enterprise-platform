import { PortalClient } from '../../portal-client';

export default async function PortalPairApprove({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return <PortalClient view="approve" pairingCode={code} />;
}
