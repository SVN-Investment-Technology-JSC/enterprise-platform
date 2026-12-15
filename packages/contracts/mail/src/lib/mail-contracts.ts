/**
 * Hợp đồng ứng dụng lõi Mail (webmail): web và API dùng chung. Thư không được lưu trong ERP; đọc thẳng từ hộp thư
 * của nhà cung cấp mail hosting qua IMAP/SMTP. Mật khẩu hộp thư không bao giờ có trong bất kỳ kiểu trả ra nào.
 */

/** Cách bảo mật kết nối: `ssl` là TLS ngay từ đầu (IMAP 993, SMTP 465); `starttls` nâng cấp sau khi nối (SMTP 587, IMAP 143). */
export const MAIL_SECURITY_MODES = ['ssl', 'starttls'] as const;
export type MailSecurity = (typeof MAIL_SECURITY_MODES)[number];

export const MAIL_SECURITY_LABELS: Readonly<Record<MailSecurity, string>> = {
  ssl: 'SSL/TLS',
  starttls: 'STARTTLS',
};

export type MailUsernameMode = 'email' | 'local';

export interface MailEndpointSettings {
  readonly host: string;
  readonly port: number;
  readonly security: MailSecurity;
}

/** Cấu hình máy chủ mail của cả tenant (admin nhập). */
export interface MailServerSettings {
  /** Đã có đủ cấu hình để người dùng nối hộp thư. */
  readonly configured: boolean;
  readonly enabled: boolean;
  readonly imap: MailEndpointSettings;
  readonly smtp: MailEndpointSettings;
  /** Tên miền email của công ty, chỉ để gợi ý máy chủ `mail.{tên miền}` và điền sẵn khi người dùng nối hộp thư. */
  readonly emailDomain: string;
  /** Tên máy chủ trong chứng chỉ TLS khi khác tên máy chủ kết nối (hosting dùng chung); để trống là dùng chính tên máy chủ. */
  readonly tlsServername: string;
  /** Bỏ qua kiểm tra chứng chỉ TLS. Mặc định tắt; chỉ bật khi hosting không có chứng chỉ hợp lệ. */
  readonly allowInvalidCertificate: boolean;
  /** Tên đăng nhập hộp thư mặc định: `email` là địa chỉ đầy đủ (phổ biến), `local` là phần trước dấu @. Người dùng vẫn sửa được. */
  readonly usernameMode: MailUsernameMode;
  /** Tổng dung lượng tệp đính kèm tối đa của một thư, MB. */
  readonly maxAttachmentMb: number;
  /** Số hộp thư tối đa mỗi người (giới hạn mềm). */
  readonly maxAccountsPerUser: number;
  /** Cho người dùng nhập máy chủ riêng cho một hộp thư (email khác tên miền hoặc hosting khác). Mặc định tắt: mọi hộp thư dùng máy chủ chung. */
  readonly allowServerOverride: boolean;
  /** Lưu bản sao thư đã gửi vào thư mục Đã gửi. Tắt nếu máy chủ SMTP của hosting đã tự lưu (tránh trùng hai bản). */
  readonly saveSentCopy: boolean;
  readonly updatedAt: string | null;
}

export type SaveMailServerSettingsRequest = Omit<MailServerSettings, 'configured' | 'updatedAt'>;

export interface MailSettingsTestResult {
  readonly imap: MailTestPart;
  readonly smtp: MailTestPart;
}

export interface MailTestPart {
  readonly ok: boolean;
  /** Thông báo tiếng Việt khi lỗi; khi ổn có thể là thông tin ngắn (ví dụ "Kết nối TLS thành công"). */
  readonly message: string;
}

export type MailAccountStatus = 'ok' | 'auth_failed' | 'error';

/** Máy chủ riêng của một hộp thư (chỉ khi quản trị cho phép ghi đè). */
export interface MailAccountServerOverride {
  readonly imap: MailEndpointSettings;
  readonly smtp: MailEndpointSettings;
  readonly tlsServername: string;
  readonly allowInvalidCertificate: boolean;
}

export interface MailAccountInfo {
  readonly id: string;
  readonly email: string;
  readonly username: string;
  readonly displayName: string;
  readonly signature: string;
  /** Màu nhận diện hộp thư (mã #rrggbb). */
  readonly color: string;
  /** Hộp thư mặc định khi soạn thư mới. */
  readonly isDefault: boolean;
  readonly sortOrder: number;
  /** Báo thư mới của hộp thư này. */
  readonly notify: boolean;
  /** Hộp thư dùng máy chủ riêng thay vì máy chủ chung. */
  readonly customServer: boolean;
  readonly status: MailAccountStatus;
  /** Lý do lỗi gần nhất (tiếng Việt), rỗng khi ổn. */
  readonly lastError: string;
  readonly lastCheckedAt: string | null;
}

/** Nối hộp thư của chính mình. `password` chỉ đi một chiều từ trình duyệt lên máy chủ, mã hoá rồi mới ghi. */
export interface ConnectMailAccountRequest {
  /** Sửa hộp thư đã có (đổi mật khẩu, tên, màu...); bỏ trống là thêm hộp thư mới. */
  readonly id?: string;
  readonly email: string;
  /** Để trống thì dùng chính email. */
  readonly username?: string;
  /** Bắt buộc lần đầu; khi nối lại để trống thì giữ mật khẩu cũ. */
  readonly password?: string;
  readonly displayName?: string;
  readonly color?: string;
  /** Chỉ có tác dụng khi quản trị cho phép ghi đè máy chủ. */
  readonly serverOverride?: MailAccountServerOverride | null;
}

/** Cài đặt riêng của một hộp thư (không đụng tới mật khẩu). */
export interface UpdateMailProfileRequest {
  readonly displayName?: string;
  readonly signature?: string;
  readonly color?: string;
  readonly isDefault?: boolean;
  readonly notify?: boolean;
  readonly sortOrder?: number;
}

export interface MailCapabilities {
  readonly canUse: boolean;
  readonly canConfigure: boolean;
}

/**
 * Vì sao Mail chưa dùng được: `schema` chưa chạy migration của tenant, `key` máy chủ chưa có khoá mã hoá,
 * `server` admin chưa cấu hình máy chủ mail, `disabled` admin đã tắt.
 */
export type MailNotReady = 'schema' | 'key' | 'server' | 'disabled';

export interface MailStatus {
  readonly capabilities: MailCapabilities;
  readonly notReady: MailNotReady | null;
  readonly notReadyMessage: string;
  /** Mọi hộp thư của người này (đã sắp theo thứ tự); rỗng là chưa nối hộp thư nào. */
  readonly accounts: readonly MailAccountInfo[];
  /** Email công ty gợi ý khi người dùng nối lần đầu (từ tên miền cấu hình). */
  readonly emailDomain: string;
  readonly usernameMode: MailUsernameMode;
  /** Gợi ý điền sẵn khi nối hộp thư: email ERP của người dùng nếu cùng tên miền công ty; sửa được. */
  readonly suggestedEmail: string;
  readonly suggestedName: string;
  readonly limits: MailLimits;
}

export interface MailLimits {
  readonly maxAttachmentMb: number;
  readonly maxRecipients: number;
  readonly pageSize: number;
  readonly maxAccounts: number;
  readonly allowServerOverride: boolean;
}

export type MailFolderRole = 'inbox' | 'sent' | 'drafts' | 'trash' | 'junk' | 'archive' | 'other';

export interface MailFolder {
  readonly path: string;
  readonly name: string;
  readonly role: MailFolderRole;
  readonly total: number;
  readonly unseen: number;
  readonly delimiter: string;
}

export interface MailAddress {
  readonly name: string;
  readonly address: string;
}

export interface MailListItem {
  readonly uid: number;
  readonly folder: string;
  readonly subject: string;
  readonly from: MailAddress | null;
  readonly to: readonly MailAddress[];
  readonly date: string | null;
  readonly seen: boolean;
  readonly flagged: boolean;
  readonly answered: boolean;
  readonly draft: boolean;
  readonly hasAttachments: boolean;
  /** Danh mục màu (từ khoá IMAP `$label1`..`$label6`, dùng chung với Thunderbird). */
  readonly categories: readonly number[];
  /** Thư đã ghim (từ khoá IMAP `ErpPinned`). */
  readonly pinned: boolean;
  /** Vài dòng đầu nội dung (chỉ khi yêu cầu xem trước). */
  readonly preview?: string;
  readonly size: number;
}

export type MailListFilter = 'all' | 'unread' | 'starred' | 'attachments';

/** Tìm trong: mọi trường, người gửi, người nhận, chủ đề hoặc nội dung. */
export type MailSearchScope = 'all' | 'from' | 'to' | 'subject' | 'body';

export interface MailListQuery {
  readonly folder: string;
  readonly filter?: MailListFilter;
  readonly q?: string;
  readonly scope?: MailSearchScope;
  /** Ngày YYYY-MM-DD: chỉ lấy thư từ ngày này (gồm) tới `before` (không gồm). */
  readonly since?: string;
  readonly before?: string;
  readonly page?: number;
  readonly pageSize?: number;
}

export interface MailListResult {
  readonly accountId: string;
  readonly folder: string;
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  /** Tổng chỉ là ước lượng (ví dụ lọc "có đính kèm" chỉ xét 500 thư mới nhất). */
  readonly approximate?: boolean;
  readonly items: readonly MailListItem[];
}

export interface MailAttachmentInfo {
  /** Mã phần MIME (IMAP part), dùng để tải. */
  readonly part: string;
  readonly filename: string;
  readonly contentType: string;
  readonly size: number;
  /** Ảnh nhúng trong thân thư (cid), không hiện trong danh sách tệp. */
  readonly inline: boolean;
}

export interface MailMessageDetail {
  readonly uid: number;
  readonly folder: string;
  readonly messageId: string;
  readonly subject: string;
  readonly from: MailAddress | null;
  readonly to: readonly MailAddress[];
  readonly cc: readonly MailAddress[];
  readonly replyTo: readonly MailAddress[];
  readonly date: string | null;
  readonly seen: boolean;
  readonly flagged: boolean;
  /** HTML đã làm sạch (không script, form, iframe; liên kết an toàn). Rỗng nếu thư chỉ có văn bản thuần. */
  readonly html: string;
  /** Văn bản thuần (từ thư hoặc suy từ HTML), dùng trích dẫn khi trả lời. */
  readonly text: string;
  /** Số ảnh từ bên ngoài đã bị chặn (theo dõi, quảng cáo); 0 khi không có hoặc đã cho hiện. */
  readonly blockedImages: number;
  readonly attachments: readonly MailAttachmentInfo[];
  readonly references: readonly string[];
  readonly truncated: boolean;
  /** Lời mời họp (đính kèm .ics hoặc phần text/calendar), nếu có. */
  readonly invite?: MailInvite;
  readonly pinned?: boolean;
}

export type MailFlagAction = 'seen' | 'unseen' | 'flag' | 'unflag' | 'pin' | 'unpin';

export interface MailMessageRef {
  readonly folder: string;
  readonly uid: number;
}

export interface MailFlagRequest {
  readonly accountId?: string;
  readonly folder: string;
  readonly uids: readonly number[];
  readonly action: MailFlagAction;
}

/** Gắn hoặc bỏ danh mục màu (1..6) cho thư. */
export interface MailCategoryRequest {
  readonly accountId?: string;
  readonly folder: string;
  readonly uids: readonly number[];
  readonly category: number;
  readonly on: boolean;
}

export interface MailFolderRequest {
  readonly accountId?: string;
  readonly path: string;
  /** Đổi tên: đường dẫn mới. */
  readonly newPath?: string;
}

export interface MailMoveRequest {
  readonly accountId?: string;
  readonly folder: string;
  readonly uids: readonly number[];
  /** Thư mục đích; bỏ trống nghĩa là chuyển vào Thùng rác (xoá hẳn nếu đang ở Thùng rác). */
  readonly target?: string;
}

/** Nội dung soạn thư gửi lên (phần tệp đính kèm đi kèm multipart, không nằm ở đây). */
export interface ComposeMailRequest {
  /** Hộp thư gửi đi ("Gửi từ"); bỏ trống là hộp thư mặc định. */
  readonly accountId?: string;
  readonly to: readonly string[];
  readonly cc?: readonly string[];
  readonly bcc?: readonly string[];
  readonly subject: string;
  readonly html: string;
  readonly text?: string;
  /** Độ ưu tiên của thư (X-Priority). */
  readonly priority?: 'high' | 'normal' | 'low';
  /** Thư mời họp: kèm lời mời iCalendar (METHOD:REQUEST) tới người nhận. */
  readonly meeting?: { readonly summary?: string; readonly start: string; readonly end: string; readonly location?: string };
  /** Gửi hẹn giờ (ISO, tối thiểu 1 phút sau, tối đa 90 ngày): thư lưu ở ERP và worker gửi đúng giờ. */
  readonly scheduleAt?: string;
  /** Yêu cầu xác nhận đã đọc (Disposition-Notification-To); người nhận có thể từ chối. */
  readonly readReceipt?: boolean;
  /** Trả lời / chuyển tiếp: thư gốc, để đặt In-Reply-To, References và đánh dấu đã trả lời. */
  readonly replyTo?: MailMessageRef & { readonly all?: boolean };
  readonly forwardOf?: MailMessageRef & { readonly includeAttachments?: boolean };
  /** Bản nháp cũ cần thay (xoá sau khi lưu bản mới hoặc gửi). */
  readonly replaceDraft?: MailMessageRef;
}

export interface MailSendResult {
  readonly accountId: string;
  readonly messageId: string;
  readonly savedToSent: boolean;
}

export interface MailDraftResult {
  readonly accountId: string;
  readonly folder: string;
  readonly uid: number | null;
}

/** Sự kiện outbox báo có thư mới (người nhận là chính chủ hộp thư). */
export const CORE_MAIL_RECEIVED_EVENT = 'core.mail.received';

export interface CoreMailReceivedPayload {
  readonly recipientUserIds: readonly string[];
  readonly actorUserId: string | null;
  /** Số thư mới chưa đọc từ lần báo trước. */
  readonly count: number;
  readonly accountId: string;
  readonly accountEmail: string;
  readonly latestUid: number;
  readonly fromName: string;
  readonly subject: string;
  readonly deepLink: string;
}

// ------------------------------------------------------------------------------------------------ chữ ký, mẫu thư, luật, trả lời tự động

export interface MailSignature {
  readonly id: string;
  readonly accountId: string;
  readonly name: string;
  readonly html: string;
  /** Mặc định cho thư mới. */
  readonly defaultNew: boolean;
  /** Mặc định cho thư trả lời và chuyển tiếp. */
  readonly defaultReply: boolean;
}

export interface SaveMailSignatureRequest {
  readonly id?: string;
  readonly name: string;
  readonly html: string;
  readonly defaultNew?: boolean;
  readonly defaultReply?: boolean;
}

export interface MailTemplate {
  readonly id: string;
  readonly name: string;
  readonly subject: string;
  readonly html: string;
}

export interface SaveMailTemplateRequest {
  readonly id?: string;
  readonly name: string;
  readonly subject?: string;
  readonly html: string;
}

/** Điều kiện của luật: mọi điều kiện đã nêu phải cùng đúng. Chuỗi so khớp không phân biệt hoa thường, "chứa". */
export interface MailRuleConditions {
  readonly from?: string;
  readonly to?: string;
  readonly subject?: string;
  readonly hasAttachment?: boolean;
}

/** Hành động của luật. `moveTo` là đường dẫn thư mục hoặc vai trò (`junk`, `archive`, `trash`). */
export interface MailRuleActions {
  readonly moveTo?: string;
  readonly category?: number;
  readonly markRead?: boolean;
  readonly flag?: boolean;
  /** Chuyển vào Thùng rác. */
  readonly delete?: boolean;
}

export interface MailRule {
  readonly id: string;
  readonly accountId: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly conditions: MailRuleConditions;
  readonly actions: MailRuleActions;
  readonly stopProcessing: boolean;
  readonly sortOrder: number;
}

export interface SaveMailRuleRequest {
  readonly id?: string;
  readonly name: string;
  readonly enabled?: boolean;
  readonly conditions: MailRuleConditions;
  readonly actions: MailRuleActions;
  readonly stopProcessing?: boolean;
}

export interface MailRulesRunResult {
  readonly checked: number;
  readonly matched: number;
}

/** Chế độ báo thư mới của một hộp thư: mọi thư chưa đọc, hoặc chỉ thư quan trọng (gắn cờ hoặc độ quan trọng cao). */
export type MailNotifyMode = 'all' | 'important';

export interface MailNotifySettings {
  readonly mode: MailNotifyMode;
}

/** Trả lời tự động khi vắng mặt (phía ERP): chỉ gửi khi worker quét thư mới; mỗi người gửi tối đa một lần trong 7 ngày. */
export interface MailVacation {
  readonly enabled: boolean;
  readonly subject: string;
  readonly body: string;
  readonly from: string | null;
  readonly until: string | null;
}

export interface MailContactSuggestion {
  readonly name: string;
  readonly address: string;
  /** Nguồn gợi ý: người đã liên hệ, nhân sự ERP, nhóm cá nhân, danh bạ cá nhân, khách hàng/liên hệ CRM. */
  readonly source: 'history' | 'directory' | 'group' | 'contact' | 'crm';
}

export interface MailContactGroup {
  readonly id: string;
  readonly name: string;
  readonly addresses: readonly string[];
}

export interface SaveMailContactGroupRequest {
  readonly id?: string;
  readonly name: string;
  readonly addresses: readonly string[];
}

export interface MailScheduledItem {
  readonly id: string;
  readonly accountId: string;
  readonly sendAt: string;
  readonly subject: string;
  readonly to: readonly string[];
  readonly status: 'pending' | 'sending' | 'failed';
  readonly lastError: string;
}

export type MailLinkEntity = 'customer' | 'opportunity' | 'quote' | 'task';

export interface MailLink {
  readonly id: string;
  readonly accountId: string;
  readonly entityType: MailLinkEntity;
  readonly entityId: string;
  readonly folder: string;
  readonly uid: number;
  readonly subject: string;
  readonly fromAddress: string;
  readonly fromName: string;
  readonly date: string | null;
}

export interface CreateMailLinkRequest {
  readonly accountId?: string;
  readonly folder: string;
  readonly uid: number;
  readonly entityType: MailLinkEntity;
  readonly entityId: string;
}

/** Thẻ lời mời họp (iCalendar) trong thư. */
export interface MailInvite {
  readonly uid: string;
  readonly method: string;
  readonly summary: string;
  readonly start: string | null;
  readonly end: string | null;
  readonly location: string;
  readonly organizer: string;
}

/** Thẻ liên hệ trong danh bạ cá nhân của Mail (riêng từng người dùng). */
export interface MailContact {
  readonly id: string;
  readonly name: string;
  /** Địa chỉ đầu tiên là địa chỉ chính. */
  readonly emails: readonly string[];
  readonly phones: readonly string[];
  readonly company: string;
  readonly title: string;
  readonly note: string;
}

export interface SaveMailContactRequest {
  readonly id?: string;
  readonly name: string;
  readonly emails: readonly string[];
  readonly phones?: readonly string[];
  readonly company?: string;
  readonly title?: string;
  readonly note?: string;
}

export interface ImportMailContactsResult {
  readonly created: number;
  readonly updated: number;
  readonly skipped: number;
}

/** Màu và dấu yêu thích của một thư mục (theo hộp thư). */
export interface MailFolderMeta {
  readonly path: string;
  readonly color: string;
  readonly favorite: boolean;
}

export interface SaveMailFolderMetaRequest {
  readonly path: string;
  readonly color?: string;
  readonly favorite?: boolean;
}
