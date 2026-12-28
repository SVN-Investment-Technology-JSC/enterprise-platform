'use client';

import { ConnectCustomerCalls, CustomerCompanyTheme, CustomerMeetingRoom, CustomerMeetingsPage } from '@enterprise-platform/feature-connect';
import { useRouter } from 'next/navigation';

/** Cầu nối Next router cho trang "Họp online" của khách (mẫu màn 14): danh sách cuộc họp và phòng họp. */
export function MeetingsClient({ tenantCode, conversationId }: { tenantCode: string; conversationId?: string }) {
  const router = useRouter();
  const code = encodeURIComponent(tenantCode);
  return (
    <CustomerCompanyTheme tenantCode={tenantCode}>
      <CustomerMeetingsPage
        tenantCode={tenantCode}
        {...(conversationId ? { conversationId } : {})}
        onBack={() => router.push((conversationId ? `/${code}/chat/${encodeURIComponent(conversationId)}` : `/${code}`) as never)}
        onOpenRoom={(meeting) => router.push(`/${code}/hop/${encodeURIComponent(meeting.id)}` as never)}
      />
      {/* Vẫn nhận cuộc gọi đến khi đang ở trang họp. */}
      <ConnectCustomerCalls />
    </CustomerCompanyTheme>
  );
}

export function MeetingRoomClient({ tenantCode, meetingId }: { tenantCode: string; meetingId: string }) {
  const router = useRouter();
  return (
    <CustomerCompanyTheme tenantCode={tenantCode}>
      <CustomerMeetingRoom meetingId={meetingId} onLeave={() => router.push(`/${encodeURIComponent(tenantCode)}/hop` as never)} />
    </CustomerCompanyTheme>
  );
}
