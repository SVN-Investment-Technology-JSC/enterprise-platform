import { connectErpLoginUrl } from '../../../lib/connect-erp-login';
import { PortalClient } from '../portal-client';

/**
 * `/dang-nhap#<mã>` (host cổng khách): khách đăng nhập bằng số điện thoại ở trang đăng nhập ERP, ERP chuyển sang đây kèm mã dùng một lần ở phần `#`;
 * trang đổi mã lấy phiên TÀI KHOẢN khách dùng chung (`POST /api/connect/v1/account/handoff`, cookie của host cổng khách): một doanh nghiệp thì vào thẳng,
 * nhiều doanh nghiệp thì về trang chủ (vùng "Công việc").
 */
export const dynamic = 'force-dynamic';

export default function PortalHandoff() {
  return <PortalClient view="handoff" erpLoginUrl={connectErpLoginUrl()} />;
}
