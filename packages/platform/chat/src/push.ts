/**
 * Phần gửi thông báo đẩy (Web Push và Firebase Cloud Messaging) cho worker. Tách khỏi entry chính để core API không
 * phải nạp thư viện `web-push` hay `firebase-admin` (API chỉ lưu đăng ký thiết bị, không gửi).
 */
export * from './lib/push-dispatcher.js';
export * from './lib/fcm-config.js';
export * from './lib/apns-voip.js';
export * from './lib/fcm-dispatcher.js';
export * from './lib/call-push-payload.js';
export * from './lib/workspace-push-payload.js';
export { CORE_CHAT_CONVERSATION_READ_EVENT, CORE_CHAT_MESSAGE_EVENT, CORE_CHAT_MESSAGE_RECALLED_EVENT } from '@enterprise-platform/contracts-chat';
export { CORE_CALL_PUSH_CANCELLED_EVENT, CORE_CALL_PUSH_INCOMING_EVENT } from '@enterprise-platform/contracts-realtime';
export * from './lib/call-message.js';
export * from './lib/call-message.store.js';
export { CORE_CALL_ENDED_EVENT } from '@enterprise-platform/contracts-realtime';
export * from './lib/push-privacy.js';
// Số chưa đọc của chat nội bộ cho số trên biểu tượng app (worker cộng thêm số của khách ERP Connect).
export { BADGE_USERS_CAP, chatUnreadTotals } from './lib/chat.store.js';
