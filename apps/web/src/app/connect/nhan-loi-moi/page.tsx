import { AcceptClient } from './accept-client';

export const metadata = { title: 'Nhận lời mời · SVN ERP', robots: { index: false, follow: false } };

/**
 * `/connect/nhan-loi-moi#<mã-dn>/<moi|chung|nhom>/<mã>[/qr]`: nhân viên ERP vào doanh nghiệp khác (ERP Connect) bằng chính tài khoản ERP. Phần `#` không gửi lên máy
 * chủ; chưa đăng nhập thì trang tự chuyển sang `/login?next=/connect/nhan-loi-moi` và nhớ lời mời trong phiên trình duyệt (docs/connect-tai-khoan-erp.md).
 */
export default function PartnerAcceptRoute() {
  return <AcceptClient />;
}
