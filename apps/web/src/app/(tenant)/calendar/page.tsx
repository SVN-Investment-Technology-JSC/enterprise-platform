import { expandTenantActions, isTenantAdmin, type AuthenticatedPrincipal } from '@enterprise-platform/contracts-identity';
import { CalendarScreen } from '@enterprise-platform/feature-calendar';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

type Param = string | string[] | undefined;

/** Lấy giá trị đầu của tham số truy vấn; rỗng hoặc quá dài (không thể là id) thì bỏ. */
function single(value: Param, max: number): string | null {
  const text = (Array.isArray(value) ? value[0] : value)?.trim();
  return text && text.length <= max ? text : null;
}

/** Lần lặp phải là thời điểm hợp lệ, ngược lại coi như không có. */
function occurrence(value: Param): string | null {
  const text = single(value, 40);
  return text && !Number.isNaN(new Date(text).getTime()) ? text : null;
}

/**
 * Lịch biểu: chức năng chung của hệ thống (chạy trong core, không phải phân hệ riêng). Liên kết thông báo có dạng
 * `/calendar?event=<id>[&at=<lần lặp>]` (mở chi tiết lịch) hoặc `/calendar?dispatch=<id>&at=<giờ bắt đầu>` (mở lịch điều
 * xe ở tab Điều xe) hoặc `/calendar?fleetRequest=<id>` (mở đăng ký xe: người duyệt vào hộp duyệt).
 */
export default async function CalendarPage({ searchParams }: { searchParams: Promise<Record<string, Param>> }) {
  const api = process.env.API_BASE_URL ?? 'http://localhost:3333';
  const cookieHeader = (await cookies()).toString();
  const me = await fetch(`${api}/api/auth/v1/me`, { headers: { cookie: cookieHeader }, cache: 'no-store' });
  if (!me.ok) redirect('/');
  const principal = (await me.json()) as AuthenticatedPrincipal;
  if (principal.kind === 'platform-admin') redirect('/platform');
  // Quản trị tenant (theo vai trò hoặc quyền tenant.manage) luôn xem được; người khác cần core.calendar.read.
  const canRead =
    isTenantAdmin(principal.roles) ||
    principal.permissions.includes('tenant.manage') ||
    expandTenantActions(principal.permissions).includes('core.calendar.read');
  if (!canRead) return <p role="alert" className="p-6">Bạn không có quyền xem Lịch biểu.</p>;
  const query = await searchParams;
  return (
    <CalendarScreen
      initialEventId={single(query.event, 100)}
      initialOccurrence={occurrence(query.at)}
      initialDispatchId={single(query.dispatch, 100)}
      initialFleetRequestId={single(query.fleetRequest, 100)}
    />
  );
}
