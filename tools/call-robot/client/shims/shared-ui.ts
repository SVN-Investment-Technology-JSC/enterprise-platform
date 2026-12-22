/**
 * Thay cho `@enterprise-platform/shared-ui` trong gói của robot: gói thật kéo theo React và cả bộ giao diện, còn mã gọi chỉ cần vài hàm.
 * Ở đây tái xuất ĐÚNG các tệp thật (không viết lại logic): authFetch, cầu nối realtime, và máy khách socket của trung tâm thông báo.
 */
export { authFetch, refreshSession, getCsrfToken } from '../../../../packages/shared/ui/src/lib/auth-fetch';
export {
  getRealtimeStatus,
  publishRealtimeEvent,
  publishRealtimeStatus,
  registerRealtimeRequester,
  registerRealtimeSender,
  requestRealtime,
  sendRealtime,
  subscribeRealtime,
  subscribeRealtimeStatus,
} from '../../../../packages/shared/ui/src/lib/realtime-bus';
export { BrowserNotificationClient } from '../../../../packages/shared/ui/src/lib/notification-client';
