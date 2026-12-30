import type {
  NotificationPolicy,
  NotificationRecipientRule,
  NotificationResolution,
  NotificationResolutionRule,
  NotificationTemplateContext,
  NotificationWithdrawalRule,
} from './notification-policy.js';
import { pendingAction } from './notification-policy.js';
import { CORE_SECURITY_ALERT, PLATFORM_ANNOUNCEMENT_PUBLISHED, SECURITY_ALERT_SELF_LINK, platformAnnouncementDeepLink } from '@enterprise-platform/contracts-integration';

type Payload = Readonly<Record<string, unknown>>;

const text = (payload: Payload, key: string, fallback: string): string => {
  const value = payload[key];
  return typeof value === 'string' && value.trim() ? value : fallback;
};

const id = (payload: Payload, key: string): string => text(payload, key, 'unknown');

function workspaceTargetLink(payload: Payload, kind: 'work-item' | 'calendar', key: string): string {
  const query = new URLSearchParams();
  if (typeof payload.projectId === 'string') query.set('project', payload.projectId);
  if (kind === 'calendar' && typeof payload.startAt === 'string') query.set('occurrence', payload.startAt);
  return `/modules/workspace${query.size ? `?${query}` : ''}#projects/${kind}/${encodeURIComponent(id(payload, key))}`;
}

/**
 * Tên hồ sơ quy trình để mở đầu nội dung thông báo: tên hồ sơ (người dùng nhận ra ngay), không có thì mới dùng mã.
 * Mã hồ sơ (PR-…) không hiện trên giao diện nên không đưa vào thông báo khi đã có tên.
 */
const procedureCase = (payload: Payload): string =>
  text(payload, 'title', text(payload, 'instanceCode', 'Hồ sơ'));

/** Tiêu đề thông báo "hồ sơ kết thúc" theo trạng thái cuối (`ProcedureInstanceStatus`). */
const PROCEDURE_END_TITLE: Readonly<Record<string, string>> = {
  completed: 'Hồ sơ đã hoàn tất',
  rejected: 'Hồ sơ bị từ chối',
  cancelled: 'Hồ sơ đã bị huỷ',
  reversed: 'Hồ sơ đã bị huỷ hiệu lực',
};

/** Tên trạng thái dự án trong thông báo; khoá là giá trị `ProjectStatus`. */
const PROJECT_STATUS_TEXT: Readonly<Record<string, string>> = {
  planning: 'Lập kế hoạch',
  active: 'Đang chạy',
  on_hold: 'Tạm dừng',
  completed: 'Hoàn thành',
  cancelled: 'Đã huỷ',
};

/** Tên loại đơn HRM; khoá là `requestKind` do trigger `record_request_event` ghi. */
const HRM_REQUEST_TEXT: Readonly<Record<string, string>> = {
  LEAVE: 'Đơn nghỉ phép',
  OT: 'Đơn làm thêm giờ',
  BUSINESS_TRIP: 'Đơn công tác',
  SHIFT_CHANGE: 'Đơn đổi ca',
  ATTENDANCE: 'Đơn chỉnh sửa chấm công',
  PROFILE: 'Đơn chỉnh sửa hồ sơ',
  ADVANCE: 'Đơn tạm ứng lương',
};

/** Trạng thái đơn HRM trong câu báo người gửi. */
const HRM_REQUEST_STATUS_TEXT: Readonly<Record<string, string>> = {
  PENDING: 'đang chờ phê duyệt',
  PEER_CONFIRMED: 'đã được đồng nghiệp xác nhận, đang chờ phê duyệt',
  APPROVED: 'đã được phê duyệt',
  REJECTED: 'đã bị từ chối',
  CANCELLED: 'đã được hủy',
  DISBURSED: 'đã được giải ngân',
  REPAID: 'đã được thu hồi đủ',
};

/** "Đơn làm thêm giờ của bạn đã được phê duyệt." Loại đơn hay trạng thái lạ thì dùng câu chung, không in mã. */
function hrmRequestStatusBody(payload: Payload): string {
  const subject = HRM_REQUEST_TEXT[text(payload, 'requestKind', '')] ?? 'Đơn';
  const status = HRM_REQUEST_STATUS_TEXT[text(payload, 'status', '')] ?? 'đã đổi trạng thái';
  return `${subject} của bạn ${status}.`;
}

const VIETNAM_TIME =new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
});

function formatDue(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  // Hiển thị dd/mm/yyyy HH:mm theo giờ Việt Nam.
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    VIETNAM_TIME.formatToParts(date).find((p) => p.type === type)?.value ?? '';
  return `${part('day')}/${part('month')}/${part('year')} ${part('hour')}:${part('minute')}`;
}

/** Hạn của bước quy trình: "bước “Duyệt” hết hạn lúc 15:30 ngày 05/12". Sự kiện cũ thiếu tên bước hay hạn thì rỗng. */
function slaDeadline(payload: Payload, breached: boolean): string {
  const [date, time] = formatDue(payload.dueAt)?.split(' ') ?? [];
  const step = text(payload, 'stepName', '');
  return step && date ? `bước “${step}” ${breached ? 'đã ' : ''}hết hạn lúc ${time} ngày ${date.slice(0, 5)}` : '';
}

/**
 * Nội dung thông báo bảo trì: luôn nêu mã và tiêu đề phiếu để người nhận phân biệt
 * được nhiều phiếu, thay vì câu chung "có cập nhật mới".
 */
function maintenanceBody(eventType: string, payload: Payload): string {
  const code = typeof payload.code === 'string' && payload.code.trim() ? payload.code.trim() : undefined;
  const title = text(payload, 'title', 'Phiếu bảo trì');
  const subject = code ? `Phiếu ${code}: ${title}` : `Phiếu "${title}"`;
  const due = formatDue(payload.dueAt);
  switch (eventType) {
    case 'maintenance.occurrence.assigned':
      return `${subject} đã được giao cho bạn xử lý.`;
    case 'maintenance.occurrence.due-soon':
      return `${subject} sắp đến hạn${due ? ` (hạn ${due})` : ''}.`;
    case 'maintenance.occurrence.overdue':
      return `${subject} đã quá hạn${due ? ` (hạn ${due})` : ''}.`;
    case 'maintenance.occurrence.completed':
      return `${subject} đã được hoàn thành.`;
    case 'maintenance.occurrence.reopened': {
      const reason = text(payload, 'summary', '');
      return reason ? `${subject}: ${reason}` : `${subject} đã được mở lại để xử lý.`;
    }
    case 'maintenance.dispatch.failed': {
      const reason = text(payload, 'summary', '');
      return `${subject} không thể điều phối${reason ? `: ${reason}` : '.'}`;
    }
    default:
      return text(payload, 'summary', `${subject} có cập nhật mới.`);
  }
}

const socialAuthor = (payload: Payload): string => text(payload, 'authorName', 'Một đồng nghiệp');

/** Liên kết tới bài viết Mạng nội bộ, kèm bình luận nếu có (giao diện tự cuộn tới bình luận đó). */
function socialLink(payload: Payload): string {
  const post = encodeURIComponent(id(payload, 'postId'));
  const comment = typeof payload.commentId === 'string' && payload.commentId.trim()
    ? `/comments/${encodeURIComponent(payload.commentId)}`
    : '';
  return `/modules/social/posts/${post}${comment}`;
}

/**
 * Id bài trong `data` để luật gỡ tìm ra thông báo khi bài bị xoá (`messageId`: bài đang hiện, `messageIds`: mọi bài
 * đã gộp vào thông báo). Cùng khoá với thông báo tin chat để dùng chung `withdrawByMessage`.
 */
function socialPostRefs(payload: Payload): Readonly<Record<string, unknown>> {
  const postId = typeof payload.postId === 'string' && payload.postId.trim() ? payload.postId.trim() : undefined;
  return postId ? { messageId: postId, messageIds: [postId] } : {};
}

/** Rút gọn chữ một dòng cho nội dung thông báo (gộp khoảng trắng, cắt theo ký tự, thêm "…"). */
function shortText(value: string, max: number): string {
  const plain = value.replace(/\s+/g, ' ').trim();
  const chars = [...plain];
  return chars.length <= max ? plain : `${chars.slice(0, max - 1).join('').trimEnd()}…`;
}

/** Dãy số dài như số tài khoản. */
const LONG_NUMBER = /((?:\bs?tk\b|tài khoản)\D{0,20})\d(?:[ .]?\d){7,}|\d(?: ?\d){7,}/gi;

/** " Lý do: …." nối sau câu báo trả lại / từ chối; sự kiện không cho in lý do thì rỗng. */
function because(payload: Payload): string {
  const reason = shortText(text(payload, 'notifyReason', '').replace(LONG_NUMBER, '$1[số]'), 160);
  return reason ? ` Lý do: ${reason}${/[.!?…]$/.test(reason) ? '' : '.'}` : '';
}

/** Liên kết tới một nhóm Mạng nội bộ. */
function socialGroupLink(payload: Payload): string {
  return `/modules/social/groups/${encodeURIComponent(id(payload, 'groupId'))}`;
}

/**
 * Liên kết thông báo với tin của trao đổi Workspace/Quy trình để luật gỡ tìm ra thông báo khi tin bị xoá. Tin nhắn Workspace
 * có `messageId`; sự kiện nhắc tên cũ chỉ có `mentionId` (chính là id tin, cũng là id trao đổi của Quy trình) nên lấy làm dự phòng.
 */
function threadMessageRefs(payload: Payload): Readonly<Record<string, unknown>> {
  const pick = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
  const messageId = pick(payload.messageId) ?? pick(payload.mentionId);
  return messageId ? { messageId, messageIds: [messageId] } : {};
}

function directPolicy(input: Omit<NotificationPolicy, 'version'>): NotificationPolicy {
  return { ...input, version: 1 };
}

/**
 * Lịch biểu (core): bên phát là packages/platform/calendar, hợp đồng ở packages/contracts/calendar
 * (`CORE_CALENDAR_*_EVENT`, `CoreCalendarEventPayload`). Không import contracts ở đây vì module thông báo không phụ
 * thuộc scope calendar; tên sự kiện đã phát không được đổi nên khai thẳng chuỗi.
 */
/** Loại thông báo của thông báo hệ thống (Super admin phát cho mọi doanh nghiệp), thuộc nhóm `identity`. */
export const SYSTEM_ANNOUNCEMENT_CATEGORY = 'system';

const CALENDAR_SOURCE_TYPE = 'calendar_event';
const CALENDAR_CANCELLED_SOURCE_TYPE = 'calendar_event_cancelled';
const CALENDAR_REMINDER_CATEGORY = 'calendar-reminder';

const CALENDAR_RESPONSE_TEXT: Readonly<Record<string, string>> = {
  ACCEPTED: 'đã chấp nhận',
  DECLINED: 'đã từ chối',
  TENTATIVE: 'tạm chấp nhận',
  PENDING: 'chưa phản hồi',
};

/** Dòng chi tiết của thông báo lịch: "Tiêu đề · dd/MM/yyyy HH:mm · Phòng". Thiếu tiêu đề thì dùng `summary`. */
function calendarDetail(payload: Payload): string {
  const title = text(payload, 'title', '');
  const start = formatDue(payload.startAt);
  const room = text(payload, 'roomName', '');
  const head = title || text(payload, 'summary', 'Lịch không có tiêu đề');
  return [head, start, room].filter(Boolean).join(' · ');
}

/** Số mili giây của một mốc ISO, dùng làm dấu thời gian trong `sourceId`; hỏng thì 0. */
function calendarStamp(value: unknown): number {
  const time = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isNaN(time) ? 0 : time;
}

/**
 * Khoá để luật gỡ tìm ra thông báo của một lịch (`data.messageId` là id lịch). Thông báo huỷ không mang khoá này
 * nên không bị chính sự kiện huỷ gỡ nội dung.
 */
function calendarRefs(payload: Payload): Readonly<Record<string, unknown>> {
  const eventId = typeof payload.eventId === 'string' && payload.eventId.trim() ? payload.eventId.trim() : undefined;
  return eventId ? { eventId, messageId: eventId, messageIds: [eventId] } : {};
}

/** Lịch lặp bị huỷ một lần (deepLink có `at=`) khác với huỷ cả chuỗi: chỉ huỷ cả chuỗi mới gỡ thông báo cũ. */
function calendarCancelsWholeEvent(payload: Payload): boolean {
  const link = typeof payload.deepLink === 'string' ? payload.deepLink : '';
  const query = link.includes('?') ? link.slice(link.indexOf('?') + 1).split('#')[0] : '';
  return !new URLSearchParams(query).has('at');
}

/** Tiêu đề thông báo chuyến điều xe theo vai (tài xế, người đặt xe) và loại (được điều, đổi, thôi phụ trách, huỷ). */
function fleetTripTitle(payload: Payload): string {
  const requester = payload.audience === 'requester';
  switch (payload.kind) {
    case 'changed':
      return 'Chuyến xe của bạn đã thay đổi';
    case 'released':
      return requester ? 'Chuyến xe không còn đứng tên bạn' : 'Bạn không còn phụ trách chuyến xe';
    case 'cancelled':
      return 'Chuyến xe đã bị huỷ';
    default:
      return requester ? 'Xe đã được điều cho chuyến của bạn' : 'Bạn được điều xe';
  }
}

/** Dòng chi tiết chuyến điều xe: "51A-123.45 (Xe) · 08:00 - 17:00 01/12/2026 · Nơi đến · Dự án · Tài xế · (đổi: ...)". */
function fleetTripBody(payload: Payload): string {
  const start = formatDue(payload.startAt);
  const end = formatDue(payload.endAt);
  // Cùng ngày: "01/12/2026 08:00 - 17:00"; khác ngày: ghi đủ hai đầu.
  const when = start && end ? (start.slice(0, 10) === end.slice(0, 10) ? `${start} - ${end.slice(11)}` : `${start} - ${end}`) : (start ?? '');
  const vehicle = `${text(payload, 'plateNo', '')} ${text(payload, 'vehicleName', '') ? `(${text(payload, 'vehicleName', '')})` : ''}`.trim();
  const where = text(payload, 'destination', '');
  const purpose = text(payload, 'purpose', '');
  const projects = Array.isArray(payload.projects) ? payload.projects.filter((item): item is string => typeof item === 'string' && item.length > 0) : [];
  const driver = text(payload, 'driverName', '');
  const changes = Array.isArray(payload.changes) ? payload.changes.filter((item): item is string => typeof item === 'string' && item.length > 0) : [];
  const periods = Number(payload.periodCount) > 1 ? `${Number(payload.periodCount)} khoảng thời gian` : '';
  const head = [
    vehicle,
    when,
    where ? `Đến ${where}` : purpose,
    projects.length > 0 ? `Dự án ${projects.join(', ')}` : '',
    payload.audience === 'requester' || payload.kind === 'released' ? (driver ? `Tài xế ${driver}` : '') : '',
    periods,
    `Người điều: ${text(payload, 'actorName', 'đồng nghiệp')}`,
  ]
    .filter(Boolean)
    .join(' · ');
  return payload.kind === 'changed' && changes.length > 0 ? `${head} — đã đổi ${changes.join(', ')}` : head;
}

const FLEET_REQUEST_PRIORITY_TEXT: Readonly<Record<string, string>> = { LOW: 'Thấp', NORMAL: 'Bình thường', HIGH: 'Cao', URGENT: 'Khẩn' };

/** Tiêu đề thông báo đăng ký xe theo bước (mới, duyệt, từ chối, trả lại, rút) và người nhận (người duyệt, người đăng ký, người được báo). */
function fleetRequestTitle(payload: Payload): string {
  const informed = payload.audience === 'informed';
  const who = text(payload, 'requesterName', 'Một đồng nghiệp');
  switch (payload.kind) {
    case 'approved':
      return informed ? `Chuyến xe của ${who} đã được duyệt` : 'Đăng ký xe của bạn đã được duyệt';
    case 'rejected':
      return 'Đăng ký xe của bạn bị từ chối';
    case 'returned':
      return 'Đăng ký xe của bạn cần chỉnh sửa';
    case 'withdrawn':
      return `${who} đã rút đăng ký xe`;
    default:
      return informed ? `${who} đăng ký xe` : 'Có đăng ký xe chờ bạn duyệt';
  }
}

/** Dòng chi tiết đăng ký xe: "Người đăng ký · giờ · Đến nơi · Ưu tiên · Dự án · (xe, tài xế) · (lý do)". */
function fleetRequestBody(payload: Payload): string {
  const start = formatDue(payload.startAt);
  const end = formatDue(payload.endAt);
  const when = start && end ? (start.slice(0, 10) === end.slice(0, 10) ? `${start} - ${end.slice(11)}` : `${start} - ${end}`) : (start ?? '');
  const where = text(payload, 'destination', '');
  const purpose = text(payload, 'purpose', '');
  const projects = Array.isArray(payload.projects) ? payload.projects.filter((item): item is string => typeof item === 'string' && item.length > 0) : [];
  const vehicle = `${text(payload, 'plateNo', '')} ${text(payload, 'vehicleName', '') ? `(${text(payload, 'vehicleName', '')})` : ''}`.trim();
  const driver = text(payload, 'driverName', '');
  const reason = text(payload, 'reason', '');
  const priority = FLEET_REQUEST_PRIORITY_TEXT[text(payload, 'priority', 'NORMAL')] ?? '';
  const approvedAudience = payload.kind === 'approved';
  return [
    payload.audience === 'requester' ? '' : text(payload, 'requesterName', ''),
    when,
    where ? `Đến ${where}` : purpose,
    payload.kind === 'submitted' && priority && priority !== 'Bình thường' ? `Ưu tiên ${priority.toLowerCase()}` : '',
    projects.length > 0 ? `Dự án ${projects.join(', ')}` : '',
    approvedAudience && vehicle ? `Xe ${vehicle}` : '',
    approvedAudience && driver ? `Tài xế ${driver}` : '',
    reason ? `Lý do: ${reason}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

function calendarPolicy(input: {
  readonly eventType: string;
  readonly category: string;
  readonly priority: NotificationPolicy['priority'];
  readonly title: (payload: Payload) => string;
  readonly body?: (payload: Payload) => string;
  readonly sourceType?: string;
  readonly sourceId: (payload: Payload, context: NotificationTemplateContext) => string;
  readonly aggregation?: NotificationPolicy['aggregation'];
}): NotificationPolicy {
  return directPolicy({
    eventType: input.eventType,
    module: 'calendar',
    category: input.category,
    priority: input.priority,
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: (context) => {
      const { payload } = context;
      const sourceType = input.sourceType ?? CALENDAR_SOURCE_TYPE;
      return {
        title: input.title(payload),
        body: (input.body ?? calendarDetail)(payload),
        deepLink: text(payload, 'deepLink', '/calendar'),
        sourceType,
        sourceId: input.sourceId(payload, context),
        data: sourceType === CALENDAR_SOURCE_TYPE ? calendarRefs(payload) : { eventId: id(payload, 'eventId') },
      };
    },
    ...(input.aggregation ? { aggregation: input.aggregation } : {}),
  });
}

/**
 * Loại bản ghi trong dấu `pendingAction` của thông báo "cần xử lý" (xem `DEFAULT_NOTIFICATION_RESOLUTIONS`). Hồ sơ quy
 * trình và đơn HRM đi qua Quy trình là cùng một hồ sơ (`procedure_instance`); đơn HRM duyệt trực tiếp là `hrm_request`.
 */
const PROCEDURE_INSTANCE_ENTITY = 'procedure_instance';
const HRM_REQUEST_ENTITY = 'hrm_request';
const WORK_ITEM_ENTITY = 'workspace_work_item';
const TASK_ENTITY = 'workspace_task';
const FINANCE_VOUCHER_ENTITY = 'finance_voucher';

/**
 * Việc giao lẻ: loại thông báo (đuôi `workspace.standalone-task.<loại>`) nào là việc người nhận phải làm. Các loại còn lại
 * (đã duyệt hoàn thành, đã huỷ, huỷ hiệu lực, hồ sơ không thành) là kết quả để biết, giữ lại.
 */
const STANDALONE_TASK_PENDING: Readonly<Record<string, string>> = {
  assigned: 'assigned',
  'review-requested': 'review',
  returned: 'returned',
};

// `identity.session.revoked` cố ý không có chính sách ở đây: sự kiện chỉ để realtime-api ngắt
// socket của phiên bị thu hồi (đăng xuất, xoá người dùng, đặt lại mật khẩu), không tạo thông báo.
export const DEFAULT_NOTIFICATION_POLICIES: readonly NotificationPolicy[] = [
  directPolicy({
    eventType: 'platform.entitlement.changed',
    module: 'identity',
    category: 'entitlement',
    priority: 'informational',
    recipients: { kind: 'permission', permission: 'tenant.manage' },
    template: ({ payload, event }) => ({
      title: 'Quyền sử dụng module đã thay đổi',
      body: `Module ${text(payload, 'moduleKey', 'hệ thống')} đã được ${payload.enabled ? 'bật' : 'tắt'}.`,
      deepLink: '/settings/modules',
      sourceType: 'tenant_entitlement',
      sourceId: `${id(payload, 'moduleKey')}:${event.id}`,
    }),
  }),
  directPolicy({
    // Cảnh báo bảo mật từ nhật ký hoạt động (docs/nhat-ky-hoat-dong.md): đăng nhập sai nhiều lần, đăng nhập từ thiết bị mới, xuất dữ liệu
    // nhiều bất thường, nhật ký bị sửa ngoài hệ thống. Worker tính người nhận (chính người dùng và/hoặc quản trị doanh nghiệp) vào `userIds`.
    // Mức bắt buộc (không tắt được), nhóm "Hệ thống".
    eventType: CORE_SECURITY_ALERT,
    module: 'identity',
    category: SYSTEM_ANNOUNCEMENT_CATEGORY,
    priority: 'required',
    recipients: { kind: 'payload', fields: ['userIds'] },
    template: ({ payload }) => ({
      title: shortText(text(payload, 'title', 'Cảnh báo bảo mật'), 200),
      body: text(payload, 'body', 'Có hoạt động bất thường trên tài khoản.').trim(),
      deepLink: text(payload, 'deepLink', SECURITY_ALERT_SELF_LINK),
      sourceType: 'security_alert',
      sourceId: id(payload, 'alertId'),
      data: { alertId: id(payload, 'alertId'), kind: text(payload, 'kind', 'other') },
    }),
  }),
  directPolicy({
    // Thông báo hệ thống của Super admin (bảo trì, nghỉ lễ...): nền tảng phát mỗi doanh nghiệp một sự kiện, báo mọi người dùng đang
    // hoạt động. Mức bắt buộc: không tắt được ở Tùy chọn thông báo. Bấm vào mở Bảng điều khiển kèm hộp xem nội dung đầy đủ.
    eventType: PLATFORM_ANNOUNCEMENT_PUBLISHED,
    module: 'identity',
    category: SYSTEM_ANNOUNCEMENT_CATEGORY,
    priority: 'required',
    recipients: { kind: 'all-active-users' },
    template: ({ payload }) => ({
      title: shortText(text(payload, 'title', 'Thông báo hệ thống'), 200),
      body: text(payload, 'body', 'Thông báo hệ thống.').trim(),
      deepLink: platformAnnouncementDeepLink(id(payload, 'announcementId')),
      sourceType: 'platform_announcement',
      sourceId: id(payload, 'announcementId'),
      data: { announcementId: id(payload, 'announcementId'), kind: text(payload, 'kind', 'other') },
    }),
  }),
  directPolicy({
    eventType: 'procedure.assignment.created',
    module: 'procedure',
    category: 'assignment',
    priority: 'actionable',
    // Bước thường được giao cho đơn vị/chức danh chứ không phải cá nhân: payload mang theo các vai
    // đang đến lượt (`assignments`) để worker giải ra người xử lý thật sự.
    recipients: {
      kind: 'procedure-assignments',
      userFields: ['assigneeUserId', 'assigneeUserIds'],
      assignmentsField: 'assignments',
    },
    actorField: 'actorUserId',
    template: ({ payload, event }) => ({
      ...(payload.kind === 'return'
        ? {
            title: 'Hồ sơ bị trả lại',
            body: `${text(payload, 'caseTitle', 'Hồ sơ')}: ${text(payload, 'actorName', 'Một người xử lý')} đã trả hồ sơ về “${text(payload, 'currentStepName', 'Bước')}”.${because(payload)}`,
          }
        : {
            title: 'Đến lượt bạn xử lý',
            body: text(payload, 'title', 'Một bước quy trình đang chờ bạn xử lý.'),
          }),
      deepLink: `/procedures/instances/${id(payload, 'instanceId')}`,
      sourceType: 'procedure_instance',
      sourceId: `${id(payload, 'instanceId')}:${id(payload, 'stepInstanceId')}:${event.id}`,
      data: pendingAction(PROCEDURE_INSTANCE_ENTITY, id(payload, 'instanceId'), 'assignment', event.id),
    }),
  }),
  directPolicy({
    // Vai E lưu phân rã và giao đầu việc cho một người (thường ngoài phòng ban, không giữ vai RACI nào nên không nhận
    // "Đến lượt bạn xử lý"). Quy trình đã gộp một sự kiện cho MỖI người nhận trong một lần lưu, chỉ gồm phần mới giao,
    // và loại sẵn người giao khỏi `recipientUserIds`; `actorUserId` loại thêm một lớp nữa.
    eventType: 'procedure.subtask.assigned',
    module: 'procedure',
    category: 'assignment',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload, event }) => {
      const subject = procedureCase(payload);
      const step = text(payload, 'stepName', '');
      const where = step ? ` (bước ${step})` : '';
      const count = typeof payload.subtaskCount === 'number' && payload.subtaskCount > 0 ? payload.subtaskCount : 1;
      const titles = Array.isArray(payload.subtaskTitles)
        ? payload.subtaskTitles.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        : [];
      const quoted = titles.map((item) => `“${item}”`);
      const more = count - titles.length;
      const body =
        count === 1 && quoted.length === 1
          ? `Bạn được giao đầu việc ${quoted[0]} của hồ sơ ${subject}${where}.`
          : `Bạn được giao ${count} đầu việc của hồ sơ ${subject}${where}${
              quoted.length > 0 ? `: ${quoted.join(', ')}${more > 0 ? ` và ${more} việc khác` : ''}` : ''
            }.`;
      return {
        title: count === 1 ? 'Bạn được giao đầu việc' : `Bạn được giao ${count} đầu việc`,
        body,
        deepLink: text(payload, 'deepLink', `/procedures/instances/${id(payload, 'instanceId')}`),
        sourceType: 'procedure_instance',
        sourceId: `${id(payload, 'instanceId')}:subtask:${event.id}`,
        data: pendingAction(PROCEDURE_INSTANCE_ENTITY, id(payload, 'instanceId'), 'subtask', event.id),
      };
    },
  }),
  directPolicy({
    // Người tạo hồ sơ luôn biết hồ sơ của mình vừa được xử lý ở bước nào: xong một pha, xong cả bước, bị trả lại, hoặc
    // được hoàn duyệt (hồ sơ kết thúc đã có "Quy trình đã kết thúc" riêng).
    eventType: 'procedure.step.processed',
    module: 'procedure',
    category: 'result',
    priority: 'informational',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    // Tiêu đề ngắn (vừa một dòng ở khung thông báo); nội dung mở đầu bằng tên hồ sơ rồi tới việc vừa xảy ra.
    template: ({ payload, event }) => {
      const subject = procedureCase(payload);
      const actor = text(payload, 'actorName', 'Một người xử lý');
      const step = text(payload, 'stepName', 'Bước');
      const current = text(payload, 'currentStepName', '');
      const kind = text(payload, 'kind', 'stage');
      const copy =
        kind === 'step'
          ? {
              title: 'Hồ sơ đã qua bước',
              body: `${subject}: ${actor} đã xong “${step}”${current ? `, chuyển sang “${current}”` : ''}.`,
            }
          : kind === 'return'
            ? {
                title: 'Hồ sơ bị trả lại',
                body: `${subject}: ${actor} đã trả hồ sơ${current ? ` về “${current}”` : ''}.${because(payload)}`,
              }
            : kind === 'withdraw'
              ? {
                  title: 'Hồ sơ được hoàn duyệt',
                  body: `${subject}: ${actor} đã hoàn duyệt, quay lại “${step}”.`,
                }
              : {
                  title: 'Hồ sơ đã được xử lý',
                  body: `${subject}: ${actor} đã xử lý “${step}”, chờ ${text(payload, 'waiting', 'xử lý tiếp')}.`,
                };
      return {
        ...copy,
        deepLink: `/procedures/instances/${id(payload, 'instanceId')}`,
        sourceType: 'procedure_instance',
        sourceId: `${id(payload, 'instanceId')}:${id(payload, 'stepInstanceId')}:${event.id}`,
      };
    },
  }),
  directPolicy({
    eventType: 'procedure.instance.completed',
    module: 'procedure',
    category: 'result',
    priority: 'informational',
    recipients: { kind: 'payload', fields: ['requesterUserId', 'recipientUserIds'] },
    actorField: 'actorId',
    template: ({ payload, event }) => {
      const actor = text(payload, 'actorName', '');
      const step = text(payload, 'finalStepName', '');
      return {
        title: PROCEDURE_END_TITLE[text(payload, 'status', '')] ?? 'Hồ sơ đã kết thúc',
        body:
          payload.status === 'rejected' && actor
            ? `${procedureCase(payload)}: ${actor} đã từ chối${step ? ` ở bước “${step}”` : ''}.${because(payload)}`
            : `${procedureCase(payload)}.`,
        deepLink: `/procedures/instances/${id(payload, 'instanceId')}`,
        sourceType: 'procedure_instance',
        // Gồm id sự kiện: hồ sơ mở lại rồi kết thúc lần nữa là thông báo mới.
        sourceId: `${id(payload, 'instanceId')}:${event.id}`,
      };
    },
  }),
  directPolicy({
    // Người tạo hồ sơ (và người tạo hộ) được báo khi người khác đổi dự án / công việc liên kết của hồ sơ; Quy trình đã
    // loại người đổi khỏi danh sách nhận.
    eventType: 'procedure.instance.relinked',
    module: 'procedure',
    category: 'result',
    priority: 'informational',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload, event }) => {
      const project = text(payload, 'projectName', text(payload, 'projectCode', 'dự án khác'));
      const item = text(payload, 'workItemCode', '');
      return {
        title: 'Hồ sơ được đổi dự án',
        body: `${procedureCase(payload)}: ${text(payload, 'actorName', 'Một người xử lý')} đã chuyển sang dự án ${project}${item ? `, công việc ${item}` : ''}.`,
        deepLink: `/procedures/instances/${id(payload, 'instanceId')}`,
        sourceType: 'procedure_instance',
        sourceId: `${id(payload, 'instanceId')}:relinked:${event.id}`,
      };
    },
  }),
  directPolicy({
    eventType: 'procedure.instance.reversed',
    module: 'procedure',
    category: 'result',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['requesterUserId', 'recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload }) => ({
      title: 'Hồ sơ đã bị huỷ hiệu lực',
      body: `Hồ sơ ${text(payload, 'instanceCode', '')} bị huỷ hiệu lực: ${text(payload, 'reason', 'không ghi lý do')}.`,
      deepLink: `/procedures/instances/${id(payload, 'instanceId')}`,
      sourceType: 'procedure_instance',
      sourceId: `${id(payload, 'instanceId')}:reversed`,
    }),
  }),
  directPolicy({
    eventType: 'procedure.instance.adjustment_requested',
    module: 'procedure',
    category: 'assignment',
    priority: 'actionable',
    // Người giữ vai S của quy trình: gán thẳng cho người hoặc cho đơn vị/chức danh
    // (worker giải ra người thật bằng sơ đồ tổ chức).
    recipients: {
      kind: 'procedure-assignments',
      userFields: ['assigneeUserIds'],
      assignmentsField: 'assignments',
    },
    // Không loại người huỷ: Quản trị viên cũng giữ vai S vẫn cần đường dẫn lập hồ sơ.
    template: ({ payload }) => ({
      title: 'Cần lập hồ sơ điều chỉnh',
      body: text(payload, 'title', 'Một hồ sơ đã bị huỷ hiệu lực và cần lập lại.'),
      deepLink: text(payload, 'launchUrl', `/modules/procedure#workspace`),
      sourceType: 'procedure_instance',
      sourceId: `${id(payload, 'instanceId')}:adjustment`,
    }),
  }),
  ...(['warning', 'breached'] as const).map((kind) =>
    directPolicy({
      eventType: `procedure.sla.${kind}`,
      module: 'procedure',
      category: 'sla',
      priority: kind === 'breached' ? 'required' : 'actionable',
      recipients: { kind: 'payload', fields: ['assigneeUserId', 'assigneeUserIds'] },
      template: ({ payload, event }) => {
        const deadline = slaDeadline(payload, kind === 'breached');
        return {
          title: kind === 'breached' ? 'Quy trình đã quá hạn' : 'Quy trình sắp quá hạn',
          body: deadline ? `${procedureCase(payload)}: ${deadline}.` : text(payload, 'title', 'Một bước quy trình cần được xử lý.'),
          deepLink: `/procedures/instances/${id(payload, 'instanceId')}`,
          sourceType: 'procedure_sla',
          // Gồm hạn: bước bị trả về giữ nguyên id và nhận hạn mới, lời nhắc theo hạn mới là thông báo mới.
          sourceId: `${id(payload, 'instanceId')}:${id(payload, 'stepInstanceId')}:${kind}:${text(payload, 'dueAt', '')}`,
          data: pendingAction(PROCEDURE_INSTANCE_ENTITY, id(payload, 'instanceId'), 'sla', event.id),
        };
      },
      aggregation: {
        windowMinutes: 15,
        key: ({ payload }) => `procedure:sla:${id(payload, 'instanceId')}`,
      },
    }),
  ),
  directPolicy({
    eventType: 'workspace.work-item.assigned',
    module: 'workspace',
    category: 'assignment',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['assigneeUserId'] },
    actorField: 'actorUserId',
    template: ({ payload, event }) => ({
      title: 'Bạn có công việc mới',
      body: text(payload, 'title', 'Một công việc đã được giao cho bạn.'),
      deepLink: workspaceTargetLink(payload, 'work-item', 'workItemId'),
      sourceType: 'workspace_work_item',
      sourceId: `${id(payload, 'workItemId')}:${event.id}`,
      data: pendingAction(WORK_ITEM_ENTITY, id(payload, 'workItemId'), 'assigned', event.id),
    }),
  }),
  directPolicy({
    eventType: 'workspace.mention.created',
    module: 'workspace',
    category: 'mention',
    priority: 'actionable',
    // Chỉ trao đổi CHUNG CỦA DỰ ÁN (không có số chưa đọc dưới biểu tượng chat). Chat của công việc đã có số chưa đọc ở biểu tượng chat nên không báo chuông.
    recipients: {
      kind: 'conditional',
      select: (payload) => (payload.entityType === 'project' ? { kind: 'payload', fields: ['mentionedUserIds'] } : undefined),
    },
    actorField: 'actorUserId',
    template: ({ payload }) => ({
      // Thẻ @all (nhắc những người liên quan tới việc): "Mọi người được nhắc đến".
      title: payload.mentionAll === true ? 'Tất cả mọi người được nhắc đến' : 'Bạn được nhắc đến',
      body: text(payload, 'excerpt', 'Bạn được nhắc đến trong một trao đổi.'),
      deepLink: text(payload, 'deepLink', '/workspace'),
      sourceType: text(payload, 'sourceType', 'workspace_mention'),
      sourceId: id(payload, 'mentionId'),
      data: threadMessageRefs(payload),
    }),
    aggregation: {
      windowMinutes: 15,
      key: ({ payload }) => `workspace:mention:${id(payload, 'threadId')}`,
    },
  }),
  directPolicy({
    // Tin mới trong trao đổi của một công việc (báo người phụ trách và người cùng thực hiện) hoặc trong trao đổi
    // chung của dự án (báo mọi thành viên dự án). Người nhận do Workspace tính sẵn trong `recipientUserIds`, đã loại
    // người gửi và người được nhắc tên (họ có thông báo nhắc tên riêng). Nhiều tin liên tiếp trong cùng luồng
    // gộp thành một thông báo trong 15 phút để chuông không bị ngập.
    eventType: 'workspace.chat.message.created',
    module: 'workspace',
    category: 'comment',
    priority: 'informational',
    recipients: {
      kind: 'conditional',
      select: (payload) => (payload.entityType === 'project' ? { kind: 'payload', fields: ['recipientUserIds'] } : undefined),
    },
    actorField: 'actorUserId',
    template: ({ payload }) => {
      const label = text(payload, 'entityLabel', '');
      return {
        title:
          payload.entityType === 'project'
            ? `Trao đổi chung${label ? ` của dự án ${label}` : ' của dự án'}`
            : `Trao đổi mới${label ? ` ở ${label}` : ' trong một công việc'}`,
        body: text(payload, 'excerpt', 'Có tin nhắn mới trong một trao đổi.'),
        deepLink: text(payload, 'deepLink', '/workspace'),
        sourceType: text(payload, 'sourceType', 'workspace_chat_message'),
        sourceId: id(payload, 'messageId'),
        data: threadMessageRefs(payload),
      };
    },
    aggregation: {
      windowMinutes: 15,
      key: ({ payload }) => `workspace:chat-message:${id(payload, 'threadId')}`,
    },
  }),
  // Tin nhắn chat KHÔNG tạo thông báo chuông: tin mới, nhắc tên (@) và @all ở chat công việc/trao đổi dự án của Workspace
  // (`workspace.chat.message.created`, `workspace.mention.created`) và chat nội bộ lõi (`core.chat.mention`) đã có số tin
  // chưa đọc và chấm @ dưới biểu tượng chat; thêm chuông chỉ gây trùng lặp. Thông báo đẩy/toast của chat vẫn do hạ tầng
  // chat phát. Chuông chỉ dành cho việc ngoài chat (nhắc hẹn trong chat vẫn có: `core.chat.reminder.due`).
  directPolicy({
    // Nhắc hẹn trong chat nội bộ đến giờ (core). Người nhận do bên phát tính sẵn trong `recipientUserIds`: người tạo,
    // hoặc mọi thành viên khi tạo nhắc gửi cho cả hội thoại. Mỗi lần nhắc (kể cả lần lặp) là một thông báo riêng nhờ
    // `sourceId` gắn giờ hẹn; bấm vào mở đúng hội thoại (và tin được nhắc).
    eventType: 'core.chat.reminder.due',
    module: 'chat',
    category: 'chat-reminder',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    // Không đặt `actorField`: người tạo nhắc cũng phải nhận (nhắc "chỉ mình tôi" thì chỉ có họ).
    template: ({ payload }) => {
      const conversation = typeof payload.conversationTitle === 'string' && payload.conversationTitle.trim()
        ? ` trong "${payload.conversationTitle.trim()}"`
        : ' trong chat';
      return {
        title: `Nhắc hẹn: ${text(payload, 'title', 'Đến giờ')}`,
        body: `${text(payload, 'actorName', 'Một đồng nghiệp')} đặt nhắc hẹn${conversation}.`,
        deepLink: text(payload, 'deepLink', '/dashboard'),
        sourceType: 'core_chat_reminder',
        sourceId: `${id(payload, 'reminderId')}:${calendarStamp(payload.scheduledFor)}`,
        data: { reminderId: id(payload, 'reminderId'), conversationId: id(payload, 'conversationId') },
      };
    },
  }),
  directPolicy({
    // Mời họp trực tuyến (core, phòng họp bằng link): người tạo cuộc họp chọn người tham gia, hoặc thêm người sau. Người nhận do bên phát
    // tính sẵn (`recipientUserIds`, đã bỏ người mời). Bấm vào mở `/meet/<mã>` = vào phòng họp (web, mobile, trợ lý đều hiểu link này).
    // Hợp đồng: `CORE_MEETING_INVITED_EVENT` / `CoreMeetingInvitedPayload` trong contracts-chat (không import để module thông báo không phụ thuộc chat).
    eventType: 'core.chat.meeting.invited',
    module: 'chat',
    category: 'meeting',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload, event }) => {
      // Phòng họp chỉ có giờ BẮT ĐẦU (giao diện không còn giờ kết thúc; `endAt` của phòng cũ nếu có cũng bỏ qua).
      const when = formatDue(payload.scheduledAt) ?? '';
      return {
        title: `${text(payload, 'actorName', 'Một đồng nghiệp')} mời bạn họp trực tuyến`,
        body: [text(payload, 'title', 'Cuộc họp'), when].filter(Boolean).join(' · '),
        deepLink: text(payload, 'deepLink', '/dashboard'),
        sourceType: 'core_chat_meeting',
        sourceId: `${id(payload, 'meetingId')}:invited:${calendarStamp(event.occurredAt)}`,
        data: { meetingId: id(payload, 'meetingId'), code: id(payload, 'code') },
      };
    },
  }),
  directPolicy({
    // Nhắc hẹn trong trao đổi của công việc hoặc trao đổi chung của dự án (Workspace) đến giờ. Cùng luật với nhắc hẹn chat
    // nội bộ: người nhận do bên phát tính sẵn (người tạo, hoặc mọi thành viên dự án), người tạo cũng nhận, mỗi lần nhắc là
    // một thông báo riêng. Bấm vào mở đúng cuộc trò chuyện trong khung chat (tab "Dự án & Công việc").
    eventType: 'workspace.chat.reminder.due',
    module: 'workspace',
    category: 'chat-reminder',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    template: ({ payload }) => {
      const label = typeof payload.entityLabel === 'string' && payload.entityLabel.trim() ? ` ở ${payload.entityLabel.trim()}` : '';
      return {
        title: `Nhắc hẹn: ${text(payload, 'title', 'Đến giờ')}`,
        body: `${text(payload, 'actorName', 'Một đồng nghiệp')} đặt nhắc hẹn${label}.`,
        deepLink: text(payload, 'deepLink', '/dashboard'),
        sourceType: 'workspace_chat_reminder',
        sourceId: `${id(payload, 'reminderId')}:${calendarStamp(payload.scheduledFor)}`,
        data: { reminderId: id(payload, 'reminderId'), entityId: id(payload, 'entityId') },
      };
    },
  }),
  directPolicy({
    // Được nhắc tên trong trao đổi của hồ sơ quy trình. `mentionedUserIds` là id người dùng thật (giao diện
    // đã mở rộng chức danh/đơn vị thành từng người), nên nhận thẳng từ payload như Workspace.
    eventType: 'procedure.mention.created',
    module: 'procedure',
    category: 'mention',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['mentionedUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload }) => ({
      title: 'Bạn được nhắc đến trong hồ sơ quy trình',
      body: text(payload, 'excerpt', 'Bạn được nhắc đến trong một trao đổi của hồ sơ.'),
      deepLink: text(payload, 'deepLink', '/modules/procedure'),
      sourceType: text(payload, 'sourceType', 'procedure_comment'),
      sourceId: id(payload, 'mentionId'),
      data: threadMessageRefs(payload),
    }),
    aggregation: {
      windowMinutes: 15,
      key: ({ payload }) => `procedure:mention:${id(payload, 'threadId')}`,
    },
  }),
  directPolicy({
    // Được nhắc tên (@) trong bài viết hoặc bình luận. Payload cần `authorName` để nêu tên người nhắc.
    eventType: 'social.mention.created',
    module: 'social',
    category: 'mention',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['mentionedUserId'] },
    actorField: 'authorId',
    template: ({ payload }) => {
      const inComment = typeof payload.commentId === 'string' && payload.commentId.trim().length > 0;
      return {
        title: 'Bạn được nhắc đến',
        body: `${socialAuthor(payload)} đã nhắc bạn trong ${inComment ? 'một bình luận' : 'một bài viết'}.`,
        deepLink: socialLink(payload),
        sourceType: inComment ? 'social_comment' : 'social_post',
        sourceId: inComment ? id(payload, 'commentId') : id(payload, 'postId'),
      };
    },
    aggregation: {
      windowMinutes: 15,
      key: ({ payload }) => `social:mention:${typeof payload.commentId === 'string' && payload.commentId.trim() ? payload.commentId : id(payload, 'postId')}`,
    },
  }),
  directPolicy({
    // Có người thả tim/like bài viết hoặc bình luận của mình. Phát một lần cho phản ứng mới (không báo khi đổi loại hay
    // bỏ); nhiều phản ứng trên cùng một bài/bình luận trong 15 phút gộp thành một thông báo.
    eventType: 'social.reaction.created',
    module: 'social',
    category: 'reaction',
    priority: 'informational',
    recipients: { kind: 'payload', fields: ['targetAuthorId'] },
    actorField: 'authorId',
    template: ({ payload }) => {
      const inComment = typeof payload.commentId === 'string' && payload.commentId.trim().length > 0;
      return {
        title: 'Có người bày tỏ cảm xúc',
        body: `${socialAuthor(payload)} đã bày tỏ cảm xúc về ${inComment ? 'bình luận' : 'bài viết'} của bạn.`,
        deepLink: socialLink(payload),
        sourceType: inComment ? 'social_comment' : 'social_post',
        sourceId: inComment ? id(payload, 'commentId') : id(payload, 'postId'),
      };
    },
    aggregation: {
      windowMinutes: 15,
      key: ({ payload }) => `social:reaction:${typeof payload.commentId === 'string' && payload.commentId.trim() ? payload.commentId : id(payload, 'postId')}`,
    },
  }),
  directPolicy({
    // Báo tác giả bài viết, tác giả bình luận cha và những người đã bình luận trong bài trước đó
    // (`participantUserIds`). Người vừa được nhắc tên trong chính bình luận này
    // (`mentionedUserIds`) đã có thông báo nhắc tên nên không báo thêm lần nữa.
    eventType: 'social.comment.created',
    module: 'social',
    category: 'comment',
    priority: 'informational',
    recipients: {
      kind: 'payload',
      fields: ['postAuthorId', 'parentAuthorId', 'participantUserIds'],
      excludeFields: ['mentionedUserIds'],
    },
    actorField: 'authorId',
    template: ({ payload }) => {
      const reply = typeof payload.parentAuthorId === 'string' && payload.parentAuthorId.trim().length > 0;
      return {
        title: reply ? 'Có trả lời mới' : 'Có bình luận mới',
        body: `${socialAuthor(payload)} đã ${reply ? 'trả lời trong' : 'bình luận về'} bài viết${
          typeof payload.postTitle === 'string' && payload.postTitle.trim() ? ` "${payload.postTitle.trim()}"` : ''
        }.`,
        deepLink: socialLink(payload),
        sourceType: 'social_comment',
        sourceId: id(payload, 'commentId'),
      };
    },
    aggregation: {
      windowMinutes: 15,
      key: ({ payload }) => `social:comment:${id(payload, 'commentId')}`,
    },
  }),
  directPolicy({
    // Bài Tường công ty: báo toàn công ty khi là thông báo, nhắc @all hoặc cần xác nhận đã đọc.
    // Bài nhóm: chỉ báo `recipientUserIds` (thành viên) khi là thông báo của nhóm hoặc cần xác nhận đã đọc.
    // Bài thường không tạo thông báo.
    eventType: 'social.post.published',
    module: 'social',
    category: 'announcement',
    priority: 'actionable',
    recipients: {
      kind: 'conditional',
      select: (payload) => {
        // Bài quyền xem hẹp (phòng ban, chọn người, riêng tôi) không báo toàn công ty; người được thấy bài nhận
        // thông báo nhắc tên riêng.
        if (typeof payload.visibility === 'string' && payload.visibility !== 'company') return undefined;
        const needsConfirmation = payload.requiresReadConfirmation === true;
        if (typeof payload.groupId === 'string' && payload.groupId.trim()) {
          return payload.kind === 'announcement' || needsConfirmation
            ? { kind: 'payload', fields: ['recipientUserIds'] }
            : undefined;
        }
        return payload.kind === 'announcement' || payload.mentionsAll === true || needsConfirmation
          ? { kind: 'all-active-users' }
          : undefined;
      },
      excludeFields: ['mentionedUserIds'],
    },
    actorField: 'authorId',
    template: ({ payload }) => {
      const announcement = payload.kind === 'announcement';
      const needsConfirmation = payload.requiresReadConfirmation === true;
      const author = socialAuthor(payload);
      const groupName = typeof payload.groupName === 'string' && payload.groupName.trim() ? payload.groupName.trim() : '';
      const inGroup = groupName ? ` trong nhóm "${groupName}"` : '';
      const postTitle = typeof payload.title === 'string' && payload.title.trim() ? payload.title.trim() : '';
      const confirm = needsConfirmation ? ' Vui lòng xác nhận đã đọc.' : '';
      let title: string;
      let body: string;
      if (announcement) {
        title = 'Thông báo mới';
        body = `${author} đã đăng thông báo${inGroup}${postTitle ? `: ${postTitle}` : '.'}${confirm}`;
      } else if (needsConfirmation) {
        title = 'Bài viết cần xác nhận đã đọc';
        body = `${author} đã đăng bài viết${inGroup}${postTitle ? `: ${postTitle}.` : '.'}${confirm}`;
      } else {
        title = 'Bạn được nhắc trong bài viết mới';
        body = `${author} đã nhắc mọi người trong một bài viết${inGroup}.`;
      }
      return {
        title,
        body,
        deepLink: socialLink({ postId: payload.postId }),
        sourceType: 'social_post',
        sourceId: id(payload, 'postId'),
        // Bài bị xoá thì luật gỡ `social.post.changed` tìm thông báo theo id bài (xem DEFAULT_NOTIFICATION_WITHDRAWALS).
        data: socialPostRefs(payload),
      };
    },
    aggregation: {
      windowMinutes: 15,
      key: ({ payload }) => `social:post:${id(payload, 'postId')}`,
    },
  }),
  directPolicy({
    // Bài thường trên Tường công ty (Bảng tin/Tường công ty là chung toàn công ty): báo mọi người dùng đang hoạt động
    // trừ tác giả, mức thông tin để ai không muốn thì tắt trong Tùy chọn thông báo. Bên phát chỉ phát cho bài không
    // thuộc nhóm, quyền xem toàn công ty và không phải thông báo/@all/cần xác nhận (các loại đó đi `social.post.published`),
    // nên mỗi bài chỉ một thông báo. Người được nhắc tên đã có thông báo nhắc tên riêng. Nhiều bài trong 15 phút gộp
    // thành một thông báo (hiện "×N"), nội dung theo bài mới nhất.
    eventType: 'social.wall.post.published',
    module: 'social',
    category: 'wall-post',
    priority: 'informational',
    recipients: {
      kind: 'all-active-users',
      // Phòng thủ: sự kiện lạc của bài nhóm hoặc bài quyền hẹp thì không báo toàn công ty.
      when: (payload) =>
        !(typeof payload.groupId === 'string' && payload.groupId.trim()) &&
        (payload.visibility === undefined || payload.visibility === 'company'),
      excludeFields: ['mentionedUserIds'],
    },
    actorField: 'authorId',
    template: ({ payload }) => {
      const subject = shortText(text(payload, 'title', text(payload, 'excerpt', '')), 120);
      return {
        title: 'Bài viết mới trên Tường công ty',
        body: subject ? `${socialAuthor(payload)} đã đăng: ${subject}` : `${socialAuthor(payload)} đã đăng một bài viết.`,
        deepLink: socialLink({ postId: payload.postId }),
        sourceType: 'social_post',
        sourceId: id(payload, 'postId'),
        data: socialPostRefs(payload),
      };
    },
    aggregation: {
      windowMinutes: 15,
      // Khoá chung: findAggregate đã lọc theo người nhận nên mỗi người một thông báo gộp.
      key: () => 'social:wall-posts',
    },
  }),
  directPolicy({
    // Báo cáo vi phạm mới. Báo cáo trong nhóm: `recipientUserIds` là admin nhóm, nhóm công khai báo thêm mọi
    // moderator; nhóm riêng tư chỉ admin nhóm. Báo cáo ngoài nhóm (Tường công ty): `recipientUserIds` rỗng,
    // báo mọi moderator.
    eventType: 'social.report.created',
    module: 'social',
    category: 'moderation',
    priority: 'actionable',
    recipients: {
      kind: 'conditional',
      select: (payload) => {
        const direct: NotificationRecipientRule = { kind: 'payload', fields: ['recipientUserIds'] };
        if (payload.groupPrivacy === 'private') return direct;
        return { kind: 'union', rules: [direct, { kind: 'permission', permission: 'social.post.moderate' }] };
      },
    },
    actorField: 'reporterId',
    template: ({ payload }) => {
      const groupId = typeof payload.groupId === 'string' && payload.groupId.trim() ? payload.groupId : undefined;
      const groupName = typeof payload.groupName === 'string' && payload.groupName.trim() ? payload.groupName.trim() : '';
      // `report=<id>`: trang đích tô và cuộn tới đúng báo cáo (liên kết cũ không có tham số này vẫn mở hàng đợi).
      const reportId = text(payload, 'reportId', '');
      const report = reportId ? `report=${encodeURIComponent(reportId)}` : '';
      return {
        title: 'Có báo cáo vi phạm mới',
        body: `${text(payload, 'reporterName', 'Một đồng nghiệp')} đã gửi báo cáo${groupName ? ` trong nhóm "${groupName}"` : ''}.`,
        deepLink: groupId
          ? `/modules/social/groups/${encodeURIComponent(groupId)}/reports${report ? `?${report}` : ''}`
          : `/modules/social/pending?tab=reports${report ? `&${report}` : ''}`,
        sourceType: 'social_report',
        sourceId: id(payload, 'reportId'),
      };
    },
  }),
  directPolicy({
    // Bài Tường công ty gửi chờ duyệt: báo người có quyền kiểm duyệt (quản trị tenant luôn được tính).
    eventType: 'social.post.pending',
    module: 'social',
    category: 'moderation',
    priority: 'actionable',
    recipients: { kind: 'permission', permission: 'social.post.moderate' },
    actorField: 'authorId',
    template: ({ payload, event }) => ({
      title: 'Có bài viết chờ duyệt',
      body: `${socialAuthor(payload)} gửi bài viết chờ duyệt${
        typeof payload.title === 'string' && payload.title.trim() ? `: ${payload.title.trim()}` : '.'
      }`,
      deepLink: '/modules/social/pending',
      sourceType: 'social_post_pending',
      // Bài bị từ chối rồi gửi lại phải báo lại; khoá chỉ theo postId sẽ bị ràng buộc duy nhất nuốt mất.
      sourceId: `${id(payload, 'postId')}:${event.id}`,
    }),
  }),
  directPolicy({
    // Kết quả duyệt báo cho tác giả. Duyệt xong bài còn phát `social.post.published` (origin `approved`).
    eventType: 'social.post.moderated',
    module: 'social',
    category: 'moderation',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['authorId'] },
    actorField: 'moderatorId',
    template: ({ payload, event }) => {
      const rejected = payload.decision === 'rejected';
      const subject =
        typeof payload.title === 'string' && payload.title.trim() ? `Bài viết "${payload.title.trim()}"` : 'Bài viết của bạn';
      const reason = typeof payload.reason === 'string' ? payload.reason.trim() : '';
      return {
        title: rejected ? 'Bài viết bị từ chối' : 'Bài viết đã được duyệt',
        body: rejected
          ? `${subject} bị từ chối${reason ? `: ${reason}` : '.'}`
          : `${subject} đã được duyệt và hiển thị trên Tường công ty.`,
        deepLink: rejected
          ? '/modules/social/pending?tab=rejected'
          : `/modules/social/posts/${encodeURIComponent(id(payload, 'postId'))}`,
        sourceType: 'social_post_moderated',
        sourceId: `${id(payload, 'postId')}:${event.id}`,
      };
    },
  }),
  directPolicy({
    // Được thêm vào nhóm. Yêu cầu được duyệt (`via: approved`) đã có thông báo `social.group.join.decided`
    // nên không báo lần nữa.
    eventType: 'social.group.member.added',
    module: 'social',
    category: 'group',
    priority: 'informational',
    recipients: {
      kind: 'conditional',
      select: (payload) => (payload.via === 'approved' ? undefined : { kind: 'payload', fields: ['userId'] }),
    },
    actorField: 'addedBy',
    template: ({ payload, event }) => ({
      title: 'Bạn đã được thêm vào nhóm',
      body: `${text(payload, 'addedByName', 'Một đồng nghiệp')} đã thêm bạn vào nhóm "${text(payload, 'groupName', 'Mạng nội bộ')}".`,
      deepLink: socialGroupLink(payload),
      sourceType: 'social_group_member',
      sourceId: `${id(payload, 'groupId')}:${id(payload, 'userId')}:${event.id}`,
    }),
  }),
  directPolicy({
    // Yêu cầu vào nhóm riêng tư: báo admin của nhóm (danh sách có sẵn trong payload).
    eventType: 'social.group.join.requested',
    module: 'social',
    category: 'group',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['adminUserIds'] },
    actorField: 'requesterId',
    template: ({ payload }) => ({
      title: 'Có yêu cầu tham gia nhóm',
      body: `${text(payload, 'requesterName', 'Một đồng nghiệp')} xin tham gia nhóm "${text(payload, 'groupName', 'Mạng nội bộ')}".`,
      deepLink: `${socialGroupLink(payload)}/requests`,
      sourceType: 'social_group_join_request',
      sourceId: id(payload, 'requestId'),
    }),
  }),
  directPolicy({
    // Kết quả duyệt yêu cầu vào nhóm báo cho người xin.
    eventType: 'social.group.join.decided',
    module: 'social',
    category: 'group',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['requesterId'] },
    actorField: 'decidedBy',
    template: ({ payload }) => {
      const group = text(payload, 'groupName', 'Mạng nội bộ');
      const approved = payload.decision === 'approved';
      return {
        title: approved ? 'Yêu cầu tham gia nhóm đã được duyệt' : 'Yêu cầu tham gia nhóm bị từ chối',
        body: approved
          ? `Bạn đã trở thành thành viên của nhóm "${group}".`
          : `Yêu cầu tham gia nhóm "${group}" chưa được chấp nhận.`,
        deepLink: socialGroupLink(payload),
        sourceType: 'social_group_join_decision',
        sourceId: id(payload, 'requestId'),
      };
    },
  }),
  directPolicy({
    eventType: 'workspace.work-item.completed',
    module: 'workspace',
    category: 'result',
    priority: 'informational',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload, event }) => ({
      title: 'Công việc đã hoàn thành',
      body: text(payload, 'title', 'Một công việc bạn giao hoặc thực hiện đã được hoàn thành.'),
      deepLink: workspaceTargetLink(payload, 'work-item', 'workItemId'),
      sourceType: 'workspace_work_item_completed',
      // Mở lại rồi đóng lần nữa là một lần hoàn thành mới (xem changeStatus), nên khoá theo từng sự kiện.
      sourceId: `${id(payload, 'workItemId')}:${event.id}`,
    }),
  }),
  directPolicy({
    eventType: 'workspace.work-item.reopened',
    module: 'workspace',
    category: 'result',
    priority: 'informational',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload, event }) => ({
      title: 'Công việc được mở lại',
      body: `${text(payload, 'code', '')} · ${text(payload, 'title', 'Một công việc')}: ${text(
        payload,
        'reason',
        'Công việc đã hoàn thành được chuyển về "Đang làm".',
      )}`,
      deepLink: workspaceTargetLink(payload, 'work-item', 'workItemId'),
      sourceType: 'workspace_work_item_reopened',
      // Một việc có thể bị mở lại nhiều lần, mỗi lần là một thông báo riêng.
      sourceId: `${id(payload, 'workItemId')}:${event.id}`,
    }),
  }),
  ...(
    [
      ['assigned', 'assignment', 'actionable', 'Bạn được giao việc ngoài dự án'],
      ['review-requested', 'approval', 'actionable', 'Công việc chờ bạn duyệt'],
      ['returned', 'assignment', 'actionable', 'Công việc bị trả lại'],
      ['completed', 'result', 'informational', 'Công việc đã được duyệt hoàn thành'],
      ['cancelled', 'result', 'informational', 'Công việc đã bị huỷ'],
      ['reversed', 'result', 'actionable', 'Công việc đã bị huỷ hiệu lực'],
      ['procedure-failed', 'result', 'actionable', 'Hồ sơ quy trình của công việc không thành'],
    ] as const
  ).map(([kind, category, priority, title]) =>
    directPolicy({
      eventType: `workspace.standalone-task.${kind}`,
      module: 'workspace',
      category,
      priority,
      recipients: { kind: 'payload', fields: ['recipientUserIds'] },
      actorField: 'actorUserId',
      template: ({ payload, event }) => {
        const subject = `${text(payload, 'code', '')} ${text(payload, 'title', 'Công việc')}`.trim();
        const note = typeof payload.note === 'string' && payload.note.trim() ? payload.note.trim() : '';
        const pendingKind: string | undefined = STANDALONE_TASK_PENDING[kind];
        return {
          title,
          // Trả lại và huỷ luôn có lý do; đưa thẳng vào thông báo để người nhận khỏi phải mở.
          body: note ? `${subject}: ${note}` : subject,
          deepLink: text(payload, 'deepLink', '/modules/workspace#tasks'),
          sourceType: 'workspace_standalone_task',
          sourceId: `${id(payload, 'taskId')}:${event.id}`,
          // Ba loại đầu là việc người nhận phải làm (nhận việc, duyệt, làm lại): đóng khi việc xong, xem `STANDALONE_TASK_PENDING`.
          ...(pendingKind ? { data: pendingAction(TASK_ENTITY, id(payload, 'taskId'), pendingKind, event.id) } : {}),
        };
      },
    }),
  ),
  directPolicy({
    eventType: 'procedure.instance.reversal_failed',
    module: 'procedure',
    category: 'result',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    template: ({ payload }) => ({
      title: 'Không huỷ hiệu lực được hồ sơ',
      body: `Huỷ hiệu lực theo ${text(payload, 'originLabel', 'yêu cầu')} bị chặn: ${text(payload, 'reason', '').replace(/[.\s]+$/, '')}. Cần đối soát hai bên.`,
      deepLink: `/procedures/instances/${id(payload, 'instanceId')}`,
      sourceType: 'procedure_instance',
      sourceId: `${id(payload, 'instanceId')}:reversal-failed`,
    }),
  }),
  directPolicy({
    eventType: 'hrm.request.reversal_failed',
    module: 'hrm',
    category: 'result',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    template: ({ payload }) => ({
      title: 'Không huỷ hiệu lực được đơn HRM',
      body: `${text(payload, 'reason', 'Đơn không huỷ được').replace(/[.\s]+$/, '')}. Cần đối soát với module đã yêu cầu huỷ.`,
      deepLink: `/hrm/requests/${id(payload, 'requestId')}`,
      sourceType: 'hrm_request',
      sourceId: `${id(payload, 'requestId')}:reversal-failed`,
    }),
  }),
  directPolicy({
    eventType: 'hrm.request.adjustment_requested',
    module: 'hrm',
    category: 'assignment',
    priority: 'actionable',
    // Không loại người huỷ: người gửi đơn luôn cần đường dẫn lập đơn điều chỉnh.
    recipients: { kind: 'payload', fields: ['requesterUserId'] },
    template: ({ payload }) => ({
      title: 'Cần gửi đơn điều chỉnh',
      body: `${text(payload, 'title', 'Đơn của bạn đã bị huỷ hiệu lực')}. Lý do: ${text(payload, 'reason', '')}`,
      deepLink: text(payload, 'launchUrl', '/modules/hrm/requests'),
      sourceType: 'hrm_request',
      sourceId: `${id(payload, 'requestId')}:adjustment`,
    }),
  }),
  directPolicy({
    eventType: 'workspace.work_item.reversed',
    module: 'workspace',
    category: 'result',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload }) => ({
      title: 'Công việc đã bị huỷ hiệu lực',
      body: `${text(payload, 'workItemCode', '')} ${text(payload, 'title', '')}: ${text(payload, 'reason', 'không ghi lý do')}`.trim(),
      deepLink: workspaceTargetLink(payload, 'work-item', 'workItemId'),
      sourceType: 'workspace_work_item_reversed',
      sourceId: id(payload, 'workItemId'),
    }),
  }),
  // Việc đến hạn và quá hạn của một người, gộp thành một tin mỗi sáng (nguồn lịch của notification-worker).
  directPolicy({
    eventType: 'workspace.work-item.daily',
    module: 'workspace',
    category: 'deadline',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['assigneeUserId'] },
    template: ({ payload }) => {
      const dueToday = Number(payload.dueToday);
      const overdue = Number(payload.overdue);
      const titles = (payload.titles as readonly string[]).map((title) => shortText(title, 60));
      const more = dueToday + overdue - titles.length;
      const counts = [dueToday ? `Hôm nay ${dueToday} việc đến hạn` : '', overdue ? `${overdue} việc quá hạn` : ''].filter(Boolean);
      return {
        title: 'Công việc hôm nay',
        body: `${counts.join(', ')}: ${titles.join(', ')}${more > 0 ? ` và ${more} việc khác` : ''}.`,
        deepLink: '/modules/workspace#my-work',
        sourceType: 'workspace_work_item_daily',
        sourceId: id(payload, 'day'),
      };
    },
  }),
  directPolicy({
    eventType: 'workspace.calendar-event.scheduled',
    module: 'workspace',
    category: 'calendar',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['participantUserIds'] },
    actorField: 'organizerUserId',
    template: ({ payload }) => ({
      title: 'Bạn có lời mời lịch mới',
      body: text(payload, 'title', 'Một sự kiện đã được thêm vào lịch.'),
      deepLink: workspaceTargetLink(payload, 'calendar', 'eventId'),
      sourceType: 'workspace_calendar_event',
      sourceId: id(payload, 'eventId'),
    }),
  }),
  directPolicy({
    eventType: 'workspace.calendar-event.reminder',
    module: 'workspace',
    category: 'calendar-reminder',
    priority: 'informational',
    recipients: { kind: 'payload', fields: ['participantUserIds'] },
    template: ({ payload }) => ({
      title: 'Sự kiện sắp bắt đầu',
      body: text(payload, 'title', 'Bạn có một sự kiện trong 15 phút tới.'),
      deepLink: workspaceTargetLink(payload, 'calendar', 'eventId'),
      sourceType: 'workspace_calendar_reminder',
      sourceId: `${id(payload, 'eventId')}:${id(payload, 'startAt')}`,
    }),
  }),
  // Tài liệu phát hành (tạo tài liệu, thêm phiên bản, tệp của hồ sơ Quy trình đưa vào dự án) chỉ ghi vào kho lưu trữ của dự án,
  // không có thông báo: Workspace không còn phát `workspace.document.published`.
  directPolicy({
    eventType: 'workspace.project.completed',
    module: 'workspace',
    category: 'project',
    priority: 'informational',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload, event }) => ({
      title: 'Dự án đã hoàn thành',
      body: text(payload, 'name', 'Có cập nhật mới trong Workspace.'),
      deepLink: `/workspace/projects/${id(payload, 'projectId')}`,
      sourceType: 'workspace_project',
      // Mỗi lần hoàn thành là một nguồn riêng: khoá chỉ theo projectId sẽ đụng ràng buộc duy nhất ở lần thứ hai.
      sourceId: `${id(payload, 'projectId')}:${event.id}`,
    }),
  }),
  directPolicy({
    eventType: 'workspace.project.status-changed',
    module: 'workspace',
    category: 'project',
    priority: 'informational',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload, event }) => ({
      title: 'Trạng thái dự án đã thay đổi',
      body: `Dự án "${text(payload, 'name', 'Dự án')}" đã chuyển sang trạng thái ${
        PROJECT_STATUS_TEXT[text(payload, 'toStatus', '')] ?? 'mới'
      }.`,
      deepLink: `/modules/workspace?project=${encodeURIComponent(id(payload, 'projectId'))}#projects/project/${encodeURIComponent(id(payload, 'projectId'))}`,
      sourceType: 'workspace_project_status',
      // Mỗi lần đổi là một thông báo riêng; khoá chỉ theo projectId sẽ bị ràng buộc duy nhất nuốt các lần sau.
      sourceId: `${id(payload, 'projectId')}:${event.id}`,
    }),
  }),
  directPolicy({
    // Xoá mềm dự án đã huỷ: chủ nhiệm và mọi thành viên (trừ người xoá) nhận đúng một thông báo. Dự án đã bị ẩn nên không có
    // đường dẫn vào; lý do xoá nằm trong nội dung.
    eventType: 'workspace.project.deleted',
    module: 'workspace',
    category: 'project',
    priority: 'informational',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload, event }) => ({
      title: 'Dự án đã bị xoá',
      body: `Dự án "${text(payload, 'name', 'Dự án')}" (${text(payload, 'code', '')}) đã huỷ và bị xoá. Lý do: ${text(
        payload,
        'reason',
        'không ghi',
      )}.`,
      deepLink: '/modules/workspace',
      sourceType: 'workspace_project_deleted',
      sourceId: `${id(payload, 'projectId')}:${event.id}`,
    }),
  }),
  directPolicy({
    eventType: 'workspace.project.restored',
    module: 'workspace',
    category: 'project',
    priority: 'informational',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload, event }) => ({
      title: 'Dự án đã được khôi phục',
      body: `Dự án "${text(payload, 'name', 'Dự án')}" (${text(payload, 'code', '')}) đã được khôi phục từ Thùng rác.`,
      deepLink: `/modules/workspace?project=${encodeURIComponent(id(payload, 'projectId'))}#projects/project/${encodeURIComponent(id(payload, 'projectId'))}`,
      sourceType: 'workspace_project_restored',
      sourceId: `${id(payload, 'projectId')}:${event.id}`,
    }),
  }),
  directPolicy({
    // Phòng ban tự thêm vào dự án mới: mỗi người được thêm nhận một thông báo (Workspace bỏ sự kiện này khi quá đông).
    eventType: 'workspace.project.members-added',
    module: 'workspace',
    category: 'project',
    priority: 'informational',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload, event }) => ({
      title: 'Bạn được thêm vào dự án',
      body: `Bạn đã được thêm vào dự án "${text(payload, 'name', 'Dự án')}".`,
      deepLink: `/modules/workspace?project=${encodeURIComponent(id(payload, 'projectId'))}#projects/project/${encodeURIComponent(id(payload, 'projectId'))}`,
      sourceType: 'workspace_project_member',
      sourceId: `${id(payload, 'projectId')}:${event.id}`,
    }),
  }),
  directPolicy({
    eventType: 'hrm.request.status-changed',
    module: 'hrm',
    category: 'request-status',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['requesterUserId'] },
    actorField: 'actorUserId',
    template: ({ payload, event }) => ({
      title: 'Trạng thái yêu cầu đã thay đổi',
      body: text(payload, 'summary', hrmRequestStatusBody(payload)),
      deepLink: `/hrm/requests/${id(payload, 'requestId')}`,
      sourceType: 'hrm_request',
      // Trigger chỉ phát khi trạng thái thật sự đổi, nên mỗi sự kiện là một thông báo riêng. Khoá chỉ theo
      // requestId sẽ bị ràng buộc duy nhất nuốt mọi lần đổi sau lần đầu (duyệt rồi huỷ chẳng hạn).
      sourceId: `${id(payload, 'requestId')}:${event.id}`,
    }),
  }),
  directPolicy({
    eventType: 'hrm.approval.requested',
    module: 'hrm',
    category: 'approval',
    priority: 'actionable',
    // Quyền duyệt (hrm.request.approve) đi cùng sự kiện để người nhận được chọn đúng theo quyền.
    // Cộng thêm quản lý trực tiếp và người dự phòng được giao đơn (có thể không giữ quyền duyệt HRM), và cấp trên giữ quyền duyệt
    // thường (chỉ duyệt được đơn trong phạm vi cấp dưới nên chỉ báo khi đơn thuộc phạm vi đó).
    recipients: {
      kind: 'permissions-in-payload',
      field: 'approvalPermissions',
      userFields: ['recipientUserIds'],
      scopedPermissionsField: 'scopePermissions',
      scopedUserField: 'scopeUserIds',
    },
    actorField: 'actorUserId',
    template: ({ payload, event }) => ({
      title: 'Có yêu cầu cần phê duyệt',
      body: text(payload, 'summary', 'Một yêu cầu nhân sự đang chờ bạn xử lý.'),
      deepLink: `/modules/hrm/approvals?request=${encodeURIComponent(id(payload, 'requestId'))}`,
      sourceType: 'hrm_approval',
      // Đơn nộp lại (bản sửa) cũng phải báo lại; khoá chỉ theo requestId sẽ bị ràng buộc duy nhất nuốt mất.
      sourceId: `${id(payload, 'requestId')}:${event.id}`,
      data: pendingAction(HRM_REQUEST_ENTITY, id(payload, 'requestId'), 'approval', event.id),
    }),
  }),
  // Trao đổi và ý kiến phê duyệt trên đơn từ HRM. Ba sự kiện cho ba nhóm người nhận (nhắc tên, chủ đơn, người duyệt);
  // mỗi bình luận là một nguồn riêng nên khoá theo commentId.
  directPolicy({
    eventType: 'hrm.request.comment.mentioned',
    module: 'hrm',
    category: 'request-comment',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['mentionedUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload }) => ({
      title: 'Bạn được nhắc đến trong một đơn từ',
      body: text(payload, 'summary', 'Bạn được nhắc đến trong trao đổi về một đơn nhân sự.'),
      deepLink: text(payload, 'deepLink', '/modules/hrm/approvals'),
      sourceType: 'hrm_request_comment_mention',
      sourceId: id(payload, 'commentId'),
    }),
  }),
  directPolicy({
    eventType: 'hrm.request.comment.to-requester',
    module: 'hrm',
    category: 'request-comment',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload }) => ({
      title: 'Có ý kiến mới về đơn của bạn',
      body: text(payload, 'summary', 'Đơn của bạn có ý kiến hoặc trao đổi mới.'),
      deepLink: text(payload, 'deepLink', '/modules/hrm/requests'),
      sourceType: 'hrm_request_comment',
      sourceId: id(payload, 'commentId'),
    }),
  }),
  directPolicy({
    eventType: 'hrm.request.created-on-behalf',
    module: 'hrm',
    category: 'request-comment',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload }) => ({
      title: 'Có đơn được tạo hộ bạn',
      body: text(payload, 'summary', 'Một đơn nhân sự đã được tạo hộ bạn.'),
      deepLink: text(payload, 'deepLink', '/modules/hrm/requests'),
      sourceType: 'hrm_request_on_behalf',
      sourceId: id(payload, 'requestId'),
    }),
  }),
  directPolicy({
    eventType: 'hrm.request.comment.to-approvers',
    module: 'hrm',
    category: 'request-comment',
    priority: 'actionable',
    recipients: {
      kind: 'permissions-in-payload',
      field: 'approvalPermissions',
      userFields: ['recipientUserIds'],
      scopedPermissionsField: 'scopePermissions',
      scopedUserField: 'scopeUserIds',
    },
    actorField: 'actorUserId',
    template: ({ payload, event }) => ({
      title: 'Người gửi đã phản hồi trên đơn chờ duyệt',
      body: text(payload, 'summary', 'Một đơn chờ bạn duyệt có phản hồi mới.'),
      deepLink: text(payload, 'deepLink', '/modules/hrm/approvals'),
      sourceType: 'hrm_request_comment_approver',
      sourceId: id(payload, 'commentId'),
      // Chỉ có ý nghĩa khi đơn còn chờ duyệt: đơn xong thì không còn gì để xem xét.
      ...(typeof payload.requestId === 'string' && payload.requestId.trim()
        ? { data: pendingAction(HRM_REQUEST_ENTITY, payload.requestId, 'approval-comment', event.id) }
        : {}),
    }),
  }),
  // Người duyệt huỷ phê duyệt một đơn đã duyệt (đơn quay về chờ duyệt) và người duyệt tự chỉnh sửa đơn. Nội dung chỉ gồm
  // người thao tác, loại đơn và lý do huỷ phê duyệt; không chép giá trị trong đơn. Mỗi lần là một nguồn.
  directPolicy({
    eventType: 'hrm.request.reopened',
    module: 'hrm',
    category: 'request-status',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload, event }) => ({
      title: 'Đơn của bạn đã được hủy phê duyệt',
      body: text(payload, 'summary', 'Đơn của bạn đã được hủy phê duyệt và chuyển về chờ duyệt.'),
      deepLink: text(payload, 'deepLink', '/modules/hrm/requests'),
      sourceType: 'hrm_request_reopened',
      sourceId: `${id(payload, 'requestId')}:${event.id}`,
    }),
  }),
  directPolicy({
    eventType: 'hrm.request.revised',
    module: 'hrm',
    category: 'request-status',
    priority: 'informational',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload, event }) => ({
      title: 'Đơn của bạn đã được chỉnh sửa',
      body: text(payload, 'summary', 'Người duyệt đã chỉnh sửa đơn của bạn.'),
      deepLink: text(payload, 'deepLink', '/modules/hrm/requests'),
      sourceType: 'hrm_request_revised',
      sourceId: `${id(payload, 'requestId')}:${event.id}`,
    }),
  }),
  directPolicy({
    // Đơn đã duyệt được người có thẩm quyền chỉnh sửa (giữ trạng thái đã duyệt): báo chủ đơn và các người duyệt khác của đơn.
    // HRM tính sẵn người nhận (đã loại người sửa) và đường mở đúng đơn; nội dung là tóm tắt "trường: cũ → mới".
    eventType: 'hrm.request.edited_after_approval',
    module: 'hrm',
    category: 'request-status',
    priority: 'informational',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload, event }) => ({
      title: 'Đơn đã duyệt được chỉnh sửa',
      body: text(payload, 'summary', 'Một đơn đã duyệt vừa được chỉnh sửa.'),
      deepLink: text(payload, 'deepLink', '/modules/hrm/requests'),
      sourceType: 'hrm_request_edited_after_approval',
      sourceId: `${id(payload, 'requestId')}:${event.id}`,
    }),
  }),
  directPolicy({
    // Lệnh điều động: có hiệu lực, đổi ngày, kết thúc sớm, huỷ, không duyệt. HRM tính sẵn người nhận (nhân viên, QLTT,
    // quản lý cũ theo sơ đồ, người lập lệnh), đã loại người thao tác.
    eventType: 'hrm.secondment.updated',
    module: 'hrm',
    category: 'request-status',
    priority: 'informational',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload, event }) => ({
      title: text(payload, 'title', 'Lệnh điều động được cập nhật'),
      body: text(payload, 'summary', 'Lệnh điều động của nhân viên đã được cập nhật.'),
      deepLink: text(payload, 'deepLink', '/modules/hrm/secondments'),
      sourceType: 'hrm_secondment',
      sourceId: `${id(payload, 'orderId')}:${event.id}`,
    }),
  }),
  directPolicy({
    eventType: 'hrm.payslip.published',
    module: 'hrm',
    category: 'payslip',
    priority: 'required',
    recipients: { kind: 'payload', fields: ['userId'] },
    template: ({ payload }) => ({
      title: 'Phiếu lương đã được phát hành',
      body: text(payload, 'periodLabel', 'Phiếu lương mới đã sẵn sàng.'),
      deepLink: `/hrm/payslips/${id(payload, 'payslipId')}`,
      sourceType: 'hrm_payslip',
      sourceId: id(payload, 'payslipId'),
    }),
  }),
  directPolicy({
    // Nhân viên gửi trao đổi, khiếu nại trên phiếu lương: báo người giữ quyền trả lời và người đã phát hành phiếu.
    // Nội dung chỉ có kỳ lương và câu nhắn rút gọn, không chép số tiền.
    eventType: 'hrm.payslip.feedback.sent',
    module: 'hrm',
    category: 'payslip',
    priority: 'actionable',
    recipients: { kind: 'permissions-in-payload', field: 'notifyPermissions', userFields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload, event }) => ({
      title: 'Nhân viên trao đổi về phiếu lương',
      body: text(payload, 'summary', 'Có trao đổi mới trên phiếu lương.'),
      deepLink: `/modules/hrm/payroll?view=payslip-feedback&selected=${id(payload, 'payslipId')}`,
      sourceType: 'hrm_payslip_feedback',
      sourceId: `${id(payload, 'payslipId')}:${event.id}`,
    }),
  }),
  directPolicy({
    // HR trả lời trao đổi trên phiếu lương: báo nhân viên chủ phiếu, mở đúng phiếu.
    eventType: 'hrm.payslip.feedback.replied',
    module: 'hrm',
    category: 'payslip',
    priority: 'informational',
    recipients: { kind: 'payload', fields: ['userId'] },
    actorField: 'actorUserId',
    template: ({ payload, event }) => ({
      title: 'Phòng nhân sự đã trả lời về phiếu lương',
      body: text(payload, 'summary', 'Phòng nhân sự đã trả lời trao đổi của bạn.'),
      deepLink: `/hrm/payslips/${id(payload, 'payslipId')}`,
      sourceType: 'hrm_payslip_feedback',
      sourceId: `${id(payload, 'payslipId')}:${event.id}`,
    }),
  }),
  directPolicy({
    // Nhắc mỗi người duyệt một lần trong ngày; nội dung chỉ có số đếm.
    eventType: 'hrm.approval.reminder',
    module: 'hrm',
    category: 'approval',
    priority: 'actionable',
    recipients: {
      kind: 'permissions-in-payload',
      field: 'approvalPermissions',
      userFields: ['recipientUserIds'],
      scopedPermissionsField: 'scopePermissions',
      scopedUserField: 'scopeUserIds',
    },
    template: ({ payload }) => ({
      title: 'Đơn chờ bạn duyệt',
      body: text(payload, 'summary', 'Bạn còn đơn chờ duyệt.'),
      deepLink: '/modules/hrm/approvals',
      sourceType: 'hrm_approval_reminder',
      sourceId: id(payload, 'date'),
    }),
  }),
  directPolicy({
    // Nhắc nhân viên sửa công tháng trước (thiếu chấm, vắng không có dữ liệu chấm) khi tháng đó chưa chốt đơn từ; mỗi tháng một tin,
    // mở Công của tôi ở đúng tháng được nhắc.
    eventType: 'hrm.timesheet.fix-due',
    module: 'hrm',
    category: 'deadline',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    template: ({ payload }) => ({
      title: text(payload, 'title', 'Công tháng trước cần sửa'),
      body: text(payload, 'summary', 'Bảng công tháng trước của bạn còn ngày cần sửa.'),
      deepLink: `/modules/hrm/my-work?month=${encodeURIComponent(id(payload, 'month'))}`,
      sourceType: 'hrm_timesheet_fix_due',
      sourceId: id(payload, 'month'),
    }),
  }),
  // Tài chính. Phiếu duyệt trực tiếp: báo người có quyền duyệt đúng loại phiếu (quyền đi cùng sự kiện, quản trị tenant luôn
  // được tính). Phiếu duyệt qua quy trình đã được báo bằng `procedure.assignment.created`, không phát sự kiện này. Phiếu thu
  // tự động từ lần thu của CRM (mới tạo hoặc gửi lại) cũng dùng sự kiện này, kèm tiêu đề riêng; người đề nghị không tự nhận.
  directPolicy({
    eventType: 'finance.approval.requested',
    module: 'finance',
    category: 'approval',
    priority: 'actionable',
    recipients: { kind: 'permissions-in-payload', field: 'approvalPermissions' },
    actorField: 'actorUserId',
    template: ({ payload, event }) => ({
      title: text(payload, 'title', 'Có phiếu cần phê duyệt'),
      body: text(payload, 'summary', 'Một phiếu tài chính đang chờ bạn xử lý.'),
      deepLink: text(payload, 'deepLink', '/modules/finance'),
      sourceType: 'finance_approval',
      // Phiếu bị từ chối rồi gửi lại phải báo lại; khoá chỉ theo voucherId sẽ bị ràng buộc duy nhất nuốt mất.
      sourceId: `${id(payload, 'voucherId')}:${event.id}`,
      data: pendingAction(FINANCE_VOUCHER_ENTITY, id(payload, 'voucherId'), 'approval', event.id),
    }),
  }),
  // Kết quả xử lý phiếu (duyệt, từ chối, huỷ, đảo sổ) báo cho người lập; không báo chính người vừa thao tác.
  directPolicy({
    eventType: 'finance.voucher.status-changed',
    module: 'finance',
    category: 'voucher-status',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['requesterUserId'] },
    actorField: 'actorUserId',
    template: ({ payload, event }) => ({
      title: text(payload, 'title', 'Trạng thái phiếu đã thay đổi'),
      body: text(payload, 'summary', 'Phiếu của bạn đã được xử lý.'),
      deepLink: text(payload, 'deepLink', '/modules/finance'),
      sourceType: 'finance_voucher',
      // Mỗi lần đổi trạng thái là một thông báo riêng (duyệt rồi đảo sổ chẳng hạn).
      sourceId: `${id(payload, 'voucherId')}:${event.id}`,
    }),
  }),
  // Quy trình đã duyệt nhưng chưa ghi sổ được (thiếu số dư, kỳ đã khoá...): báo người lập và người duyệt để xử lý rồi "Áp lại".
  directPolicy({
    eventType: 'finance.voucher.needs-attention',
    module: 'finance',
    category: 'voucher-status',
    priority: 'required',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    template: ({ payload, event }) => ({
      title: 'Phiếu đã duyệt nhưng chưa ghi sổ được',
      body: text(payload, 'summary', 'Phiếu cần xử lý trước khi ghi sổ.'),
      deepLink: text(payload, 'deepLink', '/modules/finance'),
      sourceType: 'finance_voucher_attention',
      sourceId: `${id(payload, 'voucherId')}:${event.id}`,
    }),
  }),
  directPolicy({
    eventType: 'finance.voucher.needs-attention-approvers',
    module: 'finance',
    category: 'voucher-status',
    priority: 'required',
    recipients: { kind: 'permissions-in-payload', field: 'approvalPermissions' },
    template: ({ payload, event }) => ({
      title: 'Phiếu đã duyệt nhưng chưa ghi sổ được',
      body: text(payload, 'summary', 'Phiếu cần xử lý trước khi ghi sổ.'),
      deepLink: text(payload, 'deepLink', '/modules/finance'),
      sourceType: 'finance_voucher_attention',
      sourceId: `${id(payload, 'voucherId')}:${event.id}`,
    }),
  }),
  // Thông báo của Kho gửi đúng người theo CÀI ĐẶT NGƯỜI NHẬN của Kho (Cài đặt Kho, mục "Người nhận thông báo"): Kho ghi
  // vào payload `recipientUserIds` (nhân viên được chọn) và `assignments` (chức danh được chọn, worker giải ra người
  // đang giữ chức danh bằng sơ đồ tổ chức). Chưa chọn ai thì KHÔNG gửi cho ai, không rơi về "người có quyền ghi".
  ...[
    {
      eventType: 'inventory.issue-request.created',
      category: 'task',
      title: 'Có yêu cầu xuất kho mới từ đơn bán',
      fallback: 'Có yêu cầu xuất kho mới chờ thủ kho xử lý.',
      sourceType: 'inventory_stock_document',
      idField: 'documentId',
    },
    {
      eventType: 'inventory.document.pending-approval',
      category: 'approval',
      title: 'Chứng từ kho chờ duyệt',
      fallback: 'Có chứng từ kho đang chờ duyệt.',
      sourceType: 'inventory_stock_document',
      idField: 'documentId',
    },
    {
      eventType: 'inventory.return-request.created',
      category: 'task',
      title: 'Có phiếu nhập trả hàng bán chờ ghi sổ',
      fallback: 'Có phiếu nhập trả hàng của đơn bán đã huỷ chờ ghi sổ khi hàng về kho.',
      sourceType: 'inventory_stock_document',
      idField: 'documentId',
    },
    {
      eventType: 'inventory.stocktake.pending',
      category: 'stocktake',
      title: 'Đợt kiểm kê chờ duyệt',
      fallback: 'Có đợt kiểm kê đã gửi duyệt.',
      sourceType: 'inventory_stocktake',
      idField: 'sessionId',
    },
    {
      eventType: 'inventory.stock.low',
      category: 'low-stock',
      title: 'Tồn kho dưới ngưỡng',
      fallback: 'Kho vật tư có vật tư dưới mức tối thiểu.',
      sourceType: 'inventory_material',
      idField: 'materialId',
    },
    {
      eventType: 'inventory.reservation.expiring',
      category: 'reservation',
      title: 'Giữ chỗ vật tư sắp hết hạn',
      fallback: 'Có giữ chỗ vật tư sắp hết hạn.',
      sourceType: 'inventory_reservation',
      idField: 'sourceId',
    },
  ].map((spec) =>
    directPolicy({
      eventType: spec.eventType,
      module: 'inventory',
      category: spec.category,
      priority: 'actionable',
      recipients: {
        kind: 'procedure-assignments',
        userFields: ['recipientUserIds'],
        assignmentsField: 'assignments',
      },
      actorField: 'actorUserId',
      template: ({ payload, event }) => ({
        title: spec.title,
        body: text(payload, 'summary', spec.fallback),
        deepLink: text(payload, 'deepLink', '/modules/inventory'),
        sourceType: text(payload, 'sourceType', spec.sourceType),
        // Mỗi sự kiện một thông báo riêng: cùng chứng từ chờ duyệt lại (sau khi bị trả về) vẫn báo lần nữa.
        sourceId: spec.eventType === 'inventory.stock.low' ? id(payload, 'sourceId') : `${id(payload, spec.idField)}:${event.id}`,
      }),
      ...(spec.eventType === 'inventory.stock.low'
        ? {
            aggregation: {
              windowMinutes: 15,
              key: ({ payload }: NotificationTemplateContext) => `inventory:${spec.eventType}:${id(payload, 'materialId')}`,
            },
          }
        : {}),
    }),
  ),
  // Nhắc hoạt động Bán hàng (gọi điện, email, gặp mặt, công việc): notification-worker quét
  // `crm_schema.activities` đang mở, nhắc trước hạn theo cấu hình (mặc định 30 phút) và khi quá hạn.
  ...(['due-soon', 'overdue'] as const).map((kind) =>
    directPolicy({
      eventType: `crm.activity.${kind}`,
      module: 'crm',
      category: 'deadline',
      priority: kind === 'overdue' ? 'actionable' : 'informational',
      recipients: { kind: 'payload', fields: ['assigneeUserId'] },
      template: ({ payload }) => {
        const due = formatDue(payload.dueAt);
        const subject = text(payload, 'title', 'Hoạt động bán hàng');
        return {
          title: kind === 'overdue' ? 'Hoạt động bán hàng đã quá hạn' : 'Hoạt động bán hàng sắp đến hạn',
          body: `${subject}${due ? ` (hạn ${due})` : ''}`,
          deepLink: `/modules/crm#activities/${encodeURIComponent(id(payload, 'activityId'))}`,
          sourceType: 'crm_activity_deadline',
          // Gồm hạn để dời hạn thì là thông báo mới, không gộp vào thông báo theo hạn cũ.
          sourceId: `${id(payload, 'activityId')}:${kind}:${text(payload, 'dueAt', '')}`,
        };
      },
    }),
  ),
  // Báo giá Bán hàng: cần duyệt (báo cấp trên khi duyệt trực tiếp), kết quả duyệt (báo người gửi), hết hạn (báo người
  // phụ trách). Người nhận ghi sẵn trong payload (`recipientUserIds`).
  ...(
    [
      ['crm.quote.approval-requested', 'approval', 'actionable', 'Báo giá cần duyệt'],
      ['crm.quote.approval-decided', 'result', 'actionable', 'Kết quả duyệt báo giá'],
      ['crm.quote.expired', 'deadline', 'informational', 'Báo giá đã hết hạn'],
    ] as const
  ).map(([eventType, category, priority, title]) =>
    directPolicy({
      eventType,
      module: 'crm',
      category,
      priority,
      recipients: { kind: 'payload', fields: ['recipientUserIds'] },
      actorField: 'actorUserId',
      template: ({ payload }) => ({
        title,
        body: text(payload, 'summary', 'Báo giá có cập nhật mới.'),
        deepLink: text(payload, 'deepLink', '/modules/crm#quotes'),
        sourceType: 'crm_quote',
        sourceId: `${id(payload, 'quoteId')}:${String(payload.versionNo ?? '')}:${eventType}`,
      }),
    }),
  ),
  // Báo giá Bán hàng: báo người theo dõi khi báo giá gửi duyệt hoặc đổi trạng thái (P2I-07). Người nhận ghi sẵn trong
  // payload (`recipientUserIds`: người theo dõi, trừ người thao tác và người đã nhận thông báo khác của cùng bước).
  directPolicy({
    eventType: 'crm.quote.status-changed',
    module: 'crm',
    category: 'result',
    priority: 'informational',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload }) => ({
      title: 'Báo giá bạn theo dõi có thay đổi',
      body: text(payload, 'summary', 'Báo giá bạn theo dõi có cập nhật mới.'),
      deepLink: text(payload, 'deepLink', '/modules/crm#quotes'),
      sourceType: 'crm_quote',
      sourceId: `${id(payload, 'quoteId')}:${String(payload.versionNo ?? '')}:crm.quote.status-changed:${text(payload, 'toStatus', '')}`,
    }),
  }),
  // Phương án chào thầu: cần duyệt (báo cấp trên khi duyệt trực tiếp) và kết quả duyệt (báo người trình).
  ...(
    [
      ['crm.tender-plan.approval-requested', 'approval', 'actionable', 'Phương án chào thầu cần duyệt'],
      ['crm.tender-plan.approval-decided', 'result', 'actionable', 'Kết quả duyệt phương án chào thầu'],
    ] as const
  ).map(([eventType, category, priority, title]) =>
    directPolicy({
      eventType,
      module: 'crm',
      category,
      priority,
      recipients: { kind: 'payload', fields: ['recipientUserIds'] },
      actorField: 'actorUserId',
      template: ({ payload }) => ({
        title,
        body: text(payload, 'summary', 'Phương án chào thầu có cập nhật mới.'),
        deepLink: text(payload, 'deepLink', '/modules/crm#opportunities'),
        sourceType: 'crm_tender_plan',
        sourceId: `${id(payload, 'profileId')}:${String(payload.roundNo ?? '')}:${eventType}`,
      }),
    }),
  ),
  // Nhắc hạn nộp thầu (job của Bán hàng): sắp đến hạn và quá hạn, báo chủ dự án và người nộp (`recipientUserIds`).
  ...(
    [
      ['crm.tender.deadline-due-soon', 'informational', 'Gói thầu sắp đến hạn nộp'],
      ['crm.tender.deadline-overdue', 'actionable', 'Gói thầu đã quá hạn nộp'],
    ] as const
  ).map(([eventType, priority, title]) =>
    directPolicy({
      eventType,
      module: 'crm',
      category: 'deadline',
      priority,
      recipients: { kind: 'payload', fields: ['recipientUserIds'] },
      actorField: 'actorUserId',
      template: ({ payload }) => ({
        title,
        body: text(payload, 'summary', 'Gói thầu có hạn nộp cần xử lý.'),
        deepLink: text(payload, 'deepLink', '/modules/crm#opportunities'),
        sourceType: 'crm_tender_deadline',
        // Gồm hạn nộp để dời hạn thì là thông báo mới, không gộp vào thông báo theo hạn cũ.
        sourceId: `${id(payload, 'profileId')}:${eventType}:${text(payload, 'submissionDeadline', '')}`,
      }),
    }),
  ),
  // Dự án bán hàng: người đảm nhận một giai đoạn được gán hoặc đổi. Người nhận (người cũ và mới, trừ người thực
  // hiện) ghi sẵn trong payload (`recipientUserIds`).
  directPolicy({
    eventType: 'crm.opportunity.stage-assigned',
    module: 'crm',
    category: 'assignment',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload, event }) => ({
      title:
        payload.cause === 'ACTIVATED' ? 'Đến lượt bạn ở dự án bán hàng' : 'Giai đoạn dự án bán hàng thay đổi người đảm nhận',
      body: text(payload, 'summary', 'Người đảm nhận giai đoạn của dự án bán hàng đã thay đổi.'),
      deepLink: text(payload, 'deepLink', '/modules/crm#opportunities'),
      sourceType: 'crm_opportunity_stage',
      // Gồm id sự kiện: cùng người có thể được gán, rồi tới lượt, rồi tới lượt lại ở một giai đoạn.
      sourceId: `${id(payload, 'opportunityId')}:${id(payload, 'stageId')}:${text(payload, 'assigneeUserId', 'none')}:${event.id}`,
    }),
  }),
  // Hợp đồng sắp hết hạn (nguồn lịch của notification-worker, trước N ngày theo cấu hình `contract.expiring`): báo
  // người phụ trách hợp đồng.
  directPolicy({
    eventType: 'crm.contract.expiring',
    module: 'crm',
    category: 'deadline',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['ownerUserId'] },
    template: ({ payload }) => ({
      title: 'Hợp đồng sắp hết hạn',
      body: text(payload, 'summary', 'Hợp đồng bán hàng sắp hết hạn.'),
      deepLink: text(payload, 'deepLink', '/modules/crm#contracts'),
      sourceType: 'crm_contract',
      // Gồm ngày kết thúc để gia hạn rồi sắp hết hạn lần nữa là thông báo mới.
      sourceId: `${id(payload, 'contractId')}:expiring:${text(payload, 'endDate', '')}`,
    }),
  }),
  // Đơn bán: đợt giao trễ (job của Bán hàng), phần giữ hàng hết hạn ở Kho (đơn hoặc hợp đồng). Người nhận ghi sẵn
  // trong payload (`recipientUserIds`, người phụ trách).
  ...(
    [
      ['crm.delivery.late', 'deadline', 'Đợt giao hàng bị trễ', 'crm_delivery', 'deliveryId'],
      ['crm.order.reservation-lost', 'reservation', 'Đơn bán mất phần giữ hàng', 'crm_order', 'orderId'],
      ['crm.contract.reservation-lost', 'reservation', 'Hợp đồng mất phần giữ hàng', 'crm_contract', 'contractId'],
      ['crm.contract.reservation-released', 'reservation', 'Đã nhả phần giữ hàng của hợp đồng', 'crm_contract', 'contractId'],
    ] as const
  ).map(([eventType, category, title, sourceType, idField]) =>
    directPolicy({
      eventType,
      module: 'crm',
      category,
      priority: 'actionable',
      recipients: { kind: 'payload', fields: ['recipientUserIds'] },
      actorField: 'actorUserId',
      template: ({ payload }) => ({
        title,
        body: text(payload, 'summary', 'Đơn bán có cập nhật cần xử lý.'),
        deepLink: text(payload, 'deepLink', '/modules/crm#orders'),
        sourceType,
        sourceId: `${id(payload, idField)}:${eventType}:${text(payload, eventType === 'crm.delivery.late' ? 'plannedDate' : 'reservationCode', '')}`,
      }),
    }),
  ),
  // Kho đã xuất một đợt giao (đợt sang Đã xuất kho), hoặc Kho xuất cho đơn/đợt đã huỷ (`attention`, cần xử lý tay):
  // báo người phụ trách đơn. Mỗi chứng từ xuất một thông báo.
  directPolicy({
    eventType: 'crm.delivery.issued',
    module: 'crm',
    category: 'result',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload }) => ({
      title: text(payload, 'title', payload.attention === true ? 'Kho đã xuất hàng của đơn đã huỷ' : 'Kho đã xuất đợt giao'),
      body: text(payload, 'summary', 'Kho đã xuất một đợt giao của đơn bán.'),
      deepLink: text(payload, 'deepLink', '/modules/crm#orders'),
      sourceType: 'crm_delivery',
      sourceId: `${id(payload, 'deliveryId')}:crm.delivery.issued:${text(payload, 'documentId', '')}`,
    }),
  }),
  // Thủ kho huỷ yêu cầu xuất nháp của đợt giao: đợt về Kế hoạch, người phụ trách đơn cần yêu cầu xuất lại.
  directPolicy({
    eventType: 'crm.delivery.issue-cancelled',
    module: 'crm',
    category: 'result',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload }) => ({
      title: 'Kho đã huỷ yêu cầu xuất',
      body: text(payload, 'summary', 'Kho đã huỷ yêu cầu xuất của một đợt giao.'),
      deepLink: text(payload, 'deepLink', '/modules/crm#orders'),
      sourceType: 'crm_delivery',
      sourceId: `${id(payload, 'deliveryId')}:crm.delivery.issue-cancelled:${text(payload, 'documentId', '')}`,
    }),
  }),
  // Nhập trả hàng của đợt đã xuất khi đơn bán bị huỷ: Kho đã lập phiếu nhập trả nháp, Kho đã ghi sổ phiếu, thủ kho huỷ
  // phiếu. Báo người phụ trách đơn (người nhận ghi sẵn trong payload); mỗi phiếu nhập trả một thông báo cho mỗi loại.
  ...(
    [
      ['crm.delivery.return-requested', 'Đã yêu cầu Kho nhập trả hàng', 'Đã yêu cầu Kho nhập trả hàng của một đợt giao.'],
      ['crm.delivery.returned', 'Kho đã nhập trả hàng', 'Kho đã nhập trả hàng của một đợt giao.'],
      ['crm.delivery.return-cancelled', 'Kho đã huỷ phiếu nhập trả', 'Kho đã huỷ phiếu nhập trả của một đợt giao.'],
    ] as const
  ).map(([eventType, title, fallback]) =>
    directPolicy({
      eventType,
      module: 'crm',
      category: 'result',
      priority: 'actionable',
      recipients: { kind: 'payload', fields: ['recipientUserIds'] },
      actorField: 'actorUserId',
      template: ({ payload }) => ({
        title,
        body: text(payload, 'summary', fallback),
        deepLink: text(payload, 'deepLink', '/modules/crm#orders'),
        sourceType: 'crm_delivery',
        sourceId: `${id(payload, 'deliveryId')}:${eventType}:${text(payload, 'returnDocumentId', '')}`,
      }),
    }),
  ),
  // `crm.delivery.return-pending-warehouse` không còn policy: CRM phát với người nhận rỗng. Kho tự phát
  // `inventory.return-request.created` (khi lập phiếu nhập trả nháp) tới người nhận cài đặt ở Kho.
  // Duyệt vượt hạn mức qua Quy trình lỗi vĩnh viễn: yêu cầu chuyển sang duyệt trực tiếp trong Bán hàng, báo người lập đơn.
  directPolicy({
    eventType: 'crm.order.credit-approval-redirected',
    module: 'crm',
    category: 'approval',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload }) => ({
      title: 'Duyệt vượt hạn mức chuyển sang duyệt trực tiếp',
      body: text(payload, 'summary', 'Yêu cầu duyệt vượt hạn mức của đơn bán đã chuyển sang duyệt trực tiếp.'),
      deepLink: text(payload, 'deepLink', '/modules/crm#orders'),
      sourceType: 'crm_order',
      sourceId: `${id(payload, 'orderId')}:crm.order.credit-approval-redirected:${text(payload, 'creditRequestId', '')}`,
    }),
  }),
  // Công nợ Bán hàng (job của Bán hàng): khoản nợ quá hạn (mỗi khoản một lần cho mỗi hạn), khách vượt hạn mức công nợ
  // (mỗi đợt vượt một lần). Người nhận ghi sẵn trong payload: người phụ trách khách, đơn và kế toán công nợ theo cấu hình.
  ...(
    [
      ['crm.receivable.overdue', 'Khoản phải thu quá hạn', 'entryId', 'dueDate'],
      ['crm.customer.credit-exceeded', 'Khách hàng vượt hạn mức công nợ', 'customerId', 'creditLimit'],
    ] as const
  ).map(([eventType, title, idField, keyField]) =>
    directPolicy({
      eventType,
      module: 'crm',
      category: 'deadline',
      priority: 'actionable',
      recipients: { kind: 'payload', fields: ['recipientUserIds'] },
      actorField: 'actorUserId',
      template: ({ payload }) => ({
        title,
        body: text(payload, 'summary', 'Công nợ khách hàng cần xử lý.'),
        deepLink: text(payload, 'deepLink', '/modules/crm#receivables'),
        sourceType: 'crm_receivable',
        sourceId: `${id(payload, idField)}:${eventType}:${String(payload[keyField] ?? '')}`,
      }),
    }),
  ),
  // Lần thu công nợ (Bán hàng) theo kết quả phiếu thu bên Tài chính: đã ghi sổ, bị trả lại (cần sửa và gửi lại), phiếu bị
  // đảo, Tài chính từ chối tạo phiếu. Người nhận ghi sẵn trong payload: người thu và người phụ trách khách, trừ người thao
  // tác. Người thu không có quyền Tài chính nên đường dẫn mở thẳng lần thu trong CRM. Mỗi lần đổi trạng thái một thông báo.
  ...(
    [
      ['crm.receipt.posted', 'informational', 'Lần thu đã được ghi sổ'],
      ['crm.receipt.returned', 'actionable', 'Lần thu bị trả lại, cần sửa'],
      ['crm.receipt.reversed', 'actionable', 'Phiếu thu của lần thu đã bị đảo'],
      ['crm.receipt.voucher-failed', 'actionable', 'Tài chính từ chối tạo phiếu thu'],
    ] as const
  ).map(([eventType, priority, title]) =>
    directPolicy({
      eventType,
      module: 'crm',
      category: 'result',
      priority,
      recipients: { kind: 'payload', fields: ['recipientUserIds'] },
      actorField: 'actorUserId',
      template: ({ payload, event }) => ({
        title,
        body: text(payload, 'summary', 'Lần thu tiền có cập nhật từ Tài chính.'),
        deepLink: text(payload, 'deepLink', '/modules/crm#receivables'),
        sourceType: 'crm_receipt',
        sourceId: `${id(payload, 'receiptId')}:${eventType}:${event.id}`,
      }),
    }),
  ),
  // Điều chỉnh công nợ: chờ duyệt báo người giữ quyền duyệt (quản lý bán hàng, quyền đi cùng sự kiện), trừ người lập; đã duyệt
  // hoặc đã huỷ báo người lập và người phụ trách khách (`recipientUserIds`), trừ người thao tác.
  directPolicy({
    eventType: 'crm.receivable-adjustment.approval-requested',
    module: 'crm',
    category: 'approval',
    priority: 'actionable',
    recipients: { kind: 'permissions-in-payload', field: 'approvalPermissions' },
    actorField: 'actorUserId',
    template: ({ payload, event }) => ({
      title: 'Điều chỉnh công nợ cần duyệt',
      body: text(payload, 'summary', 'Có điều chỉnh công nợ đang chờ bạn duyệt.'),
      deepLink: text(payload, 'deepLink', '/modules/crm#tasks'),
      sourceType: 'crm_receivable_adjustment',
      sourceId: `${id(payload, 'adjustmentId')}:crm.receivable-adjustment.approval-requested:${event.id}`,
    }),
  }),
  ...(
    [
      ['crm.receivable-adjustment.approved', 'informational', 'Điều chỉnh công nợ đã được duyệt'],
      ['crm.receivable-adjustment.cancelled', 'informational', 'Điều chỉnh công nợ đã bị huỷ'],
    ] as const
  ).map(([eventType, priority, title]) =>
    directPolicy({
      eventType,
      module: 'crm',
      category: 'result',
      priority,
      recipients: { kind: 'payload', fields: ['recipientUserIds'] },
      actorField: 'actorUserId',
      template: ({ payload, event }) => ({
        title,
        body: text(payload, 'summary', 'Điều chỉnh công nợ có cập nhật mới.'),
        deepLink: text(payload, 'deepLink', '/modules/crm#receivables'),
        sourceType: 'crm_receivable_adjustment',
        sourceId: `${id(payload, 'adjustmentId')}:${eventType}:${event.id}`,
      }),
    }),
  ),
  // Văn thư: người nhận ghi sẵn trong payload (`recipientUserIds`: người được giao bước duyệt theo quy trình cấu hình,
  // nhân sự phòng ban được giao hay người xử lý được phân công, người được nhắc tên, người đã tham gia), cộng người giữ
  // quyền trong `notifyPermissions` (văn thư tiếp nhận, ban hành, lưu trữ) khi việc tiếp theo là của văn thư. Mỗi lần
  // chuyển bước là một thông báo riêng, nên khoá nguồn gồm id sự kiện. Các loại của luồng cũ (`archive-requested`,
  // `archived`, `revision-requested`) giữ lại cho sự kiện còn trong outbox.
  ...(
    [
      ['correspondence.letter.assigned', 'assignment', 'actionable', 'Phòng bạn được giao xử lý công văn'],
      ['correspondence.letter.handler-assigned', 'assignment', 'actionable', 'Bạn được phân công xử lý công văn'],
      ['correspondence.letter.sent-to-clerk', 'assignment', 'actionable', 'Công văn đi chờ văn thư kiểm tra'],
      ['correspondence.letter.step-assigned', 'approval', 'actionable', 'Công văn chờ bạn duyệt'],
      ['correspondence.letter.returned', 'assignment', 'actionable', 'Công văn bị trả lại'],
      ['correspondence.letter.approved', 'result', 'actionable', 'Công văn đã duyệt xong'],
      ['correspondence.letter.completed', 'result', 'informational', 'Công văn đã hoàn tất, lưu trữ'],
      ['correspondence.letter.published', 'result', 'informational', 'Công văn đi đã ban hành'],
      ['correspondence.letter.cancelled', 'result', 'informational', 'Công văn đã bị huỷ'],
      ['correspondence.letter.revoke-requested', 'approval', 'actionable', 'Đề nghị huỷ công văn chờ bạn xác nhận'],
      ['correspondence.letter.revoke-rejected', 'result', 'informational', 'Đề nghị huỷ công văn không được đồng ý'],
      ['correspondence.letter.revoke-withdrawn', 'result', 'informational', 'Đề nghị huỷ công văn đã được rút'],
      ['correspondence.letter.reminded', 'assignment', 'actionable', 'Đôn đốc xử lý công văn'],
      ['correspondence.letter.addressed', 'assignment', 'informational', 'Công văn gửi đích danh bạn'],
      ['correspondence.letter.mentioned', 'mention', 'actionable', 'Bạn được nhắc tên trong công văn'],
      ['correspondence.letter.commented', 'comment', 'informational', 'Trao đổi mới trong công văn'],
      ['correspondence.letter.attached', 'comment', 'informational', 'Tệp mới trong công văn'],
      ['correspondence.letter.responded', 'result', 'informational', 'Phòng ban gửi kết quả công văn'],
      ['correspondence.letter.revision-requested', 'assignment', 'actionable', 'Văn bản phản hồi cần sửa lại'],
      ['correspondence.letter.archive-requested', 'assignment', 'actionable', 'Công văn chờ lưu trữ'],
      ['correspondence.letter.archived', 'result', 'informational', 'Hồ sơ công văn đã lưu trữ'],
    ] as const
  ).map(([eventType, category, priority, title]) =>
    directPolicy({
      eventType,
      module: 'correspondence',
      category,
      priority,
      recipients: { kind: 'permissions-in-payload', field: 'notifyPermissions', userFields: ['recipientUserIds'] },
      actorField: 'actorUserId',
      template: ({ payload, event }) => ({
        title,
        body: text(payload, 'summary', 'Công văn có cập nhật mới.'),
        deepLink: text(payload, 'deepLink', '/modules/correspondence'),
        sourceType: 'correspondence_letter',
        sourceId: `${id(payload, 'letterId')}:${eventType}:${event.id}`,
      }),
    }),
  ),
  // Nhắc hạn xử lý công văn (nguồn lịch của notification-worker): báo người đang phải làm ở bước hiện tại.
  ...(['due-soon', 'overdue'] as const).map((kind) =>
    directPolicy({
      eventType: `correspondence.letter.${kind}`,
      module: 'correspondence',
      category: 'deadline',
      priority: kind === 'overdue' ? 'actionable' : 'informational',
      recipients: { kind: 'payload', fields: ['assigneeUserId'] },
      template: ({ payload }) => {
        const due = formatDue(payload.dueAt);
        const code = typeof payload.code === 'string' && payload.code.trim() ? `${payload.code.trim()} · ` : '';
        return {
          title: kind === 'overdue' ? 'Công văn đã quá hạn xử lý' : 'Công văn sắp đến hạn xử lý',
          body: `${code}${text(payload, 'title', 'Công văn')}${due ? ` (hạn ${due})` : ''}`,
          deepLink: `/modules/correspondence#letters/${encodeURIComponent(id(payload, 'letterId'))}`,
          sourceType: 'correspondence_letter_deadline',
          // Gồm hạn để dời hạn thì là thông báo mới.
          sourceId: `${id(payload, 'letterId')}:${kind}:${text(payload, 'dueAt', '')}`,
        };
      },
    }),
  ),
  ...[
    ['maintenance.occurrence.assigned', 'assignment', 'Bạn được giao phiếu bảo trì'],
    ['maintenance.occurrence.due-soon', 'deadline', 'Phiếu bảo trì sắp đến hạn'],
    ['maintenance.occurrence.overdue', 'deadline', 'Phiếu bảo trì đã quá hạn'],
    ['maintenance.dispatch.failed', 'dispatch', 'Không thể điều phối phiếu bảo trì'],
    ['maintenance.occurrence.completed', 'result', 'Phiếu bảo trì đã hoàn thành'],
    ['maintenance.occurrence.reopened', 'result', 'Phiếu bảo trì được mở lại'],
  ].map(([eventType, category, title]) =>
    directPolicy({
      eventType,
      module: 'maintenance',
      category,
      priority: eventType.endsWith('overdue') || eventType.endsWith('failed') ? 'required' : 'actionable',
      recipients: { kind: 'payload', fields: ['assigneeUserId', 'recipientUserIds'] },
      actorField: 'actorUserId',
      template: ({ payload }) => ({
        title,
        body: maintenanceBody(eventType, payload),
        deepLink: `/maintenance/occurrences/${id(payload, 'occurrenceId')}`,
        sourceType: 'maintenance_occurrence',
        sourceId: `${id(payload, 'occurrenceId')}:${eventType}`,
      }),
    }),
  ),
  // Mail (core): thư mới trong hộp thư của chính người dùng (bên phát: packages/platform/mail, quét hộp thư người đang dùng Mail).
  // Người nhận là chủ hộp thư (`recipientUserIds`); mỗi lượt phát một thông báo riêng theo UID thư mới nhất, thư tới dồn dập trong 5 phút
  // gộp một thông báo cho mỗi hộp thư. Thông báo ghi rõ thuộc hộp thư nào khi người dùng có nhiều hộp.
  directPolicy({
    eventType: 'core.mail.received',
    module: 'mail',
    category: 'mail',
    priority: 'informational',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload }) => {
      const count = Math.max(1, Number(payload.count) || 1);
      const from = text(payload, 'fromName', 'Người gửi');
      return {
        title: count > 1 ? `${count} thư mới` : `Thư mới từ ${from}`,
        body: [text(payload, 'subject', '(không có chủ đề)'), text(payload, 'accountEmail', '')].filter(Boolean).join(' · '),
        deepLink: text(payload, 'deepLink', '/mail'),
        sourceType: 'mail_message',
        sourceId: `${text(payload, 'accountId', '')}:${Number(payload.latestUid) || 0}`,
        data: { accountId: text(payload, 'accountId', ''), uid: Number(payload.latestUid) || 0 },
      };
    },
    aggregation: { windowMinutes: 5, key: ({ payload }) => `mail:${text(payload, 'accountId', '')}` },
  }),
  // ERP Connect (kênh chat với khách hàng, core): nhân viên được phân công hội thoại, được giao trao đổi, khách mới vào. Nhóm thông báo "Khách hàng" thuộc module chat.
  // Tin khách nhắn và thẻ cuộc gọi nhỡ của khách (`connect.message.sent`) KHÔNG tạo chuông, như chat nội bộ: chúng hiện ở số chưa đọc của biểu tượng chat; thông báo
  // đẩy điện thoại (FCM), Web Push và toast trên web do hạ tầng chat phát (`ConnectStaffPushDispatcher` ở platform-connect, hàng đợi `core.chat.push.v1`).
  directPolicy({
    eventType: 'connect.conversation.assigned',
    module: 'chat',
    category: 'customer-chat',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['assigneeUserId'] },
    actorField: 'actorUserId',
    template: ({ payload, event }) => ({
      title: 'Bạn được phân công một khách hàng',
      body: `${text(payload, 'customerName', 'Khách')} được ${text(payload, 'actorName', 'đồng nghiệp')} giao cho bạn phụ trách.`,
      deepLink: text(payload, 'deepLink', '/dashboard'),
      sourceType: 'connect_assignment',
      sourceId: `${id(payload, 'conversationId')}:${event.id}`,
      data: { conversationId: id(payload, 'conversationId') },
    }),
  }),
  // Được giao trao đổi / mời vào hội thoại / đồng nghiệp nhắn riêng với khách của mình: bấm vào mở thẳng hội thoại (đã có quyền ngay).
  directPolicy({
    eventType: 'connect.access.granted',
    module: 'chat',
    category: 'customer-chat',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload, event }) => {
      const kind = text(payload, 'kind', 'share');
      const who = text(payload, 'actorName', 'Đồng nghiệp');
      const customer = text(payload, 'customerName', 'khách');
      const note = text(payload, 'note', '');
      return {
        title: kind === 'dm' ? 'Đồng nghiệp đã nhắn riêng với khách của bạn' : kind === 'invite' ? 'Bạn được mời vào hội thoại với khách' : 'Bạn được giao trao đổi với khách',
        body: kind === 'dm' ? `${who} đã nhắn riêng với khách ${customer}.` : `${who} giao bạn trao đổi với khách ${customer}.${note ? ` ${shortText(note, 120)}` : ''}`,
        deepLink: text(payload, 'deepLink', '/dashboard'),
        sourceType: 'connect_access',
        sourceId: `${id(payload, 'conversationId')}:${event.id}`,
        data: { conversationId: id(payload, 'conversationId') },
      };
    },
  }),
  directPolicy({
    eventType: 'connect.customer.registered',
    module: 'chat',
    category: 'customer-chat',
    priority: 'informational',
    recipients: { kind: 'permissions-in-payload', field: 'recipientPermissions', userFields: ['assigneeUserId'] },
    actorField: 'customerId',
    template: ({ payload }) => ({
      title: 'Khách mới vào kênh chat',
      body: `${text(payload, 'displayName', 'Khách')} vừa vào kênh chat với công ty.`,
      deepLink: text(payload, 'deepLink', '/dashboard'),
      sourceType: 'connect_customer',
      sourceId: id(payload, 'conversationId'),
      data: { conversationId: id(payload, 'conversationId') },
    }),
  }),
  // ERP Connect theo mẫu (phần W3): khách tạo nhóm có mình, đồng nghiệp của khách chờ duyệt, báo cáo spam trong nhóm, sự kiện nhóm mới / nhắc sự kiện.
  // Bên phát (platform-connect) dựng sẵn tiêu đề, nội dung, người nhận (`recipientUserIds`, hoặc người giữ quyền `recipientPermissions` khi không có ai).
  directPolicy({
    eventType: 'connect.staff.notice',
    module: 'chat',
    category: 'customer-chat',
    priority: 'actionable',
    recipients: { kind: 'permissions-in-payload', field: 'recipientPermissions', userFields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload, event }) => ({
      title: text(payload, 'title', 'Khách hàng'),
      body: shortText(text(payload, 'body', ''), 300),
      deepLink: text(payload, 'deepLink', '/customers'),
      sourceType: 'connect_staff_notice',
      sourceId: `${text(payload, 'kind', 'notice')}:${text(payload, 'sourceKey', '') || event.id}`,
      data: { conversationId: id(payload, 'conversationId'), kind: text(payload, 'kind', '') },
    }),
  }),
  // Lịch biểu (core): mời, sửa, huỷ, phản hồi, nhắc giờ. Người nhận do bên phát tính sẵn trong `recipientUserIds`.
  // `sourceId` gắn id lịch với loại và dấu thời gian của sự kiện để mỗi lần mời/sửa/huỷ là một thông báo riêng,
  // không đè nhau trên UNIQUE (user, source_type, source_id, category); riêng nhắc giờ dùng giờ bắt đầu của buổi
  // (lịch lặp nhắc từng buổi một, cùng buổi nhắc lại thì trùng khoá).
  // Lịch điều xe mới: người nhận là người điều chỉnh đã chọn trong cấu hình Lịch biểu (`recipientUserIds`); chưa chọn ai thì báo quản trị tenant (`recipientPermissions` = tenant.manage);
  // người vừa xếp lịch không nhận. Mỗi lượt điều xe một thông báo riêng (sourceId theo mã lịch đầu tiên của lượt).
  directPolicy({
    eventType: 'core.calendar-fleet.dispatched',
    module: 'calendar',
    category: 'calendar',
    priority: 'informational',
    recipients: { kind: 'permissions-in-payload', field: 'recipientPermissions', userFields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload }) => {
      const periods = Number(payload.periodCount) > 1 ? ` (${Number(payload.periodCount)} khoảng thời gian)` : '';
      const driver = text(payload, 'driverName', '');
      const trip = text(payload, 'destination', '') || text(payload, 'purpose', '');
      return {
        title: `${text(payload, 'actorName', 'Một đồng nghiệp')} vừa xếp lịch điều xe`,
        body: [`${text(payload, 'vehicleName', 'Xe')} ${text(payload, 'plateNo', '')}`.trim(), formatDue(payload.startAt), driver ? `Tài xế ${driver}` : '', trip].filter(Boolean).join(' · ') + periods,
        deepLink: text(payload, 'deepLink', '/calendar'),
        sourceType: 'calendar_fleet_dispatch',
        sourceId: `${id(payload, 'eventId')}:dispatched`,
        data: { eventId: id(payload, 'eventId') },
      };
    },
  }),
  // Chuyến điều xe tới tài xế (qua tài khoản gắn với tài xế) và người đặt xe: được điều, đổi, thôi phụ trách, huỷ. Người nhận
  // do bên phát tính sẵn trong `recipientUserIds`; mỗi lần là một thông báo riêng, sửa liên tiếp trong 10 phút gộp thành một.
  directPolicy({
    eventType: 'core.calendar-fleet.trip-notified',
    module: 'calendar',
    category: 'calendar-fleet',
    priority: 'actionable',
    recipients: { kind: 'payload', fields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload, event }) => ({
      title: fleetTripTitle(payload),
      body: fleetTripBody(payload),
      deepLink: text(payload, 'deepLink', '/calendar'),
      sourceType: 'calendar_fleet_trip',
      sourceId: `${id(payload, 'eventId')}:${text(payload, 'audience', 'driver')}:${text(payload, 'kind', 'assigned')}:${calendarStamp(event.occurredAt)}`,
      data: { eventId: id(payload, 'eventId') },
    }),
    aggregation: { windowMinutes: 10, key: ({ payload }) => `calendar:fleet-trip:${id(payload, 'eventId')}:${text(payload, 'audience', 'driver')}` },
  }),
  // Đăng ký xe (luồng đăng ký, duyệt của Điều xe): đăng ký mới tới người duyệt (người được chọn trong cấu hình; chưa chọn ai thì quản trị tenant)
  // và người được báo; duyệt, từ chối, trả lại tới người đăng ký; duyệt còn báo thêm lãnh đạo. Người thao tác không nhận.
  directPolicy({
    eventType: 'core.calendar-fleet.request-notified',
    module: 'calendar',
    category: 'calendar-fleet',
    priority: 'actionable',
    recipients: { kind: 'permissions-in-payload', field: 'recipientPermissions', userFields: ['recipientUserIds'] },
    actorField: 'actorUserId',
    template: ({ payload, event }) => ({
      title: fleetRequestTitle(payload),
      body: fleetRequestBody(payload),
      deepLink: text(payload, 'deepLink', '/calendar'),
      sourceType: 'calendar_fleet_request',
      sourceId: `${id(payload, 'requestId')}:${text(payload, 'kind', 'submitted')}:${calendarStamp(event.occurredAt)}`,
      data: { requestId: id(payload, 'requestId') },
    }),
  }),
  calendarPolicy({
    eventType: 'core.calendar-event.invited',
    category: 'calendar',
    priority: 'informational',
    title: (payload) => `${text(payload, 'actorName', 'Một đồng nghiệp')} mời bạn tham dự lịch`,
    sourceId: (payload, { event }) => `${id(payload, 'eventId')}:invited:${calendarStamp(event.occurredAt)}`,
  }),
  calendarPolicy({
    eventType: 'core.calendar-event.updated',
    category: 'calendar',
    priority: 'informational',
    title: () => 'Lịch đã được cập nhật',
    body: (payload) => {
      const summary = text(payload, 'summary', '');
      return summary ? `${calendarDetail(payload)} — ${summary}` : calendarDetail(payload);
    },
    sourceId: (payload, { event }) => `${id(payload, 'eventId')}:updated:${calendarStamp(event.occurredAt)}`,
    // Sửa liên tiếp trong 10 phút gộp thành một thông báo (nội dung là lần sửa mới nhất).
    aggregation: { windowMinutes: 10, key: ({ payload }) => `calendar:updated:${id(payload, 'eventId')}` },
  }),
  calendarPolicy({
    eventType: 'core.calendar-event.cancelled',
    category: 'calendar',
    priority: 'informational',
    title: () => 'Lịch đã bị huỷ',
    // Không mang `data.messageId` và khác sourceType với thông báo mời/nhắc để luật gỡ (cùng sự kiện) không gỡ nhầm.
    sourceType: CALENDAR_CANCELLED_SOURCE_TYPE,
    sourceId: (payload, { event }) => `${id(payload, 'eventId')}:cancelled:${calendarStamp(event.occurredAt)}`,
  }),
  calendarPolicy({
    eventType: 'core.calendar-event.responded',
    category: 'calendar',
    priority: 'informational',
    title: (payload) =>
      `${text(payload, 'actorName', 'Một người tham gia')} ${
        CALENDAR_RESPONSE_TEXT[text(payload, 'response', 'PENDING')] ?? 'đã phản hồi'
      } lịch của bạn`,
    sourceId: (payload, { event }) =>
      `${id(payload, 'eventId')}:responded:${id(payload, 'actorUserId')}:${calendarStamp(event.occurredAt)}`,
  }),
  calendarPolicy({
    eventType: 'core.calendar-event.reminder',
    category: CALENDAR_REMINDER_CATEGORY,
    priority: 'actionable',
    title: () => 'Sắp đến giờ lịch',
    sourceId: (payload) => `${id(payload, 'eventId')}:reminder:${calendarStamp(payload.startAt)}`,
  }),
];

/**
 * Nguồn bị thu hồi/xoá thì gỡ thông báo đã tạo. Tin chat bị thu hồi hay xoá nghĩa là không ai đọc lại được nội dung, kể cả
 * trong chuông thông báo: với luật có `remove` thông báo biến khỏi danh sách (số chưa đọc giảm), không để lại dòng "đã thu hồi".
 * Thông báo đẩy (Web Push/FCM) đã tới thiết bị thì máy chủ gửi bản thay thế cùng thẻ để đóng (chat lõi).
 */
export const DEFAULT_NOTIFICATION_WITHDRAWALS: readonly NotificationWithdrawalRule[] = [
  {
    eventType: 'core.chat.message.recalled',
    version: 1,
    module: 'chat',
    sourceType: 'core_chat_message',
    messageId: (payload) =>
      typeof payload.messageId === 'string' && payload.messageId.trim() ? payload.messageId.trim() : undefined,
    // Thu hồi cũng là xoá: thông báo "nhắc đến bạn" của tin biến khỏi chuông, không để lại dòng "đã thu hồi".
    // Thông báo gộp còn tin nhắc khác thì ở lại với chữ trung tính (không còn chữ của tin đã thu hồi).
    remove: true,
    title: 'Bạn được nhắc đến trong chat nội bộ',
    body: 'Có tin nhắn nhắc đến bạn.',
  },
  {
    // Tin trong trao đổi công việc/dự án bị xoá (xoá là xoá luôn): thông báo "bạn được nhắc" và "có tin mới" của tin đó biến mất.
    // Thông báo gộp còn tin khác thì ở lại, không còn chữ của tin đã xoá.
    eventType: 'workspace.chat-message.deleted',
    version: 1,
    module: 'workspace',
    sourceType: 'workspace_chat_message',
    remove: true,
    messageId: (payload) =>
      typeof payload.messageId === 'string' && payload.messageId.trim() ? payload.messageId.trim() : undefined,
    title: 'Trao đổi',
    body: 'Có tin nhắn trong một trao đổi.',
  },
  {
    // Trao đổi của hồ sơ quy trình bị xoá: thông báo "bạn được nhắc" của trao đổi đó biến mất.
    eventType: 'procedure.comment.deleted',
    version: 1,
    module: 'procedure',
    sourceType: 'procedure_comment',
    remove: true,
    messageId: (payload) =>
      typeof payload.commentId === 'string' && payload.commentId.trim() ? payload.commentId.trim() : undefined,
    title: 'Trao đổi trong hồ sơ quy trình',
    body: 'Có trao đổi trong một hồ sơ quy trình.',
  },
  {
    // Bài Mạng nội bộ bị xoá (tác giả hoặc người kiểm duyệt gỡ): thông báo bài mới / thông báo công ty của bài đó không
    // còn hiện tiêu đề, đoạn trích. Sự kiện sửa, ghim bài cùng loại thì bỏ qua (`when`).
    eventType: 'social.post.changed',
    version: 1,
    module: 'social',
    sourceType: 'social_post',
    when: (payload) => payload.change === 'deleted',
    messageId: (payload) =>
      typeof payload.postId === 'string' && payload.postId.trim() ? payload.postId.trim() : undefined,
    title: 'Bài viết đã bị gỡ',
    body: 'Bài viết này đã bị xoá khỏi Mạng nội bộ.',
  },
  {
    // Lịch bị huỷ cả chuỗi: thông báo mời, nhắc giờ, cập nhật, phản hồi của lịch đó không còn hiện tiêu đề, giờ.
    // Chính sự kiện huỷ vẫn tạo thông báo "Lịch đã bị huỷ" (`alsoNotify`). Huỷ một buổi của lịch lặp thì giữ nguyên.
    eventType: 'core.calendar-event.cancelled',
    version: 1,
    module: 'calendar',
    sourceType: CALENDAR_SOURCE_TYPE,
    alsoNotify: true,
    when: calendarCancelsWholeEvent,
    messageId: (payload) =>
      typeof payload.eventId === 'string' && payload.eventId.trim() ? payload.eventId.trim() : undefined,
    title: 'Lịch đã bị huỷ',
    body: 'Lịch này đã bị huỷ.',
  },
];

/** Trạng thái đơn HRM coi là đã xử lý xong: không còn ai phải duyệt (đơn đã duyệt rồi nhận thêm trạng thái giải ngân/thu hồi sau đó). */
const HRM_REQUEST_CLOSED = new Set(['APPROVED', 'REJECTED', 'CANCELLED']);

const stringField = (payload: Payload, key: string): string | undefined => {
  const value = payload[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
};

/** Một nhóm thông báo của bản ghi có id ở trường `key` của payload; thiếu id thì không có gì để xoá. */
function resolveEntity(
  payload: Payload,
  entity: string,
  key: string,
  options?: Pick<NotificationResolution, 'kinds' | 'keepCurrentEvent'>,
): readonly NotificationResolution[] {
  const entityId = stringField(payload, key);
  return entityId ? [{ entity, entityId, ...options }] : [];
}

/** Như `resolveEntity` nhưng chỉ cho những người trong `payload.userIds` (đã làm xong phần mình). */
function resolveEntityFor(
  payload: Payload,
  entity: string,
  key: string,
  options?: Pick<NotificationResolution, 'kinds'>,
): readonly NotificationResolution[] {
  const raw = payload['userIds'];
  const userIds = Array.isArray(raw) ? raw.filter((value): value is string => typeof value === 'string' && value.trim() !== '') : [];
  if (userIds.length === 0) return [];
  return resolveEntity(payload, entity, key, options).map((group) => ({ ...group, userIds }));
}

/**
 * Việc xong thì thông báo "cần xử lý" của nó biến khỏi chuông của MỌI người nhận. Người dùng có thể xử lý đơn, hồ sơ, công việc
 * mà không mở thông báo (mở thẳng trang, người duyệt khác xử lý thay), nên thông báo cũ để lại sẽ gây nhầm và trùng. Chỉ xoá
 * thông báo đã gắn dấu `pendingAction` (nhận việc, đến lượt xử lý, cần duyệt, nhắc hạn); thông báo KẾT QUẢ cho người nộp
 * ("Đơn của bạn đã được duyệt", "Hồ sơ đã hoàn tất", "Công việc đã hoàn thành") không gắn dấu nên được giữ.
 */
export const DEFAULT_NOTIFICATION_RESOLUTIONS: readonly NotificationResolutionRule[] = [
  {
    // Đơn HRM duyệt trực tiếp đã duyệt, từ chối hoặc huỷ (bởi bất kỳ ai, qua bất kỳ đường nào): người duyệt khác cùng được giao
    // không còn đơn để duyệt. Đơn quay về chờ duyệt (hủy phê duyệt) lại có `hrm.approval.requested` mới.
    eventType: 'hrm.request.status-changed',
    version: 1,
    module: 'hrm',
    when: (payload) => HRM_REQUEST_CLOSED.has(text(payload, 'status', '')),
    resolutions: (payload) => resolveEntity(payload, HRM_REQUEST_ENTITY, 'requestId'),
  },
  {
    // Đơn cần tất cả cùng duyệt: người này đã duyệt phần mình, đơn còn chờ người khác. Chỉ xoá thông báo của chính họ.
    eventType: 'hrm.approval.part-done',
    version: 1,
    module: 'hrm',
    resolutions: (payload) => resolveEntityFor(payload, HRM_REQUEST_ENTITY, 'requestId', { kinds: ['approval'] }),
  },
  {
    // Phiếu thu, chi, chuyển tiền đã được xử lý (duyệt, từ chối, huỷ, đảo sổ): người duyệt khác không còn phiếu để duyệt.
    eventType: 'finance.voucher.status-changed',
    version: 1,
    module: 'finance',
    resolutions: (payload) => resolveEntity(payload, FINANCE_VOUCHER_ENTITY, 'voucherId', { kinds: ['approval'] }),
  },
  {
    // Bước quy trình cần nhiều người: người này đã duyệt / xác nhận phần mình, bước còn chờ người khác. Chỉ xoá của chính họ.
    eventType: 'procedure.step.acted',
    version: 1,
    module: 'procedure',
    resolutions: (payload) => resolveEntityFor(payload, PROCEDURE_INSTANCE_ENTITY, 'instanceId', { kinds: ['assignment', 'sla'] }),
  },
  {
    // Hồ sơ kết thúc (hoàn tất, từ chối, huỷ, xoá, huỷ hiệu lực): mọi thông báo đến lượt, đầu việc, nhắc hạn của hồ sơ.
    eventType: 'procedure.instance.completed',
    version: 1,
    module: 'procedure',
    resolutions: (payload) => resolveEntity(payload, PROCEDURE_INSTANCE_ENTITY, 'instanceId'),
  },
  {
    // Hồ sơ sang lượt mới (bước kế, vai kế, bị trả lại): việc của lượt trước đã xong. Giữ thông báo của chính lượt mới.
    eventType: 'procedure.assignment.created',
    version: 1,
    module: 'procedure',
    resolutions: (payload) =>
      resolveEntity(payload, PROCEDURE_INSTANCE_ENTITY, 'instanceId', { keepCurrentEvent: true }),
  },
  {
    eventType: 'workspace.work-item.completed',
    version: 1,
    module: 'workspace',
    resolutions: (payload) => resolveEntity(payload, WORK_ITEM_ENTITY, 'workItemId'),
  },
  {
    eventType: 'workspace.work-item.cancelled',
    version: 1,
    module: 'workspace',
    resolutions: (payload) => resolveEntity(payload, WORK_ITEM_ENTITY, 'workItemId'),
  },
  {
    eventType: 'workspace.work_item.reversed',
    version: 1,
    module: 'workspace',
    resolutions: (payload) => resolveEntity(payload, WORK_ITEM_ENTITY, 'workItemId'),
  },
  {
    // Việc giao lẻ gửi duyệt: người thực hiện đã làm phần mình (hết "nhận việc", "làm lại"), việc chuyển sang người duyệt.
    eventType: 'workspace.standalone-task.review-requested',
    version: 1,
    module: 'workspace',
    resolutions: (payload) => resolveEntity(payload, TASK_ENTITY, 'taskId', { keepCurrentEvent: true }),
  },
  {
    // Việc bị trả lại: người duyệt xong phần duyệt; người thực hiện phải làm lại (thông báo mới của chính sự kiện này).
    eventType: 'workspace.standalone-task.returned',
    version: 1,
    module: 'workspace',
    resolutions: (payload) => resolveEntity(payload, TASK_ENTITY, 'taskId', { keepCurrentEvent: true }),
  },
  ...(['completed', 'cancelled', 'reversed'] as const).map(
    (kind): NotificationResolutionRule => ({
      eventType: `workspace.standalone-task.${kind}`,
      version: 1,
      module: 'workspace',
      resolutions: (payload) => resolveEntity(payload, TASK_ENTITY, 'taskId'),
    }),
  ),
];

/**
 * Danh mục loại thông báo hệ thống có thể phát (module + loại + độ ưu tiên, không trùng), sắp theo module rồi loại. Màn tuỳ chọn của
 * người dùng dùng để liệt kê đủ mọi loại, kể cả loại chưa từng nhận.
 */
/**
 * Nhóm thông báo CHỈ ĐẨY (không sinh từ sự kiện nên không có chính sách): vẫn hiện ở màn tuỳ chọn để người dùng tắt được.
 * - `app:update` "Cập nhật ứng dụng": worker đẩy FCM "Đã có SVN ERP x.y.z" khi có bản app mới (docs/mobile-app-version.md), mặc định bật;
 *   tắt (toast_enabled = false) thì không gửi cho người đó.
 */
export const PUSH_ONLY_NOTIFICATION_PREFERENCES: readonly {
  readonly module: NotificationPolicy['module'];
  readonly category: string;
  readonly priority: NotificationPolicy['priority'];
}[] = [{ module: 'app', category: 'update', priority: 'informational' }];

export function notificationPreferenceCatalog(
  policies: readonly NotificationPolicy[] = DEFAULT_NOTIFICATION_POLICIES,
  pushOnly: typeof PUSH_ONLY_NOTIFICATION_PREFERENCES = PUSH_ONLY_NOTIFICATION_PREFERENCES,
): readonly { readonly module: NotificationPolicy['module']; readonly category: string; readonly priority: NotificationPolicy['priority'] }[] {
  const seen = new Map<string, { module: NotificationPolicy['module']; category: string; priority: NotificationPolicy['priority'] }>();
  for (const policy of [...policies, ...pushOnly]) {
    const key = `${policy.module}:${policy.category}`;
    const existing = seen.get(key);
    // Cùng loại có nhiều sự kiện: lấy độ ưu tiên NGHIÊM NGẶT nhất (bắt buộc > cần xử lý > thông tin) để không hứa cho tắt thứ không tắt được.
    const rank = { required: 0, actionable: 1, informational: 2 } as const;
    if (!existing || rank[policy.priority] < rank[existing.priority]) {
      seen.set(key, { module: policy.module, category: policy.category, priority: policy.priority });
    }
  }
  return [...seen.values()].sort((a, b) => `${a.module}:${a.category}`.localeCompare(`${b.module}:${b.category}`));
}
