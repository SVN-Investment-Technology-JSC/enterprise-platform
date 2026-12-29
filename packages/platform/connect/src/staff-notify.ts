/** Phần dùng chung với realtime-api (không kéo theo NestJS, web-push, firebase-admin): người nhận và chữ thông báo khi khách nhắn nhân viên. */
export { connectMentions, connectStaffNotifies, connectStaffPushAudience, connectStaffPushRecipients, connectStaffUnreadTotals, connectStaffPushText, parseConnectMessage, type ConnectPushContent, type ConnectPushDb } from './lib/connect-staff-notify.js';
