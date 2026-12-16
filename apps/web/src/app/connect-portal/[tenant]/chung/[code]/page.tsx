import { PortalClient } from '../../../portal-client';

/** Link/QR chung của doanh nghiệp (`/<mã-dn>/chung/<mã>`): cùng trang đích với link cá nhân. */
export default async function PortalSharedInvite({ params }: { params: Promise<{ tenant: string; code: string }> }) {
  const { tenant, code } = await params;
  return <PortalClient view="invite" tenantCode={tenant} invitationCode={code} />;
}
