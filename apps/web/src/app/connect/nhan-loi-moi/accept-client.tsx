'use client';

import { PartnerAcceptPage } from '@enterprise-platform/feature-connect';

export function AcceptClient() {
  return <PartnerAcceptPage loginPath="/login" homePath="/dashboard" />;
}
