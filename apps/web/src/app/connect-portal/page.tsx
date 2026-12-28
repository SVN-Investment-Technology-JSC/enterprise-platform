import { connectErpLoginUrl } from '../../lib/connect-erp-login';
import { PortalClient } from './portal-client';

/** Đọc `CONNECT_ERP_ORIGIN` lúc chạy (không đóng băng lúc build ảnh). */
export const dynamic = 'force-dynamic';

export default function PortalHome() {
  return <PortalClient view="home" erpLoginUrl={connectErpLoginUrl()} />;
}
