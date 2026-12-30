import { AuditLogView } from '../../_components/audit/audit-log-view';

export const metadata = { title: 'Lịch sử hoạt động · SVN ERP' };

/**
 * "Lịch sử hoạt động" của trợ lý máy tính (mở bằng `/desktop/lich-su-hoat-dong?embed=1`): lịch sử đăng nhập và thao tác của chính người
 * dùng, cùng nguồn với trang Tài khoản của tôi › Lịch sử hoạt động trên web.
 */
export default function DesktopActivityPage() {
  return <AuditLogView mode="mine" compact />;
}
