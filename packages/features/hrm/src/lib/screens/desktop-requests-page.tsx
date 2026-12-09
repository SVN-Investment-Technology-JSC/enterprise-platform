'use client';

import { DesktopPageFrame } from '@enterprise-platform/shared-ui';
import { hrmPagePermissions, useHrmPermissions } from '../hrm-permissions';
import RequestsPage from './requests-screen';

/** Đường dẫn trang Đơn từ của trợ lý máy tính, TÍNH CẢ basePath của app HRM. */
export const DESKTOP_REQUESTS_PATH = '/modules/hrm/desktop/don-tu';

/** Quyền vào khu: đúng quyền của trang Đơn từ của web. */
const REQUESTS_PERMISSIONS = hrmPagePermissions['/requests'] ?? ['hrm.self.read'];

/**
 * Chặn theo quyền HRM như khung HRM của web (khu này nhúng riêng nên không đi qua khung đó): đang tải quyền / lỗi / chưa được cấp quyền đều
 * báo gọn bằng tiếng Việt, rồi mới dựng màn Đơn từ.
 */
function RequestsGate() {
  const permissions = useHrmPermissions();
  if (permissions.loading) {
    return (
      <div role="status" className="flex items-center justify-center p-10 text-sm text-slate-500">
        <span className="mr-2 inline-block size-4 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" />
        Đang tải quyền HRM…
      </div>
    );
  }
  if (permissions.error) {
    return (
      <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
        <div className="mb-1 font-semibold">Không thể tải thông tin quyền hạn</div>
        <p>{permissions.error}</p>
      </div>
    );
  }
  if (!permissions.any(REQUESTS_PERMISSIONS)) {
    return (
      <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
        <div className="mb-1 font-semibold">Chưa được cấp quyền truy cập</div>
        <p className="leading-relaxed">Tài khoản của bạn chưa được cấp quyền dùng Đơn từ. Quản trị tenant có thể cấp quyền ở màn Phân quyền của ERP.</p>
      </div>
    );
  }
  return <RequestsPage />;
}

/**
 * Khu Đơn từ của trợ lý máy tính (`/modules/hrm/desktop/don-tu?embed=1`): màn Đơn từ của web (tạo đơn nghỉ phép, tăng ca, giải trình công,
 * công tác...; danh sách đơn của tôi kèm trạng thái duyệt tới đâu) trong khung riêng, không thanh bên HRM. Cùng quyền, cùng luật ô "Dự án
 * liên quan" (chỉ dự án đang thực hiện) như web vì dùng lại nguyên màn đó.
 */
export function HrmDesktopRequestsPage({ search }: { readonly search: string }) {
  return (
    <DesktopPageFrame path={DESKTOP_REQUESTS_PATH} search={search} title="Đơn từ">
      {() => <RequestsGate />}
    </DesktopPageFrame>
  );
}
