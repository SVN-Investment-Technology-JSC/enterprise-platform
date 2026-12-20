import { DesktopChat } from '@enterprise-platform/feature-chat';
import { ConnectChatTabRegistrar } from '@enterprise-platform/feature-connect';

export const metadata = { title: 'Chat · SVN ERP' };

/**
 * Trang chat riêng cho cửa sổ chat của trợ lý máy tính (hợp đồng `docs/desktop-assistant.md` mục 5a): chỉ có chat, không khung
 * phân hệ, không thẻ mời cài trợ lý. Mở bằng trình duyệt vẫn dùng được để thử. Đăng nhập do proxy và phiên web lo.
 */
export default async function DesktopChatPage({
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
  // SVN Connect: khách của mình trong danh sách chat + nút "Mời khách" (và tab Khách hàng nếu có quyền), như khung chat của web.
  return (
    <>
      <DesktopChat search={search ? `?${search}` : ''} />
      <ConnectChatTabRegistrar />
    </>
  );
}
