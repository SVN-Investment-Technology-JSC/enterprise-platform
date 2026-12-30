import type { AuthenticatedPrincipal } from '@enterprise-platform/contracts-identity';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { AuditSettingsForm } from './audit-settings-form';
import { PlatformAuditLog } from './platform-audit-log';

export const metadata = { title: 'Nhật ký hoạt động · Quản trị hệ thống' };

/** Super admin: thời hạn lưu/ngưỡng cảnh báo mặc định của nhật ký hoạt động và nhật ký cấp nền tảng (docs/nhat-ky-hoat-dong.md). */
export default async function PlatformAuditPage() {
  const api = process.env.API_BASE_URL ?? 'http://localhost:3333';
  const cookieHeader = (await cookies()).toString();
  const me = await fetch(`${api}/api/auth/v1/me`, { headers: { cookie: cookieHeader }, cache: 'no-store' });
  if (!me.ok) redirect('/login/admin');
  const principal = (await me.json()) as AuthenticatedPrincipal;
  if (principal.kind !== 'platform-admin') redirect('/dashboard');
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <h1 className="m-0 text-2xl font-bold text-slate-950">Nhật ký hoạt động</h1>
      <section className="rounded-xl border border-slate-200 bg-white p-5" aria-labelledby="audit-defaults-title">
        <h2 id="audit-defaults-title" className="m-0 mb-3 text-base font-bold text-slate-900">Mặc định toàn hệ thống</h2>
        <AuditSettingsForm />
      </section>
      <section className="rounded-xl border border-slate-200 bg-white p-5" aria-labelledby="audit-platform-title">
        <h2 id="audit-platform-title" className="m-0 mb-3 text-base font-bold text-slate-900">Nhật ký nền tảng</h2>
        <PlatformAuditLog />
      </section>
    </div>
  );
}
