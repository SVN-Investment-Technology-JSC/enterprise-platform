/**
 * Họp bằng link (docs/internal-calls.md, mục "Họp bằng link").
 *
 * Cuộc họp là bản ghi BỀN trong DB công ty (`chat_schema.meetings`): tên, mã link, người tạo, giờ dự kiến. Mã là bí mật chia sẻ qua link
 * `https://<miền ERP>/meet/<mã>`; người đăng nhập cùng công ty biết mã là vào được, người khác (kể cả công ty khác) chỉ nhận 404 chung.
 * Phòng họp thật (LiveKit, người đang ở trong phòng) do realtime-api giữ tạm trong Valkey: xem `call-signal.ts` (`CallMeetingRef`) và
 * `meeting-join.ts`.
 */

/** Mã gồm 12 ký tự lấy ngẫu nhiên từ 32 ký tự (Crockford, không i/l/o/u) = 60 bit ngẫu nhiên (CSPRNG). Viết thường; so khớp không phân biệt hoa/thường. */
export const MEETING_CODE_LENGTH = 12;
export const MEETING_CODE_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
export const MEETING_TITLE_MAX_LENGTH = 120;
export const MEETING_DESCRIPTION_MAX_LENGTH = 1000;
/** Link hết hạn sau chừng này ngày kể từ lần dùng cuối (mở trang hoặc vào họp), hoặc khi người tạo thu hồi. */
export const MEETING_EXPIRY_DAYS = 30;
/** Số cuộc họp tối đa trả về ở "Cuộc họp của tôi" (phòng tôi tạo + phòng tôi được mời). */
export const MEETING_LIST_LIMIT = 200;
/** Số người được mời tối đa của một cuộc họp (không tính người tạo). */
export const MEETING_PARTICIPANTS_MAX = 200;
/** Có giờ bắt đầu mà không đặt giờ kết thúc: giao diện gợi ý kết thúc sau chừng này phút. */
export const MEETING_DEFAULT_DURATION_MINUTES = 60;

/**
 * Sự kiện outbox "được mời họp trực tuyến" (khi tạo cuộc họp có người tham gia, hoặc khi người tạo thêm người). notification-worker biến thành
 * thông báo (chuông web, đẩy mobile, toast trợ lý) cho `recipientUserIds`; bấm mở `deepLink` = `/meet/<mã>` (vào phòng họp).
 */
export const CORE_MEETING_INVITED_EVENT = 'core.chat.meeting.invited';
/** Category của thông báo mời họp (module `chat`). Đẩy FCM như thông báo thường (khác tin nhắc tên chat, đã có gói đẩy riêng). */
export const MEETING_NOTIFICATION_CATEGORY = 'meeting';

export interface CoreMeetingInvitedPayload {
  readonly meetingId: string;
  readonly code: string;
  readonly title: string;
  readonly scheduledAt: string | null;
  readonly endAt: string | null;
  readonly actorUserId: string;
  readonly actorName: string;
  readonly recipientUserIds: readonly string[];
  /** Câu hiển thị sẵn: "<Tên> mời bạn họp trực tuyến: <tên phòng> lúc <giờ>". */
  readonly summary: string;
  /** `/meet/<mã>`. */
  readonly deepLink: string;
}

/** Giờ trong thông báo theo giờ Việt Nam (máy chủ chạy UTC): "HH:mm ngày dd/MM/yyyy", cùng cách Lịch biểu. */
export function formatMeetingTimeVn(iso: string): string {
  const shifted = new Date(Date.parse(iso) + 7 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())} ngày ${pad(shifted.getUTCDate())}/${pad(shifted.getUTCMonth() + 1)}/${shifted.getUTCFullYear()}`;
}

/** Câu thông báo mời: "<Tên> mời bạn họp trực tuyến: <tên phòng> lúc <giờ>" (không đặt giờ thì bỏ phần "lúc"). */
export function meetingInviteSummary(actorName: string, title: string, scheduledAt: string | null): string {
  return `${actorName} mời bạn họp trực tuyến: ${title}${scheduledAt ? ` lúc ${formatMeetingTimeVn(scheduledAt)}` : ''}`;
}

/**
 * Payload sự kiện "được mời họp trực tuyến" — hàm DUY NHẤT dựng nó (máy chủ phát vào outbox; test chuỗi thông báo dùng lại đúng hàm này). Người nhận:
 * bỏ trùng (không phân biệt hoa thường) và bỏ người mời; không còn ai thì `null` (không phát gì).
 */
export function buildMeetingInvitedPayload(input: {
  readonly meeting: { readonly id: string; readonly code: string; readonly title: string; readonly scheduledAt: string | null; readonly endAt: string | null };
  readonly actorUserId: string;
  readonly actorName: string;
  readonly recipientUserIds: readonly string[];
}): CoreMeetingInvitedPayload | null {
  const actor = input.actorUserId.toLowerCase();
  const recipients = [...new Set(input.recipientUserIds.map((id) => id.toLowerCase()))].filter((id) => id !== actor);
  if (recipients.length === 0) return null;
  const { meeting } = input;
  return {
    meetingId: meeting.id,
    code: meeting.code,
    title: meeting.title,
    scheduledAt: meeting.scheduledAt,
    endAt: meeting.endAt,
    actorUserId: input.actorUserId,
    actorName: input.actorName,
    recipientUserIds: recipients,
    summary: meetingInviteSummary(input.actorName, meeting.title, meeting.scheduledAt),
    deepLink: meetingPath(meeting.code),
  };
}

/** Một người được mời, kèm chức danh và đơn vị (phòng ban) theo sơ đồ tổ chức hiện tại nếu có. */
export interface MeetingParticipantView {
  readonly userId: string;
  readonly name: string;
  readonly positionName: string | null;
  readonly unitName: string | null;
}

/**
 * Chuẩn hoá mã người dùng dán/gõ: bỏ khoảng trắng và dấu gạch, đổi chữ thường, `i`/`l` thành `1`, `o` thành `0` (lỗi gõ thường gặp của Crockford).
 * Trả `null` nếu không đúng 12 ký tự trong bảng chữ cái.
 */
export function normalizeMeetingCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toLowerCase().replace(/[\s-]/g, '').replace(/[il]/g, '1').replace(/o/g, '0');
  if (code.length !== MEETING_CODE_LENGTH) return null;
  for (const char of code) if (!MEETING_CODE_ALPHABET.includes(char)) return null;
  return code;
}

/** Đường dẫn tương đối của trang vào họp (dùng cho `next` sau đăng nhập và link mở trong app). */
export function meetingPath(code: string): string {
  return `/meet/${code}`;
}

/**
 * Tham số mã công ty trên link KHÁCH: `/meet/<mã>?org=<id công ty>`. Khách không có phiên đăng nhập nên link phải nói cuộc họp thuộc công ty nào
 * (mỗi công ty một DB). Người trong công ty mở link này vẫn vào như link thường (tham số bị bỏ qua).
 */
export const MEETING_GUEST_ORG_PARAM = 'org';
/** Tên hiển thị của khách: 1-{@link MEETING_GUEST_NAME_MAX_LENGTH} ký tự. */
export const MEETING_GUEST_NAME_MAX_LENGTH = 60;

/** Đường dẫn tương đối của link khách. */
export function meetingGuestPath(code: string, tenantId: string): string {
  return `${meetingPath(code)}?${MEETING_GUEST_ORG_PARAM}=${encodeURIComponent(tenantId)}`;
}

/** Tên khách: gọn khoảng trắng, bỏ ký tự điều khiển; `null` nếu rỗng hoặc quá dài. */
export function cleanMeetingGuestName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const name = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!name || name.length > MEETING_GUEST_NAME_MAX_LENGTH) return null;
  return name;
}

/** Một cuộc họp (`POST /api/platform/v1/meetings`, `GET .../mine`, `GET .../by-code/:code`). */
export interface MeetingView {
  readonly id: string;
  /** Mã link, 12 ký tự viết thường. */
  readonly code: string;
  /** Link đầy đủ để chia sẻ: `<MEETING_PUBLIC_BASE_URL mặc định https://erp.svndts.com>/meet/<mã>`. */
  readonly url: string;
  /** Đường dẫn tương đối `/meet/<mã>`. */
  readonly path: string;
  readonly title: string;
  readonly description: string | null;
  /** Giờ bắt đầu dự kiến (ISO UTC) chỉ để hiển thị/thông báo; họp được bất kỳ lúc nào. */
  readonly scheduledAt: string | null;
  /** Giờ kết thúc dự kiến (ISO UTC), sau `scheduledAt`; `null` nếu không đặt. */
  readonly endAt: string | null;
  /** Người tạo = chủ phòng mặc định. */
  readonly createdBy: string;
  readonly createdByName: string;
  readonly createdAt: string;
  /** Lần dùng gần nhất (ISO UTC). */
  readonly lastUsedAt: string;
  /** Hết hạn nếu không ai dùng nữa (ISO UTC) = `lastUsedAt` + {@link MEETING_EXPIRY_DAYS} ngày. */
  readonly expiresAt: string;
  /** `true` nếu người gọi API là người tạo (được thu hồi, sửa người tham gia, bật/tắt khách). */
  readonly isOwner: boolean;
  /** Vai của người gọi: chủ phòng (người tạo) hay người được mời. Người khác mở bằng mã thì là `guest-link` (biết link, không được mời). */
  readonly role: MeetingRole;
  /** Người được mời (không gồm người tạo), theo tên. */
  readonly participants: readonly MeetingParticipantView[];
  /** Khách (người ngoài, không tài khoản) được vào họp qua trình duyệt bằng {@link MeetingView.guestUrl}. */
  readonly allowGuests: boolean;
  /** Link dành cho khách (`url` kèm `?org=<id công ty>`); chỉ có khi `allowGuests` VÀ người gọi là người tạo. */
  readonly guestUrl?: string;
}

export type MeetingRole = 'owner' | 'invited' | 'link';

export interface CreateMeetingRequest {
  /** Bắt buộc, 1-{@link MEETING_TITLE_MAX_LENGTH} ký tự. */
  readonly title: string;
  readonly description?: string | null;
  /** ISO 8601 (có múi giờ); không đặt thì họp ngay/khi nào cũng được. */
  readonly scheduledAt?: string | null;
  /** Giờ kết thúc ISO 8601; phải sau `scheduledAt` (cần có `scheduledAt`). */
  readonly endAt?: string | null;
  /** Cho khách không có tài khoản vào họp (mặc định `false`). */
  readonly allowGuests?: boolean;
  /**
   * Người được mời (id người dùng ĐANG HOẠT ĐỘNG của công ty, tối đa {@link MEETING_PARTICIPANTS_MAX}); người tạo bị bỏ qua (luôn là chủ phòng).
   * Mỗi người nhận thông báo "mời bạn họp trực tuyến". Vắng = không mời ai (vd Lịch biểu tạo phòng cho lịch, đã tự thông báo).
   */
  readonly participantUserIds?: readonly string[];
}

/**
 * `PATCH /api/platform/v1/meetings/:id` (chỉ người tạo): bật/tắt cho khách vào họp và/hoặc đặt lại danh sách người tham gia (thay toàn bộ;
 * người MỚI được thêm nhận thông báo mời, người bị bỏ thì không còn thấy cuộc họp trong danh sách). Cần ít nhất một trường.
 */
export interface UpdateMeetingRequest {
  readonly allowGuests?: boolean;
  readonly participantUserIds?: readonly string[];
}

/**
 * Cuộc họp mà khách được vào (đường NỘI BỘ realtime-api hỏi core: `GET /api/platform/internal/v1/meetings/guest/:tenantId/:code`, cần
 * `x-service-token`). Chỉ trả khi cuộc họp còn hạn VÀ đang cho khách; mọi lý do khác là 404.
 */
export interface MeetingGuestLookup {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly createdBy: string;
  readonly tenantId: string;
}

/**
 * `GET /api/platform/v1/meetings/mine`: cuộc họp CÒN HẠN do người gọi tạo HOẶC người gọi được mời (`role`), mới nhất trước; chưa diễn ra (có giờ
 * dự kiến sắp tới) lên đầu.
 */
export interface MeetingListResponse {
  readonly items: readonly MeetingView[];
}
