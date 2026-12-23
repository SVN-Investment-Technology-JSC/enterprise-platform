export * from './lib/connect-api';
export * from './lib/connect-thread';
export { CustomerPortalApp, deviceKind, openAppHref, type PortalView } from './lib/customer-app';
export { CustomerInbox } from './lib/staff-inbox';
export { ConnectChatTabRegistrar } from './lib/chat-tab';
export { registerConnectCallHandler, type ConnectCallHandler, type ConnectCallMode, type ConnectCallRequest } from './lib/call-slot';
// Gọi thoại/video khách ↔ nhân viên (nhánh feat/connect-goi-khach): cổng khách gắn <ConnectCustomerCalls /> một lần; nút gọi của nhân viên tự đăng ký khi nạp gói.
export { ConnectCustomerCalls, CustomerCallProvider } from './lib/call/customer-call';
export { ConnectCallCard, connectCallCardText } from './lib/call/connect-call-card';
// Connect ↔ CRM (W4): thẻ ERP trong chat (dùng chung hai phía và phần bảo trì W5), gõ `#` để gắn đơn/chứng từ, tab "Đơn hàng" của khách (W1 gắn vào chỗ
// `ordersTab`), ô chọn đơn (W3 dùng ở "Nhóm mới › Gắn với đơn"), bật/tắt khuyến mãi (W2), "Hồ sơ ERP", bảng điều khiển đa đơn, soạn khuyến mãi.
export { ConnectErpCard, ErpCardRow, type ConnectErpCardProps } from './lib/erp-card';
export { ErpRefButton, ErpRefZone, hashQueryBeforeCaret } from './lib/erp-ref-picker';
export { CustomerOrderPicker, CustomerOrdersTab, PromotionNotifyToggle } from './lib/customer-orders';
export { CrmCustomerPicker, CrmLinkDialog, ErpProfileSection, PortalPermissionChecks } from './lib/erp-profile';
export { CrmCustomerDashboard, CrmDashboardDialog } from './lib/crm-dashboard';
export { PromotionComposerDialog } from './lib/promotions';
export { customerCrmApi, erpCardApi, staffCrmApi, type ConnectCrmCapabilities } from './lib/crm-api';
