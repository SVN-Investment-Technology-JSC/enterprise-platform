import { DesktopCalendar } from './desktop-calendar';

export const metadata = { title: 'Lịch · SVN ERP' };

/**
 * Trang Lịch riêng cho khu Lịch của trợ lý máy tính (mở bằng `/desktop/lich?embed=1`): chỉ có lịch, không khung phân hệ. Mở bằng trình
 * duyệt vẫn dùng được để thử. Đăng nhập và quyền do khung trang kiểm ở phía trình duyệt (cùng luật trang `/calendar`).
 */
export default async function DesktopCalendarPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (typeof first === 'string') params.set(key, first);
  }
  const search = params.toString();
  return <DesktopCalendar search={search ? `?${search}` : ''} />;
}
