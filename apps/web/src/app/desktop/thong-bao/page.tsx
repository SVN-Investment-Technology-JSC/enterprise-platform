import { DesktopNotificationPreferences } from './desktop-notification-preferences';

export const metadata = { title: 'Tùy chọn thông báo · SVN ERP' };

/**
 * Trang "Tùy chọn nhận thông báo" của trợ lý máy tính (mở bằng `/desktop/thong-bao?embed=1`): cấu hình nhận thông báo theo phân hệ và
 * theo loại, cùng nguồn và cùng luật với nút Tùy chọn của chuông thông báo trên web. Mở bằng trình duyệt vẫn dùng được để thử.
 */
export default async function DesktopNotificationPreferencesPage({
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
  return <DesktopNotificationPreferences search={search ? `?${search}` : ''} />;
}
