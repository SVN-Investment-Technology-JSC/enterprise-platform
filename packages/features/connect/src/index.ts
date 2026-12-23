export * from './lib/connect-api';
export * from './lib/connect-thread';
export { CustomerPortalApp, deviceKind, openAppHref, type PortalView } from './lib/customer-app';
export { CustomerInbox } from './lib/staff-inbox';
export { ConnectChatTabRegistrar } from './lib/chat-tab';
export { registerConnectCallHandler, type ConnectCallHandler, type ConnectCallMode, type ConnectCallRequest } from './lib/call-slot';
// Gọi thoại/video khách ↔ nhân viên (nhánh feat/connect-goi-khach): cổng khách gắn <ConnectCustomerCalls /> một lần; nút gọi của nhân viên tự đăng ký khi nạp gói.
export { ConnectCustomerCalls, CustomerCallProvider } from './lib/call/customer-call';
export { ConnectCallCard, connectCallCardText } from './lib/call/connect-call-card';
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
export { GroupW3Sections, InviteGroupSettingsBox, StaffInviteTrace } from './lib/group-w3-sections';
// Phần W7 (theo mẫu): vùng "Cá nhân" — khe `personalSpace` (PersonalSpace) và `friendsSection` (FriendsSection) của cổng khách (W1), trang mời / trang riêng `/ca-nhan`.
export { PersonalSpace, PersonalPortalPage } from './lib/personal/personal-space';
export { AddFriendSheet, FriendsSection } from './lib/personal/friends-section';
export { PersonalDiary } from './lib/personal/personal-diary';
export { PersonalInviteLanding } from './lib/personal/personal-invite';
export { forgetPersonalSession, onPersonalSession, personalAdminApi, personalApi, personalSession } from './lib/personal/personal-api';
