import { expandTenantActions, isTenantAdmin, type AuthenticatedPrincipal } from '@enterprise-platform/contracts-identity';
import { CustomerInbox } from '@enterprise-platform/feature-connect';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import styles from './customers-page.module.css';

/**
 * Khách hàng (SVN Connect): ứng dụng lõi, màn "Khách hàng" của nhân viên (web và trợ lý máy tính dùng chung trang này). Quyền thật và tính năng bật theo công ty
 * kiểm ở API; trang chỉ chặn người không có quyền. Hội thoại mở sẵn qua `?conversation=<id>` (từ thông báo); `?view=` mở tab (mine|waiting|all|done), "Mời khách"
 * (invite), Cài đặt (settings) hoặc Thông báo khuyến mãi (promotions); `?crm=<id>[&order=<id>]` mở bảng điều khiển đa đơn của khách hàng CRM. Trợ lý máy tính nhúng trang này ở khu "Khách hàng" (`/customers?desktop=1&tabs=1`): màn phủ kín khu (xem CSS).
 */
export default async function CustomersPage({ searchParams }: { searchParams: Promise<{ conversation?: string; view?: string; message?: string; crm?: string; order?: string }> }) {
  const api = process.env.API_BASE_URL ?? 'http://localhost:3333';
  const cookieHeader = (await cookies()).toString();
  const me = await fetch(`${api}/api/auth/v1/me`, { headers: { cookie: cookieHeader }, cache: 'no-store' });
  if (!me.ok) redirect('/');
  const principal = (await me.json()) as AuthenticatedPrincipal;
  if (principal.kind === 'platform-admin') redirect('/platform');
  // Người chỉ có quyền mời khách (`connect.invite.manage`) cũng vào được: thông báo "khách đã vào / khách nhắn" mở đúng hội thoại với khách CỦA MÌNH
  // (màn hiện chế độ thu gọn "Của tôi"; API lọc phạm vi).
  const actions = expandTenantActions(principal.permissions);
  const allowed = isTenantAdmin(principal.roles) || principal.permissions.includes('tenant.manage') || actions.includes('connect.inbox.view') || actions.includes('connect.invite.manage');
  if (!allowed) {
    return (
      <p role="alert" className="p-6">
        Bạn chưa được dùng Khách hàng. Liên hệ quản trị để được cấp quyền.
      </p>
    );
  }
  const { conversation, view, message, crm, order } = await searchParams;
  // `saved`: "Tin nhắn đã lưu"; `quick-replies`: "Mẫu trả lời nhanh" (tìm nhanh); `links` = Hub "Liên kết từ chat". `?message=<id>` kèm `conversation`: mở hội thoại tại tin đó.
  const views = ['customers', 'invite', 'settings', 'promotions', 'mine', 'waiting', 'all', 'done', 'saved', 'quick-replies', 'links'] as const;
  const initialView = views.find((key) => key === view);
  // `?crm=<khách hàng CRM>&order=<đơn>`: mở bảng điều khiển đa đơn (mẫu màn 28) — từ thẻ ERP trong chat hoặc trang khách hàng của CRM.
  const uuid = (value: string | undefined) => (value && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined);
  return (
    <div className={styles.frame}>
      <CustomerInbox
        reportDesktopActive
        initialView={initialView}
        meId={principal.userId}
        meName={principal.displayName}
        initialConversationId={uuid(conversation)}
        initialMessageId={uuid(message)}
        initialCrmCustomerId={uuid(crm)}
        initialCrmOrderId={uuid(order)}
      />
    </div>
  );
}
