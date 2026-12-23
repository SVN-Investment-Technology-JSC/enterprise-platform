import { connectErpLoginUrl } from '../../../lib/connect-erp-login';
import { PortalClient } from '../portal-client';

/**
 * `/dang-nhap#<mã>` (host cổng khách): khách đăng nhập bằng số điện thoại ở trang đăng nhập ERP, ERP chuyển sang đây kèm mã dùng một lần ở phần `#`;
 * trang đổi mã lấy phiên khách (cookie của host cổng khách) rồi vào đúng doanh nghiệp.
 */
export const dynamic = 'force-dynamic';

export default function PortalHandoff() {
  return <PortalClient view="handoff" erpLoginUrl={connectErpLoginUrl()} />;
}
