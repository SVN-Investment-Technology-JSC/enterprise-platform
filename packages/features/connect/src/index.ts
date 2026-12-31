export * from './lib/connect-api';
export * from './lib/connect-thread';
export { CustomerPortalApp, deviceKind, erpAcceptHref, openAppHref, type PortalView } from './lib/customer-app';
// Vỏ cổng khách theo mẫu (phần W1): chỗ cắm cho các phần khác, ngôn ngữ, cài đặt, máy khách account/*.
export { CUSTOMER_OPEN_ORDER_EVENT, customerOrderIdFromPath, openCustomerOrder, useCustomerPortal, type CustomerNewMenuItem, type CustomerPortalSlots, type CustomerPortalValue } from './lib/customer-portal-context';
// Chỗ cắm của thao tác tin nhắn (W2): bảng chọn theo ký tự gợi mở ở ô soạn, mục thêm ở ô tìm của khách.
export { registerConnectComposerTrigger, type ComposerTrigger } from './lib/composer-trigger';
export { registerConnectSearchSection, type ConnectSearchItem, type ConnectSearchSection } from './lib/message-search';
export { cxT, useCxT, CxLangProvider, type CxKey, type CxLang } from './lib/customer-i18n';
export { accountApi, companySettingsApi, AccountApiError } from './lib/account-settings-api';
export { readCustomerCallPrefs, saveCustomerCallPrefs, CUSTOMER_CALL_PREFS_EVENT } from './lib/customer-call-prefs';
export { CxAvatar, CxTopBar, CxEmpty } from './lib/customer-shell';
// Giao diện phía khách theo doanh nghiệp (24/12): mặc định ERP chồng `ConnectPortalInfo.theme` của công ty đang mở.
export { CustomerCompanyTheme, CxThemeProvider, CxThemeScope, cxThemeStyle, cxThemeVars, usePortalTheme } from './lib/customer-theme';
export { ConnectChatTabRegistrar } from './lib/chat-tab';
// Trang Khách hàng cũ (`/customers`) đã bỏ: đường cũ chuyển về khung Tin nhắn › Khách hàng (`#chat/khach[/<id>]`), bảng điều khiển CRM `#khach-crm/<id>`.
export { crmBoardHash, customerChatHash, legacyCustomersTarget, openCustomerChat, partnerChatHash } from './lib/customer-chat-link';
export { CUSTOMER_FILTERS, type CustomerFilter } from './lib/customer-filter';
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
// "⚡ Biến thành…" + Hub "Liên kết từ chat" (W5): khung chat nhân viên tự gắn; xuất để nơi khác (trợ lý, khung chat nổi) dùng lại.
export { WorkDialog } from './lib/work/work-dialog';
export { WorkHub } from './lib/work/work-hub';
export { WorkTicketSection } from './lib/work/work-ticket';
// Gọi nhóm, lịch sử gọi, họp online với khách (đợt mẫu 23/12, phần W6; mẫu màn 13, 14).
export { ConnectCallHistory, callLogSummaryText, callLogText } from './lib/call/connect-call-history';
export { CustomerCallScreen } from './lib/call/customer-call';
export { CustomerMeetingsPage, MeetingForm, MeetingListCard } from './lib/meetings/customer-meetings-page';
export { CustomerMeetingRoom } from './lib/meetings/customer-meeting-room';
export { ConnectMeetingCard } from './lib/meetings/meeting-card';
export { StaffMeetingDialog } from './lib/meetings/staff-meeting-dialog';
export { StaffCallSettingsSection } from './lib/meetings/staff-call-settings';
export { customerMeetingsApi, staffMeetingsApi, customerMeetingPath, type CustomerMeetingsApi, type StaffMeetingsApi } from './lib/meetings/connect-meetings-api';
// Phần W3 (theo mẫu): mời đồng nghiệp (màn 5), nhóm mới của khách (màn 6), link nhóm có truy vết (20), lời mời nhóm (21), sự kiện (22–23), cây người mời (24),
// danh bạ đồng nghiệp, menu ＋ (phần W1 gắn), lưu vết người mời phía nhân viên, cài đặt.
export { customerW3Api, groupW3Api, portalUrl, shareInvite, shortName, staffW3Api, type ConnectSide, type GroupW3Api } from './lib/w3-api';
export { InviteColleaguesSheet } from './lib/invite-colleagues';
export { NewCustomerGroupSheet, type OrderPickerSlot } from './lib/new-customer-group';
export { GroupInviteLinkSheet } from './lib/group-invite-link';
export { GroupInvitePreview } from './lib/group-invite-preview';
export { GroupMemberTreeSheet, memberLine } from './lib/group-member-tree';
export { GroupCalendarSheet, GroupEventCard, GroupEventCardView, GroupEventForm, groupEventIdOf } from './lib/group-events';
export { ColleaguePendingNotice, ColleaguesSection } from './lib/colleagues-section';
export { CustomerPlusMenuItems, useCustomerPlusMenu, type CustomerPlusMenuItem } from './lib/customer-plus-menu';
export { GroupW3Sections, InviteGroupSettingsBox, inviteTraceLine, StaffInvitePending, useStaffInviteTrace } from './lib/group-w3-sections';
// Phần W0 (theo mẫu): hộp "Tạo tài khoản" (account/claim) — khe `claimAccountPanel` của vỏ cổng khách (W1).
export { ClaimDialog } from './lib/customer-account';
// Phần W7 (theo mẫu): vùng "Cá nhân" — khe `personalSpace` (PersonalSpace) và `friendsSection` (FriendsSection) của cổng khách (W1), trang mời / trang riêng `/ca-nhan`.
export { PersonalSpace, PersonalPortalPage } from './lib/personal/personal-space';
export { AddFriendSheet, FriendsSection } from './lib/personal/friends-section';
export { PersonalDiary } from './lib/personal/personal-diary';
export { PersonalInviteLanding } from './lib/personal/personal-invite';
export { forgetPersonalSession, onPersonalSession, personalAdminApi, personalApi, personalSession } from './lib/personal/personal-api';
// Tài khoản ERP là khách của doanh nghiệp khác (docs/connect-tai-khoan-erp.md): trang nhận lời mời `/connect/nhan-loi-moi`, khung chat phía khách trong ERP, "Nhập link mời".
export { PartnerAcceptPage, PartnerChatThread, PartnerJoinDialog, PartnerScope, partnerJoinTarget, readPendingAccept } from './lib/partner-chat';
export { partnerApi, partnerJson } from './lib/partner-api';
