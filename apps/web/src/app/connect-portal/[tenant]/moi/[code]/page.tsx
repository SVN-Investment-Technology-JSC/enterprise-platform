import type { Metadata } from 'next';
import { inviteMetadata } from '../../../invite-metadata';
import { connectErpOrigin } from '../../../../../lib/connect-erp-login';
import { PortalClient } from '../../../portal-client';

type Params = { params: Promise<{ tenant: string; code: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { tenant, code } = await params;
  return inviteMetadata(`/${encodeURIComponent(tenant)}/moi/${encodeURIComponent(code)}`);
}

/** Link mời cá nhân (`/<mã-dn>/moi/<mã>`). */
export default async function PortalInvite({ params }: Params) {
  const { tenant, code } = await params;
  return <PortalClient view="invite" tenantCode={tenant} invitationCode={code} erpOrigin={connectErpOrigin()} />;
}
