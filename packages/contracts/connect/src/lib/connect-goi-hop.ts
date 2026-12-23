/**
 * GỌI NHÓM, LỊCH SỬ GỌI và HỌP ONLINE với khách (đợt "Connect theo mẫu khách hàng" 23/12, phần W6; mẫu màn 13, 14 và sơ đồ "Gọi điện thoại cá nhân/nhóm").
 * Tài liệu: `docs/svn-connect-mau/w6-goi-hop.md`. Kiểu cuộc gọi thời gian thực (CallState, CallAck, thẻ LiveKit) ở `@enterprise-platform/contracts-realtime`.
 *
 * Nguyên tắc: khách chỉ thấy người của chính hội thoại; nhân viên chỉ đang đổ chuông KHÔNG bao giờ lộ với khách; mọi hạn mức/bật tắt chỉnh được theo công ty
 * (`ConnectCallSettings`, lưu ở `connect_schema.call_settings`, migration core 0078).
 */

/* --------------------------------------------------------------------------------------------------------------------------------------------------------------- */
/*                                                                 Cài đặt cuộc gọi & họp của CÔNG TY                                                               */
/* --------------------------------------------------------------------------------------------------------------------------------------------------------------- */

/** `GET|PUT /api/platform/v1/connect/call-settings` (đọc: nhân viên có quyền hộp thư khách; ghi: `connect.inbox.manage` hoặc quản trị). */
export interface ConnectCallSettings {
  /** Cho gọi nhóm trong hội thoại nhóm và "Thêm người" vào cuộc đang gọi. */
  readonly groupCallsEnabled: boolean;
  /** Khách được bấm "👥 Thêm người" (chỉ mời người của chính hội thoại). Nhân viên luôn mời được khi `groupCallsEnabled`. */
  readonly customerAddPeople: boolean;
  /** Số người tối đa một cuộc gọi nhóm với khách (2–50; còn bị trần theo gói của công ty). */
  readonly groupCallMax: number;
  /** Khách tự tạo "📹 Họp ngay" / "🗓 Lên lịch họp" với nhân viên của hội thoại. Tắt: chỉ nhân viên mời khách họp. */
  readonly customerMeetingsEnabled: boolean;
  /** Nhắc trước giờ họp bao nhiêu phút (0 = không nhắc; tối đa 1440). */
  readonly meetingReminderMinutes: number;
  /** Lên lịch họp xa nhất bao nhiêu ngày (1–30: link họp hết hạn sau 30 ngày không dùng). */
  readonly meetingMaxScheduleDays: number;
  /** Thời lượng mặc định khi lên lịch (phút, 15–480). */
  readonly meetingDefaultMinutes: number;
  /** Sau mỗi phiên họp gửi thẻ "Biên bản họp" vào hội thoại. */
  readonly meetingSummaryCard: boolean;
  /** Ghi cuộc gọi/cuộc họp vào hồ sơ khách hàng CRM (hoạt động "Gọi điện"/"Gặp mặt" trên dòng thời gian khách). */
  readonly crmActivityEnabled: boolean;
}

export const DEFAULT_CONNECT_CALL_SETTINGS: ConnectCallSettings = {
  groupCallsEnabled: true,
  customerAddPeople: true,
  groupCallMax: 8,
  customerMeetingsEnabled: true,
  meetingReminderMinutes: 15,
  meetingMaxScheduleDays: 30,
  meetingDefaultMinutes: 60,
  meetingSummaryCard: true,
  crmActivityEnabled: true,
};

/** Giới hạn của từng trường (giao diện và máy chủ dùng chung). */
export const CONNECT_CALL_SETTINGS_LIMITS = {
  groupCallMax: { min: 2, max: 50 },
  meetingReminderMinutes: { min: 0, max: 1440 },
  meetingMaxScheduleDays: { min: 1, max: 30 },
  meetingDefaultMinutes: { min: 15, max: 480 },
} as const;

/** Chuẩn hoá một bản cài đặt (bỏ trường lạ, kẹp số vào giới hạn). */
export function normalizeConnectCallSettings(raw: Partial<Record<keyof ConnectCallSettings, unknown>> | null | undefined, base: ConnectCallSettings = DEFAULT_CONNECT_CALL_SETTINGS): ConnectCallSettings {
  const value = raw ?? {};
  const bool = (key: keyof ConnectCallSettings) => (typeof value[key] === 'boolean' ? (value[key] as boolean) : (base[key] as boolean));
  const int = (key: keyof typeof CONNECT_CALL_SETTINGS_LIMITS) => {
    const n = Number(value[key]);
    const { min, max } = CONNECT_CALL_SETTINGS_LIMITS[key];
    return Number.isFinite(n) && value[key] !== null && value[key] !== '' ? Math.min(max, Math.max(min, Math.round(n))) : base[key];
  };
  return {
    groupCallsEnabled: bool('groupCallsEnabled'),
    customerAddPeople: bool('customerAddPeople'),
    groupCallMax: int('groupCallMax'),
    customerMeetingsEnabled: bool('customerMeetingsEnabled'),
    meetingReminderMinutes: int('meetingReminderMinutes'),
    meetingMaxScheduleDays: int('meetingMaxScheduleDays'),
    meetingDefaultMinutes: int('meetingDefaultMinutes'),
    meetingSummaryCard: bool('meetingSummaryCard'),
    crmActivityEnabled: bool('crmActivityEnabled'),
  };
}

/* --------------------------------------------------------------------------------------------------------------------------------------------------------------- */
/*                                                Thiết bị mặc định của KHÁCH ("📞 Cuộc gọi & họp online" ở Cài đặt, phần W1)                                       */
/* --------------------------------------------------------------------------------------------------------------------------------------------------------------- */

/** `GET|PUT /api/connect/v1/me/call-prefs` (thẻ khách theo tenant). Lưu theo tài khoản khách ở doanh nghiệp đó; app/web đọc khi vào cuộc gọi/cuộc họp. */
export interface ConnectCustomerCallPrefs {
  /** Vào cuộc gọi/họp với micro bật. */
  readonly micOn: boolean;
  /** Vào cuộc họp với camera bật (cuộc gọi video luôn bật camera). */
  readonly cameraOn: boolean;
  /** Loa ngoài mặc định (điện thoại). */
  readonly speakerOn: boolean;
  /** Lọc tiếng ồn (trình duyệt/app hỗ trợ). */
  readonly noiseSuppression: boolean;
  /** Nhận cuộc gọi đến (tắt = chỉ nhận thẻ "cuộc gọi nhỡ" trong chat, không đổ chuông). */
  readonly ringEnabled: boolean;
}

export const DEFAULT_CONNECT_CUSTOMER_CALL_PREFS: ConnectCustomerCallPrefs = { micOn: true, cameraOn: false, speakerOn: true, noiseSuppression: true, ringEnabled: true };

export function normalizeConnectCustomerCallPrefs(raw: Partial<Record<keyof ConnectCustomerCallPrefs, unknown>> | null | undefined, base: ConnectCustomerCallPrefs = DEFAULT_CONNECT_CUSTOMER_CALL_PREFS): ConnectCustomerCallPrefs {
  const value = raw ?? {};
  const bool = (key: keyof ConnectCustomerCallPrefs) => (typeof value[key] === 'boolean' ? (value[key] as boolean) : base[key]);
  return { micOn: bool('micOn'), cameraOn: bool('cameraOn'), speakerOn: bool('speakerOn'), noiseSuppression: bool('noiseSuppression'), ringEnabled: bool('ringEnabled') };
}

/* --------------------------------------------------------------------------------------------------------------------------------------------------------------- */
/*                                                                 "👥 Thêm người" vào cuộc gọi                                                                     */
/* --------------------------------------------------------------------------------------------------------------------------------------------------------------- */

/** Một người có thể mời thêm vào cuộc gọi. */
export interface ConnectCallCandidate {
  readonly type: 'staff' | 'customer';
  readonly id: string;
  readonly name: string;
  /** Nhân viên: chức danh/đơn vị (chỉ bản nhân viên); khách: tên công ty CRM nếu có. Bản của khách luôn null. */
  readonly subtitle: string | null;
  /** Là thành viên của hội thoại (khách luôn true). */
  readonly member: boolean;
}

/**
 * `GET chat/conversations/:id/call-candidates?q=` (khách `/api/connect/v1/…`, nhân viên `/api/platform/v1/connect/…`). Khách: CHỈ khách khác của hội thoại và nhân viên
 * khách đã thấy (đã nhắn trong hội thoại). Nhân viên: khách của hội thoại + thành viên nhân viên + (khi gõ `q` từ 2 ký tự) nhân viên đang hoạt động của công ty.
 * `enabled=false` (công ty tắt gọi nhóm hoặc khách không được thêm người) thì danh sách rỗng và giao diện ẩn nút.
 */
export interface ConnectCallCandidates {
  readonly enabled: boolean;
  readonly maxParticipants: number;
  readonly staff: readonly ConnectCallCandidate[];
  readonly customers: readonly ConnectCallCandidate[];
}

/* --------------------------------------------------------------------------------------------------------------------------------------------------------------- */
/*                                                         Lịch sử gọi trong hồ sơ khách (khối "Hồ sơ ERP", phần W4)                                                */
/* --------------------------------------------------------------------------------------------------------------------------------------------------------------- */

export type ConnectCallLogOutcome = 'answered' | 'missed' | 'declined' | 'busy' | 'cancelled' | 'failed';

/** Một cuộc gọi đã kết thúc (bảng `connect_schema.call_logs`, worker ghi cùng lúc với thẻ cuộc gọi). CHỈ nhân viên đọc. */
export interface ConnectCallLogItem {
  readonly id: string;
  readonly callId: string;
  readonly conversationId: string;
  readonly conversationTitle: string | null;
  /** `inbound` = khách gọi doanh nghiệp; `outbound` = nhân viên gọi khách. */
  readonly direction: 'inbound' | 'outbound';
  readonly media: 'audio' | 'video';
  readonly group: boolean;
  readonly outcome: ConnectCallLogOutcome;
  readonly startedAt: string;
  readonly answeredAt: string | null;
  readonly endedAt: string;
  readonly durationSeconds: number;
  readonly initiator: { readonly type: 'staff' | 'customer'; readonly id: string; readonly name: string };
  /** Nhân viên đã gọi/đã nghe. */
  readonly staff: readonly { readonly id: string; readonly name: string }[];
  readonly customers: readonly { readonly id: string; readonly name: string }[];
}

/** `GET /api/platform/v1/connect/customers/:id/calls?before=&limit=` và `GET …/chat/conversations/:id/calls?before=&limit=` (mới nhất trước). */
export interface ConnectCallLogPage {
  readonly items: readonly ConnectCallLogItem[];
  /** Tổng quan để hiện ở đầu khối ("12 cuộc · 1 giờ 05 phút · 2 nhỡ"). */
  readonly summary: { readonly total: number; readonly answered: number; readonly missed: number; readonly totalSeconds: number };
  /** Truyền lại vào `before` để lấy trang sau; null = hết. */
  readonly nextBefore: string | null;
}

/* --------------------------------------------------------------------------------------------------------------------------------------------------------------- */
/*                                                                       Họp online (màn 14)                                                                        */
/* --------------------------------------------------------------------------------------------------------------------------------------------------------------- */

export type ConnectMeetingStatus = 'scheduled' | 'live' | 'ended' | 'cancelled';

export interface ConnectMeetingPerson {
  readonly type: 'staff' | 'customer';
  readonly id: string;
  readonly name: string;
}

/**
 * Cuộc họp online gắn một hội thoại Connect (và đơn hàng của hội thoại nếu có). Phòng họp thật là cuộc họp bằng link của chat nội bộ (`chat_schema.meetings`):
 * nhân viên vào bằng `/meet/<mã>` như mọi cuộc họp; khách vào bằng thẻ khách (`connect.meeting.join`), chỉ vào được phòng này.
 */
export interface ConnectMeetingView {
  /** Id cuộc họp Connect (dùng ở mọi route `meetings/:id`, và `connect.meeting.join`). */
  readonly id: string;
  readonly conversationId: string;
  readonly conversationTitle: string | null;
  readonly title: string;
  readonly description: string | null;
  /** Giờ bắt đầu (ISO). "Họp ngay" = lúc tạo. */
  readonly scheduledAt: string;
  /** Giờ kết thúc dự kiến (ISO). */
  readonly endAt: string;
  readonly status: ConnectMeetingStatus;
  /** Có người đang ở trong phòng (theo lần vào/ra gần nhất máy chủ biết). */
  readonly live: boolean;
  readonly createdBy: ConnectMeetingPerson;
  /** Người được mời: nhân viên được mời + khách của hội thoại. */
  readonly participants: readonly ConnectMeetingPerson[];
  readonly participantCount: number;
  /** Đơn hàng CRM của hội thoại (mẫu: "biên bản họp tự gắn vào kênh/đơn hàng"). */
  readonly order: { readonly id: string; readonly code: string | null } | null;
  /**
   * Đường vào: KHÁCH = trang họp trong cổng khách `/<mã-dn>/hop/<id>`; NHÂN VIÊN = `/meet/<mã>` (trang họp nội bộ). `copyLink` là địa chỉ đầy đủ để
   * "Sao chép link" (khách: link cổng khách, cần đăng nhập; nhân viên: link họp nội bộ).
   */
  readonly joinPath: string;
  readonly copyLink: string;
  /** Người xem huỷ được (người tạo, hoặc nhân viên quản lý hộp thư), chỉ khi chưa kết thúc. */
  readonly canCancel: boolean;
  /** Phiên họp gần nhất đã đóng (thẻ "Biên bản họp"). */
  readonly lastSession: ConnectMeetingSession | null;
}

/** Một phiên họp đã diễn ra (phòng mở → đóng). */
export interface ConnectMeetingSession {
  readonly startedAt: string;
  readonly endedAt: string;
  readonly durationMinutes: number;
  readonly attendees: readonly ConnectMeetingPerson[];
  /** Biên bản / ghi chú do nhân viên nhập sau họp. */
  readonly minutes: string | null;
  /**
   * Link bản ghi hình/ghi âm: ghi âm hiện có lưu trên MÁY người ghi (không tải lên máy chủ, hợp đồng ghi âm 07/12), nên nhân viên tự dán link (Drive/NAS) sau họp.
   * Chỉ nhận https.
   */
  readonly recordingUrl: string | null;
}

/** `GET /api/connect/v1/meetings?conversationId=` (khách) và `GET /api/platform/v1/connect/chat/conversations/:id/meetings` (nhân viên). */
export interface ConnectMeetingList {
  /** Sắp diễn ra / đang diễn ra trước (giờ gần nhất), rồi đã kết thúc trong 7 ngày. */
  readonly items: readonly ConnectMeetingView[];
}

/**
 * Tạo cuộc họp: khách `POST /api/connect/v1/meetings` (cần `customerMeetingsEnabled`), nhân viên `POST /api/platform/v1/connect/chat/conversations/:id/meetings`.
 * `scheduledAt` vắng/null = "📹 Họp ngay". Máy chủ ghi thẻ mời họp vào hội thoại (tin hệ thống `connect.meeting`), báo khách (đẩy) và nhân viên được mời
 * (thông báo "mời bạn họp trực tuyến").
 */
export interface CreateConnectMeetingBody {
  /** Chỉ khách gửi (nhân viên lấy từ đường dẫn). */
  readonly conversationId?: string;
  /** 1–120 ký tự; vắng = "Họp với <tên doanh nghiệp/khách>". */
  readonly title?: string;
  readonly description?: string | null;
  readonly scheduledAt?: string | null;
  /** Thời lượng dự kiến (15–480 phút); vắng = `meetingDefaultMinutes` của công ty. */
  readonly durationMinutes?: number;
  /** Nhân viên mời thêm đồng nghiệp (ngoài thành viên hội thoại); khách gửi thì bỏ qua. */
  readonly staffUserIds?: readonly string[];
}

/** `PUT /api/platform/v1/connect/meetings/:id/session` — nhân viên bổ sung biên bản/link ghi hình cho phiên gần nhất (cập nhật thẻ "Biên bản họp"). */
export interface UpdateConnectMeetingSessionBody {
  readonly minutes?: string | null;
  readonly recordingUrl?: string | null;
}

/** `GET /api/connect/v1/meetings/config` (khách): nút nào hiện. */
export interface ConnectMeetingConfig {
  readonly enabled: boolean;
  readonly customerCanCreate: boolean;
  readonly maxScheduleDays: number;
  readonly defaultMinutes: number;
  /** Công ty bật gọi nhóm (nút gọi ở hội thoại nhóm của khách chỉ hiện khi bật). */
  readonly groupCallsEnabled?: boolean;
  /** Khách được bấm "👥 Thêm người" trong cuộc gọi. */
  readonly customerAddPeople?: boolean;
}

/**
 * Tin hệ thống mang thẻ cuộc họp trong hội thoại (`kind: 'system'`, `systemEvent.type = 'connect.meeting'`, `systemEvent.meeting`): lời mời, nhắc giờ, huỷ, biên bản.
 * Không nằm trong `ChatSystemEvent` của chat nội bộ: bản cũ gặp loại lạ thì hiện `body` (đã viết sẵn đủ ý, vd. "📹 Mời họp online: … · 14:00 26/12").
 */
export const CONNECT_MEETING_SYSTEM_EVENT = 'connect.meeting';

export type ConnectMeetingCardKind = 'invited' | 'reminder' | 'cancelled' | 'summary';

export interface ConnectMeetingCardMeta {
  readonly card: ConnectMeetingCardKind;
  readonly meetingId: string;
  readonly title: string;
  readonly scheduledAt: string;
  readonly endAt: string;
  readonly participantCount: number;
  readonly createdByName: string;
  readonly order: { readonly id: string; readonly code: string | null } | null;
  /** Chỉ thẻ `summary`. */
  readonly session?: ConnectMeetingSession | null;
}

export interface ConnectMeetingSystemEvent {
  readonly type: typeof CONNECT_MEETING_SYSTEM_EVENT;
  readonly meeting: ConnectMeetingCardMeta;
}

/** Đọc thẻ cuộc họp từ `systemEvent` của một tin (null nếu không phải). */
export function connectMeetingCardOf(systemEvent: unknown): ConnectMeetingCardMeta | null {
  if (typeof systemEvent !== 'object' || systemEvent === null) return null;
  const event = systemEvent as { type?: unknown; meeting?: unknown };
  if (event.type !== CONNECT_MEETING_SYSTEM_EVENT || typeof event.meeting !== 'object' || event.meeting === null) return null;
  const meeting = event.meeting as Partial<ConnectMeetingCardMeta>;
  return typeof meeting.meetingId === 'string' && typeof meeting.title === 'string' && typeof meeting.scheduledAt === 'string' ? (meeting as ConnectMeetingCardMeta) : null;
}

/** "Hôm nay 14:00–15:00" / "Ngày mai 09:30–10:00" / "Thứ 6, 26/12 14:00–15:00" theo giờ Việt Nam (UTC+7), như mẫu màn 14. */
export function formatConnectMeetingTime(scheduledAt: string, endAt: string, now: number = Date.now()): string {
  const offset = 7 * 3_600_000;
  const start = Date.parse(scheduledAt);
  const end = Date.parse(endAt);
  if (!Number.isFinite(start)) return '';
  const local = (ms: number) => new Date(ms + offset);
  const s = local(start);
  const today = local(now);
  const dayIndex = (d: Date) => Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 86_400_000);
  const diff = dayIndex(s) - dayIndex(today);
  const two = (n: number) => String(n).padStart(2, '0');
  const hm = (d: Date) => `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
  const weekdays = ['CN', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7'];
  const day = diff === 0 ? 'Hôm nay' : diff === 1 ? 'Ngày mai' : diff === -1 ? 'Hôm qua' : `${weekdays[s.getUTCDay()]}, ${two(s.getUTCDate())}/${two(s.getUTCMonth() + 1)}`;
  return Number.isFinite(end) && end > start ? `${day} ${hm(s)}–${hm(local(end))}` : `${day} ${hm(s)}`;
}
