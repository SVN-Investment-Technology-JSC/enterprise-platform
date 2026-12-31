import type { Metadata } from 'next';
import { inviteMetadata } from '../../../invite-metadata';
import { connectErpOrigin } from '../../../../../lib/connect-erp-login';
import { PortalClient } from '../../../portal-client';

type Params = { params: Promise<{ tenant: string; code: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { tenant, code } = await params;
  return inviteMetadata(`/${encodeURIComponent(tenant)}/nhom/${encodeURIComponent(code)}`);
}

/** Link vào nhóm (`/<mã-dn>/nhom/<mã>`). */
export default async function PortalGroupInvite({ params }: Params) {
  const { tenant, code } = await params;
  return <PortalClient view="invite" tenantCode={tenant} invitationCode={code} erpOrigin={connectErpOrigin()} />;
}
