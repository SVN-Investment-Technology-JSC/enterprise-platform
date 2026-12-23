'use client';

import { ConnectCustomerCalls, CustomerPortalApp, type PortalView } from '@enterprise-platform/feature-connect';
import { useRouter } from 'next/navigation';

/** Cầu nối Next router cho gói giao diện khách (gói không phụ thuộc Next). */
export function PortalClient(props: { view: PortalView; tenantCode?: string; invitationCode?: string; pairingCode?: string; conversationId?: string; erpLoginUrl?: string }) {
  const router = useRouter();
  return (
    <>
      <CustomerPortalApp {...props} navigate={(path) => router.push(path as never)} replace={(path) => router.replace(path as never)} />
      {/* Gọi thoại/video với doanh nghiệp: chuông, màn cuộc gọi, nút gọi trong khung chat (call-slot). */}
      <ConnectCustomerCalls />
    </>
  );
}
