'use client';

import { CONNECT_PARTNER_CALL_EVENT, type ConnectPartnerCallSignal, type PartnerTenant } from '@enterprise-platform/contracts-connect';
import { CALL_INCOMING_EVENT, CALL_STATE_EVENT, type CallIncoming, type CallMedia, type CallState, type RealtimeEventEnvelope } from '@enterprise-platform/contracts-realtime';
import { subscribeRealtime, subscribeRealtimeStatus } from '@enterprise-platform/shared-ui';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { CxThemeScope } from '../customer-theme';
import { partnerApi } from '../partner-api';
import { partnerCallApi } from './customer-call-api';
import { CustomerCallProvider, useCustomerCall, type CustomerCallEvents } from './customer-call';

/**
 * CUỘC GỌI PHÍA KHÁCH TRONG ERP (cầu nối tài khoản ERP, docs/connect-tai-khoan-erp.md): người dùng ERP là khách của doanh nghiệp B nhận chuông, nghe, gọi B ngay trong
 * ERP (web và `/desktop/chat` của trợ lý). Mỗi doanh nghiệp mình là khách một bộ điều khiển cuộc gọi của khách ({@link CustomerCallProvider}: màn cuộc gọi, chuông, nhịp tim)
 * với REST `connect-partner/<mã-dn>/calls` và sự kiện từ socket chung của trang (bản bọc `connect.partner.call`, lọc theo mã khách của mình ở B). Màn cuộc gọi NỘI BỘ không
 * nghe tên bọc này nên không bao giờ đổ chuông cuộc gọi phía khách.
 */

/** Đọc bao thư `connect.partner.call` của ĐÚNG khách `customerId` (mã của mình ở doanh nghiệp đó); khác khách / sai dạng thì null. */
export function readPartnerCallSignal(
  envelope: Pick<RealtimeEventEnvelope, 'event' | 'userId' | 'data'> | null | undefined,
  customerId: string,
): { readonly kind: 'incoming'; readonly incoming: CallIncoming } | { readonly kind: 'state'; readonly call: CallState } | null {
  if (!envelope || envelope.event !== CONNECT_PARTNER_CALL_EVENT || typeof envelope.userId !== 'string' || envelope.userId.toLowerCase() !== customerId.toLowerCase()) return null;
  const signal = envelope.data as Partial<ConnectPartnerCallSignal> | null;
  if (!signal || typeof signal !== 'object') return null;
  if (signal.type === CALL_INCOMING_EVENT) {
    const incoming = signal.data as CallIncoming | null;
    return incoming && typeof incoming === 'object' && incoming.call && typeof incoming.call.callId === 'string' ? { kind: 'incoming', incoming } : null;
  }
  if (signal.type === CALL_STATE_EVENT) {
    const call = signal.data as CallState | null;
    return call && typeof call === 'object' && typeof call.callId === 'string' ? { kind: 'state', call } : null;
  }
  return null;
}

/**
 * Nguồn sự kiện cuộc gọi của một khách (mã của mình ở một doanh nghiệp) từ socket chung của trang ERP. Socket chung nối lại (mất mạng, đổi mạng, thẻ hết hạn) thì
 * báo `reconnected` để bộ điều khiển nhặt chuông đã lỡ và gửi nhịp tim ngay (như socket riêng của cổng khách, như cuộc gọi nội bộ).
 */
export function partnerCallEvents(
  customerId: string,
  subscribe: typeof subscribeRealtime = subscribeRealtime,
  subscribeStatus: typeof subscribeRealtimeStatus = subscribeRealtimeStatus,
): CustomerCallEvents {
  return (handlers) => {
    const offEvents = subscribe((event) => {
      const signal = readPartnerCallSignal(event, customerId);
      if (signal?.kind === 'incoming') handlers.incoming(signal.incoming);
      else if (signal?.kind === 'state') handlers.state(signal.call);
    });
    let connected: boolean | null = null;
    const offStatus = subscribeStatus((now) => {
      const wasDown = connected === false;
      connected = now;
      if (now && wasDown) handlers.reconnected?.();
    });
    return () => {
      offEvents();
      offStatus();
    };
  };
}

/* Nút gọi ở khung chat phía khách trong ERP: khung chat (partner-chat) hỏi "doanh nghiệp này gọi được chưa" ở đây. */
type Starter = (conversationId: string, media: CallMedia) => void;
const starters = new Map<string, Starter>();
const listeners = new Set<() => void>();
let version = 0;
function changed(): void {
  version += 1;
  for (const listener of [...listeners]) listener();
}

/** Hàm gọi đi của doanh nghiệp `tenantCode` (doanh nghiệp đó bật gọi), không có thì `undefined` (ẩn nút gọi). */
export function usePartnerCallStarter(tenantCode: string): Starter | undefined {
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version,
    () => 0,
  );
  return starters.get(tenantCode);
}

function StarterRegistrar({ tenantCode }: { readonly tenantCode: string }) {
  const ctx = useCustomerCall();
  const enabled = Boolean(ctx?.enabled);
  const controller = ctx?.controller;
  useEffect(() => {
    if (!enabled || !controller) return undefined;
    const start: Starter = (conversationId, media) => void controller.start(conversationId, media);
    starters.set(tenantCode, start);
    changed();
    return () => {
      if (starters.get(tenantCode) !== start) return;
      starters.delete(tenantCode);
      changed();
    };
  }, [controller, enabled, tenantCode]);
  return null;
}

function TenantCalls({ tenant }: { readonly tenant: PartnerTenant }) {
  const api = useMemo(() => partnerCallApi(tenant.tenantCode), [tenant.tenantCode]);
  const events = useMemo(() => partnerCallEvents(tenant.customerId), [tenant.customerId]);
  return (
    <CustomerCallProvider me={tenant.customerId} api={api} events={events} registerSlot={false}>
      <StarterRegistrar tenantCode={tenant.tenantCode} />
    </CustomerCallProvider>
  );
}

const REFRESH_MS = 5 * 60_000;

/**
 * Gắn một lần ở trang ERP (cùng chỗ với tab con Khách hàng của khung chat): tải các doanh nghiệp mình là khách, mỗi doanh nghiệp một bộ cuộc gọi. Làm mới mỗi 5 phút và
 * khi có tín hiệu cuộc gọi của một mã khách chưa biết (vừa nhận lời mời). Không là khách của ai thì không dựng gì.
 */
export function PartnerCallHost() {
  const [tenants, setTenants] = useState<readonly PartnerTenant[]>([]);
  useEffect(() => {
    let live = true;
    let known = new Set<string>();
    let reloading = false;
    const load = (force = false) => {
      if (reloading) return;
      reloading = true;
      void partnerApi
        .tenants(force)
        .then((result) => {
          if (!live) return;
          known = new Set(result.tenants.map((t) => t.customerId.toLowerCase()));
          setTenants(result.tenants);
        })
        .catch(() => undefined)
        .finally(() => {
          reloading = false;
        });
    };
    load();
    const timer = setInterval(() => load(true), REFRESH_MS);
    const off = subscribeRealtime((event) => {
      if (event.event === CONNECT_PARTNER_CALL_EVENT && typeof event.userId === 'string' && !known.has(event.userId.toLowerCase())) load(true);
    });
    return () => {
      live = false;
      clearInterval(timer);
      off();
    };
  }, []);
  if (tenants.length === 0) return null;
  return (
    <CxThemeScope theme={null}>
      {tenants.map((tenant) => (
        <TenantCalls key={`${tenant.tenantCode}:${tenant.customerId}`} tenant={tenant} />
      ))}
    </CxThemeScope>
  );
}
