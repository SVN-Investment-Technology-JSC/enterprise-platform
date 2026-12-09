import { legacyPayrollSettingsPath } from '@enterprise-platform/feature-hrm';
import { redirect } from 'next/navigation';

/** Cấu hình lương đã gom về Tiền lương → Thiết lập; giữ đường dẫn cũ (kể cả `?tab=`) để liên kết cũ vẫn dùng được. */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { tab } = await searchParams;
  redirect(legacyPayrollSettingsPath(typeof tab === 'string' ? tab : null));
}
