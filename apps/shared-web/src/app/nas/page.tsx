import { SharedScreen } from '@enterprise-platform/feature-shared';

/**
 * Liên kết tới một tệp, thư mục của Kho NAS (`/modules/shared/nas?share=…&path=…`, dán trong chat hay công việc): mở thẳng Kho NAS ở đúng chỗ.
 * Quyền kiểm ở máy chủ khi trang gọi API; chưa đăng nhập thì sang trang đăng nhập rồi quay lại đúng liên kết.
 */
export default function Page() {
  return <SharedScreen initialView="nas" />;
}
