import type { AuthenticatedPrincipal } from '@enterprise-platform/contracts-identity';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import Link from 'next/link';
import { ChevronLeft } from 'lucide-react';
import { AuditLogView } from '../../../_components/audit/audit-log-view';

export const metadata = { title: 'Lịch sử hoạt động · SVN ERP' };

/** Lịch sử đăng nhập và thao tác của chính người dùng (docs/nhat-ky-hoat-dong.md). */
export default async function MyActivityPage() {
  const api = process.env.API_BASE_URL ?? 'http://localhost:3333';
  const cookieHeader = (await cookies()).toString();
  const me = await fetch(`${api}/api/auth/v1/me`, { headers: { cookie: cookieHeader }, cache: 'no-store' });
  if (!me.ok) redirect('/');
  const principal = (await me.json()) as AuthenticatedPrincipal;
  if (principal.kind !== 'tenant-user') redirect('/account');
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Link href="/account" className="inline-flex w-fit items-center gap-1 text-sm text-slate-500 no-underline hover:text-slate-800">
        <ChevronLeft className="size-4" />
        Tài khoản của tôi
      </Link>
      <h1 className="m-0 text-xl font-bold text-slate-900">Lịch sử hoạt động</h1>
      <AuditLogView mode="mine" />
    </div>
  );
}
