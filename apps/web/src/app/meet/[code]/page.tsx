import { MeetingApp } from '@enterprise-platform/feature-chat';

export const metadata = { title: 'Cuộc họp · SVN ERP' };

/**
 * Trang họp bằng link `/meet/<mã>` (docs/internal-calls.md, mục "Họp bằng link"): trang độc lập như cửa sổ cuộc gọi riêng, không có khung phân hệ.
 * Chưa đăng nhập thì proxy chuyển tới `/login?next=/meet/<mã>` rồi quay lại đúng link; riêng link khách (`?org=`) thì vào như khách.
 */
export default async function MeetingPage({
  params,
  searchParams,
}: {
  params: Promise<{ code: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { code } = await params;
  const org = (await searchParams)['org'];
  // `?org=<id công ty>`: link dành cho KHÁCH (người ngoài, không tài khoản) vào họp ngay trên trình duyệt.
  return <MeetingApp code={code} {...(typeof org === 'string' ? { org } : {})} />;
}
