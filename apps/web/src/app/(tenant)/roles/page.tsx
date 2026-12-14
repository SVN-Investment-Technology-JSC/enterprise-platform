import { redirect } from 'next/navigation';

/**
 * Trang cũ "Vai trò" dùng dữ liệu mẫu và hình dạng API không khớp (vai trò của máy chủ có `key`, `moduleKeys`,
 * `userIds`), nên bấm "Phân bổ" làm sập trang. Quản lý và phân bổ vai trò nằm ở "Vai trò & phân quyền".
 */
export default function TenantRolesPage() {
  redirect('/authorization');
}
