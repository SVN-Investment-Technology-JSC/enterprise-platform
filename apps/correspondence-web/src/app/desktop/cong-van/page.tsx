import { DesktopCorrespondencePage } from '@enterprise-platform/feature-correspondence';

export const metadata = { title: 'Công văn · SVN ERP' };

/**
 * Khu Công văn của trợ lý máy tính (hợp đồng `docs/desktop-assistant.md`): thuộc app Văn thư nên URL thật là
 * `/modules/correspondence/desktop/cong-van?embed=1` (basePath). Dùng cookie phiên cùng origin; quyền do máy chủ kiểm. Mở bằng trình
 * duyệt vẫn dùng được để thử.
 */
export default async function DesktopCorrespondenceRoute({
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
  return <DesktopCorrespondencePage search={search ? `?${search}` : ''} />;
}
