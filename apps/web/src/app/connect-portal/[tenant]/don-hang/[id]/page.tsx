import { connectErpLoginUrl } from '../../../../../lib/connect-erp-login';
import { PortalClient } from '../../../portal-client';

/** Thẻ đơn hàng trong chat ("Xem chi tiết · Theo dõi") và đường dẫn chia sẻ: mở đúng doanh nghiệp, tab "Đơn hàng" tại đơn (`/<mã-dn>/don-hang/<mã đơn>`). */
export default async function PortalOrder({ params }: { params: Promise<{ tenant: string; id: string }> }) {
  const { tenant, id } = await params;
  return <PortalClient view="chat" tenantCode={tenant} orderId={/^[0-9a-f-]{36}$/i.test(id) ? id : undefined} erpLoginUrl={connectErpLoginUrl()} />;
}
