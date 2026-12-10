import { SettingsHub, legacyPayrollSettingsPath } from '@enterprise-platform/feature-hrm';
import { redirect } from 'next/navigation';

/** Lương không còn nằm trong Cấu hình: liên kết cũ `?view=payroll(&tab=...)` chuyển sang mục Tiền lương. */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { view, tab } = await searchParams;
  if (view === 'payroll') redirect(legacyPayrollSettingsPath(typeof tab === 'string' ? tab : null));
  return <SettingsHub />;
}
