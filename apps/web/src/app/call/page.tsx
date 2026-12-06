import { CallWindowApp } from '@enterprise-platform/feature-chat';

export const metadata = { title: 'Cuộc gọi · SVN ERP' };

/**
 * Cửa sổ cuộc gọi riêng của web (docs/internal-calls.md): trang phân hệ mở bằng `window.open` khi gọi đi / nhận cuộc gọi, để chuyển phân hệ không
 * rớt cuộc gọi. Không có khung phân hệ, không nút chat. Đăng nhập do proxy và phiên web lo.
 */
export default async function CallPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (typeof first === 'string') params.set(key, first);
  }
  const search = params.toString();
  return <CallWindowApp search={search ? `?${search}` : ''} />;
}
