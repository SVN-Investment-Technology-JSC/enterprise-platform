import { expandTenantActions, isTenantAdmin, type AuthenticatedPrincipal } from '@enterprise-platform/contracts-identity';
import { CustomerInbox } from '@enterprise-platform/feature-connect';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

/**
 * Khách hàng (SVN Connect): ứng dụng lõi, hộp thư khách hàng của nhân viên (như Mail, Lịch biểu). Quyền thật và tính năng bật theo công ty kiểm ở API;
 * trang chỉ chặn người không có quyền xem hộp thư khách. Hội thoại mở sẵn qua `?conversation=<id>` (từ thông báo).
 */
export default async function CustomersPage({ searchParams }: { searchParams: Promise<{ conversation?: string; view?: string }> }) {
  const api = process.env.API_BASE_URL ?? 'http://localhost:3333';
  const cookieHeader = (await cookies()).toString();
  const me = await fetch(`${api}/api/auth/v1/me`, { headers: { cookie: cookieHeader }, cache: 'no-store' });
  if (!me.ok) redirect('/');
  const principal = (await me.json()) as AuthenticatedPrincipal;
  if (principal.kind === 'platform-admin') redirect('/platform');
  const allowed =
    isTenantAdmin(principal.roles) ||
    principal.permissions.includes('tenant.manage') ||
    expandTenantActions(principal.permissions).includes('connect.inbox.view');
  if (!allowed) {
    return (
      <p role="alert" className="p-6">
        Bạn chưa được xem hộp thư khách hàng. Liên hệ quản trị để được cấp quyền.
      </p>
    );
  }
  const { conversation, view } = await searchParams;
  const initialView = view === 'customers' || view === 'invite' || view === 'settings' ? view : undefined;
  return (
    <div style={{ height: 'calc(100dvh - 4rem)', minHeight: 480 }}>
      <CustomerInbox initialView={initialView} meId={principal.userId} initialConversationId={conversation && /^[0-9a-f-]{36}$/i.test(conversation) ? conversation : undefined} />
    </div>
  );
}
