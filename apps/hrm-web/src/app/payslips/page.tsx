import { hubRedirectPath } from '@enterprise-platform/feature-hrm';
import { redirect } from 'next/navigation';

/**
 * Chức năng đã gộp thành tab của trang khác; giữ đường dẫn cũ để liên kết và dấu trang cũ vẫn dùng được.
 * Giữ `?selected=<id>` của liên kết thông báo cũ để tab Phiếu lương mở đúng phiếu.
 */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  redirect(hubRedirectPath('/profile?view=payslips', await searchParams));
}
