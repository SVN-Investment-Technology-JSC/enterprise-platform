import type { ChatConversationView, ChatMessagePage, ChatMessageView, UpdateChatConversationRequest } from '@enterprise-platform/contracts-chat';
import type { SetConnectCrmLinkBody } from './connect-crm.js';
import type { ConnectErpCard } from './connect-erp-card.js';

/**
 * ERP Connect: hợp đồng giữa web/mobile và API của kênh chat với khách hàng (docs/svn-connect.md).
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
  /** Xem MỌI khách, kể cả khách riêng tư của người khác (cấp cho quản trị cấp cao). */
  customerViewAll: 'connect.customer.view_all',
  /** Nhắn riêng với khách ngoài phạm vi của mình (tìm được trong danh bạ khách); người phụ trách được báo. */
  customerMessage: 'connect.customer.message',
  /** Quản lý Hộp thư chung: thấy và nhận khách chưa có người phụ trách (vào bằng QR/link chung). */
  inboxShared: 'connect.inbox.shared',
  /** Kiểm duyệt (NĐ 147/2024): gỡ tin của khách, khoá / mở khoá tài khoản khách (bắt nhập lý do), xem nhật ký truy cập và nhật ký kiểm duyệt. */
  moderate: 'connect.moderate',
} as const;

/** Khu vực phạm vi xem theo nhánh sơ đồ tổ chức (danh mục `data_scope_grants`): xem khách của nhân viên trong nhánh khi khách ở mức chia sẻ "Phòng ban" trở lên. */
export const CONNECT_DATA_SCOPE_AREA = 'connect.customer';
export const CONNECT_DATA_SCOPE = {
  module: 'connect',
  label: 'Khách hàng (ERP Connect)',
  areas: [
    {
      key: CONNECT_DATA_SCOPE_AREA,
      label: 'Khách hàng',
      description: 'Khách do nhân viên trong nhánh phụ trách và để mức chia sẻ "Phòng ban" hoặc "Toàn công ty"; khách "Riêng tư" vẫn chỉ hiện cho người phụ trách và người được giao; chỉ xem',
    },
  ],
} as const;

/** Mức chia sẻ NỘI BỘ của khách; không bao giờ có trong DTO của khách. */
export type ShareLevel = 'private' | 'unit' | 'company';
export const SHARE_LEVELS: readonly ShareLevel[] = ['private', 'unit', 'company'];

/** Sự kiện outbox. Không đổi tên sau khi đã phát. */
export const CONNECT_MESSAGE_SENT_EVENT = 'connect.message.sent';
export const CONNECT_CONVERSATION_ASSIGNED_EVENT = 'connect.conversation.assigned';
export const CONNECT_CONVERSATION_CHANGED_EVENT = 'connect.conversation.changed';
export const CONNECT_CUSTOMER_REGISTERED_EVENT = 'connect.customer.registered';
/** Cấp quyền vào khách: giao trao đổi, mời đồng nghiệp, nhắn riêng từ nhóm. Người nhận do bên phát tính sẵn (`recipientUserIds`). */
/** Thông báo cho KHÁCH không phải tin chat: được thêm vào nhóm, bình chọn mới... (`kind`), kèm chữ ngắn dựng sẵn. */
export const CONNECT_NOTICE_EVENT = 'connect.notice';
export interface ConnectNoticePayload {
  readonly conversationId: string;
  /** `event`: nhắc/tạo sự kiện nhóm; `invite`: được duyệt vào doanh nghiệp (phần W3); `reminder`: nhắc hẹn trong chat đến giờ (29/12). */
  readonly kind: 'added' | 'poll' | 'event' | 'invite' | 'reminder';
  readonly actorName: string;
  readonly groupTitle: string | null;
  readonly text: string;
  readonly customerRecipientIds: readonly string[];
  /** Worker đặt khi doanh nghiệp bật "Ẩn nội dung trong thông báo đẩy" (không có trong outbox). */
  readonly hidePreview?: boolean;
}
export const CONNECT_ACCESS_GRANTED_EVENT = 'connect.access.granted';
export interface ConnectAccessGrantedPayload {
  readonly conversationId: string;
  readonly customerName: string;
  readonly kind: 'share' | 'invite' | 'dm';
  readonly actorUserId: string;
  readonly actorName: string;
  readonly note: string | null;
  readonly recipientUserIds: readonly string[];
  readonly deepLink: string;
}
export const CONNECT_EVENT_TYPES = [
  CONNECT_NOTICE_EVENT,
  CONNECT_ACCESS_GRANTED_EVENT,
  CONNECT_MESSAGE_SENT_EVENT,
  CONNECT_CONVERSATION_ASSIGNED_EVENT,
  CONNECT_CONVERSATION_CHANGED_EVENT,
  CONNECT_CUSTOMER_REGISTERED_EVENT,
] as const;

/** Tín hiệu realtime tới KHÁCH (chỉ mang id; khách gọi lại API để lấy dữ liệu). */
export const CONNECT_CUSTOMER_SIGNAL_EVENT = 'connect.customer.changed';
export const CONNECT_STAFF_SIGNAL_EVENT = 'connect.staff.changed';
export const CONNECT_TYPING_EVENT = 'connect.typing';

/**
 * `data` của bao thư `connect.typing` (socket). Gửi lên: `socket.emit('connect.typing', { conversationId })` (khách hoặc nhân viên, tối đa một lần mỗi 2 giây; máy chủ
 * lấy người gõ từ phiên của socket, không từ nội dung). Nhận về: chỉ người trong đúng hội thoại đó (api kiểm), không nhận lại tín hiệu của chính mình. Không có tín hiệu
 * "ngừng gõ": giao diện tự tắt sau vài giây (hoặc khi có tin mới của người đó).
 */
export interface ConnectTypingSignal {
  readonly conversationId: string;
  /** Ai đang gõ. Thiếu (máy chủ cũ) = khách. */
  readonly actorType?: 'customer' | 'staff';
  /** Id người gõ (cùng không gian với `senderId` của tin). Null khi nhân viên gõ mà khách chưa được biết nhân viên đó (chưa nhắn trong hội thoại 1-1, không phải người phụ trách): khách chỉ hiện "đang soạn tin". */
  readonly actorId?: string | null;
  /** Giữ cho bản cũ: id khách khi khách gõ; null khi nhân viên gõ. */
  readonly customerId: string | null;
  /** Tên người gõ (rỗng khi không được lộ hoặc khi khách gõ ở bản cũ: tra tên qua `people`). */
  readonly name: string;
  readonly typing: true;
}

export type ConnectChange = 'message' | 'read' | 'members' | 'conversation' | 'assignment';

/**
 * Tín hiệu `connect.customer.changed` (tới khách) / `connect.staff.changed` (tới nhân viên). Nhân viên THẤY ĐƯỢC hội thoại nhận qua phòng riêng, kèm mã hội thoại;
 * bản dự phòng tới cả công ty (khi máy chủ không tính được người thấy) có `conversationId: ''` và chỉ báo "tải lại".
 */
export interface ConnectSignal {
  readonly conversationId: string;
  readonly messageId: string | null;
  readonly change: ConnectChange;
  readonly actorType: 'staff' | 'customer' | 'system';
  /** Khách: chỉ mã khách. Nhân viên thấy được hội thoại: cả mã nhân viên (vd. ai vừa đọc). */
  readonly actorId: string | null;
  /** Chỉ ở tín hiệu tin mới tới NHÂN VIÊN thấy được hội thoại: đủ để cập nhật dòng danh sách tại chỗ. Vắng (tin hệ thống, thẻ cuộc gọi...) = tải lại. */
  readonly preview?: ConnectSignalPreview;
  /**
   * Chỉ ở tín hiệu tin mới tới NHÂN VIÊN: người nhận tín hiệu này ĐƯỢC BÁO tin đó (cùng người nhận với thông báo đẩy: phụ trách, thành viên, được giao, Hộp thư chung khi
   * chưa ai nhận, người đã đổ chuông; bỏ người tắt thông báo trừ khi được @nhắc). `call` = thẻ cuộc gọi nhỡ. Web dùng để báo cả tin không làm tăng số "Của tôi"
   * (hội thoại ở "Chờ nhận", cuộc gọi nhỡ). Vắng = không báo (hoặc máy chủ cũ).
   */
  readonly alert?: 'message' | 'call';
}

/** Dòng xem trước của tin mới trong tín hiệu tới nhân viên (cùng chữ với cột xem trước của hội thoại). */
export interface ConnectSignalPreview {
  readonly excerpt: string;
  readonly senderType: 'staff' | 'customer';
  readonly senderId: string | null;
  readonly hasAttachments: boolean;
  /** Lúc gửi (ISO). */
  readonly at: string;
  /** Tin có @nhắc người nhận tín hiệu này. */
  readonly mentionsMe: boolean;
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
  /** Người được @nhắc tên trong tin (đã kiểm là thành viên). */
  readonly mentionedIds?: readonly string[];
  /** Nhân viên nhận tin (phụ trách hoặc thành viên nhóm, không gồm người gửi). */
  readonly staffRecipientIds: readonly string[];
  /** Không ai phụ trách: báo mọi người có các quyền này. */
  readonly recipientPermissions: readonly string[];
  readonly deepLink: string;
  /** Chữ xem trước của danh sách khi khác `excerpt` (tin tự xoá: "Tin nhắn tự xoá", không lộ nội dung ở danh sách). Vắng = `excerpt`. */
  readonly listPreview?: string;
  /** `call`: thẻ cuộc gọi NHỠ (gọi thoại/video với khách). Thông báo nhân viên dùng tiêu đề "Cuộc gọi nhỡ từ <khách>". Vắng = tin thường. */
  readonly messageKind?: 'call';
  /** Worker đặt khi doanh nghiệp bật "Ẩn nội dung trong thông báo đẩy" (không có trong outbox). */
  readonly hidePreview?: boolean;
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

/** Ứng dụng di động của hệ thống (tên và liên kết cửa hàng lấy từ cấu hình, không viết cứng trong mã). */
export interface ConnectAppLinks {
  readonly name: string;
  readonly iosUrl: string | null;
  readonly androidUrl: string | null;
  /** Mã gói Android để mở thẳng ứng dụng (cấu hình CONNECT_ANDROID_PACKAGE); null = chỉ hiện nút cửa hàng. */
  readonly androidPackage: string | null;
}

/** `GET auth/options`: tuỳ chọn đăng nhập chung, không cần mã doanh nghiệp. */
export interface ConnectLoginOptionsInfo {
  /** Kênh nhận mã OTP đang bật (Zalo OA đã cấu hình đủ và bật). */
  readonly channels: { readonly zalo: boolean };
  /** Khoá site captcha của web; null = máy chủ không bật captcha. App di động không giải được captcha nên đi đường hạn mức chặt hơn. */
  readonly captchaSiteKey: string | null;
}

/**
 * Giao diện của doanh nghiệp cho phía khách: CHÍNH cấu hình "Giao diện" của công ty trong ERP (bảng `core_schema.ui_theme`, cùng nguồn màn nhân viên), đã dựng sẵn
 * như `uiThemeCss()` của contracts-identity: chỉ các biến công ty đã đổi (`--ept-accent`, `--ept-primary-50…950`, `--ept-primary-contrast`, `--ept-info-*`, `--ept-bg`,
 * `--ept-text-sub`, `--ept-neutral-*`, `--font-sans`…), tệp font cần nạp và cờ `data-ep-*`. Biến vắng = giữ mặc định ERP (accent vàng #ffc90a, info #2563eb…).
 * Công ty chưa đổi gì (hoặc đọc lỗi) → `{ vars: {}, fonts: [], flags: [] }`. Web áp lên gốc vỏ cổng khách; app đọc `vars['--ept-…']`.
 */
export interface ConnectPortalTheme {
  readonly vars: Readonly<Record<string, string>>;
  readonly fonts: readonly string[];
  readonly flags: readonly string[];
}

export interface ConnectPortalInfo {
  readonly app: ConnectAppLinks;
  readonly tenantCode: string;
  readonly tenantName: string;
  readonly logoUrl: string | null;
  /** Giao diện của doanh nghiệp (xem `ConnectPortalTheme`); máy chủ cũ chưa có trường này thì client dùng mặc định ERP. */
  readonly theme?: ConnectPortalTheme;
  /** Kênh nhận mã đang bật; giao diện chỉ hiện ô email khi `email` bật và Zalo chưa bật. */
  readonly channels: { readonly zalo: boolean };
  /** `inviteeName`: tên điền sẵn của lời mời cá nhân. */
  readonly invitation: {
    /** `colleague`: khách mời người cùng công ty (phần W3, màn 5). */
    readonly kind: 'tenant' | 'group' | 'colleague';
    readonly label: string;
    readonly inviteeName?: string | null;
    /** Khách đã được nhân viên tạo trước: có tin viết sẵn đang chờ. */
    readonly prepared?: boolean;
    /** Tên nhân viên mời (người phụ trách của lời mời cá nhân); link chung/QR công ty thì null. Trang mời hiện "<tên> mời bạn trò chuyện". */
    readonly inviterName?: string | null;
    /** Hạn của lời mời (ISO) và số lượt tối đa (null = không giới hạn): trang mời hiện "hết hạn sau N ngày, dùng 1 lần" (mẫu màn 1). */
    readonly expiresAt?: string;
    readonly maxUses?: number | null;
    /** Mã mời gõ tay của lời mời này (mẫu màn 1 "Nhập mã mời: ABC-7K2Q"); null khi lời mời không có mã ngắn. */
    readonly shortCode?: string | null;
    /** Khách hàng CRM gắn sẵn với lời mời, dạng "KH0123 – Cty Minh Phát" (mẫu màn 1); null/vắng khi lời mời không gắn CRM. */
    readonly crmCustomerLabel?: string | null;
    /** Ai tạo lời mời: nhân viên (mặc định) hay khách (mời đồng nghiệp / link nhóm do khách tạo). */
    readonly inviterKind?: 'staff' | 'customer';
    /** Vào xong phải chờ duyệt (lời mời đồng nghiệp bật "Duyệt trước khi vào", hoặc link nhóm cần duyệt). */
    readonly requireApproval?: boolean;
    /** Lời mời cá nhân gắn sẵn số điện thoại (dạng che): bước "Xác nhận số điện thoại" điền sẵn, khách không đổi được. */
    readonly phoneMasked?: string | null;
  } | null;
}

/** Xin mã OTP đăng nhập. `tenantCode` (và `invitationCode`) chỉ cần khi đăng ký lần đầu qua lời mời hoặc khi muốn tính mã vào hạn mức của một doanh nghiệp. */
export interface RequestOtpBody {
  /** Bỏ trống khi lời mời (`invitationCode`) gắn sẵn số: mã gửi tới đúng số của lời mời. */
  readonly phone?: string;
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
  readonly kind: 'tenant' | 'group' | 'colleague';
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
  /** Lối vào để lưu vết người mời: quét QR (`?v=qr`), mở link, gõ mã. Thiếu = link. */
  readonly via?: 'link' | 'qr' | 'code';
}

export interface RequestIdentityOtpBody {
  readonly phone?: string;
}

/**
 * ĐÃ BỎ (24/12): `guest/start` luôn trả 403 `account_required` — khách vào bằng link phải xác nhận số + đặt/nhập mật khẩu (`account/invite/*`, `account/register`).
 * Giữ kiểu để app cũ biên dịch được.
 */
export interface StartGuestBody {
  readonly tenantCode: string;
  readonly invitationCode: string;
  readonly displayName?: string;
  readonly captchaToken?: string;
  readonly platform?: 'web' | 'android' | 'ios';
  /** Lối vào để lưu vết người mời: quét QR (`?v=qr`), mở link, gõ mã. Thiếu = link. */
  readonly via?: 'link' | 'qr' | 'code';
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
  /** 1-1: tên gợi nhớ CHỈ người xem đặt và thấy (nhân viên đặt cho khách, khách đặt cho cuộc trò chuyện); giao diện hiện `alias ?? title`. */
  readonly alias?: string | null;
  /** Nhóm đã giải tán (ISO): còn xem lịch sử, không ai gửi tin được nữa; null/vắng là còn hoạt động. */
  readonly dissolvedAt?: string | null;
  /** Hội thoại/nhóm gắn với một đơn hàng CRM (mẫu màn 6 "Gắn với đơn", màn 28 "chat riêng của đơn"); cột `conversations.crm_order_id` (0071). */
  readonly linkedOrder?: { readonly id: string; readonly code: string | null } | null;
  /** "Kênh chính" (mẫu màn 3): hội thoại 1-1 chính của khách với doanh nghiệp (không phải 1-1 riêng với một nhân viên, không phải nhóm). */
  readonly isMainChannel?: boolean;
}

export interface ConnectMessageView extends ChatMessageView {
  readonly senderType: 'staff' | 'customer' | 'system';
  readonly senderName: string;
  readonly seq: number;
  /** Tin `kind: 'erp_card'`: thẻ nghiệp vụ ERP (xem `connect-erp-card.ts`). */
  readonly erpCard?: ConnectErpCard | null;
  /** Tin khách gửi khi bật "Tự xoá tin nhắn sau…": hạn (ISO); null/vắng = không tự xoá (`connect-settings.ts`). */
  readonly expiresAt?: string | null;
  /** Tin đã quá hạn tự xoá: nội dung, tệp, cảm xúc đã bỏ, `body` là "Tin đã tự xoá" (chỉ nhân viên còn thấy dòng này; khách không nhận tin này). */
  readonly autoDeleted?: boolean;
  /** Người xem đã lưu tin này ("⭐ Lưu tin nhắn", xem `connect-message-actions.ts`); vắng = chưa lưu / máy chủ cũ. */
  readonly saved?: boolean;
  /** Tin đã bị quản trị gỡ (`isDeleted` cũng true): hiện `CONNECT_MODERATED_TEXT` thay cho "đã thu hồi". Bản gốc chỉ ở nhật ký kiểm duyệt. */
  readonly moderated?: boolean;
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
  /** iPhone (`kind: 'fcm'`, `platform: 'ios'`): token VoIP PushKit (hex) để đổ chuông cuộc gọi khi app tắt hẳn. */
  readonly voipToken?: string;
  /** Bản Debug Xcode: token VoIP thuộc môi trường sandbox của APNs. */
  readonly apnsSandbox?: boolean;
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
  /** Khách nhân viên tạo trước và CHƯA mở link lần nào ("chờ tham gia"). */
  readonly pending: boolean;
  /** Khả năng liên lạc: nhân viên biết tin nhắn có tới được khách khi khách không mở trang hay không. */
  readonly reach: CustomerReach;
  /** NỘI BỘ (chỉ nhân viên): mức chia sẻ và người phụ trách. Khách không bao giờ nhận hai trường này. */
  readonly shareLevel: ShareLevel;
  readonly ownerUserId: string | null;
  readonly ownerName: string | null;
  /** Nhân viên đang xem có quyền chỉnh/giao khách này (người phụ trách, người quản lý hộp thư, người xem tất cả). */
  readonly canShare: boolean;
  /** Link cá nhân còn hiệu lực của khách: chưa dùng / đã dùng (gắn thiết bị đầu tiên, `device` là mô tả thiết bị) / không có. Chỉ nhân viên thấy. */
  readonly link: { readonly state: 'unused' | 'used' | 'none'; readonly device: string | null };
  readonly createdAt: string;
  readonly lastSeenAt: string | null;
  /** Khách đã đặt mật khẩu đăng nhập (số điện thoại + mật khẩu) ở doanh nghiệp này chưa. Vắng = máy chủ cũ / khách ngoài phạm vi. */
  readonly hasPassword?: boolean;
}

/** Một lượt giao trao đổi đang hiệu lực (nhân viên hoặc cả đơn vị được cấp quyền vào khách). */
export interface CustomerShare {
  readonly id: string;
  readonly granteeType: 'user' | 'unit';
  readonly granteeId: string;
  readonly granteeName: string;
  readonly note: string | null;
  readonly expiresAt: string | null;
  readonly createdBy: string | null;
  readonly createdByName: string | null;
  readonly createdAt: string;
}

/** "Giao trao đổi": MỘT lời gọi, đồng nghiệp có quyền ngay (không bước chấp nhận). */
export interface ShareCustomerBody {
  readonly userIds?: readonly string[];
  readonly unitIds?: readonly string[];
  readonly note?: string;
  /** Không điền = không hạn. */
  readonly expiresInHours?: number;
}

/** "Mời đồng nghiệp vào hội thoại": thêm làm thành viên hội thoại riêng với khách (thấy lịch sử, nhắn được). */
export interface InviteColleaguesBody {
  readonly userIds: readonly string[];
  readonly note?: string;
}

export interface ChangeShareLevelBody {
  readonly level: ShareLevel;
}

export interface ConnectScopeSettings {
  readonly defaultShareLevel: ShareLevel;
  readonly ownersMayChangeShare: boolean;
  readonly allowGroupDm: boolean;
  readonly notifyOwnerOnDm: boolean;
  /** Thông báo đẩy cho khách có kèm đoạn xem trước nội dung (khách tự tắt được). */
  readonly customerPushPreview: boolean;
  /** Số tin Zalo "có tin nhắn mới" tối đa mỗi ngày của công ty (0 = không gửi). */
  readonly zaloNoticeDailyMax: number;
  /** Tin chào tự động: gửi MỘT lần khi khách vào lần đầu (tên người gửi là người phụ trách; khách vào bằng QR công ty thì là tên công ty). Migration core 0066. */
  readonly welcomeEnabled: boolean;
  readonly welcomeMessage: string;
  /** Cho khách dùng "Tự xoá tin nhắn sau…" (mẫu màn 11). Migration core 0073; vắng = cho phép. */
  readonly customerAutoDeleteAllowed?: boolean;
  /** Cho khách "Xuất cuộc trò chuyện (PDF)". Migration core 0073; vắng = cho phép. */
  readonly customerExportAllowed?: boolean;
  /**
   * "Hạn link mời": hạn (giờ) của link cá nhân gửi khách (Mời khách, Gửi lại link) và link vào lại; `null` = không hết hạn (mặc định, khỏi phải gửi lại link cho khách).
   * Chỉ nhận `null` hoặc một giá trị trong `CONNECT_INVITE_EXPIRY_HOURS_OPTIONS` (48 | 168 | 720). Migration core 0083; vắng = null. Cùng tên với ứng dụng di động.
   */
  readonly inviteExpiryHours?: number | null;
}

/** Các mức "Hạn link mời" có hạn của công ty (giờ): 48 giờ, 7 ngày, 30 ngày; ngoài ra là `null` = không hết hạn. */
export const CONNECT_INVITE_EXPIRY_HOURS_OPTIONS: readonly number[] = [48, 168, 720];

/** Link coi là "không hết hạn" khi hạn xa hơn mốc này (máy chủ đặt 100 năm vì cột `expires_at` bắt buộc có giá trị). */
export const CONNECT_LINK_NO_EXPIRY_AFTER_MS = 10 * 365 * 24 * 3_600_000;

/** `true` khi link không có hạn (vắng hạn — máy chủ cũ không trả — cũng coi như không hiện hạn). */
export function connectLinkNeverExpires(expiresAt: string | null | undefined, now = Date.now()): boolean {
  if (!expiresAt) return true;
  const at = new Date(expiresAt).getTime();
  return !Number.isFinite(at) || at - now > CONNECT_LINK_NO_EXPIRY_AFTER_MS;
}

/** Tab của màn "Khách hàng" (nhân viên). Trạng thái hiển thị: Chờ nhận = chưa ai phụ trách; Đang xử lý = có người phụ trách; Đã xong = `resolved`. */
export type InboxTab = 'mine' | 'waiting' | 'all' | 'done';
export const INBOX_TABS: readonly InboxTab[] = ['mine', 'waiting', 'all', 'done'];

/** Số hội thoại theo tab (huy hiệu "Chờ nhận (n)"), đã lọc theo phạm vi của người xem. */
export interface ConnectInboxCounts {
  readonly mine: number;
  readonly waiting: number;
}

/** Trạng thái hiển thị của một hội thoại riêng với khách (suy từ `status` và `assignedUserId`). */
export type InboxState = 'waiting' | 'active' | 'done';
export function inboxState(conversation: { readonly status: ConversationStatus; readonly assignedUserId: string | null; readonly kind?: string }): InboxState {
  if (conversation.status === 'resolved') return 'done';
  if (conversation.kind === 'direct' && !conversation.assignedUserId) return 'waiting';
  return 'active';
}

/** QR CÔNG TY cố định (link chung, in danh thiếp/website): ai quét cũng vào mục "Chờ nhận". Chỉ quản trị xem/đổi. */
export interface ConnectCompanyLink {
  /** Đường dẫn `/<mã-dn>/chung/<mã>` (ghép với `portalOrigin`). */
  readonly path: string;
  readonly createdAt: string;
  /** Mã mời gõ tay (vd. `ABC-7K2Q`, `connect-account.ts`) mở cùng lời mời này; null khi máy chủ chưa cấp được (chưa chạy migration 0072/platform 0036). */
  readonly shortCode?: string | null;
}

/** Kênh còn dùng được để báo tin mới cho khách (thiết bị đã đăng ký và khách chưa tắt kênh đó). */
export interface CustomerReach {
  readonly app: boolean;
  readonly browser: boolean;
  /** Đã xác minh số điện thoại (và khách không tắt Zalo). Gửi thật chỉ khi Zalo OA cấu hình. */
  readonly zalo: boolean;
  readonly joined: boolean;
  readonly lastSeenAt: string | null;
}

/** Tuỳ chọn nhận thông báo của khách; thiếu khoá = bật. */
export interface CustomerNotifyPrefs {
  readonly browser: boolean;
  readonly app: boolean;
  readonly zalo: boolean;
  /** Hiện đoạn xem trước nội dung trong thông báo (tắt: chỉ "Bạn có tin nhắn mới"). */
  readonly preview: boolean;
}

/** Nhân viên tạo khách TRƯỚC khi khách vào: tạo tài khoản "chờ tham gia" + hội thoại + link cá nhân; có thể viết sẵn tin đầu tiên và thêm vào nhóm. */
export interface CreateCustomerBody {
  readonly displayName: string;
  readonly phone?: string;
  readonly firstMessage?: string;
  readonly assignedUserId?: string;
  readonly groupIds?: readonly string[];
  readonly expiresInHours?: number;
}

export interface CreateCustomerResponse {
  readonly customer: StaffCustomer;
  readonly conversationId: string;
  /** Link cá nhân (mã gốc chỉ trả một lần). */
  readonly code: string;
  readonly path: string;
  /** Mã mời gõ tay (vd. `ABC-7K2Q`, `connect-account.ts`) mở cùng lời mời này; null khi máy chủ chưa cấp được (chưa chạy migration 0072/platform 0036). */
  readonly shortCode?: string | null;
  /** Hạn của link (ISO); không hết hạn thì là mốc rất xa (`connectLinkNeverExpires`). */
  readonly expiresAt?: string;
}

export interface ResendLinkResponse {
  readonly code: string;
  readonly path: string;
  /** Mã mời gõ tay (vd. `ABC-7K2Q`, `connect-account.ts`) mở cùng lời mời này; null khi máy chủ chưa cấp được (chưa chạy migration 0072/platform 0036). */
  readonly shortCode?: string | null;
  /** Hạn của link mới (ISO); không hết hạn thì là mốc rất xa (`connectLinkNeverExpires`). */
  readonly expiresAt?: string;
}

/**
 * "Cấp lại link vào" (`POST platform/v1/connect/customers/:id/reentry-link`, body `{ sendZalo?: boolean }`): link dùng MỘT lần, hạn theo "Hạn link mời" (mặc định không hết hạn), đưa thiết bị vào lại
 * đúng tài khoản khách đã có (kể cả khách đã xác minh số). Cùng dạng link mời `/<mã-dn>/moi/<mã>` nên ứng dụng và cổng web mở như link mời. Cấp link mới thì link cũ chưa dùng hết hiệu lực.
 */
export interface ReentryLinkResponse {
  readonly code: string;
  /** `/<mã-dn>/moi/<mã>` (ghép với `portalOrigin`). Mã gốc chỉ trả đúng một lần ở đây. */
  readonly path: string;
  /** Hạn của link (ISO); không hết hạn thì là mốc rất xa (`connectLinkNeverExpires`). */
  readonly expiresAt: string;
  /** Đã gửi qua Zalo OA hay chưa (chỉ khi yêu cầu `sendZalo`). */
  readonly zalo: QuickInviteZalo;
  /** Mã mời gõ tay (vd. `ABC-7K2Q`, `connect-account.ts`) mở cùng lời mời này; null khi máy chủ chưa cấp được (chưa chạy migration 0072/platform 0036). */
  readonly shortCode?: string | null;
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
  /** `colleague`: khách mời người cùng công ty (phần W3). */
  readonly kind: 'tenant' | 'group' | 'colleague';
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
  /** Người tạo là nhân viên (mặc định) hay khách (phần W3). Vắng = máy chủ cũ (nhân viên). */
  readonly createdByType?: 'staff' | 'customer';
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
  /** Gắn sẵn khách hàng/người liên hệ CRM (mẫu màn 1): người vào bằng lời mời được gắn vào khách CRM này với các quyền cổng đã chọn (cần `connect.crm.link`). */
  readonly crm?: SetConnectCrmLinkBody;
}

/** Mã mời GỐC chỉ trả đúng một lần, ngay lúc tạo. */
export interface CreateInvitationResponse {
  readonly invitation: StaffInvitation;
  readonly code: string;
  readonly path: string;
  /** Mã mời gõ tay (vd. `ABC-7K2Q`, `connect-account.ts`) mở cùng lời mời này; null khi máy chủ chưa cấp được (chưa chạy migration 0072/platform 0036). */
  readonly shortCode?: string | null;
}

/**
 * "Mời khách nhanh" ngay ở khung chat của nhân viên (quyền `connect.invite.manage`): nhập SĐT (và tên nếu biết) → hệ thống tạo khách "chờ tham gia" do chính người mời
 * phụ trách + link cá nhân. Cần SĐT hoặc tên. SĐT đã là khách thì không tạo trùng (xem `QuickInviteResponse.outcome`).
 */
export interface QuickInviteBody {
  readonly phone?: string;
  readonly displayName?: string;
  /** "Mời khách" gắn với khách hàng CRM (mẫu màn 1, 7): lưu trên lời mời và tài khoản khách; cần `connect.crm.link`. */
  readonly crm?: SetConnectCrmLinkBody;
}

/** Zalo tự gửi lời mời tới SĐT của khách: `sent` đã gửi, `off` chưa bật (OA chưa cấu hình mẫu lời mời, hoặc không có SĐT), `failed` gửi lỗi (vẫn còn link để gửi cách khác). */
export type QuickInviteZalo = 'sent' | 'off' | 'failed';

export interface QuickInviteResponse {
  /**
   * `created`: khách mới; `relinked`: SĐT đã có (khách chưa vào) nên cấp link mới, link cũ hết hiệu lực; `reentry`: khách đã vào rồi: mở trò chuyện là nhắn được, kèm link
   * "vào lại" dùng một lần cho khách mất phiên/đổi máy, không tự gửi Zalo; `existing`: bản máy chủ cũ (không có link).
   */
  readonly outcome: 'created' | 'relinked' | 'reentry' | 'existing';
  readonly conversationId: string;
  readonly conversation: StaffConversation;
  /** Đường dẫn link cá nhân `/<mã-dn>/moi/<mã>` (ghép với `portalOrigin`), kể cả link vào lại (`reentry`); null khi `existing`. Mã gốc chỉ trả đúng một lần ở đây. */
  readonly path: string | null;
  readonly zalo: QuickInviteZalo;
  /** Mã mời gõ tay (vd. `ABC-7K2Q`, `connect-account.ts`) mở cùng lời mời này; null khi máy chủ chưa cấp được (chưa chạy migration 0072/platform 0036). */
  readonly shortCode?: string | null;
  /** Hạn của link vừa cấp (ISO); không hết hạn thì là mốc rất xa (`connectLinkNeverExpires`); null khi không có link. */
  readonly expiresAt?: string | null;
}

/** Số hội thoại khách tối đa hiện trong danh sách chat nội bộ của một nhân viên (mới nhất trước). */
export const CONNECT_CHAT_LIST_LIMIT = 100;

export interface ConnectStaffCapabilities {
  readonly enabled: boolean;
  /**
   * Chat với khách CỦA MÌNH ngay trong danh sách chat nội bộ (khách mình mời/phụ trách, hội thoại mình là thành viên, khách được giao đích danh).
   * Có khi giữ `connect.inbox.view` HOẶC `connect.invite.manage`; người chỉ có quyền mời thì phạm vi chỉ gồm khách của mình (không thấy khách "Toàn công ty"/"Phòng ban"/Chờ nhận).
   */
  readonly canChat: boolean;
  /** Mở được màn "Khách hàng" đầy đủ (tab Chờ nhận, Tất cả...): quyền `connect.inbox.view`. */
  readonly canView: boolean;
  readonly canManage: boolean;
  readonly canInvite: boolean;
  readonly canManageGroups: boolean;
  /** Xem được mọi khách (quyền xem tất cả hoặc quản trị). */
  readonly canViewAll: boolean;
  /** Được nhắn riêng với khách ngoài phạm vi (tìm trong danh bạ khách). */
  readonly canMessageAnyCustomer: boolean;
  readonly canManageSharedInbox: boolean;
  /** Được đổi cấu hình Connect của công ty (quản trị). */
  readonly canConfigure: boolean;
  /** Kiểm duyệt (`connect.moderate`): gỡ tin khách, khoá / mở khoá tài khoản khách, xem nhật ký truy cập và kiểm duyệt. Vắng (máy chủ cũ) = không. */
  readonly canModerate?: boolean;
  /** Được "Đổi mã" QR công ty (thu hồi QR đã in): quản trị. Vắng (máy chủ cũ) thì dựa vào `canConfigure`. Xem QR công ty thì ai mời được khách cũng xem được. */
  readonly canRotateCompanyLink?: boolean;
  /** Gửi link mời qua Zalo (OA đã cấu hình và có mẫu lời mời). */
  readonly canSendZalo: boolean;
  /** Gọi/họp với khách bằng link họp khách (cần tính năng họp bằng link của công ty). */
  readonly canCall: boolean;
  /** Địa chỉ cổng khách (cấu hình bằng CONNECT_PORTAL_ORIGIN); null khi chưa cấu hình. */
  readonly portalOrigin: string | null;
  readonly app: ConnectAppLinks;
  readonly tenantName: string;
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
  /** Mẫu ZNS "Bạn có tin nhắn mới" và lời mời vào chat (trống = chưa bật). */
  readonly notifyTemplateId: string;
  readonly notifyParamName: string;
  readonly inviteTemplateId: string;
  readonly inviteNameParam: string;
  readonly inviteLinkParam: string;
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
  readonly notifyTemplateId?: string;
  readonly notifyParamName?: string;
  readonly inviteTemplateId?: string;
  readonly inviteNameParam?: string;
  readonly inviteLinkParam?: string;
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

/* ------------------------- Ngang bằng chat nội bộ (đợt 23/12) ------------------------- */

/**
 * `systemEvent.type` của tin hệ thống khi trưởng nhóm giải tán nhóm (tin `kind: 'system'`, người gửi là trưởng nhóm, `body` = "<tên> đã giải tán nhóm").
 * Không nằm trong `ChatSystemEvent` của chat nội bộ: giao diện gặp loại này thì hiện `body` (hoặc câu riêng).
 */
export const CONNECT_GROUP_DISSOLVED_SYSTEM_EVENT = 'group.dissolved';

/** Độ dài tối đa tên gợi nhớ (bằng chat nội bộ `CHAT_ALIAS_MAX_LENGTH`). */
export const CONNECT_ALIAS_MAX_LENGTH = 60;

/**
 * PATCH `chat/conversations/:id` (nhân viên `/api/platform/v1/connect/…` và khách `/api/connect/v1/…`): như chat nội bộ
 * (tắt thông báo có hạn, ghim, đánh dấu chưa đọc, ẩn) cộng tên gợi nhớ riêng của người xem.
 */
export interface UpdateConnectConversationRequest extends UpdateChatConversationRequest {
  /** Chỉ hội thoại 1-1: tên gợi nhớ chỉ người đặt thấy (≤ `CONNECT_ALIAS_MAX_LENGTH`); null hoặc chuỗi rỗng là xoá. */
  readonly alias?: string | null;
}

/* ------------------------- Đăng nhập khách bằng số điện thoại + mật khẩu ------------------------- */

/*
 * Các kiểu `CustomerPassword*`/`SetCustomerPasswordBody`/`CustomerHandoffBody` dưới đây là của bản nháp "mật khẩu theo từng doanh nghiệp" (sáng 23/12, CHƯA deploy).
 * Máy chủ KHÔNG còn route `auth/password`, `auth/handoff`, `me/password`: dùng tài khoản chung `account/*` (`connect-account.ts`, `connect-account-auth.ts`).
 * Giữ kiểu để nhánh khác đang dựa vào vẫn biên dịch; không dùng cho mã mới.
 */

export const CONNECT_PASSWORD_MIN_LENGTH = 8;
export const CONNECT_PASSWORD_MAX_LENGTH = 128;
/** Phiên DOANH NGHIỆP vào bằng link/link vào lại do doanh nghiệp cấp trong khoảng này (phút) được đặt lại mật khẩu tài khoản không cần mật khẩu cũ (`canResetAccountPasswordWithoutCurrent`). */
export const CONNECT_PASSWORD_FRESH_SESSION_MINUTES = 30;

/**
 * Mật khẩu là của TỪNG tài khoản khách trong TỪNG doanh nghiệp (không phải danh tính dùng chung nền tảng): nhân viên doanh nghiệp A cấp lại link vào
 * chỉ đặt lại được mật khẩu ở A, không chạm tới doanh nghiệp khác. Đăng nhập bằng số + mật khẩu tìm qua chỉ mục băm số điện thoại ở nền tảng.
 */
/** GET `/api/connect/v1/me/password` */
/** @deprecated Bản nháp mật khẩu theo doanh nghiệp; dùng `account/*` (connect-account.ts). */
export interface CustomerPasswordStatus {
  readonly hasPassword: boolean;
  /** Số dùng để đăng nhập (dạng chuẩn +84…); null khi chưa đặt. */
  readonly loginPhone: string | null;
  /** Số đang gắn với tài khoản (nhân viên nhập hoặc khách khai), điền sẵn khi đặt lần đầu; null nếu chưa có. */
  readonly suggestedPhone: string | null;
  /** Phiên vừa vào bằng link/QR/ghép máy (≤ `CONNECT_PASSWORD_FRESH_SESSION_MINUTES` phút): đặt mật khẩu mới không cần mật khẩu cũ. */
  readonly canResetWithoutCurrent: boolean;
}

/** PUT `/api/connect/v1/me/password` → `CustomerPasswordStatus` */
/** @deprecated Bản nháp mật khẩu theo doanh nghiệp; dùng `account/*` (connect-account.ts). */
export interface SetCustomerPasswordBody {
  /** Bắt buộc khi chưa có số đăng nhập; gửi số khác để đổi số đăng nhập (không trùng tài khoản khác có mật khẩu trong cùng doanh nghiệp). */
  readonly phone?: string;
  readonly newPassword: string;
  /** Bắt buộc khi đã có mật khẩu và `canResetWithoutCurrent` là false. */
  readonly currentPassword?: string;
}

/** POST `/api/connect/v1/auth/password`: trang đăng nhập ERP, cổng khách và app đều gọi. Sai số hoặc mật khẩu: 401 thông báo chung. */
/** @deprecated Bản nháp mật khẩu theo doanh nghiệp; dùng `account/*` (connect-account.ts). */
export interface CustomerPasswordLoginBody {
  readonly phone: string;
  readonly password: string;
  /** Khi lần trước trả `status: 'choose'`: gửi lại kèm mã doanh nghiệp khách đã chọn. */
  readonly tenantCode?: string;
  /** 'android' | 'ios': token trả trong `session` (app); vắng hoặc 'web': đặt cookie như các lối vào khác. */
  readonly platform?: 'web' | 'android' | 'ios';
  /** Trang đăng nhập ERP (khác tên miền cổng khách): KHÔNG đặt cookie; trả `handoffUrl` (mã dùng một lần ~60 giây ở phần `#`) để cổng khách tự vào. */
  readonly handoff?: boolean;
  readonly captchaToken?: string;
}

/** @deprecated Bản nháp mật khẩu theo doanh nghiệp; dùng `account/*` (connect-account.ts). */
export interface CustomerPasswordTenantChoice {
  readonly tenantCode: string;
  readonly tenantName: string;
}

/** @deprecated Bản nháp mật khẩu theo doanh nghiệp; dùng `account/*` (connect-account.ts). */
export type CustomerPasswordLoginResponse =
  | { readonly status: 'ok'; readonly tenantCode: string; readonly session?: CustomerSessionResponse; readonly handoffUrl?: string }
  | { readonly status: 'choose'; readonly tenants: readonly CustomerPasswordTenantChoice[] };

/** POST `/api/connect/v1/auth/handoff` (cổng khách): đổi mã một lần lấy phiên (đặt cookie) → `CustomerSessionResponse` kèm `tenantCode` trong `profile`. */
/** @deprecated Bản nháp mật khẩu theo doanh nghiệp; dùng `account/*` (connect-account.ts). */
export interface CustomerHandoffBody {
  readonly code: string;
}

/** Dạng nhận ra "số điện thoại" ở ô "Tên đăng nhập" chung (không có '@', 9–15 chữ số, cho phép +, dấu cách, chấm, gạch). */
export function looksLikeCustomerPhone(input: string): boolean {
  const value = input.trim();
  if (!value || value.includes('@')) return false;
  if (!/^\+?[\d\s.\-()]+$/.test(value)) return false;
  const digits = value.replace(/\D/g, '');
  return digits.length >= 9 && digits.length <= 15;
}
