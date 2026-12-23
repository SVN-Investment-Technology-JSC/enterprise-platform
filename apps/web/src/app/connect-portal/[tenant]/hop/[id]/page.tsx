import { MeetingRoomClient } from '../../../meeting-client';

/** Phòng họp của khách (`/<mã-dn>/hop/<mã cuộc họp>`): thẻ mời trong chat, link "Sao chép link" và thông báo nhắc giờ đều mở đây. */
export default async function PortalMeetingRoom({ params }: { params: Promise<{ tenant: string; id: string }> }) {
  const { tenant, id } = await params;
  return <MeetingRoomClient tenantCode={tenant} meetingId={id} />;
}
