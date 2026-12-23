export * from './lib/connect-api';
export * from './lib/connect-thread';
export { CustomerPortalApp, deviceKind, openAppHref, type PortalView } from './lib/customer-app';
// Vỏ cổng khách theo mẫu (phần W1): chỗ cắm cho các phần khác, ngôn ngữ, cài đặt, máy khách account/*.
export { useCustomerPortal, type CustomerNewMenuItem, type CustomerPortalSlots, type CustomerPortalValue } from './lib/customer-portal-context';
export { cxT, useCxT, CxLangProvider, type CxKey, type CxLang } from './lib/customer-i18n';
export { accountApi, companySettingsApi, AccountApiError } from './lib/account-settings-api';
export { readCustomerCallPrefs, saveCustomerCallPrefs, CUSTOMER_CALL_PREFS_EVENT } from './lib/customer-call-prefs';
export { cxThemeStyle, CxAvatar, CxTopBar, CxEmpty } from './lib/customer-shell';
export { CustomerInbox } from './lib/staff-inbox';
export { ConnectChatTabRegistrar } from './lib/chat-tab';
export { registerConnectCallHandler, type ConnectCallHandler, type ConnectCallMode, type ConnectCallRequest } from './lib/call-slot';
// Gọi thoại/video khách ↔ nhân viên (nhánh feat/connect-goi-khach): cổng khách gắn <ConnectCustomerCalls /> một lần; nút gọi của nhân viên tự đăng ký khi nạp gói.
export { ConnectCustomerCalls, CustomerCallProvider } from './lib/call/customer-call';
export { ConnectCallCard, connectCallCardText } from './lib/call/connect-call-card';
