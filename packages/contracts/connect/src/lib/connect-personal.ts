/**
 * VÙNG "CÁ NHÂN" của khách (phần W7, docs/svn-connect-mau/w7-ca-nhan.md; mẫu màn 19–24 bản cá nhân + sơ đồ "Cá nhân"): bạn bè, nhóm cá nhân, sự kiện, nhật ký,
 * chia sẻ tệp "chỉ lưu điện thoại". Dữ liệu nằm NGOÀI mọi doanh nghiệp: ở một DB riêng của "vùng cá nhân" (tenant hệ thống ẩn, không có nhân viên ERP nào),
 * thẻ của vùng này chỉ dùng được ở vùng này (và ngược lại: thẻ doanh nghiệp không đọc được dữ liệu cá nhân).
 *
 * Đường dẫn: `/api/connect/v1/personal/*` (thẻ cá nhân `cx1` của vùng cá nhân, Bearer) và chat dùng LẠI nguyên các route `/api/connect/v1/chat/*` với thẻ đó.
 * Thẻ cá nhân lấy bằng thẻ TÀI KHOẢN: `POST /api/connect/v1/personal/session`.
 */
import type { CustomerSessionResponse } from './connect-contracts.js';
import type { ConnectGroupEventView } from './connect-invite-groups.js';

/** Mã (slug) cố định của vùng cá nhân trong đường dẫn cổng khách và trong thông báo đẩy (`tenantCode`): `/ca-nhan/chat/<id>`, `/ca-nhan/nhom/<mã>`, `/ca-nhan/moi/<mã>`. */
export const CONNECT_PERSONAL_SPACE_SLUG = 'ca-nhan';
export const CONNECT_PERSONAL_SPACE_NAME = 'Cá nhân';
/** Câu cam kết dưới danh sách (mẫu màn 19). */
export const CONNECT_PERSONAL_PRIVACY_NOTE = 'Nhóm cá nhân tách biệt hoàn toàn với dữ liệu công ty: không ai trong ERP xem được, không bị gắn nghiệp vụ.';

export const isPersonalSpaceCode = (code: string | null | undefined): boolean => (code ?? '').trim().toLowerCase() === CONNECT_PERSONAL_SPACE_SLUG;

/* ------------------------------------------------------------------ Cấu hình (Super admin) ------------------------------------------------------------------ */

/** Cấu hình vùng cá nhân, chỉnh ở Super admin › SVN Connect › "Vùng Cá nhân" (`GET|PUT /api/platform/v1/connect-admin/personal-space`). */
export interface ConnectPersonalSpaceSettings {
  /** Tắt: mọi route cá nhân trả 404 "Vùng cá nhân chưa mở" (dữ liệu giữ nguyên). */
  readonly enabled: boolean;
  /** "Chỉ lưu điện thoại": tệp/ảnh trong chat cá nhân chỉ nằm trên máy chủ tới khi MỌI người nhận đã tải, hoặc tối đa chừng này ngày. */
  readonly relayTtlDays: number;
  /** Dung lượng tối đa mỗi tệp gửi trong chat cá nhân (MB). */
  readonly relayFileMaxMb: number;
  readonly diaryMaxImages: number;
  readonly diaryImageMaxMb: number;
  readonly friendLimit: number;
  readonly groupMaxMembers: number;
  /** Link mời bạn bè / mời vào nhóm: hạn mặc định (giờ) và số lượt mặc định. */
  readonly inviteDefaultHours: number;
  readonly inviteDefaultUses: number;
  /**
   * Gọi cá nhân/nhóm (khách ↔ khách trong vùng cá nhân, phần "fix gọi cá nhân"): tắt thì mọi hội thoại cá nhân không có nút gọi và máy chủ từ chối gọi
   * (vẫn giữ nguyên dữ liệu). Mặc định bật.
   */
  readonly callsEnabled: boolean;
  /** Số người tối đa một cuộc gọi cá nhân (2–50; còn bị trần cứng của hệ thống `CALL_MAX_PARTICIPANTS`). Chat 1-1 bạn bè chỉ đổ chuông một người. */
  readonly callMax: number;
}

export const CONNECT_DEFAULT_PERSONAL_SPACE_SETTINGS: ConnectPersonalSpaceSettings = {
  enabled: true,
  relayTtlDays: 7,
  relayFileMaxMb: 50,
  diaryMaxImages: 9,
  diaryImageMaxMb: 10,
  friendLimit: 2000,
  groupMaxMembers: 200,
  inviteDefaultHours: 24 * 7,
  inviteDefaultUses: 50,
  callsEnabled: true,
  callMax: 8,
};

/** Giới hạn cứng của từng khoá cấu hình (Super admin không đặt ra ngoài khoảng này). */
export const CONNECT_PERSONAL_SETTING_RANGES: Readonly<Record<Exclude<keyof ConnectPersonalSpaceSettings, 'enabled' | 'callsEnabled'>, readonly [number, number]>> = {
  relayTtlDays: [1, 90],
  relayFileMaxMb: [1, 500],
  diaryMaxImages: [0, 20],
  diaryImageMaxMb: [1, 30],
  friendLimit: [10, 10_000],
  groupMaxMembers: [3, 2000],
  inviteDefaultHours: [1, 24 * 365],
  inviteDefaultUses: [1, 1000],
  callMax: [2, 50],
};

/** GET `connect-admin/personal-space` */
export interface ConnectPersonalSpaceAdmin {
  /** Đã có tenant hệ thống của vùng cá nhân chưa (chạy script dựng một lần khi deploy, xem tài liệu W7). */
  readonly provisioned: boolean;
  readonly settings: ConnectPersonalSpaceSettings;
  /** Số tài khoản đã bật Cá nhân (chỉ số đếm, không lộ ai). */
  readonly accounts: number;
  readonly updatedAt: string | null;
}

/* ------------------------------------------------------------------ Phiên ------------------------------------------------------------------ */

/**
 * POST `personal/session` (thẻ TÀI KHOẢN). Trả thẻ cá nhân TRONG THÂN (kể cả web: web giữ trong bộ nhớ, gửi `Authorization: Bearer`, không ghi cookie để không đè
 * phiên doanh nghiệp đang mở). App (`x-connect-client: mobile`) nhận thêm `refreshToken` (làm mới bằng `POST auth/refresh` như thẻ doanh nghiệp).
 * `profile.tenantCode` = {@link CONNECT_PERSONAL_SPACE_SLUG}.
 */
export interface ConnectPersonalSessionResponse extends CustomerSessionResponse {
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly settings: Pick<ConnectPersonalSpaceSettings, 'relayTtlDays' | 'relayFileMaxMb' | 'diaryMaxImages' | 'diaryImageMaxMb' | 'groupMaxMembers' | 'callsEnabled' | 'callMax'>;
}

/* ------------------------------------------------------------------ Trang chính "Cá nhân" (màn 19) ------------------------------------------------------------------ */

/** Một dòng của danh sách Cá nhân: nhóm cá nhân hoặc chat 1-1 với bạn bè. Chat dùng `GET chat/conversations` với thẻ cá nhân (cùng `ConnectConversationView`). */
export interface ConnectPersonalChatItem {
  readonly conversationId: string;
  readonly kind: 'group' | 'friend';
  /** Nhóm: tên nhóm; bạn bè: tên bạn. */
  readonly title: string;
  readonly memberCount: number;
  /** Bạn bè: mã tài khoản cá nhân của bạn. */
  readonly friendId: string | null;
  readonly avatarUrl: string | null;
  readonly lastMessagePreview: string | null;
  readonly lastMessageAt: string | null;
  readonly unread: number;
  /** Dòng gợi ý dưới tên (mẫu: "🎉 Sự kiện: Gặp mặt lớp 24/2") khi nhóm có sự kiện sắp tới. */
  readonly upcomingEvent: { readonly title: string; readonly date: string; readonly icon: string } | null;
  /** Chat 1-1 với người đã huỷ kết bạn / đã chặn: chỉ xem lại. */
  readonly readOnly: boolean;
}

/** GET `personal/home` */
export interface ConnectPersonalHome {
  readonly me: { readonly id: string; readonly displayName: string; readonly avatarUrl: string | null };
  readonly chats: readonly ConnectPersonalChatItem[];
  readonly unreadTotal: number;
  readonly incomingRequests: number;
  readonly friendCount: number;
  readonly relayTtlDays: number;
}

/* ------------------------------------------------------------------ Bạn bè ------------------------------------------------------------------ */

export interface ConnectPersonalPerson {
  readonly id: string;
  readonly displayName: string;
  readonly avatarUrl: string | null;
}

export interface ConnectPersonalFriend extends ConnectPersonalPerson {
  readonly since: string;
  /** Chat 1-1 với bạn (tạo khi kết bạn). */
  readonly conversationId: string | null;
}

export type ConnectFriendVia = 'phone' | 'link' | 'qr' | 'code';

export interface ConnectFriendRequestView {
  readonly id: string;
  readonly direction: 'incoming' | 'outgoing';
  readonly person: ConnectPersonalPerson;
  readonly via: ConnectFriendVia;
  readonly message: string | null;
  readonly createdAt: string;
}

/** GET `personal/friends` */
export interface ConnectPersonalFriendsResponse {
  readonly friends: readonly ConnectPersonalFriend[];
  readonly incoming: readonly ConnectFriendRequestView[];
  readonly outgoing: readonly ConnectFriendRequestView[];
  readonly blocked: readonly ConnectPersonalPerson[];
}

/** POST `personal/friends/requests` — "Thêm bạn bằng số điện thoại". */
export interface AddFriendByPhoneBody {
  readonly phone: string;
  readonly message?: string;
}

/**
 * Kết quả gửi lời mời kết bạn. Số chưa có tài khoản, người đó tắt "cho tìm bằng số" hoặc "nhận lời mời kết bạn", hay đã chặn mình: CÙNG một kết quả `sent`
 * (không dò được ai có tài khoản / ai chặn mình). `accepted`: người kia đã mời mình trước nên thành bạn luôn.
 */
export interface AddFriendResponse {
  readonly status: 'sent' | 'accepted' | 'already_friends';
  readonly friend?: ConnectPersonalFriend;
}

/** POST `personal/friends/invite-link` — QR/link kết bạn (mẫu màn 20 bản bạn bè). Mã gốc chỉ trả một lần. */
export interface CreateFriendInviteBody {
  readonly expiresInHours?: number;
  readonly maxUses?: number;
}

export interface ConnectFriendInviteLink {
  readonly id: string;
  readonly code: string;
  readonly shortCode: string | null;
  /** Đường dẫn trong cổng khách: `/ca-nhan/moi/<mã>`. */
  readonly path: string;
  readonly expiresAt: string;
  readonly maxUses: number | null;
  readonly shareText: string;
}

/* ------------------------------------------------------------------ Nhóm cá nhân ------------------------------------------------------------------ */

/** POST `personal/groups` (mẫu "＋ Tạo nhóm / Mời bạn bè"). Chỉ thêm thẳng được BẠN BÈ; người khác mời bằng link nhóm (`chat/conversations/:id/invite-links`). */
export interface CreatePersonalGroupBody {
  readonly title: string;
  readonly friendIds?: readonly string[];
  /** "Admin duyệt trước khi vào" cho người vào bằng link (mặc định bật). */
  readonly joinApproval?: boolean;
  /** Cho thành viên tạo link mời (link của thành viên luôn phải duyệt). */
  readonly membersInvite?: boolean;
}

/* ------------------------------------------------------------------ Lời mời (màn 21 bản cá nhân) ------------------------------------------------------------------ */

/** GET `personal/invite-preview?code=` (công khai, giới hạn theo IP). Mã sai/hết hạn: 404 chung. */
export interface ConnectPersonalInvitePreview {
  readonly kind: 'group' | 'friend';
  /** Nhóm: tên nhóm; bạn bè: tên người mời. */
  readonly title: string;
  readonly memberCount: number | null;
  readonly inviterName: string | null;
  readonly inviterRoleLabel: string | null;
  /** Mã hiển thị ("L12A-5Q9X" hoặc "…ab12"). */
  readonly code: string;
  readonly requireApproval: boolean;
}

/** POST `personal/invites/accept` (thẻ TÀI KHOẢN hoặc thẻ cá nhân). */
export interface AcceptPersonalInviteBody {
  readonly code: string;
  readonly via?: 'link' | 'qr' | 'code';
}

export interface AcceptPersonalInviteResponse {
  readonly kind: 'group' | 'friend';
  /** Nhóm: id nhóm (null khi chờ duyệt); bạn bè: chat 1-1 với người mời. */
  readonly conversationId: string | null;
  readonly pending: boolean;
  readonly friend?: ConnectPersonalFriend;
}

/* ------------------------------------------------------------------ Lịch cá nhân ------------------------------------------------------------------ */

/** GET `personal/events?upcoming=1` — "lịch cá nhân của từng người" (mẫu màn 23): sự kiện của mọi nhóm cá nhân mình đang ở. */
export interface ConnectPersonalEventItem {
  readonly event: ConnectGroupEventView;
  readonly groupTitle: string;
}

/* ------------------------------------------------------------------ Nhật ký cá nhân ------------------------------------------------------------------ */

/** "Riêng tư" = chỉ mình; "Cộng đồng" = bạn bè thấy (sơ đồ: "Nhật ký cá nhân → Riêng tư hoặc cộng đồng"). */
export type ConnectDiaryVisibility = 'private' | 'community';
export const CONNECT_DIARY_VISIBILITY_LABELS: Readonly<Record<ConnectDiaryVisibility, string>> = { private: 'Riêng tư', community: 'Cộng đồng' };
export const CONNECT_DIARY_BODY_MAX = 5000;
export const CONNECT_DIARY_COMMENT_MAX = 1000;

export interface ConnectDiaryImage {
  readonly id: string;
  /** URL ký ngắn hạn (10 phút). */
  readonly url: string | null;
  readonly contentType: string;
}

export interface ConnectDiaryPost {
  readonly id: string;
  readonly author: ConnectPersonalPerson;
  readonly mine: boolean;
  readonly body: string;
  readonly visibility: ConnectDiaryVisibility;
  readonly images: readonly ConnectDiaryImage[];
  readonly likeCount: number;
  readonly likedByMe: boolean;
  readonly commentCount: number;
  readonly createdAt: string;
  readonly updatedAt: string | null;
}

/** GET `personal/diary?scope=mine|feed&before=` — `feed`: bài CỘNG ĐỒNG của bạn bè + bài của mình. */
export interface ConnectDiaryPage {
  readonly items: readonly ConnectDiaryPost[];
  /** Truyền làm `before` để lấy trang kế; null khi hết. */
  readonly nextBefore: string | null;
}

/** POST `personal/diary` — `visibility` vắng thì theo quyền riêng tư `diaryDefaultVisibility` của tài khoản. */
export interface CreateDiaryPostBody {
  readonly body: string;
  readonly visibility?: ConnectDiaryVisibility;
  readonly mediaIds?: readonly string[];
}

/** PATCH `personal/diary/:id` */
export interface UpdateDiaryPostBody {
  readonly body?: string;
  readonly visibility?: ConnectDiaryVisibility;
}

/** POST `personal/diary/media/uploads` → URL tải lên ký sẵn; xong gọi `POST personal/diary/media/:id/complete`. Chỉ ảnh (JPG/PNG/WebP/GIF/HEIC). */
export interface InitiateDiaryMediaBody {
  readonly fileName: string;
  readonly contentType: string;
  readonly sizeBytes: number;
}

export interface InitiateDiaryMediaResponse {
  readonly id: string;
  readonly uploadUrl: string;
  readonly uploadHeaders: Readonly<Record<string, string>>;
}

export interface ConnectDiaryComment {
  readonly id: string;
  readonly author: ConnectPersonalPerson;
  readonly mine: boolean;
  readonly body: string;
  readonly createdAt: string;
}

export const CONNECT_DIARY_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif'] as const;

/* ------------------------------------------------------------------ Tệp "chỉ lưu điện thoại" ------------------------------------------------------------------ */

/**
 * Tệp/ảnh trong chat cá nhân: máy chủ chỉ GIỮ TẠM (chuyển tiếp). Xoá khỏi kho khi mọi người nhận đã tải (`GET chat/attachments/:id/url` của từng người nhận được ghi là
 * "đã tải") hoặc quá `relayTtlDays` ngày. Đã xoá: `GET chat/attachments/:id/url` trả 410 `{ code: 'relay_expired' }`. App phải lưu tệp vào máy khi tải (không chỉ xem tạm).
 */
export const CONNECT_PERSONAL_RELAY_EXPIRED_CODE = 'relay_expired';
export const connectPersonalRelayNote = (days: number): string => `Tệp và ảnh chỉ lưu trên điện thoại: máy chủ xoá sau khi mọi người đã tải, tối đa ${days} ngày.`;

/** Lỗi riêng của vùng cá nhân (trường `code` của lỗi). */
export const CONNECT_PERSONAL_ERRORS = {
  notProvisioned: 'personal_not_ready',
  disabled: 'personal_disabled',
  wrongSpace: 'personal_wrong_space',
  friendLimit: 'friend_limit',
  relayExpired: CONNECT_PERSONAL_RELAY_EXPIRED_CODE,
} as const;
