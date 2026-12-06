import { MeetingApp } from '@enterprise-platform/feature-chat';

export const metadata = { title: 'Cuộc họp · SVN ERP' };

/**
 * Trang họp bằng link `/meet/<mã>` (docs/internal-calls.md, mục "Họp bằng link"): trang độc lập như cửa sổ cuộc gọi riêng, không có khung phân hệ.
 * Chưa đăng nhập thì proxy chuyển tới `/login?next=/meet/<mã>` rồi quay lại đúng link.
 */
export default async function MeetingPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return <MeetingApp code={code} />;
}
