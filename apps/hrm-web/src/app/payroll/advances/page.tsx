import { hubRedirectPath } from '@enterprise-platform/feature-hrm';
import { redirect } from 'next/navigation';

/** Tạm ứng là một tab của Tiền lương; giữ đường dẫn cũ để liên kết và dấu trang cũ vẫn dùng được. */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  redirect(hubRedirectPath('/payroll?view=advances', await searchParams));
}
