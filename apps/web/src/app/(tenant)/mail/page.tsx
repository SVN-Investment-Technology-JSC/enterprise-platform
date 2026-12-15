import { expandTenantActions, isTenantAdmin, type AuthenticatedPrincipal } from '@enterprise-platform/contracts-identity';
import { MailScreen } from '@enterprise-platform/feature-mail';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

/**
 * Mail: ứng dụng lõi (như Lịch biểu, Báo cáo) để đọc và gửi thư công ty ngay trong ERP, nối hộp thư của nhà cung cấp mail hosting
 * qua IMAP/SMTP. Quyền thật kiểm ở API; trang chỉ chặn người không có `mail.use` (cấu hình máy chủ `mail.settings` đã gồm quyền này).
 */
export default async function MailPage() {
  const api = process.env.API_BASE_URL ?? 'http://localhost:3333';
  const cookieHeader = (await cookies()).toString();
  const me = await fetch(`${api}/api/auth/v1/me`, { headers: { cookie: cookieHeader }, cache: 'no-store' });
  if (!me.ok) redirect('/');
  const principal = (await me.json()) as AuthenticatedPrincipal;
  if (principal.kind === 'platform-admin') redirect('/platform');
  const allowed =
    isTenantAdmin(principal.roles) ||
    principal.permissions.includes('tenant.manage') ||
    expandTenantActions(principal.permissions).includes('mail.use');
  if (!allowed)
    return (
      <p role="alert" className="p-6">
        Bạn chưa được dùng Mail. Liên hệ quản trị để được cấp quyền.
      </p>
    );
  return <MailScreen />;
}
