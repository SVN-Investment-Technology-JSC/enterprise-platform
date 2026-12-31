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

/** Nhãn của nhóm chung toàn công ty (`companyWide`) ở danh sách, đầu cuộc trò chuyện và thông tin nhóm. */
export const CHAT_COMPANY_GROUP_LABEL = 'Nhóm chung công ty';

/** Cuộc chung toàn công ty: cuộc 'company' cũ (tenant chưa chạy migration 0080) hoặc nhóm `companyWide`. Dùng để ghim đầu danh sách. */
export function isChatCompanyWide(conversation: { readonly kind: ChatConversationKind; readonly companyWide?: boolean }): boolean {
  return conversation.kind === 'company' || conversation.companyWide === true;
}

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
/** Trần dung lượng một tệp (giao diện chặn trước theo số này). Máy chủ có thể hạ thấp hơn bằng `CHAT_MAX_FILE_MB` (không vượt trần). */
export const CHAT_MAX_ATTACHMENT_BYTES = 200 * 1024 * 1024;
/** Ảnh đại diện nhóm (tải từ máy hoặc chọn từ ảnh đã gửi): PNG/JPEG/WebP/GIF, tối đa 5 MB. */
export const CHAT_GROUP_AVATAR_MAX_BYTES = 5 * 1024 * 1024;
/** Tin "đã nhận", "đã xem" chỉ phát tín hiệu cho nhóm nhỏ; cuộc chung toàn công ty xem lại khi mở. */
export const CHAT_RECEIPT_SIGNAL_MAX_MEMBERS = 50;

export const CHAT_IMAGE_CONTENT_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export const CHAT_VIDEO_CONTENT_TYPES = ['video/mp4', 'video/quicktime', 'video/webm', 'video/3gpp', 'video/x-m4v'] as const;
export const CHAT_AUDIO_CONTENT_TYPES = ['audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/mpeg', 'audio/webm', 'audio/ogg', 'audio/wav', 'audio/x-wav'] as const;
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
  // Video (chọn ảnh/video trong chat, chia sẻ từ ứng dụng khác): gửi như tệp, xem trước bằng trình phát của trình duyệt/app.
  ...CHAT_VIDEO_CONTENT_TYPES,
  // Ảnh HEIC/HEIF gốc của iPhone: app tự đổi sang JPEG trước khi gửi; còn sót (máy cũ, tệp từ Files) thì vẫn gửi được như tệp.
  'image/heic',
  'image/heif',
  // Ghi âm (app gửi `audio/mp4`, trình duyệt `audio/webm`/`audio/ogg`) và tệp âm thanh thường.
  ...CHAT_AUDIO_CONTENT_TYPES,
] as const;

export function isChatImageType(contentType: string): boolean {
  return (CHAT_IMAGE_CONTENT_TYPES as readonly string[]).includes(contentType.toLowerCase());
}

export function isChatVideoType(contentType: string): boolean {
  return (CHAT_VIDEO_CONTENT_TYPES as readonly string[]).includes(contentType.toLowerCase());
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
  /**
   * Tự rời nhóm. `silent`: "Rời nhóm trong im lặng" (như Zalo): tin này CHỈ trưởng/phó nhóm lúc đó thấy, thành viên khác không thấy,
   * cuộc không nhảy lên đầu danh sách của ai.
   */
  | { readonly type: 'member.left'; readonly silent?: boolean }
  | { readonly type: 'title.changed'; readonly title: string }
  /** Đặt ảnh đại diện nhóm; gỡ ảnh thì có `removed: true`. */
  | { readonly type: 'avatar.changed'; readonly removed?: boolean }
  /** Trưởng nhóm bổ nhiệm (`deputy`) hoặc gỡ (`member`) phó nhóm. */
  | { readonly type: 'role.changed'; readonly userId: string; readonly role: 'deputy' | 'member' }
  /** Trưởng nhóm nhường quyền cho `userId`. */
  | { readonly type: 'owner.transferred'; readonly userId: string }
  /** Vào nhóm bằng liên kết mời hoặc được duyệt yêu cầu tham gia. */
  | { readonly type: 'member.joined'; readonly viaLink?: boolean }
  | { readonly type: 'note.created'; readonly title: string }
  | { readonly type: 'poll.created'; readonly question: string };

export interface ChatReactionSummary {
  readonly reaction: ChatReaction;
  readonly userIds: readonly string[];
}

/** Ảnh/tệp của tin gốc được trích trong tin trả lời: đủ để vẽ ảnh thu nhỏ (qua đường lấy URL tệp sẵn có, kiểm quyền như xem ảnh) hoặc biểu tượng + tên tệp. */
export interface ChatReplyAttachment {
  readonly id: string;
  readonly isImage: boolean;
  readonly fileName: string;
  readonly contentType: string;
}

/**
 * Trích dẫn tin gốc trong tin trả lời (như Zalo). Các trường sau `hasAttachments` là THÊM sau (trả lời đúng một ảnh trong album): vắng ở
 * máy chủ cũ, app cũ bỏ qua được.
 */
export interface ChatReplyPreview {
  readonly id: string;
  readonly senderId: string;
  /**
   * Chữ trích của tin gốc. Tin gốc không có chữ mà có tệp: máy chủ điền nhãn thay thế (`[Ảnh]`, `[Ảnh 3/6]`, `[Tệp] bao-gia.pdf`; xem
   * `chatReplyFallbackExcerpt`) để app bản cũ (chỉ đọc `excerpt`) không hiện ô trống. App mới đọc `text` + `attachment`. Rỗng khi tin gốc đã thu hồi.
   */
  readonly excerpt: string;
  readonly isDeleted: boolean;
  readonly hasAttachments: boolean;
  /** Chữ THẬT của tin gốc (đã rút gọn), rỗng khi tin gốc chỉ có tệp. Vắng ở máy chủ cũ: dùng `excerpt`. */
  readonly text?: string;
  /**
   * Ảnh/tệp được trả lời: ảnh người trả lời đã chọn trong album (`SendChatMessageRequest.replyToAttachmentId`); không chọn mà tin gốc có
   * tệp thì là ảnh đầu (không có ảnh thì tệp đầu), kể cả tin trả lời gửi trước khi có tính năng này. `null` khi tin gốc đã thu hồi, không
   * có tệp, hoặc ảnh đã chọn không còn.
   */
  readonly attachment?: ChatReplyAttachment | null;
  /** Vị trí (tính từ 0) của `attachment` giữa các tệp CÙNG LOẠI của tin gốc (ảnh với ảnh, tệp khác với tệp khác), theo thứ tự gửi. */
  readonly attachmentIndex?: number;
  /** Số tệp cùng loại với `attachment` trong tin gốc (album 6 ảnh: 6), để ghi "Ảnh 3/6". */
  readonly attachmentCount?: number;
}

/**
 * Dữ liệu của tin `call` (thẻ cuộc gọi trong hội thoại, như Zalo). Máy chủ tạo MỘT tin khi cuộc gọi kết thúc (mọi `endReason`), người gửi là
 * người gọi; mỗi người thấy thẻ theo góc nhìn của mình, client tự suy từ `participants` + id người xem:
 * - người gọi (`initiatorId` = mình): có `answeredAt` thì "đã gọi, <thời lượng>"; không thì `endReason` `cancelled` = "đã huỷ", `declined` = "bị từ chối",
 *   `busy` = "máy bận", còn lại (`timeout`) = "không trả lời";
 * - người được mời: trạng thái của mình `left` (đã nghe máy) = "cuộc gọi, <thời lượng>", `declined` = "đã từ chối", `missed`/`busy`/`invited` = "cuộc gọi nhỡ".
 * - `endReason: 'join_timeout'` (đã nhận máy nhưng không nối được tiếng): cả hai bên thấy "Không kết nối được" (kèm "Gọi lại"), không tính thời lượng.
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
  /** Thời lượng đàm thoại (giây, từ lúc hai bên có tiếng; máy chủ cũ / không theo dõi được phòng: từ lúc có người nhận); 0 khi không ai nhận hoặc `failed`. */
  readonly durationSeconds: number;
  /** `failed`: đã nhận máy nhưng không nối được tiếng ("Không kết nối được"); bản app cũ chưa biết thì hiện như lý do lạ. */
  readonly endReason: 'hangup' | 'cancelled' | 'declined' | 'timeout' | 'busy' | 'host_ended' | 'join_timeout';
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
  /**
   * Người xem đã "Lưu tin nhắn" này (xem {@link ChatSavedMessagePage}); chỉ của riêng người xem, người khác không thấy. Máy chủ chỉ gửi `true`:
   * vắng = chưa lưu (hoặc máy chủ cũ / tenant chưa chạy migration 0095). Giống `ConnectMessageView.saved` của ERP Connect.
   */
  readonly saved?: boolean;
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

/** Vai trò trong nhóm: trưởng nhóm, phó nhóm, thành viên (như Zalo). */
export type ChatMemberRole = 'owner' | 'deputy' | 'member';

/** Mốc đã đọc / đã nhận của một thành viên. */
export interface ChatMemberView {
  readonly userId: string;
  readonly role: ChatMemberRole;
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
  readonly myRole: ChatMemberRole | null;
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
   * Người xem được đổi ảnh đại diện và tên của cuộc này. Chỉ máy chủ điền cho CUỘC CHUNG toàn công ty (cuộc 'company' cũ, hoặc nhóm
   * `companyWide`: có quyền `core.chat.company.manage`, hoặc là trưởng nhóm); vắng ở nhóm thường và 1-1 (theo thiết lập nhóm).
   */
  readonly canManage?: boolean;
  /**
   * Nhóm chung toàn công ty (migration core 0080: cuộc 'company' cũ thành nhóm thường có danh sách thành viên). Vẫn là `kind: 'group'`
   * (thêm/xoá/duyệt thành viên như nhóm) nhưng ghim đầu danh sách, hiện nhãn "Nhóm chung công ty"; người có quyền
   * `core.chat.company.manage` (hoặc quản trị) là thành viên thường thì được coi như phó nhóm (`myRole` máy chủ trả 'deputy'), và chỉ
   * người có quyền đó hoặc trưởng nhóm đổi được tên/ảnh (`canManage`). Máy chủ mới luôn gửi; vắng (máy chủ cũ) là false.
   */
  readonly companyWide?: boolean;
  /** Nhóm: thiết lập quản lý nhóm (vắng ở máy chủ cũ hoặc tenant chưa chạy migration 0056 = mặc định, xem `DEFAULT_CHAT_GROUP_SETTINGS`). */
  readonly groupSettings?: ChatGroupSettings;
}

/**
 * Quản lý nhóm (như Zalo, chỉ trưởng/phó nhóm đổi được). Mặc định: cho phép hết, không duyệt.
 * - `membersEditInfo`: thành viên đổi tên, ảnh nhóm;
 * - `membersPin`: thành viên ghim tin nhắn, tạo ghi chú, tạo bình chọn;
 * - `membersPost`: thành viên gửi tin (tắt = chỉ trưởng/phó nhóm gửi tin);
 * - `joinApproval`: thành viên mới (thêm bởi thành viên thường hoặc vào qua liên kết) phải được trưởng/phó nhóm duyệt.
 */
export interface ChatGroupSettings {
  readonly membersEditInfo: boolean;
  readonly membersPin: boolean;
  readonly membersPost: boolean;
  readonly joinApproval: boolean;
}

export const DEFAULT_CHAT_GROUP_SETTINGS: ChatGroupSettings = {
  membersEditInfo: true,
  membersPin: true,
  membersPost: true,
  joinApproval: false,
};

/** Trưởng nhóm và phó nhóm: được quản lý nhóm. */
export function isChatGroupAdmin(role: ChatMemberRole | null | undefined): boolean {
  return role === 'owner' || role === 'deputy';
}

export interface ChatGroupMemberView {
  readonly userId: string;
  readonly role: ChatMemberRole;
  readonly joinedAt: string;
}

export interface ChatJoinRequestView {
  readonly userId: string;
  /** Người thêm hộ; trùng `userId` là tự xin vào qua liên kết. */
  readonly requestedBy: string;
  readonly requestedAt: string;
}

/**
 * `GET conversations/:id/group-info`: những thứ của nhóm mà danh sách cuộc không mang: vai trò từng thành viên, liên kết mời
 * (`inviteToken` null = chưa bật liên kết) và yêu cầu chờ duyệt (chỉ trưởng/phó nhóm thấy, người khác nhận mảng rỗng).
 * Đường dẫn mời trên web: `chatInviteLink(token)`.
 */
export interface ChatGroupInfo {
  readonly settings: ChatGroupSettings;
  readonly members: readonly ChatGroupMemberView[];
  readonly inviteToken: string | null;
  readonly joinRequests: readonly ChatJoinRequestView[];
}

/** `PATCH conversations/:id/group-settings` (trưởng/phó nhóm): chỉ gửi khoá cần đổi. */
export type UpdateChatGroupSettingsRequest = Partial<ChatGroupSettings>;

/** `PUT conversations/:id/members/:userId/role` (trưởng nhóm): bổ nhiệm hoặc gỡ phó nhóm. */
export interface SetChatMemberRoleRequest {
  readonly role: 'deputy' | 'member';
}

/** `POST conversations/:id/transfer-owner` (trưởng nhóm): nhường quyền trưởng nhóm, người cũ thành thành viên. */
export interface TransferChatOwnerRequest {
  readonly userId: string;
}

/** Đường dẫn tham gia nhóm bằng liên kết; web mở hộp thoại tham gia ở `#chat/join/<token>`. */
export function chatInviteLink(token: string): string {
  return `/dashboard#chat/join/${encodeURIComponent(token)}`;
}

/** Xem trước nhóm trước khi vào (`GET conversations/join/:token`). */
export interface ChatJoinPreview {
  readonly conversationId: string;
  readonly title: string;
  readonly memberCount: number;
  readonly avatarVersion: number | null;
  /** Đã là thành viên. */
  readonly joined: boolean;
  /** Đã xin vào và đang chờ duyệt. */
  readonly pending: boolean;
  readonly requiresApproval: boolean;
}

/** `POST conversations/join/:token`: vào nhóm ngay (`joined`) hoặc gửi yêu cầu chờ duyệt (`pending`). */
export interface ChatJoinResult {
  readonly status: 'joined' | 'pending';
  readonly conversation: ChatConversationView | null;
}

/** Ghi chú nhóm (ghim lên đầu bảng tin được). */
export interface ChatNoteView {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly pinned: boolean;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedBy: string;
  readonly updatedAt: string;
}

export const CHAT_NOTE_TITLE_MAX = 120;
export const CHAT_NOTE_BODY_MAX = 5000;
/** Số ghi chú ghim tối đa của một nhóm. */
export const CHAT_MAX_PINNED_NOTES = 3;

/** `POST conversations/:id/notes` và `PATCH conversations/:id/notes/:noteId` (chỉ khoá cần đổi). */
export interface SaveChatNoteRequest {
  readonly title?: string;
  readonly body?: string;
  readonly pinned?: boolean;
}

export interface ChatPollOptionView {
  readonly id: string;
  readonly label: string;
  readonly voteCount: number;
  /** Người đã chọn; rỗng với bình chọn ẩn danh (chỉ người tạo cũng không thấy). */
  readonly voterIds: readonly string[];
  /** Mình đã chọn lựa chọn này. */
  readonly voted: boolean;
}

export interface ChatPollView {
  readonly id: string;
  readonly question: string;
  readonly multiple: boolean;
  readonly allowAddOptions: boolean;
  readonly anonymous: boolean;
  /** Hạn bình chọn (ISO); null là không hạn. */
  readonly endsAt: string | null;
  /** Đã khoá (thủ công hoặc hết hạn). */
  readonly closed: boolean;
  readonly createdBy: string;
  readonly createdAt: string;
  /** Số người đã bình chọn (mỗi người một lần dù chọn nhiều). */
  readonly voterCount: number;
  readonly options: readonly ChatPollOptionView[];
}

export const CHAT_POLL_QUESTION_MAX = 200;
export const CHAT_POLL_OPTION_MAX = 200;
export const CHAT_POLL_MIN_OPTIONS = 2;
export const CHAT_POLL_MAX_OPTIONS = 20;

/** `POST conversations/:id/polls`. */
export interface CreateChatPollRequest {
  readonly question: string;
  readonly options: readonly string[];
  readonly multiple?: boolean;
  readonly allowAddOptions?: boolean;
  readonly anonymous?: boolean;
  readonly endsAt?: string | null;
}

/** `PUT conversations/:id/polls/:pollId/votes`: thay toàn bộ lựa chọn của mình; mảng rỗng là bỏ phiếu. */
export interface VoteChatPollRequest {
  readonly optionIds: readonly string[];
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

/** Kết quả tìm tin trong một cuộc: `GET conversations/:id/messages/search?q=&before=`; trang kế bằng `before` = id tin cuối danh sách. Không phân biệt dấu. */
export interface ChatMessageSearchPage {
  readonly messages: readonly ChatMessageView[];
  readonly hasMore: boolean;
}

/*
 * Tìm kiếm như Zalo (chat nội bộ, mọi hội thoại mình đang tham gia). Không phân biệt hoa thường và DẤU ("thong bao" ra "Thông báo"), chứa chuỗi con.
 *  - `GET {CHAT_API_ROOT}/search/messages?q=&before=&limit=` → `ChatGlobalMessageSearchPage`: tin chữ, mới → cũ; bỏ tin thu hồi, tin hệ thống, tin trước
 *    mốc "Xoá lịch sử" của mình, tin mình đã "Xoá chỉ ở phía tôi". Trang kế: `before` = `nextBefore`.
 *  - `GET {CHAT_API_ROOT}/search/files?q=&limit=` → `ChatGlobalFileSearchPage`: tệp đã gửi, theo tên tệp, mới → cũ (quét tối đa `CHAT_FILE_SEARCH_SCAN` tệp gần nhất).
 *  - `GET {CHAT_API_ROOT}/groups` → `ChatMyGroupsResponse`: mọi nhóm mình đang tham gia ("Nhóm của tôi (N)"), kể cả nhóm đã "Ẩn trò chuyện".
 * Câu tìm ngắn hơn `CHAT_GLOBAL_SEARCH_MIN_LENGTH` (sau trim) trả trang rỗng.
 */
export const CHAT_GLOBAL_SEARCH_MIN_LENGTH = 2;
export const CHAT_GLOBAL_SEARCH_PAGE_SIZE = 20;
export const CHAT_GLOBAL_SEARCH_PAGE_MAX = 50;
export const CHAT_FILE_SEARCH_SCAN = 3000;

export interface ChatGlobalMessageHit {
  readonly conversationId: string;
  readonly message: ChatMessageView;
}

export interface ChatGlobalMessageSearchPage {
  readonly hits: readonly ChatGlobalMessageHit[];
  readonly hasMore: boolean;
  /** Id tin cuối trang (gửi lại làm `before`); null khi hết. */
  readonly nextBefore: string | null;
}

export interface ChatGlobalFileHit {
  readonly conversationId: string;
  readonly messageId: string;
  readonly senderId: string;
  readonly createdAt: string;
  readonly attachment: ChatAttachmentView;
}

export interface ChatGlobalFileSearchPage {
  readonly hits: readonly ChatGlobalFileHit[];
  readonly hasMore: boolean;
}

export interface ChatMyGroupsResponse {
  /** Nhóm (và cuộc chung toàn công ty) mình đang là thành viên, sắp theo tên. */
  readonly groups: readonly ChatConversationView[];
  /** Id các nhóm đang "Ẩn trò chuyện" (không nằm trong danh sách chat cho tới khi có tin mới). */
  readonly hiddenIds: readonly string[];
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

/* ------------------------- Thao tác tin nhắn theo từng người (migration core 0095) ------------------------- */
/*
 * Như Zalo, cùng nghĩa với thao tác tin nhắn của ERP Connect (`connect-message-actions.ts`). Mọi thao tác chỉ đổi dữ liệu của CHÍNH người gọi
 * (id lấy từ phiên), người khác không biết; xong thì máy chủ phát `prefs.changed` (chỉ tới chính người đó) để các thiết bị khác tải lại.
 * Tin của cuộc người gọi không vào được (không là thành viên, đã rời nhóm) hoặc không còn thấy (trước mốc "Xoá lịch sử", đã "Xoá chỉ ở phía tôi")
 * trả 404 như không tồn tại. Tenant chưa chạy migration 0095: đọc như chưa lưu/ẩn gì, lưu và ẩn trả 503.
 *
 *  - `POST {CHAT_API_ROOT}/messages/:id/hide` → 204. "Xoá chỉ ở phía tôi": tin biến mất khỏi trang tin, tìm kiếm, tin ghim, mục chia sẻ và số chưa
 *    đọc của người gọi (mọi thiết bị); tin cuối ở danh sách cuộc của người gọi lùi về tin gần nhất chưa ẩn (`lastMessageAt` vẫn là giờ tin mới
 *    nhất của cuộc, dùng để xếp). Được với mọi tin người gọi đang thấy (của mình hay của người khác, cả tin đã thu hồi, tin hệ thống); gọi lại
 *    là không đổi gì. Tin đã lưu thì bỏ lưu luôn.
 *  - `PUT {CHAT_API_ROOT}/messages/:id/save` → {@link ChatSaveMessageResponse}; `DELETE .../save` → cùng kiểu (`saved: false`). Chỉ lưu được tin chữ
 *    (kể cả tin kèm tệp, nhãn dán, vị trí) chưa thu hồi (tin đã thu hồi: 409; tin hệ thống/cuộc gọi: 400); tối đa {@link CHAT_SAVED_MESSAGES_MAX} tin
 *    mỗi người (vượt: 409). Lưu lại tin đã lưu thì giữ nguyên thời điểm lưu.
 *  - `GET {CHAT_API_ROOT}/saved-messages?conversationId=&before=&limit=` → {@link ChatSavedMessagePage}.
 *  - `POST {CHAT_API_ROOT}/messages/:id/unread` → {@link ChatMarkUnreadResponse}. "Đánh dấu chưa đọc từ tin này".
 */

/** Số tin đã lưu tối đa của mỗi người (tin đã bị thu hồi không tính). */
export const CHAT_SAVED_MESSAGES_MAX = 1000;
/** Số tin mỗi trang "Tin nhắn đã lưu" khi không gửi `limit` (tối đa `CHAT_MAX_PAGE_SIZE`). */
export const CHAT_SAVED_PAGE_SIZE = 30;

/** Kết quả `PUT/DELETE messages/:id/save`. */
export interface ChatSaveMessageResponse {
  readonly messageId: string;
  readonly saved: boolean;
  /** Thời điểm lưu (ISO); null khi vừa bỏ lưu. */
  readonly savedAt: string | null;
}

/** Tham số của `GET saved-messages`. */
export interface ChatSavedMessagesQuery {
  /** Chỉ tin đã lưu của một cuộc (phải vào được cuộc đó, không thì 404). Vắng = mọi cuộc. */
  readonly conversationId?: string;
  /** `nextBefore` của trang trước (chuỗi mờ, không tự dựng). */
  readonly before?: string | null;
  /** Mặc định {@link CHAT_SAVED_PAGE_SIZE}, tối đa `CHAT_MAX_PAGE_SIZE`. */
  readonly limit?: number;
}

/** Một tin trong "Tin nhắn đã lưu". */
export interface ChatSavedMessage {
  /** Như ở trang tin (đã giải mã), luôn có `saved: true`. */
  readonly message: ChatMessageView;
  readonly conversationId: string;
  readonly conversationKind: ChatConversationKind;
  /** Tên nhóm / tên cuộc chung; 1-1 là null (giao diện dùng tên của `peerUserId`, như `ChatConversationView.title`). */
  readonly conversationTitle: string | null;
  /** 1-1: người còn lại; nhóm và cuộc chung: null. */
  readonly peerUserId: string | null;
  readonly savedAt: string;
}

/**
 * Trang "Tin nhắn đã lưu", MỚI LƯU TRƯỚC. Chỉ gồm tin người gọi còn mở được trong cuộc: bỏ tin đã thu hồi (dòng lưu vẫn giữ nhưng không hiện,
 * không tính vào hạn mức), tin trước mốc "Xoá lịch sử" của người gọi, tin ở cuộc người gọi đã rời.
 */
export interface ChatSavedMessagePage {
  readonly items: readonly ChatSavedMessage[];
  readonly hasMore: boolean;
  /** Truyền lại làm `before` để lấy trang kế; null = hết. */
  readonly nextBefore: string | null;
}

/**
 * Kết quả "Đánh dấu chưa đọc từ tin này": mốc đã đọc của CHÍNH người gọi lùi về ngay trước tin đó (chỉ lùi, không tiến) và cuộc bật
 * `markedUnread` như `PATCH conversations/:id { markedUnread: true }`. Mở/đọc lại cuộc (`POST conversations/:id/read`) là hết.
 * Mốc đọc này cũng là mốc "đã xem" người khác thấy (`ChatMemberView.lastReadAt`), nên tin từ đó trở đi hiện lại "Đã nhận" với họ cho tới khi đọc lại.
 */
export interface ChatMarkUnreadResponse {
  readonly conversationId: string;
  /** Số tin chưa đọc của người gọi sau khi đánh dấu (tin của chính mình, tin hệ thống không tính; tối đa như `unreadCount`). */
  readonly unreadCount: number;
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
  /**
   * "Ẩn trạng thái hoạt động": bật thì đồng nghiệp và khách không thấy mình đang trực tuyến hay "hoạt động lúc …" (ảnh chụp `GET /api/realtime/v1/presence`
   * và tín hiệu `core.presence.changed` bỏ mình; chat với khách cũng bỏ). Không đối ứng: vẫn thấy người khác. Máy chủ cũ không có trường này: coi là `false`.
   */
  readonly hidePresence: boolean;
}

/** Chỉ gửi trường muốn đổi (bản app cũ chỉ gửi `hideReadReceipts`: cài đặt còn lại giữ nguyên). Phải có ít nhất một trường. */
export interface UpdateChatSettingsRequest {
  readonly hideReadReceipts?: boolean;
  readonly hidePresence?: boolean;
}

/** Sự kiện tích hợp: một người vừa bật/tắt "Ẩn trạng thái hoạt động" (realtime-api làm mới danh sách ẩn và báo đồng nghiệp). */
export const CORE_PRESENCE_PRIVACY_CHANGED_EVENT = 'core.presence.privacy-changed';

export interface CorePresencePrivacyChangedPayload {
  readonly userId: string;
  readonly hidden: boolean;
}

export interface SendChatMessageRequest {
  readonly body: string;
  /** Gửi vị trí (tĩnh hoặc trực tiếp); `body` có thể để trống, máy chủ tự dựng chữ dự phòng. */
  readonly location?: SendChatLocation;
  /** Gửi nhãn dán: id hợp lệ trong `CHAT_STICKERS` (id lạ bị từ chối 400). `body` có thể để trống, máy chủ đặt chữ dự phòng; không kèm tệp hay vị trí. */
  readonly sticker?: string;
  readonly mentions?: readonly string[];
  readonly replyToId?: string | null;
  /**
   * Trả lời đúng MỘT ảnh/tệp của tin `replyToId` (một ảnh trong album). Phải là tệp của chính tin đó (sai thì 400; tin gốc đã thu hồi thì
   * bỏ qua). Vắng: trả lời cả tin (trích dẫn lấy ảnh đầu).
   */
  readonly replyToAttachmentId?: string | null;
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
  /** Chỉ khi hỏi bằng `after` (trang cũ đến mới): truyền lại làm `after` để lấy trang mới hơn; null khi hết. */
  readonly nextAfter?: string | null;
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

/** `POST /conversations/:id/leave` (thân rỗng = rời bình thường, cả nhóm thấy "đã rời nhóm"). */
export interface LeaveChatGroupRequest {
  /** Rời nhóm trong im lặng (như Zalo): chỉ trưởng/phó nhóm biết, thành viên khác không thấy tin nào. */
  readonly silent?: boolean;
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
  /**
   * Thành viên KHÔNG được báo vì đã tắt thông báo cuộc này (không được @nhắc): worker gửi gói im lặng chỉ đổi số trên biểu tượng app (không kêu, số vẫn
   * tăng). Vắng ở gói cũ; tối đa vài trăm người.
   */
  readonly silentUserIds?: readonly string[];
  /** Worker đặt khi doanh nghiệp bật "Ẩn nội dung trong thông báo đẩy" (không bao giờ có trong outbox). */
  readonly hidePreview?: boolean;
}

/**
 * Tính năng theo doanh nghiệp (Super admin bật ở Hạn mức & tính năng, mặc định tắt): thông báo đẩy FCM/APNs/Web Push của chat nội bộ, chat công việc
 * và chat khách chỉ ghi "Tin nhắn mới từ <tên>", không kèm nội dung. Cùng khoá với danh mục `LIMIT_FEATURES` (contracts-tenancy).
 */
export const CHAT_PUSH_HIDE_PREVIEW_FEATURE = 'feature.push_hide_preview';

/** Chữ thông báo đẩy khi ẩn nội dung. */
export function chatPushPrivateTitle(senderName: string): string {
  return `Tin nhắn mới từ ${senderName.trim() || 'đồng nghiệp'}`;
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
  /**
   * Hội thoại KHÔNG thuộc chat nội bộ (tin khách nhắn ở ERP Connect): bấm thông báo khi còn tab ERP thì trang mở hội thoại khách trong khung chat (nếu có trong
   * danh sách của mình), không có thì chuyển tới `url`. Vắng = chat nội bộ / chat công việc.
   */
  readonly external?: boolean;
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

/** Thẻ thông báo của một tin (thông báo cũ trước khi chat công việc chuyển sang thẻ theo luồng {@link chatWorkNoticeTag}). */
export function chatNoticeTag(messageId: string): string {
  return `ep-chat:${messageId}`;
}

/** Tiền tố thẻ thông báo chat công việc / trao đổi chung dự án theo LUỒNG (kênh chat của Workspace). */
export const CHAT_WORK_NOTICE_TAG_PREFIX = 'ep-chat-w:';

/**
 * Thẻ thông báo chat công việc / trao đổi chung dự án theo LUỒNG (`threadId` = kênh chat): nhiều tin của cùng một luồng chỉ để lại MỘT thông báo trên máy (tin sau
 * thay tin trước), xoá tin mới nhất thay đúng thông báo đó. `ep-chat-w:` + uuid = 46 byte, dưới trần 64 byte của `apns-collapse-id`.
 */
export function chatWorkNoticeTag(threadId: string): string {
  return `${CHAT_WORK_NOTICE_TAG_PREFIX}${threadId.toLowerCase()}`;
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
 * Thẻ thông báo của một hội thoại NGOÀI chen vào danh sách chat (nguồn `sourceKey`, ví dụ `connect` = tin khách nhắn ở ERP Connect): máy chủ (Web Push, FCM) và trang
 * (thông báo Windows, toast) dùng cùng thẻ để không báo trùng; tin sau thay tin trước. `ep-chat-x:connect:` + uuid = 54 byte, dưới trần 64 byte của `apns-collapse-id`.
 */
export function chatExternalNoticeTag(sourceKey: string, conversationId: string): string {
  return `ep-chat-x:${sourceKey}:${conversationId.toLowerCase()}`;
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
  /** Phiên bản app đang chạy (vd `1.4.0`), để chỉ báo "có bản mới" cho máy còn bản cũ. App cũ không gửi. */
  readonly appVersion?: string;
  /** Số build (Android = versionCode, iOS = CFBundleVersion). */
  readonly appBuild?: number;
}

/** Phiên bản app gửi khi đăng ký thiết bị: số chấm tối đa 4 phần, ≤ 32 ký tự. */
const APP_VERSION_PATTERN = /^\d+(\.\d+){0,3}$/;

export function isValidAppVersion(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 32 && APP_VERSION_PATTERN.test(value);
}

export function isValidAppBuild(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2_147_483_647;
}

export interface DeleteFcmDeviceRequest {
  readonly token?: string;
  readonly deviceId?: string;
}

export interface FcmPushStatus {
  readonly enabled: boolean;
  readonly tokens: number;
}

