import { HrmDesktopRequestsPage } from '@enterprise-platform/feature-hrm';

export const metadata = { title: 'Đơn từ · SVN ERP' };

/**
 * Khu Đơn từ của trợ lý máy tính (hợp đồng `docs/desktop-assistant.md`): thuộc app HRM nên URL thật là `/modules/hrm/desktop/don-tu?embed=1`
 * (basePath). Dùng cookie phiên cùng origin; quyền do khung trang và máy chủ kiểm. Mở bằng trình duyệt vẫn dùng được để thử.
 */
export default async function DesktopRequestsRoute({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (typeof first === 'string') query.set(key, first);
  }
  const search = query.toString();
  return <HrmDesktopRequestsPage search={search ? `?${search}` : ''} />;
}
