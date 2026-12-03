import { DesktopCasePage } from '@enterprise-platform/feature-procedure-engine';
import { notFound } from 'next/navigation';

export const metadata = { title: 'Xử lý hồ sơ · SVN ERP' };

const INSTANCE_ID = /^[0-9a-f-]{36}$/i;

/**
 * Trang xử lý một hồ sơ quy trình trong khung trợ lý máy tính (hợp đồng `docs/desktop-assistant.md` mục 5f). Thuộc app của module
 * Quy trình nên URL thật là `/modules/procedure/desktop/xu-ly/<id>` (basePath). Dùng cookie phiên cùng origin; chưa đăng nhập thì trang
 * tự báo hết phiên (trợ lý: gửi `session-expired`; trình duyệt: nút đăng nhập lại). Quyền với hồ sơ do máy chủ kiểm.
 */
export default async function DesktopCaseRoute({
  params,
  searchParams,
}: {
  params: Promise<{ instanceId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { instanceId } = await params;
  if (!INSTANCE_ID.test(instanceId)) notFound();
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (typeof first === 'string') query.set(key, first);
  }
  const search = query.toString();
  return <DesktopCasePage instanceId={instanceId.toLowerCase()} search={search ? `?${search}` : ''} />;
}
