import { DesktopWorkItemPage } from '@enterprise-platform/feature-workspace';
import { notFound } from 'next/navigation';

export const metadata = { title: 'Chi tiết công việc · SVN ERP' };

const WORK_ITEM_ID = /^[0-9a-f-]{36}$/i;

/**
 * Trang chi tiết MỘT công việc trong khung bên trái cửa sổ chat của Trợ lý desktop ERP (hợp đồng `docs/desktop-assistant.md` mục 5k).
 * Thuộc app của module Dự án & Công việc nên URL thật là `/modules/workspace/desktop/cong-viec/<id>` (basePath). Dùng cookie phiên
 * cùng origin; chưa đăng nhập thì trang tự báo hết phiên (trợ lý: gửi `session-expired`; trình duyệt: nút đăng nhập lại). Quyền với
 * công việc do máy chủ kiểm. Mở bằng trình duyệt vẫn dùng được để thử.
 */
export default async function DesktopWorkItemRoute({
  params,
  searchParams,
}: {
  params: Promise<{ workItemId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { workItemId } = await params;
  if (!WORK_ITEM_ID.test(workItemId)) notFound();
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (typeof first === 'string') query.set(key, first);
  }
  const search = query.toString();
  return <DesktopWorkItemPage workItemId={workItemId.toLowerCase()} search={search ? `?${search}` : ''} />;
}
