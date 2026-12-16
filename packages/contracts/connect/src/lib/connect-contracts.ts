import type { ChatConversationView, ChatMessagePage, ChatMessageView } from '@enterprise-platform/contracts-chat';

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
/** Thẻ DANH TÍNH (xuyên tenant, chỉ để liệt kê doanh nghiệp và đổi lấy thẻ theo tenant). Cookie riêng, không đọc được dữ liệu chat. */
export const IDENTITY_ACCESS_COOKIE = 'ep_connect_id';
export const IDENTITY_REFRESH_COOKIE = 'ep_connect_id_refresh';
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

export type OtpChannel = 'zalo' | 'fake' | 'none';

export const OTP_CODE_LENGTH = 6;

/* --------------------------------- Khách --------------------------------- */

export interface ConnectPortalInfo {
  readonly tenantCode: string;
  readonly tenantName: string;
  readonly logoUrl: string | null;
  /** Kênh nhận mã đang bật; giao diện chỉ hiện ô email khi `email` bật và Zalo chưa bật. */
  readonly channels: { readonly zalo: boolean };
  /** `inviteeName`: tên điền sẵn của lời mời cá nhân. */
  readonly invitation: { readonly kind: 'tenant' | 'group'; readonly label: string; readonly inviteeName?: string | null } | null;
}

/** Xin mã OTP đăng nhập. `tenantCode` (và `invitationCode`) chỉ cần khi đăng ký lần đầu qua lời mời hoặc khi muốn tính mã vào hạn mức của một doanh nghiệp. */
export interface RequestOtpBody {
  readonly phone: string;
  readonly tenantCode?: string;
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
  readonly requestId: string;
  readonly code: string;
  readonly displayName?: string;
  readonly platform?: 'web' | 'android' | 'ios';
}

/** Doanh nghiệp mà danh tính đang làm việc cùng. Số chưa đọc chỉ do chính danh tính đó thấy. */
export interface IdentityTenantInfo {
  readonly tenantCode: string;
  readonly tenantName: string;
  readonly logoUrl: string | null;
  readonly unread: number;
}

export interface IdentityProfile {
  readonly id: string;
  readonly displayName: string;
  readonly phoneMasked: string;
}

/** Lời mời của một doanh nghiệp mà danh tính CHƯA tham gia: giao diện hỏi "Tham gia <tên doanh nghiệp>?" rồi mới gọi `identity/join`. */
export interface PendingInvitation {
  readonly tenantCode: string;
  readonly tenantName: string;
  readonly kind: 'tenant' | 'group';
  readonly label: string;
}

/** Cookie là đường chính của web; `accessToken`/`refreshToken` (thẻ danh tính) chỉ trả khi gọi với `x-connect-client: mobile`. */
export interface IdentitySessionResponse {
  readonly identity: IdentityProfile;
  readonly csrfToken: string;
  readonly accessToken?: string;
  readonly refreshToken?: string;
  readonly accessExpiresAt: string;
  readonly tenants: readonly IdentityTenantInfo[];
  readonly pendingInvitation: PendingInvitation | null;
  /** Có khi vừa tham gia một doanh nghiệp (đăng ký lần đầu, hoặc xác nhận lời mời): thẻ theo tenant đã sẵn để vào luôn. */
  readonly session: CustomerSessionResponse | null;
}

export interface JoinTenantBody {
  readonly tenantCode: string;
  readonly invitationCode: string;
  readonly displayName?: string;
}

export interface RequestIdentityOtpBody {
  readonly phone?: string;
}

/** Vào nhanh không OTP: tên điền sẵn từ lời mời (cá nhân) hoặc tự gõ. Tạo tài khoản `guest` (chưa xác minh) ở đúng doanh nghiệp của lời mời. */
export interface StartGuestBody {
  readonly tenantCode: string;
  readonly invitationCode: string;
  readonly displayName?: string;
  readonly captchaToken?: string;
  readonly platform?: 'web' | 'android' | 'ios';
}

export interface CustomerProfile {
  readonly id: string;
  /** `guest`: vãng lai (chưa xác minh số, chỉ thấy hội thoại được mời, tệp nhỏ hơn); `verified`: đã xác minh qua OTP. */
  readonly verification: 'guest' | 'verified';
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

export interface CustomerAttachment {
  readonly id: string;
  readonly fileName: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly isImage: boolean;
}

/** Người trong một hội thoại: danh bạ của khách CHỈ gồm những người này (tên hiển thị, không số điện thoại, không email). */
export interface ConnectPerson {
  readonly id: string;
  readonly type: ParticipantType;
  readonly displayName: string;
}

/**
 * Hội thoại và tin nhắn của Connect DÙNG LẠI hình dạng của chat nội bộ (`ChatConversationView`, `ChatMessageView`) để giao diện chat và mobile tái dùng.
 * `senderId`, `memberIds`, `members[].userId`... là `participantId` (nhân viên hay khách đều là UUID); tên người lấy từ `people`.
 */
export interface ConnectConversationView extends ChatConversationView {
  readonly people: readonly ConnectPerson[];
}

export interface ConnectMessageView extends ChatMessageView {
  readonly senderType: 'staff' | 'customer' | 'system';
  readonly senderName: string;
  readonly seq: number;
}

export interface ConnectMessagePage extends Omit<ChatMessagePage, 'conversation' | 'messages'> {
  readonly conversation: ConnectConversationView;
  readonly messages: readonly ConnectMessageView[];
  readonly people: readonly ConnectPerson[];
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
  readonly status: 'active' | 'blocked' | 'deleted' | 'left';
  readonly phoneVerified: boolean;
  /** Nhân viên thấy nhãn "Chưa xác minh" với khách vãng lai. */
  readonly verification: 'guest' | 'verified';
  readonly createdAt: string;
  readonly lastSeenAt: string | null;
}

export interface ConnectLabel {
  readonly id: string;
  readonly name: string;
  readonly color: string;
}

/** Phần dành riêng cho nhân viên trên hội thoại: khách, trạng thái, phân công, nhãn. KHÔNG bao giờ có trong DTO của khách. */
export interface StaffConversation extends ConnectConversationView {
  readonly status: ConversationStatus;
  readonly customer: StaffCustomer | null;
  readonly assignedUserId: string | null;
  readonly assignedName: string | null;
  readonly labels: readonly ConnectLabel[];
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
  /** Lời mời cá nhân (tên/số biết trước, dùng một lần) hoặc chung của doanh nghiệp (`shared`). */
  readonly inviteeName: string | null;
  readonly inviteePhone: string | null;
  readonly shared: boolean;
  readonly state: 'active' | 'expired' | 'revoked' | 'used_up';
}

export interface CreateInvitationBody {
  readonly kind?: 'tenant' | 'group';
  /** Link/QR CHUNG của doanh nghiệp: ai quét cũng tạo hội thoại MỚI vào hộp thư chung (không vào hội thoại sẵn có). Không kèm tên/số. */
  readonly shared?: boolean;
  readonly inviteeName?: string;
  readonly inviteePhone?: string;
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
  /** Khách vãng lai: số ngày nhớ phiên, tệp tối đa (MB), số lần "Bắt đầu" tối đa mỗi IP mỗi giờ. */
  readonly guestSessionDays: number;
  readonly guestFileMaxMb: number;
  readonly guestStartPerIpHour: number;
  readonly zaloEnabled: boolean;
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
  /** Cho phép khách vãng lai ở doanh nghiệp này; tệp/nội dung nhạy cảm chỉ gửi khách đã xác minh. */
  readonly guestEnabled: boolean;
  readonly verifiedOnlyFiles: boolean;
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
