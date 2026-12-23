export * from './lib/connect-api';
export * from './lib/connect-thread';
export { CustomerPortalApp, deviceKind, openAppHref, type PortalView } from './lib/customer-app';
export { CustomerInbox } from './lib/staff-inbox';
export { ConnectChatTabRegistrar } from './lib/chat-tab';
export { registerConnectCallHandler, type ConnectCallHandler, type ConnectCallMode, type ConnectCallRequest } from './lib/call-slot';
// Gọi thoại/video khách ↔ nhân viên (nhánh feat/connect-goi-khach): cổng khách gắn <ConnectCustomerCalls /> một lần; nút gọi của nhân viên tự đăng ký khi nạp gói.
export { ConnectCustomerCalls, CustomerCallProvider } from './lib/call/customer-call';
export { ConnectCallCard, connectCallCardText } from './lib/call/connect-call-card';
// Gọi nhóm, lịch sử gọi, họp online với khách (đợt mẫu 23/12, phần W6; mẫu màn 13, 14).
export { ConnectCallHistory, callLogSummaryText, callLogText } from './lib/call/connect-call-history';
export { CustomerCallScreen } from './lib/call/customer-call';
export { CustomerMeetingsPage, MeetingForm, MeetingListCard } from './lib/meetings/customer-meetings-page';
export { CustomerMeetingRoom } from './lib/meetings/customer-meeting-room';
export { ConnectMeetingCard } from './lib/meetings/meeting-card';
export { StaffMeetingDialog } from './lib/meetings/staff-meeting-dialog';
export { StaffCallSettingsSection } from './lib/meetings/staff-call-settings';
export { customerMeetingsApi, staffMeetingsApi, customerMeetingPath, type CustomerMeetingsApi, type StaffMeetingsApi } from './lib/meetings/connect-meetings-api';
