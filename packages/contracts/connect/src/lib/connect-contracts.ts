/**
 * SVN Connect: hợp đồng giữa web/mobile và API của kênh chat với khách hàng (docs/svn-connect.md).
 *
 * Hai thế giới tách bạch: NHÂN VIÊN dùng tài khoản ERP (`/api/platform/v1/connect/...`, quyền connect.*), KHÁCH dùng tài khoản khách
 * riêng (`/api/connect/v1/...`, cookie `ep_connect` hoặc Bearer). DTO của khách KHÔNG có trường nào của phần nội bộ (ghi chú, nhãn,
 * phân công, trạng thái, số điện thoại của khách khác).
 */

export const CONNECT_SOURCE = 'platform-connect';

/** Cookie phiên khách: tên và khoá riêng, không dùng chung với `ep_access` của nhân viên. */
export const CUSTOMER_ACCESS_COOKIE = 'ep_connect';
export const CUSTOMER_REFRESH_COOKIE = 'ep_connect_refresh';
export const CUSTOMER_CSRF_COOKIE = 'ep_connect_csrf';
export const CUSTOMER_CSRF_HEADER = 'x-connect-csrf';
export const CUSTOMER_TOKEN_ISSUER = 'svn-connect';
export const CUSTOMER_TOKEN_AUDIENCE = 'svn-connect-customers';

/** Tên tính năng và hạn mức trong danh mục hạn mức theo tenant (contracts-tenancy). */
export const CONNECT_FEATURE_KEY = 'feature.connect';
export const CONNECT_LIMIT_CUSTOMERS = 'connect_customers_total';
export const CONNECT_LIMIT_OTP_DAY = 'connect_otp_day';
export const CONNECT_LIMIT_OTP_MONTH = 'connect_otp_month';
export const CONNECT_LIMIT_FILE_MB = 'connect_file_max_mb';
export const CONNECT_LIMIT_STORAGE_MB = 'connect_storage_mb';

/** Quyền nhân viên (khai ở TENANT_PERMISSION_ACTIONS, cấu hình trên web). */
export const CONNECT_PERMISSIONS = {
  inboxView: 'connect.inbox.view',
  inboxManage: 'connect.inbox.manage',
  inviteManage: 'connect.invite.manage',
  groupManage: 'connect.group.manage',
} as const;

/** Sự kiện outbox. Không đổi tên sau khi đã phát. */
export const CONNECT_MESSAGE_SENT_EVENT = 'connect.message.sent';
export const CONNECT_CONVERSATION_ASSIGNED_EVENT = 'connect.conversation.assigned';
export const CONNECT_CONVERSATION_CHANGED_EVENT = 'connect.conversation.changed';
export const CONNECT_CUSTOMER_REGISTERED_EVENT = 'connect.customer.registered';
export const CONNECT_EVENT_TYPES = [
  CONNECT_MESSAGE_SENT_EVENT,
  CONNECT_CONVERSATION_ASSIGNED_EVENT,
  CONNECT_CONVERSATION_CHANGED_EVENT,
  CONNECT_CUSTOMER_REGISTERED_EVENT,
] as const;

/** Tín hiệu realtime tới KHÁCH (chỉ mang id; khách gọi lại API để lấy dữ liệu). */
export const CONNECT_CUSTOMER_SIGNAL_EVENT = 'connect.customer.changed';
export const CONNECT_STAFF_SIGNAL_EVENT = 'connect.staff.changed';
export const CONNECT_TYPING_EVENT = 'connect.typing';

export type ConnectChange = 'message' | 'read' | 'members' | 'conversation' | 'assignment';

export interface ConnectSignal {
  readonly conversationId: string;
  readonly messageId: string | null;
  readonly change: ConnectChange;
  readonly actorType: 'staff' | 'customer' | 'system';
  readonly actorId: string | null;
}

/** Payload của `connect.message.sent` (outbox). */
export interface ConnectMessageSentPayload {
  readonly conversationId: string;
  readonly messageId: string;
  readonly conversationKind: ConversationKind;
  readonly conversationTitle: string | null;
  readonly senderType: 'staff' | 'customer' | 'system';
  readonly senderId: string | null;
  readonly senderName: string;
  readonly excerpt: string;
  readonly hasAttachments: boolean;
  /** Khách nhận tin (không gồm người gửi). */
  readonly customerRecipientIds: readonly string[];
  /** Nhân viên nhận tin (phụ trách hoặc thành viên nhóm, không gồm người gửi). */
  readonly staffRecipientIds: readonly string[];
  /** Không ai phụ trách: báo mọi người có các quyền này. */
  readonly recipientPermissions: readonly string[];
  readonly deepLink: string;
}

export interface ConnectAssignedPayload {
  readonly conversationId: string;
  readonly customerName: string;
  readonly assigneeUserId: string | null;
  readonly previousUserId: string | null;
  readonly actorUserId: string | null;
  readonly actorName: string;
  readonly deepLink: string;
}

export type ConversationKind = 'direct' | 'group';
export type ConversationStatus = 'open' | 'pending' | 'resolved';
export type ParticipantType = 'staff' | 'customer';

/* ------------------------------- Kênh OTP ------------------------------- */

export type OtpChannel = 'zalo' | 'email' | 'fake' | 'none';

export const OTP_CODE_LENGTH = 6;

/* --------------------------------- Khách --------------------------------- */

export interface ConnectPortalInfo {
  readonly tenantCode: string;
  readonly tenantName: string;
  readonly logoUrl: string | null;
  /** Kênh nhận mã đang bật; giao diện chỉ hiện ô email khi `email` bật và Zalo chưa bật. */
  readonly channels: { readonly zalo: boolean; readonly email: boolean };
  readonly invitation: { readonly kind: 'tenant' | 'group'; readonly label: string } | null;
}

export interface RequestOtpBody {
  readonly tenantCode: string;
  readonly phone: string;
  readonly email?: string;
  readonly invitationCode?: string;
  readonly captchaToken?: string;
}

/** Phản hồi CHUNG: giống nhau dù tài khoản có hay không, kênh nào được dùng, có gửi được hay không (chống dò tài khoản). */
export interface RequestOtpResponse {
  readonly requestId: string;
  readonly expiresInSeconds: number;
  readonly resendAfterSeconds: number;
}

export interface VerifyOtpBody {
  readonly tenantCode: string;
  readonly requestId: string;
  readonly code: string;
  readonly displayName?: string;
  readonly deviceName?: string;
  readonly platform?: 'web' | 'android' | 'ios';
}

export interface CustomerProfile {
  readonly id: string;
  readonly displayName: string;
  readonly tenantCode: string;
  readonly tenantName: string;
  readonly logoUrl: string | null;
  readonly phoneMasked: string;
}

/** Cookie là đường chính của web; `accessToken` và `refreshToken` chỉ trả khi gọi với `x-connect-client: mobile` (Bearer cho app). */
export interface CustomerSessionResponse {
  readonly profile: CustomerProfile;
  readonly csrfToken: string;
  readonly accessToken?: string;
  readonly refreshToken?: string;
  readonly accessExpiresAt: string;
  readonly joinedConversationId: string | null;
}

export interface CustomerSessionRow {
  readonly id: string;
  readonly platform: string;
  readonly userAgent: string;
  readonly createdAt: string;
  readonly lastUsedAt: string;
  readonly current: boolean;
}

export interface CustomerMember {
  readonly type: ParticipantType;
  readonly displayName: string;
  readonly isMe: boolean;
}

export interface CustomerAttachment {
  readonly id: string;
  readonly fileName: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly isImage: boolean;
}

export interface CustomerConversation {
  readonly id: string;
  readonly kind: ConversationKind;
  readonly title: string;
  readonly lastMessageAt: string | null;
  readonly lastMessagePreview: string | null;
  readonly unread: number;
  readonly members: readonly CustomerMember[];
}

export interface CustomerMessage {
  readonly id: string;
  readonly seq: number;
  readonly conversationId: string;
  readonly senderType: 'staff' | 'customer' | 'system';
  readonly senderName: string;
  readonly isMine: boolean;
  readonly body: string;
  readonly createdAt: string;
  readonly deleted: boolean;
  readonly attachments: readonly CustomerAttachment[];
}

export interface SendMessageBody {
  readonly body?: string;
  readonly attachmentIds?: readonly string[];
  readonly clientMsgId?: string;
}

export interface InitiateAttachmentBody {
  readonly fileName: string;
  readonly contentType: string;
  readonly sizeBytes: number;
}

export interface InitiateAttachmentResponse {
  readonly attachment: CustomerAttachment;
  readonly uploadUrl: string;
  readonly uploadHeaders: Readonly<Record<string, string>>;
}

export interface AttachmentUrl {
  readonly url: string;
  readonly expiresAt: string;
}

export interface RegisterDeviceBody {
  readonly kind: 'webpush' | 'fcm';
  readonly platform?: 'web' | 'android' | 'ios';
  readonly token: string;
  readonly keys?: { readonly p256dh: string; readonly auth: string };
}

/* ------------------------------- Nhân viên ------------------------------- */

export interface StaffCustomer {
  readonly id: string;
  readonly displayName: string;
  readonly phone: string;
  readonly email: string | null;
  readonly status: 'active' | 'blocked' | 'deleted';
  readonly phoneVerified: boolean;
  readonly createdAt: string;
  readonly lastSeenAt: string | null;
}

export interface ConnectLabel {
  readonly id: string;
  readonly name: string;
  readonly color: string;
}

export interface StaffMember {
  readonly type: ParticipantType;
  readonly id: string;
  readonly displayName: string;
  readonly role: 'owner' | 'member';
}

export interface StaffConversation {
  readonly id: string;
  readonly kind: ConversationKind;
  readonly title: string;
  readonly status: ConversationStatus;
  readonly customer: StaffCustomer | null;
  readonly assignedUserId: string | null;
  readonly assignedName: string | null;
  readonly labels: readonly ConnectLabel[];
  readonly unread: number;
  readonly lastMessageAt: string | null;
  readonly lastMessagePreview: string | null;
  readonly members: readonly StaffMember[];
}

export interface StaffMessage {
  readonly id: string;
  readonly seq: number;
  readonly conversationId: string;
  readonly senderType: 'staff' | 'customer' | 'system';
  readonly senderId: string | null;
  readonly senderName: string;
  readonly body: string;
  readonly createdAt: string;
  readonly deleted: boolean;
  readonly attachments: readonly CustomerAttachment[];
}

export interface InternalNote {
  readonly id: string;
  readonly authorUserId: string;
  readonly authorName: string;
  readonly body: string;
  readonly createdAt: string;
}

export interface AssignmentHistory {
  readonly id: string;
  readonly fromUserId: string | null;
  readonly toUserId: string | null;
  readonly byUserId: string | null;
  readonly createdAt: string;
}

export interface StaffInvitation {
  readonly id: string;
  readonly kind: 'tenant' | 'group';
  readonly label: string;
  readonly codeHint: string;
  readonly assignedUserId: string | null;
  readonly groupConversationId: string | null;
  readonly expiresAt: string;
  readonly maxUses: number | null;
  readonly usedCount: number;
  readonly revokedAt: string | null;
  readonly createdAt: string;
  readonly state: 'active' | 'expired' | 'revoked' | 'used_up';
}

export interface CreateInvitationBody {
  readonly kind?: 'tenant' | 'group';
  readonly label?: string;
  readonly groupConversationId?: string;
  readonly assignedUserId?: string;
  readonly expiresInHours?: number;
  readonly maxUses?: number | null;
}

/** Mã mời GỐC chỉ trả đúng một lần, ngay lúc tạo. */
export interface CreateInvitationResponse {
  readonly invitation: StaffInvitation;
  readonly code: string;
  readonly path: string;
}

export interface ConnectStaffCapabilities {
  readonly enabled: boolean;
  readonly canView: boolean;
  readonly canManage: boolean;
  readonly canInvite: boolean;
  readonly canManageGroups: boolean;
  /** Địa chỉ cổng khách (cấu hình bằng CONNECT_PORTAL_ORIGIN); null khi chưa cấu hình. */
  readonly portalOrigin: string | null;
}

/* ------------------------------ Super admin ------------------------------ */

export interface ZaloOaStatus {
  readonly configured: boolean;
  readonly hasAppSecret: boolean;
  readonly hasRefreshToken: boolean;
  readonly appId: string;
  readonly oaId: string;
  readonly otpTemplateId: string;
  readonly otpParamName: string;
  readonly accessTokenValid: boolean;
  readonly accessTokenExpiresAt: string | null;
  readonly lastRefreshedAt: string | null;
  readonly lastError: string | null;
  readonly lastErrorAt: string | null;
  readonly consecutiveFailures: number;
  /** Khoá mã hoá CONNECT_SECRET_KEY đã đặt trên dịch vụ api. */
  readonly encryptionReady: boolean;
}

/** Ô secret chỉ ghi: để trống/bỏ qua = giữ nguyên; không bao giờ đọc ra. */
export interface SaveZaloOaBody {
  readonly appId?: string;
  readonly oaId?: string;
  readonly otpTemplateId?: string;
  readonly otpParamName?: string;
  readonly appSecret?: string;
  readonly refreshToken?: string;
}

export interface OtpSettings {
  readonly zaloEnabled: boolean;
  readonly emailEnabled: boolean;
  readonly otpTtlSeconds: number;
  readonly otpMaxAttempts: number;
  readonly otpResendSeconds: number;
  readonly lockSeconds: number;
  readonly perPhoneHour: number;
  readonly perIpHour: number;
}

export interface TenantConnectOverrides {
  readonly tenantId: string;
  readonly otpTtlSeconds: number | null;
  readonly otpMaxAttempts: number | null;
  readonly otpResendSeconds: number | null;
}

export interface SendTestOtpBody {
  readonly phone: string;
}

export interface SendTestOtpResponse {
  readonly ok: boolean;
  readonly message: string;
}

export interface ConnectAdminOverview {
  readonly zalo: ZaloOaStatus;
  readonly settings: OtpSettings;
  readonly activeChannel: OtpChannel;
  readonly otpSentToday: number;
  readonly otpSentMonth: number;
}
