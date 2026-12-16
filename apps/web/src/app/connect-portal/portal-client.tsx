'use client';

import { CustomerPortalApp, type PortalView } from '@enterprise-platform/feature-connect';
import { useRouter } from 'next/navigation';

/** Cầu nối Next router cho gói giao diện khách (gói không phụ thuộc Next). */
export function PortalClient(props: { view: PortalView; tenantCode?: string; invitationCode?: string; pairingCode?: string; conversationId?: string }) {
  const router = useRouter();
  return <CustomerPortalApp {...props} navigate={(path) => router.push(path as never)} />;
}
