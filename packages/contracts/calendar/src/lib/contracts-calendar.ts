/**
 * Hợp đồng Lịch biểu: chức năng chung của hệ thống (không phải phân hệ), chạy trong core (`/api/platform/v1/calendar`).
 * Chỉ kiểu và hằng số dùng chung giữa web, API core và route nội bộ của HRM. Thời điểm là ISO 8601 UTC; ngày là yyyy-mm-dd
 * theo múi giờ của tenant (Asia/Ho_Chi_Minh). Thiết kế đầy đủ: docs/lich-bieu-thiet-ke.md.
 */

// ---------------------------------------------------------------- nguồn dữ liệu

/** Mỗi mục trên lịch thuộc một nguồn. `EVENT` do người dùng tạo (họp, công việc...); các nguồn còn lại lấy tự động từ HRM. */
export type CalendarSource = 'EVENT' | 'LEAVE' | 'TRIP' | 'BIRTHDAY' | 'HOLIDAY' | 'DISPATCH';

export const CALENDAR_SOURCES: readonly CalendarSource[] = ['EVENT', 'LEAVE', 'TRIP', 'BIRTHDAY', 'HOLIDAY', 'DISPATCH'];

/** Các nguồn tự động (bật/tắt và đổi màu được trong cấu hình Lịch biểu). */
export type CalendarFeedSource = Exclude<CalendarSource, 'EVENT'>;

export const CALENDAR_FEED_SOURCES: readonly CalendarFeedSource[] = ['LEAVE', 'TRIP', 'BIRTHDAY', 'HOLIDAY', 'DISPATCH'];

/** Các nguồn tự động lấy từ HRM (khác `DISPATCH` là dữ liệu của chính Lịch biểu). */
export const CALENDAR_HRM_FEED_SOURCES: readonly CalendarFeedSource[] = ['LEAVE', 'TRIP', 'BIRTHDAY', 'HOLIDAY'];

export const CALENDAR_SOURCE_LABEL: Readonly<Record<CalendarSource, string>> = {
  EVENT: 'Lịch',
  LEAVE: 'Nghỉ phép',
  TRIP: 'Công tác',
  BIRTHDAY: 'Sinh nhật',
  HOLIDAY: 'Ngày lễ',
  DISPATCH: 'Điều xe',
};

// ---------------------------------------------------------------- cấu hình

/** Loại lịch (Họp, Công việc, Đào tạo...). Cấu hình được; loại có sẵn (`builtin`) chỉ đổi tên và màu, không xoá. */
export interface CalendarEventType {
  readonly id: string;
  readonly name: string;
  /** Màu hex dạng #rrggbb. */
  readonly color: string;
  readonly builtin: boolean;
  readonly active: boolean;
  readonly sortOrder: number;
}

/** Cấu hình hiển thị của một nguồn tự động. */
export interface CalendarFeedSetting {
  readonly source: CalendarFeedSource;
  readonly enabled: boolean;
  readonly color: string;
}

/** Phòng họp (cấu hình động: bao nhiêu phòng thì khai báo bấy nhiêu). */
export interface CalendarRoom {
  readonly id: string;
  readonly name: string;
  readonly location: string | null;
  readonly capacity: number | null;
  /** Thiết bị có sẵn (máy chiếu, TV, hội nghị truyền hình...). */
  readonly equipment: readonly string[];
  readonly color: string;
  readonly active: boolean;
  readonly sortOrder: number;
  readonly note: string | null;
}

/** Công cụ hỗ trợ có thể chọn khi tạo lịch (micro, máy chiếu, ...). Cấu hình được. */
export interface CalendarTool {
  readonly id: string;
  readonly name: string;
  readonly active: boolean;
  readonly sortOrder: number;
}

export interface CalendarSettings {
  readonly eventTypes: readonly CalendarEventType[];
  readonly feeds: readonly CalendarFeedSetting[];
  readonly rooms: readonly CalendarRoom[];
  readonly tools: readonly CalendarTool[];
  /** Nhắc trước mặc định (phút) khi tạo lịch mới. */
  readonly defaultReminderMinutes: readonly number[];
  /** Cho phép người không có quyền quản lý đặt phòng họp. */
  readonly everyoneCanBookRooms: boolean;
  /** Giờ làm việc dùng để vẽ lưới tuần/ngày (HH:mm). */
  readonly dayStart: string;
  readonly dayEnd: string;
}

export interface SaveCalendarEventTypeRequest {
  readonly id?: string;
  readonly name: string;
  readonly color: string;
  readonly active?: boolean;
  readonly sortOrder?: number;
}

export interface SaveCalendarRoomRequest {
  readonly id?: string;
  readonly name: string;
  readonly location?: string | null;
  readonly capacity?: number | null;
  readonly equipment?: readonly string[];
  readonly color?: string;
  readonly active?: boolean;
  readonly sortOrder?: number;
  readonly note?: string | null;
}

export interface SaveCalendarToolRequest {
  readonly id?: string;
  readonly name: string;
  readonly active?: boolean;
  readonly sortOrder?: number;
}

export interface UpdateCalendarSettingsRequest {
  readonly feeds?: readonly CalendarFeedSetting[];
  readonly defaultReminderMinutes?: readonly number[];
  readonly everyoneCanBookRooms?: boolean;
  readonly dayStart?: string;
  readonly dayEnd?: string;
}

// ---------------------------------------------------------------- phạm vi xem (phân quyền)

/** Quan hệ giữa người đang xem và người được xem. */
export type CalendarRelation = 'SELF' | 'SUBORDINATE' | 'OTHER';

export interface CalendarPerson {
  readonly userId: string;
  readonly name: string;
  readonly positionName: string | null;
  readonly unitId: string | null;
  readonly unitName: string | null;
  readonly relation: CalendarRelation;
}

/**
 * Những người người dùng được xem lịch. Nhân viên thường chỉ có chính mình; người có `core.calendar.view_team` và có cấp
 * dưới thì thêm mọi cấp dưới (theo chuỗi "báo cáo cho" và các đơn vị mình làm trưởng); người có quyền
 * `core.calendar.view_all` xem được mọi người. Không có `view_team` thì quản lý cũng chỉ thấy chính mình.
 * `canManage` = có `core.calendar.settings` (cấu hình); `canBookRooms` = đặt được phòng (quyền `room.book`, hoặc cấu hình
 * mở cho mọi người); `canViewAll` = có `core.calendar.view_all`.
 */
export interface CalendarScope {
  readonly selfUserId: string;
  readonly canViewAll: boolean;
  readonly canManage: boolean;
  readonly canBookRooms: boolean;
  /** Điều xe được (`core.calendar.fleet.dispatch` hoặc quyền cấu hình). Bản cũ không có trường này. */
  readonly canDispatch?: boolean;
  /** Đăng ký xe được (`core.calendar.fleet.request`, đã gồm trong duyệt/điều xe/cấu hình). Bản cũ không có trường này: coi như không. */
  readonly canRequestFleet?: boolean;
  /** Duyệt đăng ký xe được (`core.calendar.fleet.approve`, đã gồm trong điều xe/cấu hình). Bản cũ không có trường này: coi như không. */
  readonly canApproveFleet?: boolean;
  /** Luồng đăng ký xe đang bật (và cơ sở dữ liệu đã có bảng đăng ký). Tắt thì Lịch biểu chỉ điều xe trực tiếp như trước. */
  readonly fleetRequestsEnabled?: boolean;
  /** Cơ sở dữ liệu đã có bảng đăng ký xe. Còn đăng ký chờ duyệt khi luồng tắt thì người duyệt vẫn xử lý được. */
  readonly fleetRequestsAvailable?: boolean;
  /** Cấp, gỡ quyền Duyệt đăng ký xe và Điều chỉnh lịch điều xe cho người khác được (quản trị tenant, qua cơ chế phân quyền). */
  readonly canGrantFleetPermissions?: boolean;
  /** Tạo lịch được (`core.calendar.create`). Bản cũ không có trường này: coi như được, máy chủ vẫn từ chối khi lưu. */
  readonly canCreate?: boolean;
  readonly people: readonly CalendarPerson[];
}

/** Cây đơn vị và người để chọn người tham gia (mọi người dùng đều đọc được; chỉ tên, chức danh, đơn vị). */
export interface CalendarPeopleTree {
  readonly units: readonly { readonly id: string; readonly name: string; readonly parentId: string | null; readonly sortOrder: number }[];
  readonly people: readonly {
    readonly userId: string;
    readonly name: string;
    readonly positionName: string | null;
    readonly unitId: string | null;
  }[];
}

/** Nhóm người tham gia lưu sẵn của cá nhân (tab "Nhóm người dùng" trong ô chọn người). */
export interface CalendarAttendeeGroup {
  readonly id: string;
  readonly name: string;
  readonly userIds: readonly string[];
}

export interface SaveCalendarAttendeeGroupRequest {
  readonly id?: string;
  readonly name: string;
  readonly userIds: readonly string[];
}

// ---------------------------------------------------------------- sự kiện (lịch do người dùng tạo)

export type CalendarMode = 'OFFLINE' | 'ONLINE';

/** Vai trò trong một lịch: chủ trì, hỗ trợ, tham gia. */
export type CalendarAttendeeRole = 'HOST' | 'SUPPORT' | 'ATTENDEE';

export type CalendarResponse = 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'TENTATIVE';

export interface CalendarAttendee {
  readonly userId: string;
  readonly name: string;
  readonly role: CalendarAttendeeRole;
  readonly response: CalendarResponse;
}

export type CalendarRecurrenceFrequency = 'NONE' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';

/** Lịch lặp. `byWeekday` dùng 0 = Chủ nhật ... 6 = thứ Bảy (chỉ cho WEEKLY). Kết thúc theo `until` (ngày) hoặc `count`; cả hai rỗng = lặp tối đa 2 năm. */
export interface CalendarRecurrence {
  readonly frequency: CalendarRecurrenceFrequency;
  readonly interval: number;
  readonly byWeekday?: readonly number[];
  readonly until?: string | null;
  readonly count?: number | null;
}

export interface CalendarEvent {
  readonly id: string;
  readonly title: string;
  readonly typeId: string | null;
  readonly typeName: string | null;
  readonly color: string;
  readonly allDay: boolean;
  /** Với lịch lặp: thời điểm của lần lặp đầu tiên. */
  readonly startAt: string;
  readonly endAt: string;
  readonly mode: CalendarMode;
  /** Đường dẫn cuộc họp trực tuyến (khi mode = ONLINE). */
  readonly onlineUrl: string | null;
  readonly location: string | null;
  readonly description: string | null;
  /** Lịch của riêng người tạo: không mời ai, người khác (kể cả quản lý) không thấy. */
  readonly isPrivate: boolean;
  /** Lịch ẩn danh: người không tham gia chỉ thấy khung giờ "Bận". */
  readonly isAnonymous: boolean;
  readonly roomId: string | null;
  readonly roomName: string | null;
  readonly toolIds: readonly string[];
  readonly expectedAttendees: number | null;
  readonly attendees: readonly CalendarAttendee[];
  readonly recurrence: CalendarRecurrence;
  /** Nhắc trước (phút) cho mọi người tham gia. */
  readonly reminderMinutes: readonly number[];
  readonly createdBy: string;
  readonly createdByName: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Người đang xem có sửa/xoá được không (người tạo, người chủ trì, hoặc quản trị lịch). */
  readonly canEdit: boolean;
}

export interface SaveCalendarEventRequest {
  readonly title: string;
  readonly typeId?: string | null;
  readonly allDay?: boolean;
  readonly startAt: string;
  readonly endAt: string;
  readonly mode?: CalendarMode;
  readonly onlineUrl?: string | null;
  readonly location?: string | null;
  readonly description?: string | null;
  readonly isPrivate?: boolean;
  readonly isAnonymous?: boolean;
  readonly roomId?: string | null;
  readonly toolIds?: readonly string[];
  readonly expectedAttendees?: number | null;
  /** Người chủ trì (mặc định là người tạo), người hỗ trợ và người tham gia. Người tạo luôn có mặt trong danh sách. */
  readonly hostUserIds?: readonly string[];
  readonly supportUserIds?: readonly string[];
  readonly attendeeUserIds?: readonly string[];
  readonly recurrence?: CalendarRecurrence;
  readonly reminderMinutes?: readonly number[];
  /** Có gửi thông báo cho người tham gia không (mặc định có). */
  readonly notify?: boolean;
}

export interface RespondCalendarEventRequest {
  readonly response: CalendarResponse;
}

/** Xoá một lần lặp (`occurrenceStart`) hay cả chuỗi (bỏ trống). */
export interface DeleteCalendarEventQuery {
  readonly occurrenceStart?: string;
}

// ---------------------------------------------------------------- mục hiển thị trên lịch

/**
 * Một mục trên lưới lịch của một người. Lịch họp có nhiều người thì xuất hiện ở lịch của từng người tham gia (cùng `eventId`,
 * khác `subjectUserId`); giao diện gộp theo `key` khi xem nhiều người.
 */
export interface CalendarItem {
  /** Khoá duy nhất của mục: `<nguồn>:<id>[@<lần lặp>]:<người>`. */
  readonly key: string;
  readonly source: CalendarSource;
  /** Id lịch (EVENT) hoặc id đơn/hồ sơ gốc (LEAVE, TRIP). */
  readonly refId: string | null;
  /** Lần lặp (ISO) của lịch lặp, để sửa/xoá đúng lần. */
  readonly occurrenceStart: string | null;
  readonly title: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly allDay: boolean;
  readonly color: string;
  /** Người mà mục này thuộc về trên lịch. */
  readonly subjectUserId: string | null;
  readonly subjectName: string | null;
  /** true: chỉ thấy khung giờ bận (lịch ẩn danh hoặc riêng tư của người khác); không có tiêu đề thật, không mở chi tiết. */
  readonly masked: boolean;
  readonly roomName: string | null;
  readonly typeName: string | null;
  /** Đường dẫn mở nguồn (đơn nghỉ, đơn công tác trong HRM...). Lịch EVENT mở bằng ngăn chi tiết trong trang. */
  readonly link: string | null;
}

export interface CalendarItemsQuery {
  readonly from: string;
  readonly to: string;
  /** Xem lịch của những người này (mặc định: chính mình). Phải nằm trong `CalendarScope.people`. */
  readonly userIds?: readonly string[];
  readonly sources?: readonly CalendarSource[];
  readonly typeIds?: readonly string[];
}

export interface CalendarItemsResponse {
  readonly items: readonly CalendarItem[];
}

// ---------------------------------------------------------------- đơn chờ duyệt (cột riêng cạnh lịch)

/** Loại đơn HRM chưa duyệt đang đưa lên cột "Chờ duyệt" (cùng hai nguồn với lưới lịch: nghỉ và công tác). */
export type CalendarPendingKind = 'LEAVE' | 'TRIP';

/**
 * Một đơn CHƯA duyệt (trạng thái chờ) của người trong phạm vi xem. Chỉ người, loại đơn và ngày: không có lý do, nơi đến,
 * dự án hay nội dung chi tiết. Không bao giờ nằm trong `CalendarItem` của lưới lịch (lưới chỉ có đơn đã duyệt).
 */
export interface CalendarPendingItem {
  /** `<LEAVE|TRIP>:<id đơn>`. */
  readonly key: string;
  readonly kind: CalendarPendingKind;
  readonly requestId: string;
  readonly subjectUserId: string;
  readonly subjectName: string | null;
  /** Tên loại nghỉ (nghỉ phép) hoặc "Công tác". */
  readonly title: string;
  /** Nơi đến của đơn công tác (như tiêu đề công tác đã duyệt: nơi đến, không có thì tên dự án); null với đơn nghỉ hoặc chưa khai. */
  readonly destination?: string | null;
  /** yyyy-mm-dd, giờ địa phương của tenant. */
  readonly fromDate: string;
  readonly toDate: string;
  readonly halfDay: boolean;
  /** Người đang chờ duyệt đơn này (quản lý trực tiếp hoặc người giữ chức danh duyệt); rỗng khi duyệt theo quy trình. */
  readonly approverNames: readonly string[];
  /** Màu nguồn (cấu hình ở Cài đặt lịch). */
  readonly color: string;
  /** Mở đơn: đơn của mình ở "Đơn từ của tôi", đơn của người khác ở màn Duyệt đơn. */
  readonly link: string | null;
}

export interface CalendarPendingResponse {
  readonly items: readonly CalendarPendingItem[];
}

// ---------------------------------------------------------------- phòng họp

export interface CalendarRoomBooking {
  readonly eventId: string;
  readonly occurrenceStart: string | null;
  readonly roomId: string;
  readonly title: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly organizerName: string;
  readonly masked: boolean;
}

export interface CalendarRoomBookingsResponse {
  readonly bookings: readonly CalendarRoomBooking[];
}

/** Lỗi khi phòng đã có người đặt trùng giờ (HTTP 409, mã `ROOM_CONFLICT`). */
export interface CalendarRoomConflict {
  readonly code: 'ROOM_CONFLICT';
  readonly message: string;
  readonly conflicts: readonly { readonly eventId: string; readonly title: string; readonly startAt: string; readonly endAt: string }[];
}

// ---------------------------------------------------------------- nguồn tự động từ HRM

/**
 * Dữ liệu HRM trả cho core qua `GET /api/hrm/v1/internal/calendar/feed?from=&to=&userIds=` (service token). Chỉ gồm đơn đã
 * duyệt, và chỉ cho các user được hỏi. Không có lý do chi tiết hay dữ liệu lương.
 */
export interface HrmCalendarFeed {
  readonly leaves: readonly {
    readonly requestId: string;
    readonly userId: string;
    readonly fromDate: string;
    readonly toDate: string;
    /** true khi nghỉ nửa ngày (chỉ có nghĩa khi một ngày). */
    readonly halfDay: boolean;
    readonly leaveTypeName: string | null;
    readonly paid: boolean;
  }[];
  readonly trips: readonly {
    readonly requestId: string;
    readonly userId: string;
    readonly fromDate: string;
    readonly toDate: string;
    readonly halfDay: boolean;
    readonly destination: string | null;
    readonly projectName: string | null;
  }[];
  readonly birthdays: readonly {
    readonly userId: string;
    /** Ngày sinh nhật rơi vào khoảng truy vấn (yyyy-mm-dd). */
    readonly date: string;
  }[];
  readonly holidays: readonly { readonly date: string; readonly name: string; readonly paid: boolean }[];
}

/**
 * Đơn CHƯA duyệt HRM trả cho core qua `GET /api/hrm/v1/internal/calendar/pending?from=&to=&userIds=` (service token): đơn nghỉ
 * và đơn công tác ở trạng thái chờ duyệt (`PENDING`). Không có lý do, nơi đến, dự án hay dữ liệu lương.
 */
export interface HrmCalendarPending {
  readonly leaves: readonly {
    readonly requestId: string;
    readonly userId: string;
    readonly fromDate: string;
    readonly toDate: string;
    readonly halfDay: boolean;
    readonly leaveTypeName: string | null;
    readonly approverNames: readonly string[];
  }[];
  readonly trips: readonly {
    readonly requestId: string;
    readonly userId: string;
    readonly fromDate: string;
    readonly toDate: string;
    readonly halfDay: boolean;
    /** Tuỳ chọn (HRM cũ không trả): nơi đến và dự án làm dự phòng, đúng mức lộ của feed đã duyệt. */
    readonly destination?: string | null;
    readonly projectName?: string | null;
    readonly approverNames: readonly string[];
  }[];
}

// ---------------------------------------------------------------- thông báo

/** Sự kiện outbox của Lịch biểu (core). Thêm vào notification-catalog; không đổi tên sau khi đã phát. */
export const CORE_CALENDAR_INVITED_EVENT = 'core.calendar-event.invited';
export const CORE_CALENDAR_UPDATED_EVENT = 'core.calendar-event.updated';
export const CORE_CALENDAR_CANCELLED_EVENT = 'core.calendar-event.cancelled';
export const CORE_CALENDAR_RESPONDED_EVENT = 'core.calendar-event.responded';
export const CORE_CALENDAR_REMINDER_EVENT = 'core.calendar-event.reminder';
/** Có lịch điều xe mới (một lần điều xe, có thể nhiều khoảng thời gian). Người nhận là người giữ quyền điều xe. */
export const CORE_CALENDAR_FLEET_DISPATCHED_EVENT = 'core.calendar-fleet.dispatched';

/** Payload `core.calendar-fleet.dispatched`; người nhận do bộ thông báo giải ra từ `recipientPermissions`. */
export interface CoreCalendarFleetDispatchPayload {
  /** Mã lịch điều xe đầu tiên của lượt (làm khoá liên kết). */
  readonly eventId: string;
  readonly dispatchIds: readonly string[];
  readonly vehicleName: string;
  readonly plateNo: string;
  readonly driverName: string | null;
  readonly startAt: string;
  readonly endAt: string;
  /** Số khoảng thời gian trong lượt điều xe. */
  readonly periodCount: number;
  readonly destination: string | null;
  readonly purpose: string | null;
  readonly actorUserId: string;
  readonly actorName: string;
  /** Người giữ BẤT KỲ quyền nào trong danh sách này (và quản trị tenant) nhận thông báo. */
  readonly recipientPermissions: readonly string[];
  /** `fleetDispatchLink(eventId, startAt)`; thông báo cũ là `/calendar` (chỉ mở trang). */
  readonly deepLink: string;
}

/**
 * Thông báo một chuyến điều xe tới người liên quan (tài xế, người đặt xe). Người nhận là tài khoản cụ thể
 * (`recipientUserIds`, đã loại người thao tác): tài xế qua `calendar_drivers.user_id`, người đặt qua `requesterUserId`.
 */
export const CORE_CALENDAR_FLEET_TRIP_EVENT = 'core.calendar-fleet.trip-notified';

/**
 * Thông báo về một ĐĂNG KÝ XE (luồng đăng ký, duyệt): có đăng ký mới (người duyệt), được duyệt, bị từ chối, trả lại để chỉnh sửa
 * (người đăng ký), rút đăng ký (người duyệt), và báo thêm cho người được báo (lãnh đạo). Người nhận: `recipientUserIds` (người cụ thể)
 * cộng người giữ BẤT KỲ quyền nào trong `recipientPermissions`; người thao tác không nhận.
 */
export const CORE_CALENDAR_FLEET_REQUEST_EVENT = 'core.calendar-fleet.request-notified';

/** `submitted`: có đăng ký mới (hoặc gửi lại sau khi chỉnh); `approved`: đã duyệt; `rejected`: từ chối; `returned`: trả lại để chỉnh sửa; `withdrawn`: người đăng ký tự rút. */
export type CalendarFleetRequestNoticeKind = 'submitted' | 'approved' | 'rejected' | 'returned' | 'withdrawn';
/** `approver`: người duyệt; `requester`: người đăng ký; `informed`: người được báo (lãnh đạo), chỉ để biết. */
export type CalendarFleetRequestNoticeAudience = 'approver' | 'requester' | 'informed';

export interface CoreCalendarFleetRequestPayload {
  readonly requestId: string;
  readonly kind: CalendarFleetRequestNoticeKind;
  readonly audience: CalendarFleetRequestNoticeAudience;
  readonly recipientUserIds: readonly string[];
  readonly recipientPermissions: readonly string[];
  readonly requesterUserId: string;
  readonly requesterName: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly origin: string | null;
  readonly destination: string | null;
  readonly purpose: string | null;
  readonly priority: FleetRequestPriority;
  /** Mã (hoặc tên) các dự án của đăng ký. */
  readonly projects: readonly string[];
  /** Xe và tài xế đã xếp (chỉ với `approved`). */
  readonly vehicleName: string | null;
  readonly plateNo: string | null;
  readonly driverName: string | null;
  /** Lý do từ chối hoặc trả lại. */
  readonly reason: string | null;
  readonly actorUserId: string;
  readonly actorName: string;
  /** `fleetRequestLink(requestId)`. */
  readonly deepLink: string;
}

/** Đường dẫn mở một đăng ký xe từ thông báo: tab Điều xe, mở đăng ký đó (người duyệt thì hộp duyệt, người đăng ký thì chi tiết). */
export function fleetRequestLink(requestId: string): string {
  return `/calendar?fleetRequest=${encodeURIComponent(requestId)}`;
}

/** `assigned`: được điều vào chuyến; `changed`: chuyến đổi giờ, nơi đến, xe hoặc dự án; `released`: không còn phụ trách chuyến; `cancelled`: chuyến bị huỷ. */
export type CalendarFleetTripKind = 'assigned' | 'changed' | 'released' | 'cancelled';
export type CalendarFleetTripAudience = 'driver' | 'requester';

export interface CoreCalendarFleetTripPayload {
  /** Mã lịch điều xe (với lượt nhiều khoảng thời gian là mã của khoảng đầu tiên). */
  readonly eventId: string;
  readonly kind: CalendarFleetTripKind;
  readonly audience: CalendarFleetTripAudience;
  readonly recipientUserIds: readonly string[];
  readonly vehicleName: string;
  readonly plateNo: string;
  readonly driverName: string | null;
  readonly startAt: string;
  readonly endAt: string;
  /** Số khoảng thời gian trong lượt điều xe (nhiều hơn một chỉ khi điều xe theo lô). */
  readonly periodCount: number;
  readonly destination: string | null;
  readonly purpose: string | null;
  /** Mã (hoặc tên) các dự án của chuyến. */
  readonly projects: readonly string[];
  /** Với `changed`: những gì đã đổi, ví dụ ["giờ đi", "nơi đến"]. */
  readonly changes: readonly string[];
  readonly actorUserId: string;
  readonly actorName: string;
  /** `fleetDispatchLink(eventId, startAt)`. */
  readonly deepLink: string;
}

export interface CoreCalendarEventPayload {
  readonly eventId: string;
  readonly title: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly roomName: string | null;
  readonly mode: CalendarMode;
  readonly actorUserId: string;
  readonly actorName: string;
  readonly recipientUserIds: readonly string[];
  readonly summary: string;
  readonly deepLink: string;
  /** Chỉ cho `responded`: câu trả lời. */
  readonly response?: CalendarResponse;
}

/**
 * Đường dẫn mở một lịch điều xe từ thông báo: tab Điều xe tới tuần/tháng của `startAt` và mở hộp thoại của lịch đó.
 * `at` là giờ bắt đầu lúc xếp, để trang tìm lịch trong đúng khoảng ngày (API điều xe chỉ đọc theo khoảng).
 */
export function fleetDispatchLink(dispatchId: string, startAt: string): string {
  return `/calendar?dispatch=${encodeURIComponent(dispatchId)}&at=${encodeURIComponent(startAt)}`;
}

/** Đường dẫn mở một lịch từ thông báo. */
export function calendarEventLink(eventId: string, occurrenceStart?: string | null): string {
  const query = occurrenceStart ? `?event=${encodeURIComponent(eventId)}&at=${encodeURIComponent(occurrenceStart)}` : `?event=${encodeURIComponent(eventId)}`;
  return `/calendar${query}`;
}

/**
 * Quyền của Lịch biểu (định nghĩa chính thức nằm trong `TENANT_PERMISSION_ACTIONS` của contracts-identity, nhóm "Lịch biểu").
 * - read: xem lịch của mình, lịch được mời, lưới phòng họp và cấu hình.
 * - create: tạo, sửa, xoá lịch của chính mình (gồm mời người, lịch lặp).
 * - room.book: đặt phòng họp; kết hợp `CalendarSettings.everyoneCanBookRooms` (bật: ai tạo được lịch đều đặt được).
 * - view_team: xem lịch cấp dưới (chuỗi báo cáo) và thành viên các đơn vị mình làm trưởng.
 * - view_all: xem lịch của mọi người. Bao hàm view_team và read.
 * - event.manage: sửa, xoá lịch do người khác tạo (không xem được lịch riêng tư của người khác).
 * - settings: cấu hình Lịch biểu (`CalendarScope.canManage`); đã gồm `fleet.dispatch` và `fleet.manage`.
 * - fleet.manage: khai báo xe và tài xế dùng cho lịch điều xe (không gồm cấu hình Lịch biểu khác).
 * - fleet.dispatch: ĐIỀU CHỈNH lịch điều xe (đổi xe, tài xế, giờ, điểm đến, huỷ, khôi phục, thêm chuyến trực tiếp); mọi thay đổi ghi lịch sử, chuyến đã duyệt phải nêu lý do. KHÔNG gồm duyệt đăng ký. Ai có `read` cũng xem được lịch điều xe.
 * - fleet.approve: DUYỆT đăng ký xe (xem mọi đăng ký, duyệt, từ chối, trả lại, chọn xe và tài xế); đã gồm đăng ký xe. KHÔNG gồm điều chỉnh lịch đã duyệt.
 * - fleet.request: đăng ký xe (tạo, sửa, huỷ đăng ký của chính mình, xem trạng thái đăng ký của mình).
 * Bao hàm: view_all ⊃ view_team ⊃ read; create, room.book, event.manage ⊃ read;
 * settings ⊃ fleet.dispatch, fleet.approve, fleet.request, fleet.manage; fleet.approve ⊃ fleet.request ⊃ read; fleet.dispatch ⊃ read.
 */
export const CALENDAR_PERMISSION_ACTIONS = [
  'core.calendar.read',
  'core.calendar.create',
  'core.calendar.room.book',
  'core.calendar.view_team',
  'core.calendar.view_all',
  'core.calendar.event.manage',
  'core.calendar.settings',
  'core.calendar.fleet.dispatch',
  'core.calendar.fleet.manage',
  'core.calendar.fleet.request',
  'core.calendar.fleet.approve',
] as const;

// ---------------------------------------------------------------- điều xe

/**
 * Điều xe: chức năng độc lập của Lịch biểu (không gắn với đơn công tác hay công việc). Xe và tài xế khai báo trong cấu hình
 * Lịch biểu; người có quyền `core.calendar.fleet.dispatch` xếp xe (kèm tài xế, nếu có) theo khoảng giờ. Một xe hoặc một tài xế
 * không được xếp trùng giờ (HTTP 409, mã `FLEET_CONFLICT`).
 */
export interface CalendarVehicle {
  readonly id: string;
  /** Biển số (không trùng, không phân biệt hoa thường). */
  readonly plateNo: string;
  readonly name: string;
  readonly seats: number;
  readonly color: string;
  readonly active: boolean;
  readonly sortOrder: number;
  readonly note: string | null;
}

/** Tài xế: nhân viên trong hệ thống (`userId`) hoặc người ngoài chỉ có tên. */
export interface CalendarDriver {
  readonly id: string;
  readonly userId: string | null;
  readonly name: string;
  readonly phone: string | null;
  readonly licenseNo: string | null;
  readonly active: boolean;
  readonly sortOrder: number;
  readonly note: string | null;
}

export interface CalendarFleet {
  readonly vehicles: readonly CalendarVehicle[];
  readonly drivers: readonly CalendarDriver[];
}

export type CalendarDispatchStatus = 'ACTIVE' | 'CANCELLED';

/** Dự án gắn với lịch điều xe: bản chụp mã và tên lúc gán (chỉ để lưu trữ và hiển thị). */
export interface CalendarDispatchProject {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

export interface CalendarDispatch {
  readonly id: string;
  readonly vehicleId: string;
  readonly plateNo: string;
  readonly vehicleName: string;
  readonly vehicleColor: string;
  readonly driverId: string | null;
  readonly driverName: string | null;
  readonly startAt: string;
  readonly endAt: string;
  readonly destination: string | null;
  readonly purpose: string | null;
  readonly passengers: number | null;
  /** Người dùng xe (có thể khác người xếp lịch). */
  readonly requesterUserId: string | null;
  readonly requesterName: string | null;
  readonly projects: readonly CalendarDispatchProject[];
  readonly note: string | null;
  readonly status: CalendarDispatchStatus;
  readonly createdBy: string;
  readonly createdByName: string;
}

export interface CalendarDispatchesResponse {
  readonly dispatches: readonly CalendarDispatch[];
}

export interface SaveCalendarVehicleRequest {
  readonly id?: string;
  readonly plateNo: string;
  readonly name: string;
  readonly seats?: number;
  readonly color?: string;
  readonly active?: boolean;
  readonly sortOrder?: number;
  readonly note?: string | null;
}

export interface SaveCalendarDriverRequest {
  readonly id?: string;
  /** Có thì lấy tên theo nhân viên; vắng thì phải có `name`. */
  readonly userId?: string | null;
  readonly name?: string;
  readonly phone?: string | null;
  readonly licenseNo?: string | null;
  readonly active?: boolean;
  readonly sortOrder?: number;
  readonly note?: string | null;
}

export interface SaveCalendarDispatchRequest {
  readonly vehicleId: string;
  /** Vắng hoặc null: không có tài xế (người đi tự lái). */
  readonly driverId?: string | null;
  readonly startAt: string;
  readonly endAt: string;
  readonly destination?: string | null;
  readonly purpose?: string | null;
  readonly passengers?: number | null;
  readonly requesterUserId?: string | null;
  /** Các dự án của chuyến đi (tối đa 20). Vắng hoặc rỗng: không gắn dự án. */
  readonly projects?: readonly { readonly id: string; readonly code?: string; readonly name?: string }[];
  readonly note?: string | null;
  /**
   * Lý do điều chỉnh (3 đến 500 ký tự) khi SỬA một chuyến. BẮT BUỘC với chuyến đã duyệt từ đăng ký xe (khi đã có bảng lịch sử, migration core 0054);
   * chuyến xếp trực tiếp thì tuỳ chọn. Ghi vào lịch sử của chuyến.
   */
  readonly reason?: string | null;
}

/**
 * Điều một xe cho nhiều khoảng thời gian cùng lúc (cùng xe, tài xế, nơi đến, dự án...): mỗi khoảng thành một lịch điều xe riêng.
 * Tất cả hoặc không: một khoảng trùng giờ thì không khoảng nào được lưu.
 */
export interface SaveCalendarDispatchBatchRequest extends Omit<SaveCalendarDispatchRequest, 'startAt' | 'endAt'> {
  readonly periods: readonly { readonly startAt: string; readonly endAt: string }[];
}

/** Lỗi khi xe hoặc tài xế đã có lịch điều trùng giờ (HTTP 409, mã `FLEET_CONFLICT`). */
export interface CalendarFleetConflict {
  readonly code: 'FLEET_CONFLICT';
  readonly resource: 'vehicle' | 'driver';
  readonly message: string;
  readonly conflicts: readonly { readonly dispatchId: string; readonly startAt: string; readonly endAt: string; readonly destination: string | null }[];
}


// ---------------------------------------------------------- lịch sử điều chỉnh chuyến

/**
 * Lịch sử của một chuyến điều xe (bảng `calendar_fleet_dispatch_history`, migration core 0054): ai làm gì lúc nào, trường nào đổi từ giá trị cũ
 * sang mới (đã đổi thành tên dễ đọc: biển số, tên tài xế, giờ theo giờ Việt Nam), lý do, đăng ký gốc nếu có. Chưa có bảng thì `available = false`.
 */
export type CalendarDispatchHistoryAction = 'CREATED' | 'APPROVED' | 'UPDATED' | 'CANCELLED' | 'RESTORED';

export const CALENDAR_DISPATCH_HISTORY_ACTION_LABEL: Readonly<Record<CalendarDispatchHistoryAction, string>> = {
  CREATED: 'Xếp chuyến',
  APPROVED: 'Duyệt đăng ký, tạo chuyến',
  UPDATED: 'Điều chỉnh',
  CANCELLED: 'Huỷ chuyến',
  RESTORED: 'Khôi phục chuyến',
};

export interface CalendarDispatchHistoryChange {
  /** Mã trường: vehicle, driver, startAt, endAt, destination, purpose, passengers, requester, projects, note. */
  readonly field: string;
  readonly label: string;
  readonly from: string | null;
  readonly to: string | null;
}

export interface CalendarDispatchHistoryEntry {
  readonly id: string;
  readonly action: CalendarDispatchHistoryAction;
  readonly createdAt: string;
  /** Ẩn với tài xế (mức cơ bản). */
  readonly actorName: string | null;
  /** Ẩn với tài xế (mức cơ bản). */
  readonly reason: string | null;
  readonly requestId: string | null;
  readonly changes: readonly CalendarDispatchHistoryChange[];
}

/**
 * `level`: `full` cho người có quyền duyệt, điều chỉnh, cấu hình và người đăng ký chuyến đó (kèm người làm và lý do); `basic` cho tài xế của chuyến
 * (chỉ đổi gì, lúc nào). `requestId` là đăng ký đã tạo ra chuyến (nếu có): chuyến này phải nêu lý do khi điều chỉnh.
 */
export interface CalendarDispatchHistory {
  readonly available: boolean;
  readonly level: 'full' | 'basic';
  readonly requestId: string | null;
  readonly entries: readonly CalendarDispatchHistoryEntry[];
}

/** Huỷ hoặc khôi phục chuyến: `reason` (3 đến 500 ký tự) bắt buộc với chuyến đã duyệt từ đăng ký (khi đã có bảng lịch sử). */
export interface CalendarDispatchReasonRequest {
  readonly reason?: string | null;
}

// ------------------------------------------------- đăng ký xe và duyệt

/**
 * Luồng đăng ký xe: người có nhu cầu đăng ký bằng biểu mẫu (`core.calendar.fleet.request`), người có quyền duyệt
 * (`core.calendar.fleet.approve`) chọn xe và tài xế rồi duyệt; duyệt xong hệ thống TẠO chuyến điều xe (lên lịch, báo tài xế).
 * Đăng ký chưa duyệt không phải chuyến: không hiện trên lịch, không chiếm xe. Lưu ở `calendar_fleet_requests` (migration core 0053).
 */
export type FleetRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'RETURNED' | 'CANCELLED';
export type FleetRequestPriority = 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT';

export const FLEET_REQUEST_PRIORITIES: readonly FleetRequestPriority[] = ['LOW', 'NORMAL', 'HIGH', 'URGENT'];
export const FLEET_REQUEST_PRIORITY_LABEL: Readonly<Record<FleetRequestPriority, string>> = {
  LOW: 'Thấp',
  NORMAL: 'Bình thường',
  HIGH: 'Cao',
  URGENT: 'Khẩn',
};
export const FLEET_REQUEST_STATUS_LABEL: Readonly<Record<FleetRequestStatus, string>> = {
  PENDING: 'Chờ duyệt',
  APPROVED: 'Đã duyệt',
  REJECTED: 'Từ chối',
  RETURNED: 'Cần chỉnh sửa',
  CANCELLED: 'Đã huỷ',
};

/** Thứ tự ưu tiên để sắp (số lớn là quan trọng hơn). */
export function fleetRequestPriorityRank(priority: FleetRequestPriority): number {
  return FLEET_REQUEST_PRIORITIES.indexOf(priority);
}

export interface CalendarFleetPerson {
  readonly userId: string;
  readonly name: string;
}

/** Đăng ký khác chờ duyệt có giờ đi giao với đăng ký này (cạnh tranh xe). Chỉ người duyệt thấy. */
export interface CalendarFleetRequestRival {
  readonly requestId: string;
  readonly requesterName: string;
  readonly priority: FleetRequestPriority;
  readonly startAt: string;
  readonly endAt: string;
  readonly destination: string | null;
  readonly projects: readonly string[];
  readonly preferredVehicleId: string | null;
  /** Cùng chọn một xe mong muốn với đăng ký này. */
  readonly sameVehicle: boolean;
}

/** Chuyến đã xếp (còn hiệu lực) giao với giờ của đăng ký: xe và tài xế đang bận. Chỉ người duyệt thấy. */
export interface CalendarFleetRequestBusy {
  readonly dispatchId: string;
  readonly vehicleId: string;
  readonly plateNo: string;
  readonly driverId: string | null;
  readonly driverName: string | null;
  readonly startAt: string;
  readonly endAt: string;
  readonly destination: string | null;
  readonly requesterName: string | null;
}

export interface CalendarFleetRequestDispatchRef {
  readonly id: string;
  readonly plateNo: string;
  readonly vehicleName: string;
  readonly driverName: string | null;
  readonly status: CalendarDispatchStatus;
}

export interface CalendarFleetRequest {
  readonly id: string;
  readonly requesterUserId: string;
  readonly requesterName: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly origin: string | null;
  readonly destination: string | null;
  readonly purpose: string | null;
  readonly passengers: number | null;
  /** Người đi cùng (tuỳ chọn). */
  readonly passengerUsers: readonly CalendarFleetPerson[];
  readonly priority: FleetRequestPriority;
  readonly projects: readonly CalendarDispatchProject[];
  readonly preferredVehicleId: string | null;
  readonly preferredVehicleName: string | null;
  /** Cờ "cần báo lãnh đạo" của đăng ký cũ (nay bỏ, gộp vào `notifyUsers`): chỉ còn đọc để hiển thị, không còn tác dụng thông báo. */
  readonly notifyBoss: boolean;
  /** Người được chọn báo thêm (lãnh đạo đi cùng). Chỉ để thông báo, không phải bước duyệt. */
  readonly notifyUsers: readonly CalendarFleetPerson[];
  readonly note: string | null;
  readonly status: FleetRequestStatus;
  readonly decisionByUserId: string | null;
  readonly decisionByName: string | null;
  readonly decisionAt: string | null;
  /** Lý do từ chối hoặc trả lại. */
  readonly decisionNote: string | null;
  /** Chuyến điều xe tạo ra khi duyệt (có khi `APPROVED`). `status` của chuyến cho biết chuyến đã bị huỷ sau đó chưa. */
  readonly dispatch: CalendarFleetRequestDispatchRef | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Chỉ có trong danh sách của người duyệt, với đăng ký còn chờ duyệt. */
  readonly rivals?: readonly CalendarFleetRequestRival[];
  readonly busy?: readonly CalendarFleetRequestBusy[];
}

export interface CalendarFleetRequestsResponse {
  readonly requests: readonly CalendarFleetRequest[];
}

export type CalendarFleetRequestView = 'mine' | 'queue' | 'all';

export interface SaveCalendarFleetRequest {
  readonly startAt: string;
  readonly endAt: string;
  readonly origin?: string | null;
  readonly destination: string;
  readonly purpose: string;
  readonly passengers?: number | null;
  readonly passengerUserIds?: readonly string[];
  readonly priority?: FleetRequestPriority;
  readonly projects?: readonly { readonly id: string; readonly code?: string; readonly name?: string }[];
  readonly preferredVehicleId?: string | null;
  /** Người được báo thêm về chuyến này (lãnh đạo đi cùng...). Chỉ thông báo, không phải bước duyệt. */
  readonly notifyUserIds?: readonly string[];
  readonly note?: string | null;
}

/** Duyệt: chọn xe (bắt buộc), tài xế (tuỳ chọn); có thể chỉnh giờ khi duyệt. Máy chủ tạo chuyến điều xe và gắn vào đăng ký. */
export interface ApproveCalendarFleetRequest {
  readonly vehicleId: string;
  readonly driverId?: string | null;
  readonly startAt?: string;
  readonly endAt?: string;
}

/** Duyệt nhiều đăng ký một lượt (tất cả hoặc không). */
export interface ApproveCalendarFleetRequestsBatch {
  readonly items: readonly (ApproveCalendarFleetRequest & { readonly requestId: string })[];
}

/** Từ chối hoặc trả lại để chỉnh sửa: bắt buộc nêu lý do. */
export interface DecideCalendarFleetRequest {
  readonly reason: string;
}

/**
 * Cấu hình luồng duyệt xe (cần `core.calendar.settings`). `available` = false khi cơ sở dữ liệu chưa có bảng (chưa chạy migration core 0053):
 * Lịch biểu vẫn dùng như cũ, chỉ không có đăng ký xe. Người duyệt và người điều chỉnh KHÔNG lưu ở đây: họ là người giữ quyền
 * `core.calendar.fleet.approve` và `core.calendar.fleet.dispatch` (xem `CalendarFleetPermissionHolders`).
 */
export interface CalendarFleetRequestSettings {
  readonly available: boolean;
  /** Bật luồng đăng ký xe. Tắt: không nhận đăng ký mới (đăng ký đang chờ vẫn duyệt được); điều xe trực tiếp không đổi. */
  readonly enabled: boolean;
  /** Người nhận thông báo mỗi khi có đăng ký xe mới (chỉ để biết, ví dụ lãnh đạo). */
  readonly notifyUsers: readonly CalendarFleetPerson[];
}

export interface UpdateCalendarFleetRequestSettings {
  readonly enabled?: boolean;
  readonly notifyUserIds?: readonly string[];
}

/** Hai danh sách người giữ quyền trong tab Cài đặt, Duyệt xe: `approve` (Duyệt đăng ký xe), `adjust` (Điều chỉnh lịch điều xe, khoá `fleet.dispatch`). */
export type FleetPermissionList = 'approve' | 'adjust';

export const FLEET_PERMISSION_LIST_ACTION: Readonly<Record<FleetPermissionList, string>> = {
  approve: 'core.calendar.fleet.approve',
  adjust: 'core.calendar.fleet.dispatch',
};

/**
 * Một người đang giữ quyền: `direct` là quyền bổ sung gán thẳng (gỡ được ở đây); `roles` là các vai trò đang mang quyền (chỉ đổi ở Vai trò và
 * phân quyền); `viaSettings` là gán thẳng quyền Cấu hình Lịch biểu (đã gồm quyền này). Quản trị tenant luôn có, không liệt kê.
 */
export interface CalendarFleetPermissionHolder {
  readonly userId: string;
  readonly name: string;
  readonly direct: boolean;
  readonly roles: readonly string[];
  readonly viaSettings: boolean;
}

export interface CalendarFleetPermissionHolders {
  /** Người xem là quản trị tenant: cấp, gỡ được. Người khác chỉ xem ("Cần quản trị phân quyền để thay đổi"). */
  readonly canGrant: boolean;
  readonly approve: readonly CalendarFleetPermissionHolder[];
  readonly adjust: readonly CalendarFleetPermissionHolder[];
}

/** Cấp (`grant`) hoặc gỡ quyền bổ sung gán thẳng cho một người: đi đúng đường của màn Phân quyền (ghi audit, đổi revision). */
export interface SetCalendarFleetPermissionRequest {
  readonly list: FleetPermissionList;
  readonly userId: string;
  readonly grant: boolean;
}
