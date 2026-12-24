import { legacyCustomersTarget } from '@enterprise-platform/feature-connect';
import { redirect } from 'next/navigation';

/**
 * Trang Khách hàng cũ (`/customers`, `/customers/...`) đã bỏ: làm việc với khách ở khung Tin nhắn › tab Khách hàng (bộ lọc Của tôi | Chờ nhận | Tất cả | Đã xong).
 * Liên kết cũ (thông báo, email, đẩy, nút ở CRM/Bảo trì, bản trợ lý cũ) chuyển hướng, giữ đúng hội thoại:
 *  - `?conversation=<id>` → `/dashboard#chat/khach/<id>` (khung chat mở đúng hội thoại khách);
 *  - `?crm=<id>[&order=<id>]` → `/dashboard#khach-crm/<id>[/<id>]` (bảng điều khiển đa đơn);
 *  - `?desktop=1` (khu Khách hàng của trợ lý cũ) → `/desktop/chat?segment=customers[&conversation=<id>]&embed=1`;
 *  - còn lại → `/dashboard#chat/khach`.
 */
export default async function LegacyCustomersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const params: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(raw)) params[key] = Array.isArray(value) ? value[0] : value;
  redirect(legacyCustomersTarget(params));
}
