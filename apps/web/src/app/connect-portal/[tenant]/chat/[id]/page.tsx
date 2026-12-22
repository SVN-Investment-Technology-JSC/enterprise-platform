import { PortalClient } from '../../../portal-client';

/** Bấm thông báo đẩy: mở đúng doanh nghiệp và đúng hội thoại (`/<mã-dn>/chat/<mã hội thoại>`). */
export default async function PortalChat({ params }: { params: Promise<{ tenant: string; id: string }> }) {
  const { tenant, id } = await params;
  return <PortalClient view="chat" tenantCode={tenant} conversationId={id} />;
}
