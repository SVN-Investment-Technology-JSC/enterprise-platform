import { MeetingsClient } from '../../meeting-client';

/** "Họp online" của khách (`/<mã-dn>/hop`, mẫu màn 14); `?hoi-thoai=<id>` chỉ hiện cuộc họp của một cuộc trò chuyện (mở từ đầu khung chat). */
export default async function PortalMeetings({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { tenant } = await params;
  const query = await searchParams;
  const raw = query['hoi-thoai'];
  const conversationId = typeof raw === 'string' && /^[0-9a-f-]{36}$/i.test(raw) ? raw : undefined;
  return <MeetingsClient tenantCode={tenant} {...(conversationId ? { conversationId } : {})} />;
}
