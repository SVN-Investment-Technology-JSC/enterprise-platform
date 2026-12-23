export * from './lib/connect-api';
export * from './lib/connect-thread';
export { CustomerPortalApp, deviceKind, openAppHref, type PortalView } from './lib/customer-app';
export { CustomerInbox } from './lib/staff-inbox';
export { ConnectChatTabRegistrar } from './lib/chat-tab';
export { registerConnectCallHandler, type ConnectCallHandler, type ConnectCallMode, type ConnectCallRequest } from './lib/call-slot';
// Gọi thoại/video khách ↔ nhân viên (nhánh feat/connect-goi-khach): cổng khách gắn <ConnectCustomerCalls /> một lần; nút gọi của nhân viên tự đăng ký khi nạp gói.
export { ConnectCustomerCalls, CustomerCallProvider } from './lib/call/customer-call';
export { ConnectCallCard, connectCallCardText } from './lib/call/connect-call-card';
// "⚡ Biến thành…" + Hub "Liên kết từ chat" (W5): khung chat nhân viên và /customers tự gắn; xuất để nơi khác (trợ lý, khung chat nổi) dùng lại.
export { WorkDialog } from './lib/work/work-dialog';
export { WorkHub } from './lib/work/work-hub';
export { WorkTicketSection } from './lib/work/work-ticket';
