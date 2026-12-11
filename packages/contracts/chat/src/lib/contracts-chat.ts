/**
 * Chat nội bộ của core: kiểu dữ liệu dùng chung giữa core API (`apps/api`, gói `platform-chat`) và giao diện
 * (`feature-chat`). Chat thuộc core nên chạy cho mọi tenant, không phụ thuộc phân hệ nào được bật.
 */

export const CHAT_API_ROOT = '/api/platform/v1/chat';
export const PROFILE_API_ROOT = '/api/platform/v1/profile';
export const PEOPLE_API_ROOT = '/api/platform/v1/people';

/** URL ảnh đại diện; `version` đổi mỗi lần thay ảnh nên trình duyệt cache lâu mà vẫn thấy ảnh mới. */
export function userAvatarUrl(userId: string, version: number): string {
  return `/api/platform/v1/users/${encodeURIComponent(userId)}/avatar?v=${version}`;
}

/** URL ảnh đại diện nhóm; `version` đổi mỗi lần đặt/gỡ ảnh nên trình duyệt cache lâu mà vẫn thấy ảnh mới. */
export function chatGroupAvatarUrl(conversationId: string, version: number): string {
  return `${CHAT_API_ROOT}/conversations/${encodeURIComponent(conversationId)}/avatar?v=${version}`;
}

export const CHAT_CONVERSATION_KINDS = ['company', 'direct', 'group'] as const;
export type ChatConversationKind = (typeof CHAT_CONVERSATION_KINDS)[number];

/** Tên cố định của cuộc trò chuyện chung toàn công ty. */
export const CHAT_COMPANY_TITLE = 'Tất cả nội bộ';

export const CHAT_MAX_BODY_LENGTH = 5000;

/**
 * Thẻ `@all`: nhắc TẤT CẢ thành viên của nhóm. Không thêm cột: tin có thẻ này mang id đặc biệt (UUID rỗng) trong
 * `mentions`, kèm chữ `@all` trong nội dung. Máy chủ chỉ công nhận khi nội dung thật sự có `@all` và cuộc là nhóm có từ
 * 2 thành viên (không phải chat 1-1 hay cuộc chung toàn công ty); người tắt thông báo nhóm không bị làm phiền.
 * Client cũ gặp id lạ này thì bỏ qua (tên rỗng) và hiện `@all` như chữ thường.
 */
export const CHAT_MENTION_ALL_ID = '00000000-0000-0000-0000-000000000000';
export const CHAT_MENTION_ALL_TOKEN = '@all';
/** `@all` đứng riêng: đầu dòng hoặc sau khoảng trắng, theo sau là hết chữ, khoảng trắng hoặc dấu câu. */
export const CHAT_MENTION_ALL_PATTERN = /(^|\s)@all(?=$|[\s.,;:!?)\]])/i;
export const CHAT_MAX_TITLE_LENGTH = 120;
/** Sửa tin trong 15 phút sau khi gửi; thu hồi thì lúc nào cũng được. */
export const CHAT_EDIT_WINDOW_MINUTES = 15;
export const CHAT_PAGE_SIZE = 30;
export const CHAT_MAX_PAGE_SIZE = 100;
export const CHAT_MAX_GROUP_MEMBERS = 200;
export const CHAT_MAX_ATTACHMENTS_PER_MESSAGE = 10;
export const CHAT_MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;
/** Ảnh đại diện nhóm (tải từ máy hoặc chọn từ ảnh đã gửi): PNG/JPEG/WebP/GIF, tối đa 5 MB. */
export const CHAT_GROUP_AVATAR_MAX_BYTES = 5 * 1024 * 1024;
/** Tin "đã nhận", "đã xem" chỉ phát tín hiệu cho nhóm nhỏ; cuộc chung toàn công ty xem lại khi mở. */
export const CHAT_RECEIPT_SIGNAL_MAX_MEMBERS = 50;

export const CHAT_IMAGE_CONTENT_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export const CHAT_ALLOWED_CONTENT_TYPES = [
  ...CHAT_IMAGE_CONTENT_TYPES,
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/zip',
  'application/x-zip-compressed',
  'application/x-7z-compressed',
  'application/vnd.rar',
  'text/plain',
  'text/csv',
] as const;

export function isChatImageType(contentType: string): boolean {
  return (CHAT_IMAGE_CONTENT_TYPES as readonly string[]).includes(contentType.toLowerCase());
}

export function isChatAllowedType(contentType: string): boolean {
  return (CHAT_ALLOWED_CONTENT_TYPES as readonly string[]).includes(contentType.toLowerCase());
}

/** Cảm xúc thả vào tin; giao diện vẽ bằng icon SVG, không dùng emoji. */
export const CHAT_REACTIONS = ['like', 'love', 'haha', 'wow', 'sad', 'angry'] as const;
export type ChatReaction = (typeof CHAT_REACTIONS)[number];

export const CHAT_REACTION_LABELS: Readonly<Record<ChatReaction, string>> = {
  like: 'Thích',
  love: 'Yêu thích',
  haha: 'Haha',
  wow: 'Wow',
  sad: 'Buồn',
  angry: 'Phẫn nộ',
};

export function isChatReaction(value: unknown): value is ChatReaction {
  return typeof value === 'string' && (CHAT_REACTIONS as readonly string[]).includes(value);
}

/* ------------------------------- Người dùng ------------------------------- */

/** Một người trong danh bạ của công ty (người dùng core đang hoạt động). */
export interface ChatPerson {
  readonly id: string;
  readonly fullName: string;
  readonly email: string;
  /** Null khi chưa có ảnh đại diện (giao diện hiện chữ viết tắt). */
  readonly avatarVersion: number | null;
}

export interface PeopleDirectory {
  readonly people: readonly ChatPerson[];
}

/** Đường dẫn lấy sơ đồ tổ chức để chọn thành viên theo phòng ban (tải một lần khi mở bộ chọn). */
export const PEOPLE_ORGANIZATION_API_PATH = '/api/platform/v1/people/organization';

/** Một đơn vị (phòng ban) của sơ đồ tổ chức. */
export interface ChatOrgUnit {
  readonly id: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly sortOrder: number;
}

/** Một người đứng ở đâu trong sơ đồ: đơn vị gần nhất đi lên từ vị trí được bổ nhiệm, và tên vị trí (chức danh). */
export interface ChatPersonPlacement {
  readonly userId: string;
  readonly unitId: string | null;
  readonly positionName: string | null;
}

/** Sơ đồ tổ chức cho bộ chọn thành viên: danh bạ (`PeopleDirectory`) cho tên và ảnh, đây cho đơn vị và chức danh. */
export interface PeopleOrganization {
  readonly units: readonly ChatOrgUnit[];
  readonly placements: readonly ChatPersonPlacement[];
}

export interface MyProfile {
  readonly userId: string;
  readonly fullName: string;
  readonly email: string;
  readonly avatarVersion: number | null;
}

/** Ảnh đại diện nhận vào (sau khi trình duyệt đã cắt vuông và thu nhỏ). */
export const AVATAR_MAX_UPLOAD_BYTES = 1024 * 1024;
/** Ảnh gốc người dùng chọn, trước khi trình duyệt thu nhỏ. */
export const AVATAR_MAX_SOURCE_BYTES = 5 * 1024 * 1024;
export const AVATAR_CONTENT_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
/** Cạnh ảnh đại diện sau khi thu nhỏ. */
export const AVATAR_SIZE_PX = 512;

/* -------------------------------- Tin nhắn -------------------------------- */

export interface ChatAttachmentView {
  readonly id: string;
  readonly fileName: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly isImage: boolean;
}

export type ChatSystemEvent =
  | { readonly type: 'group.created'; readonly title: string }
  | { readonly type: 'members.added'; readonly userIds: readonly string[] }
  | { readonly type: 'member.removed'; readonly userId: string }
  | { readonly type: 'member.left' }
  | { readonly type: 'title.changed'; readonly title: string }
  /** Đặt ảnh đại diện nhóm; gỡ ảnh thì có `removed: true`. */
  | { readonly type: 'avatar.changed'; readonly removed?: boolean };

export interface ChatReactionSummary {
  readonly reaction: ChatReaction;
  readonly userIds: readonly string[];
}

export interface ChatReplyPreview {
  readonly id: string;
  readonly senderId: string;
  readonly excerpt: string;
  readonly isDeleted: boolean;
  readonly hasAttachments: boolean;
}

/**
 * Dữ liệu của tin `call` (thẻ cuộc gọi trong hội thoại, như Zalo). Máy chủ tạo MỘT tin khi cuộc gọi kết thúc (mọi `endReason`), người gửi là
 * người gọi; mỗi người thấy thẻ theo góc nhìn của mình, client tự suy từ `participants` + id người xem:
 * - người gọi (`initiatorId` = mình): có `answeredAt` thì "đã gọi, <thời lượng>"; không thì `endReason` `cancelled` = "đã huỷ", `declined` = "bị từ chối",
 *   `busy` = "máy bận", còn lại (`timeout`) = "không trả lời";
 * - người được mời: trạng thái của mình `left` (đã nghe máy) = "cuộc gọi, <thời lượng>", `declined` = "đã từ chối", `missed`/`busy`/`invited` = "cuộc gọi nhỡ".
 * `participants[].status` là trạng thái CUỐI: `left` (đã vào cuộc; người gọi cũng `left`), `declined` (từ chối, hoặc bấm kết thúc khi đang đổ chuông),
 * `missed` (hết chuông/người gọi huỷ), `busy`, `invited`, `joined`.
 */
export interface ChatCallMeta {
  readonly callId: string;
  readonly media: 'audio' | 'video';
  readonly mode: 'pair' | 'room';
  readonly initiatorId: string;
  readonly startedAt: string;
  readonly answeredAt: string | null;
  readonly endedAt: string;
  /** Thời lượng đàm thoại (giây, từ lúc có người nhận); 0 khi không ai nhận. */
  readonly durationSeconds: number;
  readonly endReason: 'hangup' | 'cancelled' | 'declined' | 'timeout' | 'busy' | 'host_ended';
  readonly participants: readonly { readonly userId: string; readonly status: 'invited' | 'joined' | 'declined' | 'missed' | 'left' | 'busy' }[];
}

/**
 * Vị trí đính kèm một tin chat (tin vẫn là `kind: 'text'`, `body` là chữ + link bản đồ cho bản app cũ). Chia sẻ trực tiếp: `live` là cờ máy chủ tính
 * theo giờ hiện tại (còn hạn và chưa dừng), người xem tải lại tin / nhận tín hiệu `location.updated` để thấy vị trí mới.
 */
export interface ChatLocationMeta {
  readonly lat: number;
  readonly lng: number;
  /** Sai số (mét) do thiết bị báo; vắng = không rõ. */
  readonly accuracy: number | null;
  /** Mô tả do người gửi nhập (ví dụ tên địa điểm); vắng = chỉ có toạ độ. */
  readonly label: string | null;
  readonly startedAt: string;
  readonly updatedAt: string;
  /** Hạn chia sẻ trực tiếp (ISO); null = vị trí tĩnh (gửi một lần). */
  readonly liveUntil: string | null;
  /** Người gửi bấm dừng (ISO); null = chưa dừng. */
  readonly endedAt: string | null;
  /** Đang chia sẻ trực tiếp ngay lúc này (còn hạn và chưa dừng). */
  readonly live: boolean;
  /** Quãng đường đã đi (mét) từ lúc bắt đầu chia sẻ trực tiếp. */
  readonly distanceMeters: number;
}

export interface ChatMessageView {
  readonly id: string;
  readonly conversationId: string;
  readonly senderId: string;
  /** `call`: thẻ cuộc gọi do máy chủ tạo khi cuộc gọi kết thúc (xem {@link ChatCallMeta}); `body` là chữ dự phòng cho bản cũ. */
  readonly kind: 'text' | 'system' | 'call';
  /** Rỗng khi tin đã thu hồi. */
  readonly body: string;
  readonly mentions: readonly string[];
  readonly replyTo: ChatReplyPreview | null;
  readonly attachments: readonly ChatAttachmentView[];
  readonly reactions: readonly ChatReactionSummary[];
  readonly systemEvent: ChatSystemEvent | null;
  /** Chỉ có ở tin `kind: 'call'`; vắng ở máy chủ cũ. */
  readonly call?: ChatCallMeta | null;
  /** Tin chia sẻ vị trí / hành trình; vắng ở tin thường và ở máy chủ cũ. */
  readonly location?: ChatLocationMeta | null;
  /** Tin nhãn dán: id trong `CHAT_STICKERS` (contracts-chat-stickers); `body` là chữ dự phòng `[Nhãn dán]`. Vắng ở tin thường và ở máy chủ cũ. */
  readonly sticker?: string;
  readonly clientId: string | null;
  readonly isEdited: boolean;
  readonly isDeleted: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ChatMessagePreview {
  readonly id: string;
  readonly senderId: string;
  readonly kind: 'text' | 'system' | 'call';
  /** Tin `call`: câu ngắn theo góc nhìn của người xem ("Cuộc gọi nhỡ", "Cuộc gọi video"...). */
  readonly excerpt: string;
  readonly attachmentCount: number;
  readonly hasImage: boolean;
  readonly isDeleted: boolean;
  readonly systemEvent: ChatSystemEvent | null;
  readonly call?: ChatCallMeta | null;
  readonly createdAt: string;
  /** Tin có nhắc người xem (`@tên` hoặc `@all`): người đã tắt thông báo cuộc này vẫn được báo. Thiếu là false (máy chủ cũ). */
  readonly mentionsMe?: boolean;
}

/** Mốc đã đọc / đã nhận của một thành viên. */
export interface ChatMemberView {
  readonly userId: string;
  readonly role: 'owner' | 'member';
  readonly lastReadAt: string | null;
  readonly lastDeliveredAt: string | null;
}

export interface ChatConversationView {
  readonly id: string;
  readonly kind: ChatConversationKind;
  /** Nhóm: tên nhóm; chung toàn công ty: tên quản trị đã đặt, mặc định `CHAT_COMPANY_TITLE`; 1-1: null (giao diện dùng tên người kia). */
  readonly title: string | null;
  /** 1-1: người còn lại. */
  readonly peerUserId: string | null;
  /** Thành viên đang trong cuộc trò chuyện; cuộc chung toàn công ty không liệt kê (là mọi người). */
  readonly memberIds: readonly string[];
  readonly memberCount: number;
  readonly myRole: 'owner' | 'member' | null;
  /** Đang tắt thông báo (vô thời hạn, hoặc còn trong thời gian `mutedUntil`). */
  readonly muted: boolean;
  /** Tắt thông báo tạm thời đến thời điểm này (ISO); null khi tắt vô thời hạn hoặc không tắt. Hết hạn thì tự bật lại. */
  readonly mutedUntil?: string | null;
  /** Ghim lên đầu danh sách: thời điểm ghim (ghim sau đứng trên); null là không ghim. */
  readonly pinnedAt?: string | null;
  /** Người dùng tự "Đánh dấu chưa đọc" (hiện chấm xanh dù không có tin chưa đọc) cho tới khi mở cuộc. */
  readonly markedUnread?: boolean;
  readonly unreadCount: number;
  /** Số tin chưa đọc có nhắc tên mình. */
  readonly unreadMentionCount: number;
  readonly lastMessage: ChatMessagePreview | null;
  readonly lastMessageAt: string | null;
  readonly createdAt: string;
  /** Nhóm hoặc cuộc chung có ảnh đại diện: phiên bản ảnh (dùng với `chatGroupAvatarUrl`); null là chưa có ảnh. */
  readonly avatarVersion: number | null;
  /**
   * Người xem được đổi ảnh đại diện và tên của cuộc này. Chỉ máy chủ điền cho CUỘC CHUNG toàn công ty (có quyền
   * `core.chat.company.manage`); vắng ở nhóm và 1-1 (nhóm: mọi thành viên đổi được như trước).
   */
  readonly canManage?: boolean;
}

export interface ChatConversationList {
  readonly items: readonly ChatConversationView[];
  readonly unreadTotal: number;
}

export interface ChatMessagePage {
  readonly conversation: ChatConversationView;
  /** Cũ đến mới. */
  readonly messages: readonly ChatMessageView[];
  readonly hasMore: boolean;
  /** Mốc đã đọc/đã nhận của các thành viên khác (cuộc chung: những ai đã từng đọc). */
  readonly members: readonly ChatMemberView[];
  /** Tin đang ghim ở đầu cuộc, mới ghim trước (chỉ có ở trang mới nhất; vắng ở tenant chưa chạy migration 0023). */
  readonly pins?: readonly ChatPinnedMessageView[];
}

/** Số tin ghim tối đa của một cuộc trò chuyện (cả cuộc đều thấy). */
export const CHAT_MAX_PINS = 5;

/** Tin đang ghim ở đầu cuộc. */
export interface ChatPinnedMessageView {
  readonly message: ChatMessageView;
  readonly pinnedBy: string;
  readonly pinnedAt: string;
}

/** Các tin ghim của một cuộc, mới ghim trước: kết quả của `PUT/DELETE messages/:id/pin`. */
export interface ChatPinList {
  readonly pins: readonly ChatPinnedMessageView[];
}

/** Số kết quả mỗi trang tìm tin trong một cuộc (mới → cũ) và độ dài từ khoá tối đa. */
export const CHAT_SEARCH_PAGE_SIZE = 20;
export const CHAT_SEARCH_MAX_LENGTH = 100;

/** Kết quả tìm tin trong một cuộc: `GET conversations/:id/messages/search?q=&before=`; trang kế bằng `before` = id tin cuối danh sách. */
export interface ChatMessageSearchPage {
  readonly messages: readonly ChatMessageView[];
  readonly hasMore: boolean;
}

/** Số cuộc tối đa chuyển tiếp một tin cùng lúc. */
export const CHAT_MAX_FORWARD_TARGETS = 5;

/**
 * Chuyển tiếp một tin (chữ và tệp đính kèm) sang các cuộc khác của người gọi: `POST messages/:id/forward`. Mỗi cuộc nhận một
 * tin mới do người gọi gửi (nhắc tên không chuyển theo); tệp được sao chép sang cuộc đích.
 */
export interface ForwardChatMessageRequest {
  readonly conversationIds: readonly string[];
}

export interface ForwardChatMessageResponse {
  /** Tin mới ở từng cuộc đích (cùng thứ tự `conversationIds`). */
  readonly messages: readonly ChatMessageView[];
}

export interface ChatUnreadSummary {
  readonly unreadTotal: number;
}

/* -------------------------------- Yêu cầu --------------------------------- */

/** Vị trí gửi kèm tin (`SendChatMessageRequest.location`). */
export interface SendChatLocation {
  readonly lat: number;
  readonly lng: number;
  readonly accuracy?: number | null;
  /** Mô tả vị trí, tối đa {@link CHAT_LOCATION_LABEL_MAX} ký tự. */
  readonly label?: string | null;
  /** Có thì chia sẻ TRỰC TIẾP trong chừng này phút (một trong {@link CHAT_LOCATION_LIVE_MINUTES}); vắng = gửi vị trí tĩnh. Không dùng ở cuộc chung toàn công ty. */
  readonly liveMinutes?: number | null;
}

/** `POST conversations/:id/messages/:messageId/location`: người gửi cập nhật vị trí khi đang chia sẻ trực tiếp. */
export interface UpdateChatLocationRequest {
  readonly lat: number;
  readonly lng: number;
  readonly accuracy?: number | null;
}

/** Một điểm của hành trình (`GET .../location/trail`). */
export interface ChatLocationPoint {
  readonly lat: number;
  readonly lng: number;
  readonly at: string;
}

export interface ChatLocationTrailResponse {
  readonly points: readonly ChatLocationPoint[];
  readonly location: ChatLocationMeta;
}

/** Thời lượng chia sẻ trực tiếp cho chọn (phút): 15 phút, 1 giờ, 8 giờ. */
export const CHAT_LOCATION_LIVE_MINUTES = [15, 60, 480] as const;
export const CHAT_LOCATION_LABEL_MAX = 120;
/** Giãn cách tối thiểu giữa hai lần cập nhật vị trí của một tin (giây): cập nhật dồn dập hơn thì máy chủ bỏ qua. */
export const CHAT_LOCATION_MIN_INTERVAL_SECONDS = 5;
/** Số điểm hành trình tối đa của một lần chia sẻ. */
export const CHAT_LOCATION_MAX_POINTS = 1000;

/** Link mở vị trí trong ứng dụng bản đồ (dùng cả trong chữ dự phòng của tin cho bản app cũ). */
export function chatLocationMapLink(lat: number, lng: number): string {
  return `https://www.google.com/maps?q=${lat.toFixed(6)},${lng.toFixed(6)}`;
}

/**
 * Cài đặt chat của CHÍNH người gọi (`GET/PUT /api/platform/v1/chat/settings`). `hideReadReceipts`: bật thì người khác không thấy mốc "đã xem"
 * của mình, bên gửi chỉ thấy "Đã nhận": máy chủ trả `lastReadAt: null` cho mình (giữ `lastDeliveredAt`) trong `ChatMessagePage.members` khi người xem là người khác,
 * và không báo tín hiệu `read` cho họ. Ở cuộc chung toàn công ty người đã bật ẩn không có trong danh sách người đã đọc.
 * Không đối ứng: vẫn thấy trạng thái đọc của người khác; số chưa đọc của mình không đổi.
 */
export interface ChatSettings {
  readonly hideReadReceipts: boolean;
}

export interface UpdateChatSettingsRequest {
  readonly hideReadReceipts: boolean;
}

export interface SendChatMessageRequest {
  readonly body: string;
  /** Gửi vị trí (tĩnh hoặc trực tiếp); `body` có thể để trống, máy chủ tự dựng chữ dự phòng. */
  readonly location?: SendChatLocation;
  /** Gửi nhãn dán: id hợp lệ trong `CHAT_STICKERS` (id lạ bị từ chối 400). `body` có thể để trống, máy chủ đặt chữ dự phòng; không kèm tệp hay vị trí. */
  readonly sticker?: string;
  readonly mentions?: readonly string[];
  readonly replyToId?: string | null;
  readonly attachmentIds?: readonly string[];
  readonly clientId?: string;
}

export interface SendChatMessageResponse {
  readonly message: ChatMessageView;
  /** Người được nhắc nhưng không ở trong cuộc trò chuyện (không gửi thông báo). */
  readonly droppedMentions: readonly string[];
}

export interface UpdateChatMessageRequest {
  readonly body: string;
  readonly mentions?: readonly string[];
}

export interface CreateDirectChatRequest {
  readonly userId: string;
}

export interface CreateGroupChatRequest {
  readonly title: string;
  readonly memberIds: readonly string[];
}

/** Đặt ảnh đại diện nhóm từ một ảnh đã gửi trong chính nhóm đó. */
export interface SetChatGroupAvatarRequest {
  readonly attachmentId: string;
}

/** Mục chia sẻ trong "Thông tin hội thoại": ảnh/video, tệp, liên kết. */
export const CHAT_SHARED_KINDS = ['media', 'file', 'link'] as const;
export type ChatSharedKind = (typeof CHAT_SHARED_KINDS)[number];

export interface ChatSharedItem {
  /** `media` và `file`: có `attachment`; `link`: có `url`. */
  readonly kind: ChatSharedKind;
  /** Khoá phân trang: id tin nhắn + chỉ số trong tin (một tin có thể có nhiều ảnh/tệp/liên kết). */
  readonly key: string;
  readonly messageId: string;
  readonly senderId: string;
  readonly createdAt: string;
  readonly attachment: ChatAttachmentView | null;
  readonly url: string | null;
  /** Video hay ảnh (chỉ `media`). */
  readonly isVideo: boolean;
}

export interface ChatSharedPage {
  /** Mới đến cũ. */
  readonly items: readonly ChatSharedItem[];
  readonly hasMore: boolean;
  /** Truyền lại làm `before` để lấy trang kế tiếp; null khi hết. */
  readonly nextBefore: string | null;
}

export const CHAT_SHARED_PAGE_SIZE = 24;

export interface UpdateChatConversationRequest {
  /** Nhóm: tên mới (không rỗng). Cuộc chung toàn công ty (cần `core.chat.company.manage`): chuỗi rỗng là quay về tên mặc định. */
  readonly title?: string;
  /** Tắt (true) hoặc bật (false) thông báo; `true` kèm `mutedUntil` là tắt tạm thời. */
  readonly muted?: boolean;
  /** Với `muted: true`: tắt đến thời điểm này (ISO, tương lai); vắng là tắt vô thời hạn. */
  readonly mutedUntil?: string | null;
  /** Ghim (true) hoặc bỏ ghim (false) cuộc trò chuyện này lên đầu danh sách của riêng mình. */
  readonly pinned?: boolean;
  /** Đánh dấu chưa đọc (true) hoặc đã đọc (false), chỉ ở phía mình. */
  readonly markedUnread?: boolean;
  /**
   * Ẩn trò chuyện khỏi danh sách (true) hoặc hiện lại (false). Cuộc bị ẩn tự hiện lại khi có tin mới hơn thời điểm ẩn;
   * lịch sử không bị xoá.
   */
  readonly hidden?: boolean;
}

/*
 * Xoá hội thoại (phía mình): `POST {CHAT_API_ROOT}/conversations/:id/delete`, 204. Xoá lịch sử phía mình (như `clear`) rồi ẩn cuộc
 * khỏi danh sách; người khác vẫn thấy đủ, cuộc tự hiện lại (không còn tin cũ) khi có tin mới. Không rời nhóm.
 */

export interface AddChatMembersRequest {
  readonly userIds: readonly string[];
}

export interface MarkChatReadRequest {
  readonly messageId: string;
}

/**
 * Kết quả "Đánh dấu đã đọc tất cả": số cuộc trò chuyện (đang hiện trong danh sách) vừa chuyển từ chưa đọc, hoặc đang bị
 * "đánh dấu chưa đọc" đánh tay, sang đã đọc. 0 khi không còn gì để đánh dấu.
 */
export interface ChatReadAllResponse {
  readonly count: number;
}

export interface ReactChatMessageRequest {
  /** Null để bỏ cảm xúc đã thả. */
  readonly reaction: ChatReaction | null;
}

export interface InitiateChatAttachmentRequest {
  readonly conversationId: string;
  readonly fileName: string;
  readonly contentType: string;
  readonly sizeBytes: number;
}

export interface InitiateChatAttachmentResponse {
  readonly attachment: ChatAttachmentView;
  readonly uploadUrl: string;
  readonly uploadHeaders: Readonly<Record<string, string>>;
}

export interface ChatAttachmentUrl {
  readonly url: string;
  readonly expiresAt: string;
}

/**
 * Bản xem trước PDF của tệp Office đời cũ (.doc, .xls, .ppt, .pptx, .odt, .ods, .odp, .rtf): máy chủ chuyển sang PDF rồi cấp URL
 * ký `inline`. `fileName` là tên gốc đổi đuôi `.pdf`.
 */
export interface ChatAttachmentPreview extends ChatAttachmentUrl {
  readonly contentType: 'application/pdf';
  readonly fileName: string;
}

/** Ai nhận tín hiệu "đang nhập" (realtime-api hỏi bằng cookie của người gõ). */
export type ChatTypingRecipients =
  | { readonly audience: 'members'; readonly userIds: readonly string[] }
  | { readonly audience: 'company' };

/* ------------------------------ Sự kiện outbox ------------------------------ */

/** Loại sự kiện outbox core ghi khi chat đổi; realtime-api đổi thành tín hiệu `core.chat.changed`. */
export const CORE_CHAT_CHANGED_EVENT = 'core.chat.changed';
/** Được nhắc tên trong chat; notification-worker tạo thông báo cho người được nhắc. */
export const CORE_CHAT_MENTION_EVENT = 'core.chat.mention';
/**
 * Tin nhắn bị thu hồi; notification-worker gỡ nội dung khỏi thông báo "nhắc đến bạn" của tin đó (thu hồi nghĩa là
 * không ai đọc lại được nội dung, kể cả trong chuông thông báo).
 */
export const CORE_CHAT_MESSAGE_RECALLED_EVENT = 'core.chat.message.recalled';

/**
 * Một người đã đọc (các) cuộc trò chuyện ở một thiết bị nào đó. notification-worker (đường đẩy chat) dùng để gỡ thông báo đẩy của các
 * cuộc đó trên CÁC THIẾT BỊ DI ĐỘNG của chính người đọc (gói im lặng `chat.read`, xem docs/internal-calls.md).
 */
export const CORE_CHAT_CONVERSATION_READ_EVENT = 'core.chat.conversation-read';

/** Số cuộc tối đa trong một sự kiện đã đọc (đọc-tất-cả chỉ gỡ tối đa chừng này cuộc để không bắn hàng trăm gói). */
export const CHAT_CONVERSATION_READ_MAX_CONVERSATIONS = 30;

export interface CoreChatConversationReadPayload {
  /** Người đọc (chủ các thiết bị cần gỡ thông báo). */
  readonly userId: string;
  readonly conversationIds: readonly string[];
  readonly readThroughMessageId?: string;
}

/**
 * Payload của `core.chat.message.recalled`: chỉ mang định danh, không mang nội dung tin. `recipientUserIds` là những
 * người lúc gửi tin đã được chọn nhận thông báo đẩy (tính lại theo đúng quy tắc của `core.chat.message` tại thời điểm
 * gửi); worker gửi đẩy dùng danh sách này để thay thông báo cũ trên máy bằng thông báo "đã thu hồi".
 */
export interface CoreChatMessageRecalledPayload {
  readonly messageId: string;
  readonly conversationId: string;
  readonly actorUserId: string;
  readonly recipientUserIds: readonly string[];
}
/** Đổi hoặc gỡ ảnh đại diện (Mạng nội bộ đã nghe sự kiện này để đăng hoạt động). */
export const CORE_USER_AVATAR_UPDATED_EVENT = 'core.user.avatar-updated';

export const CORE_CHAT_CHANGES = [
  'message.created',
  'message.edited',
  'message.deleted',
  'reaction.changed',
  'read',
  'delivered',
  'conversation.updated',
  'members.changed',
  /**
   * Tuỳ chọn cuộc trò chuyện của CHÍNH người nhận đổi (ghim, tắt thông báo, chưa đọc, ẩn, xoá hội thoại): chỉ gửi cho
   * các thiết bị khác của người đó (khác mọi tín hiệu còn lại, người làm vẫn nhận), người khác trong cuộc không biết.
   */
  'prefs.changed',
  /** Người chia sẻ vị trí trực tiếp vừa cập nhật vị trí / dừng chia sẻ: người nhận tải lại tin đó (không làm đổi dòng nào trong danh sách). */
  'location.updated',
] as const;
export type CoreChatChange = (typeof CORE_CHAT_CHANGES)[number];

export function isCoreChatChange(value: unknown): value is CoreChatChange {
  return typeof value === 'string' && (CORE_CHAT_CHANGES as readonly string[]).includes(value);
}

/**
 * Payload của sự kiện outbox `core.chat.changed`. Chỉ mang định danh, không mang nội dung tin: người nhận gọi lại
 * API (có kiểm quyền) để lấy dữ liệu. `audience: 'company'` gửi cho mọi phiên của công ty, khi đó không có danh sách.
 */
export interface CoreChatChangedPayload {
  readonly conversationId: string;
  readonly messageId: string | null;
  readonly change: CoreChatChange;
  readonly actorUserId: string;
  readonly audience: 'members' | 'company';
  readonly recipientUserIds: readonly string[];
}

/** Đường dẫn trong thông báo khi được nhắc tên; trung tâm thông báo đổi thành `#chat/<id>` trên trang hiện tại. */
export function chatNotificationLink(conversationId: string): string {
  return `/chat/${encodeURIComponent(conversationId)}`;
}

/* -------------------------------- Hàm dùng chung -------------------------------- */

/** Chữ viết tắt của họ tên: "Nguyễn Văn An" thành "NA". */
export function initialsOf(name: string | null | undefined): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/** Khoá của chat 1-1: hai id theo thứ tự tăng dần, để mỗi cặp chỉ có một cuộc trò chuyện. */
export function directChatKey(a: string, b: string): string {
  const [first, second] = [a.toLowerCase(), b.toLowerCase()].sort();
  return `${first}:${second}`;
}

/* -------------------------------- Web Push -------------------------------- */

export const PUSH_API_ROOT = '/api/platform/v1/push';
/** Đường dẫn service worker (gốc trang nên phạm vi là cả hệ thống, kể cả các phân hệ dưới /modules). */
export const CHAT_SERVICE_WORKER_PATH = '/chat-sw.js';
/** Sự kiện outbox: có tin nhắn mới, worker gửi thông báo đẩy cho người nhận. */
export const CORE_CHAT_MESSAGE_EVENT = 'core.chat.message';

export interface PushConfig {
  readonly enabled: boolean;
  /** Khoá công khai VAPID (base64url), dùng làm `applicationServerKey`. */
  readonly publicKey: string | null;
}

export interface SavePushSubscriptionRequest {
  readonly endpoint: string;
  readonly keys: { readonly p256dh: string; readonly auth: string };
}

export interface DeletePushSubscriptionRequest {
  readonly endpoint: string;
}

/** Payload của `core.chat.message` (đi trong outbox của tenant, không ra trình duyệt). */
export interface CoreChatMessagePayload {
  readonly conversationId: string;
  readonly conversationKind: ChatConversationKind;
  readonly conversationTitle: string | null;
  readonly messageId: string;
  readonly actorUserId: string;
  readonly actorName: string;
  readonly excerpt: string;
  readonly attachmentCount: number;
  readonly hasImage: boolean;
  readonly mentionedUserIds: readonly string[];
  readonly recipientUserIds: readonly string[];
}

/** Nội dung đẩy tới service worker (đã mã hoá đầu cuối theo chuẩn Web Push). */
export interface ChatPushMessage {
  readonly type: 'chat.message';
  /** Cùng thẻ với thông báo do trang tạo, để hai đường không hiện trùng. */
  readonly tag: string;
  readonly title: string;
  readonly body: string;
  readonly conversationId: string;
  /** Tin của chat công việc / trao đổi chung dự án: id công việc (hoặc dự án) để mở tab "Dự án & Công việc"; chat nội bộ không có. */
  readonly workId?: string;
  readonly url: string;
  readonly icon: string;
}

/** Tiêu đề thông báo thay thế khi tin bị thu hồi (web push và FCM), không mang gì của tin gốc. */
export const CHAT_RECALLED_NOTICE_TITLE = 'Tin nhắn đã được thu hồi';

/**
 * Đẩy tới service worker khi tin bị thu hồi: cùng `tag` với thông báo của tin gốc, nên thông báo cũ trên máy (nếu còn)
 * bị thay bằng thông báo trung tính rồi tự đóng. Thông báo người nhận đã đọc hoặc chụp lại thì không rút được.
 */
export interface ChatPushRecalledMessage {
  readonly type: 'chat.recalled';
  readonly tag: string;
  readonly title: string;
  readonly body: string;
  readonly conversationId: string;
  readonly url: string;
  readonly icon: string;
}

/** Thẻ thông báo của một tin (chat công việc/dự án vẫn dùng thẻ theo tin): thông báo sau thay thông báo trước. */
export function chatNoticeTag(messageId: string): string {
  return `ep-chat:${messageId}`;
}

/** Tiền tố thẻ thông báo chat nội bộ theo CUỘC trò chuyện. */
export const CHAT_CONVERSATION_NOTICE_TAG_PREFIX = 'ep-chat-c:';

/**
 * Thẻ thông báo chat nội bộ theo CUỘC trò chuyện (Android `notification.tag`, iOS `apns-collapse-id`, Web Push `tag`): nhiều tin từ cùng
 * một cuộc chỉ để lại MỘT thông báo trên máy (tin sau thay tin trước, nội dung là tin mới nhất), và đồng bộ "đã đọc" gỡ đúng thông báo
 * đó. `ep-chat-c:` + uuid = 45 byte, dưới trần 64 byte của `apns-collapse-id`.
 */
export function chatConversationNoticeTag(conversationId: string): string {
  return `${CHAT_CONVERSATION_NOTICE_TAG_PREFIX}${conversationId.toLowerCase()}`;
}

/**
 * Máy chủ push chính thức của các trình duyệt. Endpoint ngoài danh sách bị từ chối: máy chủ sẽ gửi HTTP tới địa chỉ
 * này, nếu nhận địa chỉ tuỳ ý thì người dùng có thể bắt worker gọi vào mạng nội bộ (SSRF).
 */
const PUSH_HOSTS: readonly RegExp[] = [
  /^fcm\.googleapis\.com$/,
  /^android\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/,
  /^web\.push\.apple\.com$/,
  /^[a-z0-9-]+\.push\.apple\.com$/,
];

export function isAllowedPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || endpoint.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return false;
  return PUSH_HOSTS.some((pattern) => pattern.test(url.hostname.toLowerCase()));
}

/* --------------------- Firebase Cloud Messaging (Mobile) --------------------- */

export const FCM_PLATFORMS = ['ios', 'android'] as const;
export type FcmPlatform = (typeof FCM_PLATFORMS)[number];

export function isFcmPlatform(value: unknown): value is FcmPlatform {
  return typeof value === 'string' && (FCM_PLATFORMS as readonly string[]).includes(value);
}

/** Token đăng ký thiết bị của FCM (chuỗi ký tự ASCII in được, không khoảng trắng, dài 20..4096). */
const FCM_TOKEN_PATTERN = /^[\x21-\x7E]{20,4096}$/;

export function isValidFcmToken(token: unknown): token is string {
  return typeof token === 'string' && FCM_TOKEN_PATTERN.test(token);
}

/** Token VoIP của iOS (PushKit): chuỗi hex (thường 64 ký tự), riêng với token FCM. */
const VOIP_TOKEN_PATTERN = /^[0-9a-fA-F]{32,512}$/;

export function isValidVoipToken(token: unknown): token is string {
  return typeof token === 'string' && VOIP_TOKEN_PATTERN.test(token);
}

export interface RegisterFcmDeviceRequest {
  readonly token: string;
  readonly platform: FcmPlatform;
  readonly deviceId?: string;
  /** Chỉ iOS: token PushKit để đổ chuông cuộc gọi khi app tắt hẳn (lưu cùng dòng thiết bị). */
  readonly voipToken?: string;
  /** Máy chạy bản Debug Xcode: đẩy VoIP sang `api.sandbox.push.apple.com`. */
  readonly apnsSandbox?: boolean;
}

export interface DeleteFcmDeviceRequest {
  readonly token?: string;
  readonly deviceId?: string;
}

export interface FcmPushStatus {
  readonly enabled: boolean;
  readonly tokens: number;
}

