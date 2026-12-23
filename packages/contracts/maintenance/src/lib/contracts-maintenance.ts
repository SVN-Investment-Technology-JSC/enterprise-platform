// Asset and JobPlan types moved to contracts-inventory.
// This module now focuses on scheduling and occurrence management.

/**
 * Năm tần suất dựng sẵn.
 *
 * Đây là giá trị MẶC ĐỊNH, không còn là danh sách đóng: admin thêm/xoá tần suất
 * trong cấu hình module (`catalog.frequency`). Giữ mảng này vì lịch bảo trì đang
 * chạy lưu đúng các mã này, và vì màn hình cần thứ tự hiển thị mặc định.
 */
export const MAINTENANCE_FREQUENCIES = [
  'day',
  'week',
  'month',
  'quarter',
  'year',
] as const;

/**
 * Mã tần suất. Là chuỗi tự do chứ không phải union, vì admin định nghĩa thêm
 * được — đóng cứng danh sách trong code sẽ khiến mọi tần suất tự thêm bị coi là
 * sai kiểu. Danh sách hợp lệ nằm trong `catalog.frequency` của cấu hình module.
 */
export type MaintenanceFrequency = string;
export type MaintenanceScheduleStatus = 'draft' | 'active' | 'paused';
/**
 * Mức ưu tiên. `Emergency` ("Khẩn cấp", migration bảo trì 0013) chỉ dành cho SỰ CỐ (phiếu đột xuất, thường từ chat khách hàng);
 * lịch định kỳ chỉ dùng ba mức còn lại (`MAINTENANCE_SCHEDULE_PRIORITIES`).
 */
export type MaintenancePriority = 'Emergency' | 'High' | 'Normal' | 'Low';

/** Mọi mức, gấp nhất trước (thứ tự hiển thị chip "Mức độ" và sắp xếp). */
export const MAINTENANCE_PRIORITIES: readonly MaintenancePriority[] = ['Emergency', 'High', 'Normal', 'Low'];
/** Mức của lịch định kỳ: không có Khẩn cấp. */
export const MAINTENANCE_SCHEDULE_PRIORITIES: readonly MaintenancePriority[] = ['High', 'Normal', 'Low'];

export const MAINTENANCE_PRIORITY_LABEL: Readonly<Record<MaintenancePriority, string>> = {
  Emergency: 'Khẩn cấp',
  High: 'Cao',
  Normal: 'Thường',
  Low: 'Thấp',
};

/** Thứ tự gấp: nhỏ là gấp hơn (Khẩn cấp 0 … Thấp 3). Giá trị lạ xếp như Thường. */
export const MAINTENANCE_PRIORITY_RANK: Readonly<Record<MaintenancePriority, number>> = { Emergency: 0, High: 1, Normal: 2, Low: 3 };

export function isMaintenancePriority(value: unknown): value is MaintenancePriority {
  return typeof value === 'string' && (MAINTENANCE_PRIORITIES as readonly string[]).includes(value);
}

/** So sánh để sắp xếp: gấp trước. */
export function compareMaintenancePriority(left: string, right: string): number {
  const rank = (value: string) => MAINTENANCE_PRIORITY_RANK[value as MaintenancePriority] ?? MAINTENANCE_PRIORITY_RANK.Normal;
  return rank(left) - rank(right);
}

// ---------------------------------------------------------------- SLA sự cố

/** Thời hạn của một mức: phản hồi (có người nhận / tới hiện trường) và xử lý xong, tính bằng phút từ lúc ghi nhận. */
export interface MaintenanceSlaTarget {
  readonly responseMinutes: number;
  readonly resolveMinutes: number;
}

/** Cấu hình SLA sự cố theo mức (khoá cài đặt `incident.sla`, quản trị Bảo trì chỉnh ở Cài đặt). */
export interface MaintenanceIncidentSlaPolicy {
  readonly enabled: boolean;
  readonly byPriority: Readonly<Record<MaintenancePriority, MaintenanceSlaTarget>>;
}

/** Mặc định (mẫu "SLA phản hồi 30 phút · Hạn xử lý 4 giờ" cho Khẩn cấp). */
export const DEFAULT_MAINTENANCE_INCIDENT_SLA: MaintenanceIncidentSlaPolicy = {
  enabled: true,
  byPriority: {
    Emergency: { responseMinutes: 30, resolveMinutes: 4 * 60 },
    High: { responseMinutes: 60, resolveMinutes: 8 * 60 },
    Normal: { responseMinutes: 4 * 60, resolveMinutes: 24 * 60 },
    Low: { responseMinutes: 8 * 60, resolveMinutes: 72 * 60 },
  },
};

/** Trần một thời hạn SLA (phút): 90 ngày. */
export const MAINTENANCE_SLA_MAX_MINUTES = 90 * 24 * 60;

/** Chuẩn hoá cấu hình SLA đọc từ DB / gửi lên: mức thiếu hoặc sai lấy mặc định; xử lý không ngắn hơn phản hồi. */
export function normalizeIncidentSlaPolicy(value: unknown): MaintenanceIncidentSlaPolicy {
  const raw = (typeof value === 'object' && value !== null ? value : {}) as { enabled?: unknown; byPriority?: unknown };
  const by = (typeof raw.byPriority === 'object' && raw.byPriority !== null ? raw.byPriority : {}) as Record<string, unknown>;
  const minutes = (input: unknown, fallback: number): number => {
    const n = Math.round(Number(input));
    return Number.isFinite(n) && n >= 1 && n <= MAINTENANCE_SLA_MAX_MINUTES ? n : fallback;
  };
  const byPriority = {} as Record<MaintenancePriority, MaintenanceSlaTarget>;
  for (const priority of MAINTENANCE_PRIORITIES) {
    const fallback = DEFAULT_MAINTENANCE_INCIDENT_SLA.byPriority[priority];
    const entry = (typeof by[priority] === 'object' && by[priority] !== null ? by[priority] : {}) as Partial<MaintenanceSlaTarget>;
    const responseMinutes = minutes(entry.responseMinutes, fallback.responseMinutes);
    byPriority[priority] = { responseMinutes, resolveMinutes: Math.max(responseMinutes, minutes(entry.resolveMinutes, fallback.resolveMinutes)) };
  }
  return { enabled: raw.enabled !== false, byPriority };
}

/** Hạn phản hồi và hạn xử lý của một sự cố ghi nhận lúc `from` (ISO). `override` (nhập ở form) thắng cấu hình. */
export function incidentSlaDue(
  from: Date,
  priority: MaintenancePriority,
  policy: MaintenanceIncidentSlaPolicy,
  override?: Partial<MaintenanceSlaTarget>,
): { readonly responseDueAt: string; readonly resolveDueAt: string } | null {
  const base = policy.byPriority[priority] ?? DEFAULT_MAINTENANCE_INCIDENT_SLA.byPriority[priority];
  const pick = (value: unknown, fallback: number) => {
    const n = Math.round(Number(value));
    return Number.isFinite(n) && n >= 1 && n <= MAINTENANCE_SLA_MAX_MINUTES ? n : fallback;
  };
  const hasOverride = override?.responseMinutes !== undefined || override?.resolveMinutes !== undefined;
  if (!policy.enabled && !hasOverride) return null;
  const response = pick(override?.responseMinutes, base.responseMinutes);
  const resolve = Math.max(response, pick(override?.resolveMinutes, base.resolveMinutes));
  return {
    responseDueAt: new Date(from.getTime() + response * 60_000).toISOString(),
    resolveDueAt: new Date(from.getTime() + resolve * 60_000).toISOString(),
  };
}

/** "30 phút", "4 giờ", "1 giờ 30 phút", "3 ngày". */
export function formatSlaMinutes(total: number): string {
  const m = Math.max(0, Math.round(total));
  if (m < 60) return `${m} phút`;
  if (m % (24 * 60) === 0) return `${m / (24 * 60)} ngày`;
  const hours = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${hours} giờ ${rest} phút` : `${hours} giờ`;
}

/** Dòng như mẫu: "30 phút · Hạn xử lý 4 giờ". */
export function formatSlaTarget(target: MaintenanceSlaTarget): string {
  return `${formatSlaMinutes(target.responseMinutes)} · Hạn xử lý ${formatSlaMinutes(target.resolveMinutes)}`;
}

export interface MaintenanceSchedule {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly assetCode: string;
  readonly procedureDefinitionId?: string;
  readonly procedureDefinitionCode?: string;
  readonly procedureDefinitionName?: string;
  readonly frequency: MaintenanceFrequency;
  readonly priority: MaintenancePriority;
  readonly status: MaintenanceScheduleStatus;
  /**
   * Vì sao lịch đang tạm dừng. `ASSET_DISPOSED`: Kho đã thanh lý thiết bị nên lịch tự dừng (không sinh phiếu nữa);
   * `ASSET_RESTORED`: thiết bị đã được khôi phục sau thanh lý, lịch vẫn dừng cho tới khi người dùng bật lại bằng tay.
   */
  readonly pausedReason?:
    | 'MANUAL'
    | 'PROCEDURE_ENTITLEMENT_DISABLED'
    | 'PROCEDURE_DEFINITION_UNAVAILABLE'
    | 'ASSET_DISPOSED'
    | 'ASSET_RESTORED';
  readonly startDate: string;
  readonly timezone: string;
  readonly nextDueAt?: string;
  /** Người phụ trách; phiếu định kỳ sinh ra từ lịch này được giao cho người đó. */
  readonly assigneeId?: string;
  readonly assigneeName?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type MaintenanceOccurrenceStatus =
  | 'planned'
  | 'in_progress'
  | 'dispatch_pending'
  | 'generated'
  | 'completed'
  | 'failed'
  /** Chỉ có trong ràng buộc DB và kiểu này; hiện chưa có luồng nào đặt trạng thái 'blocked'. */
  | 'blocked';

/** Tên trạng thái cho người dùng; "failed" luôn là lỗi tạo phiếu bên Quy trình (không phải việc bảo trì thất bại). */
export const OCCURRENCE_STATUS_LABEL: Readonly<Record<MaintenanceOccurrenceStatus, string>> = {
  planned: 'Đã lên lịch',
  dispatch_pending: 'Chờ tạo phiếu',
  generated: 'Đã tạo phiếu',
  in_progress: 'Đang xử lý',
  blocked: 'Bị chặn',
  failed: 'Lỗi tạo phiếu',
  completed: 'Hoàn thành',
};

/** Định kỳ do lịch sinh ra; sự cố do người dùng ghi nhận đột xuất. */
export type MaintenanceOccurrenceKind = 'preventive' | 'incident';

export const OCCURRENCE_KIND_LABEL: Readonly<Record<MaintenanceOccurrenceKind, string>> = {
  preventive: 'Định kỳ',
  incident: 'Sự cố',
};

export interface MaintenanceOccurrence {
  readonly id: string;
  readonly kind: MaintenanceOccurrenceKind;
  /** Mã hiển thị của sự cố, ví dụ INC-2026-0042. Định kỳ không có. */
  readonly code?: string;
  /** Sự cố không có lịch cha nên hai trường này rỗng. */
  readonly scheduleId?: string;
  readonly scheduleTitle?: string;
  readonly title: string;
  readonly description?: string;
  readonly assetCode: string;
  /** Resolved from Inventory when available; Maintenance only stores assetCode. */
  readonly assetName?: string;
  readonly dueAt: string;
  readonly priority: MaintenancePriority;
  readonly status: MaintenanceOccurrenceStatus;
  readonly procedureInstanceId?: string;
  readonly procedureInstanceCode?: string;
  readonly failureReason?: string;
  readonly idempotencyKey?: string;
  readonly assigneeId?: string;
  readonly assigneeName?: string;
  readonly completionNote?: string;
  readonly completedBy?: string;
  readonly completedByName?: string;
  readonly createdBy?: string;
  readonly createdByName?: string;
  readonly createdAt: string;
  readonly completedAt?: string;
  /**
   * Bản chiếu từ hồ sơ Quy trình (Bảo trì tự giữ, cập nhật theo sự kiện của Quy trình; không đọc DB của Quy trình).
   * Chỉ có ở phiếu gắn quy trình.
   */
  readonly procedure?: OccurrenceProcedureSummary;
  /** Cách phiếu được đóng: `procedure` do hồ sơ Quy trình hoàn thành, `manual` đóng tay (phiếu không gắn quy trình), `override` quản trị đóng tay có lý do. */
  readonly completionMode?: 'procedure' | 'manual' | 'override';
  /** Khách hàng CRM của sự cố (sự cố tạo từ chat khách, migration bảo trì 0013). */
  readonly crmCustomerId?: string;
  /** Sự cố tạo từ SVN Connect: chat phiếu (nhóm) và tin gốc của khách. */
  readonly connect?: { readonly conversationId: string; readonly messageId?: string };
  /** Hạn SLA (ISO): phản hồi và xử lý xong. */
  readonly slaResponseDueAt?: string;
  readonly slaResolveDueAt?: string;
  /** Người xử lý báo đã tới hiện trường ("check-in"). */
  readonly checkedInAt?: string;
  readonly checkInNote?: string;
  /** Khách nghiệm thu sau khi hoàn thành: đạt / chưa đạt (chưa đạt thì phiếu mở lại). */
  readonly acceptance?: MaintenanceIncidentAcceptance;
}

export interface MaintenanceIncidentAcceptance {
  readonly decision: 'accepted' | 'rejected';
  readonly note?: string;
  readonly byName?: string;
  readonly at: string;
}

/** `POST occurrences/:id/check-in`: người xử lý báo đã tới hiện trường (chỉ người được giao hoặc quản trị Bảo trì). */
export interface CheckInMaintenanceOccurrenceRequest {
  /** Nơi check-in ("Line B"), tuỳ chọn, tối đa 200 ký tự. */
  readonly note?: string;
}

/**
 * `POST internal/occurrences/:id/acceptance` (dịch vụ gọi dịch vụ, `x-service-token`): khách nghiệm thu qua thẻ trong chat Connect.
 * `rejected` (Chưa đạt) mở lại phiếu đã hoàn thành, bắt buộc `note`. Chỉ phiếu sự cố đã hoàn thành.
 */
export interface MaintenanceAcceptanceRequest {
  readonly decision: 'accepted' | 'rejected';
  readonly note?: string;
  /** Tên khách bấm nút (ghi lịch sử). */
  readonly byName?: string;
}

/** `GET occurrences/incident-options`: dữ liệu cho form sự cố từ chat (thiết bị, tải việc của người xử lý, SLA mặc định). */
export interface MaintenanceIncidentOptions {
  readonly assets: readonly { readonly code: string; readonly name: string }[];
  /** Sai khi chưa đọc được Kho: form vẫn cho gõ tên thiết bị tự do. */
  readonly assetDirectoryAvailable: boolean;
  /** Số phiếu CHƯA đóng của từng người (người không có phiếu mở nào là "đang rảnh"). */
  readonly openByAssignee: readonly { readonly userId: string; readonly open: number }[];
  readonly sla: MaintenanceIncidentSlaPolicy;
}

/** Tóm tắt hồ sơ Quy trình của phiếu, đủ để hiện trên danh sách mà không gọi sang Quy trình. */
export interface OccurrenceProcedureSummary {
  /** Lần gửi sang Quy trình: 1 là lần đầu, tăng khi gửi lại sau khi bị từ chối. */
  readonly attempt: number;
  readonly instanceId: string;
  readonly instanceCode: string;
  readonly status: 'running' | 'completed' | 'rejected' | 'cancelled' | 'reversed';
  readonly currentStepName?: string;
  /** Người/đơn vị/chức danh đang được giao ở bước hiện tại. */
  readonly currentAssigneeLabel?: string;
  /** Số bước đã xong / tổng (tổng chỉ là ước lượng khi quy trình có rẽ nhánh). */
  readonly stepsDone?: number;
  readonly stepsTotal?: number;
  /** Đầu việc (checklist) của thiết bị: số đã xong / tổng. */
  readonly checklistDone?: number;
  readonly checklistTotal?: number;
  /** Lý do khi hồ sơ bị từ chối hoặc huỷ. */
  readonly rejectionReason?: string;
  readonly updatedAt: string;
}

/** Một bước của hồ sơ Quy trình, theo hợp đồng của chính Bảo trì (không dùng kiểu của Quy trình). */
export interface OccurrenceProcedureStep {
  readonly id: string;
  readonly name: string;
  readonly order: number;
  readonly status: 'pending' | 'ready' | 'in_progress' | 'completed' | 'rejected' | 'cancelled' | 'skipped';
  /** Vai/chức danh phụ trách bước ("Thực hiện", "Quản lý xác nhận"...). */
  readonly roleTitle?: string;
  readonly assigneeLabel?: string;
  readonly completedAt?: string;
  readonly completedByName?: string;
  readonly slaDueAt?: string;
}

/** Trạng thái một đầu việc con bên Quy trình: chưa làm, đang làm, xong, đã huỷ. */
export type OccurrenceChecklistStatus = 'open' | 'in_progress' | 'completed' | 'cancelled';

/**
 * Đầu việc con của hồ sơ Quy trình (người phụ trách bước Thực hiện phân rã và giao từng người). Bảo trì CHỈ ĐỌC để biết ai
 * làm gì, ra sao, lúc nào; việc giao và tích xong vẫn ở Quy trình. Mọi trường sau `doneByName` đều tuỳ chọn vì Quy
 * trình bản cũ không trả.
 */
export interface OccurrenceChecklistItem {
  readonly id: string;
  readonly title: string;
  readonly done: boolean;
  readonly doneAt?: string;
  readonly doneByName?: string;
  /** Thiếu thì suy từ `done`. Việc đã huỷ (`cancelled`) vẫn có mặt nhưng không tính vào x/y. */
  readonly status?: OccurrenceChecklistStatus;
  readonly assigneeId?: string;
  readonly assigneeName?: string;
  /** Tỷ trọng khối lượng, đơn vị %. */
  readonly weight?: number;
  readonly dueAt?: string;
  /** Bước của hồ sơ mà đầu việc thuộc về (bước Thực hiện). */
  readonly stepName?: string;
  readonly assignedByName?: string;
  /** Số tệp minh chứng đính kèm đầu việc. */
  readonly evidenceCount?: number;
}

/** `GET occurrences/:id/procedure`: tiến độ đầy đủ đọc trực tiếp từ Quy trình khi mở chi tiết phiếu. */
export interface OccurrenceProcedureProgress {
  readonly summary: OccurrenceProcedureSummary;
  readonly steps: readonly OccurrenceProcedureStep[];
  /** Quy trình có rẽ nhánh nên tổng số bước chỉ là ước lượng. */
  readonly stepsEstimated?: boolean;
  readonly checklist: readonly OccurrenceChecklistItem[];
  /**
   * Thiết bị có `count` đầu việc mẫu nhưng người phụ trách bước `stepName` CHƯA "Lưu phân rã" bên Quy trình, nên chưa có
   * đầu việc nào để giao. Chỉ có khi Quy trình báo; giao diện chỉ cảnh báo khi `checklist` còn rỗng.
   */
  readonly plannedTasks?: { readonly stepName: string; readonly count: number };
  readonly rejection?: {
    readonly reason: string;
    readonly byName?: string;
    readonly at?: string;
    readonly stepName?: string;
  };
  /** `live`: vừa đọc từ Quy trình; `projection`: Quy trình không trả lời, đây là bản đã lưu lần cuối. */
  readonly source: 'live' | 'projection';
  readonly fetchedAt: string;
}

export const OCCURRENCE_EVENT_TYPES = [
  'created',
  'assigned',
  'dispatched',
  'dispatch_failed',
  'procedure_step_changed',
  'procedure_completed',
  'procedure_rejected',
  'procedure_cancelled',
  'procedure_reversed',
  'resubmitted',
  'reopened',
  // Mốc chỉ đọc dựng từ tiến độ hồ sơ Quy trình (đầu việc con xong); không ghi vào bảng lịch sử.
  'task_completed',
  'completed',
  'completion_blocked',
  'attachment_added',
  'attachment_removed',
  'note',
  // Sự cố từ chat khách (0013): người xử lý tới hiện trường; khách nghiệm thu đạt / chưa đạt.
  'checked_in',
  'accepted',
  'acceptance_rejected',
] as const;
export type OccurrenceEventType = (typeof OCCURRENCE_EVENT_TYPES)[number];

/** Một dòng lịch sử của phiếu: ai làm gì lúc nào. Chỉ thêm, không sửa, không xoá. */
export interface OccurrenceEvent {
  readonly id: string;
  readonly occurrenceId: string;
  readonly at: string;
  readonly type: OccurrenceEventType;
  /** Người thực hiện; rỗng khi do hệ thống hoặc do sự kiện của Quy trình. */
  readonly actorId?: string;
  readonly actorName?: string;
  /** Một câu cho người đọc ("Quản lý Nguyễn A từ chối: thiếu biên bản đo"). */
  readonly summary: string;
  readonly detail?: Readonly<Record<string, unknown>>;
}

/** `POST occurrences/:id/resubmit`: gửi lại quy trình sau khi hồ sơ bị từ chối hoặc huỷ (lần duyệt kế tiếp). */
export interface ResubmitMaintenanceOccurrenceRequest {
  /** Việc đã sửa/bổ sung để người duyệt biết; bắt buộc. */
  readonly note: string;
}

export interface MaintenanceHistoryFilter {
  readonly assetCode?: string;
  readonly kind?: MaintenanceOccurrenceKind;
  readonly status?: MaintenanceOccurrenceStatus;
  readonly from?: string;
  readonly to?: string;
  /**
   * Tìm trên máy chủ theo tiêu đề, mã sự cố, mã thiết bị, mã hồ sơ Quy trình, người phụ trách (không phân biệt hoa
   * thường, ký tự `%` `_` `\` được hiểu nguyên văn). Cắt khoảng trắng hai đầu, tối đa 100 ký tự; kết hợp AND với các bộ lọc khác.
   */
  readonly q?: string;
  readonly limit?: number;
  /** Con trỏ keyset dạng `<dueAt>|<id>`; ổn định hơn OFFSET khi dữ liệu đang thay đổi. */
  readonly cursor?: string;
}

export interface MaintenanceHistoryPage {
  readonly items: readonly MaintenanceOccurrence[];
  readonly nextCursor?: string;
  readonly stats: {
    readonly total: number;
    readonly completed: number;
    /** Tỷ lệ hoàn thành không trễ hạn, 0–100. */
    readonly onTimeRate: number;
  };
}

export interface CreateMaintenanceIncidentRequest {
  readonly assetCode: string;
  readonly title: string;
  readonly description?: string;
  readonly priority?: MaintenancePriority;
  /** Chọn quy trình để tự mở workorder xử lý. Bỏ trống thì chỉ ghi nhận. */
  readonly procedureDefinitionId?: string;
  readonly assigneeId?: string;
  readonly assigneeName?: string;
  /**
   * Thời điểm sự cố xảy ra (ISO). Bỏ trống là lúc ghi nhận. Không được ở tương lai (đồng hồ lệch tới 5 phút thì tính là
   * lúc ghi nhận) và không quá 90 ngày trước, nếu không máy chủ trả 400; hạn của phiếu sự cố chính là mốc này.
   */
  readonly occurredAt?: string;
  /** Phương tiện đi hiện trường; xe công ty được giữ chỗ trên Lịch xe của HRM. */
  readonly transport?: MaintenanceTransportInput;
  /** Khách hàng CRM (sự cố từ chat khách). */
  readonly crmCustomerId?: string;
  /** Sự cố tạo từ SVN Connect: chat phiếu và tin gốc (để mở lại đúng đoạn chat). */
  readonly connect?: { readonly conversationId: string; readonly messageId?: string };
  /**
   * Thiết bị của KHÁCH không có trong Kho của mình (gõ tự do ở form chat): bỏ qua kiểm mã thiết bị trong Kho.
   * Chỉ nhận khi có `crmCustomerId` hoặc `connect`.
   */
  readonly unlistedAsset?: boolean;
  /** Ghi đè SLA của mức đã chọn cho riêng phiếu này (phút); bỏ trống theo cấu hình `incident.sla`. */
  readonly slaResponseMinutes?: number;
  readonly slaResolveMinutes?: number;
}

// ---- Phương tiện di chuyển của phiếu sự cố (xe công ty đặt trên Lịch xe của HRM) ----

export type MaintenanceTransportMode = 'COMPANY_VEHICLE' | 'EXTERNAL';
/** NONE: tự sắp xếp · REQUESTED: đã gửi HRM · CONFIRMED: HRM đã giữ xe · CONFLICT: xe đã có người đặt trước. */
export type MaintenanceTransportStatus = 'NONE' | 'REQUESTED' | 'CONFIRMED' | 'CONFLICT';

export interface MaintenanceTransportInput {
  readonly mode: MaintenanceTransportMode;
  /** Phương tiện ngoài: taxi hoặc xe ngoài, máy bay, xe cá nhân... */
  readonly detail?: string | null;
  readonly vehicleId?: string;
  readonly driverId?: string;
  readonly startAt?: string;
  readonly endAt?: string;
  readonly destination?: string | null;
}

/** `PUT occurrences/:id/transport`; `transport: null` bỏ phương tiện và trả xe. */
export interface SetOccurrenceTransportRequest {
  readonly transport: MaintenanceTransportInput | null;
}

export interface MaintenanceTransport {
  readonly sourceId: string;
  readonly mode: MaintenanceTransportMode;
  readonly detail: string | null;
  readonly vehicleId: string | null;
  readonly driverId: string | null;
  readonly startAt: string | null;
  readonly endAt: string | null;
  readonly destination: string | null;
  readonly status: MaintenanceTransportStatus;
  /** Lý do khi `CONFLICT`. */
  readonly statusReason: string | null;
}

export interface MaintenanceFleetBusySlot {
  readonly startAt: string;
  readonly endAt: string;
  readonly sourceLabel: string | null;
}
export interface MaintenanceFleetAvailability {
  readonly vehicles: readonly {
    readonly id: string;
    readonly plateNo: string;
    readonly name: string;
    readonly seats: number;
    readonly busy: readonly MaintenanceFleetBusySlot[];
  }[];
  readonly drivers: readonly {
    readonly id: string;
    readonly employeeName: string | null;
    readonly busy: readonly MaintenanceFleetBusySlot[];
  }[];
}

/** `PATCH occurrences/:id/assignee`: giao hoặc đổi người phụ trách một phiếu chưa đóng; `assigneeId: null` là bỏ người. */
export interface AssignMaintenanceOccurrenceRequest {
  readonly assigneeId: string | null;
  readonly assigneeName?: string | null;
}

export interface CompleteMaintenanceOccurrenceRequest {
  /** Nội dung đã thực hiện; BẮT BUỘC khi người dùng đóng phiếu (rỗng thì 400). */
  readonly note?: string;
  /**
   * Chỉ quản trị: đóng tay phiếu gắn quy trình khi hồ sơ chưa hoàn thành (ví dụ Quy trình hỏng, hồ sơ kẹt). Phải kèm
   * `note` nêu lý do; ghi vào lịch sử phiếu. Phiếu gắn quy trình mà không có cờ này thì bị chặn (409).
   */
  readonly override?: boolean;
}

/** Phát từ Procedure khi một hồ sơ kết thúc, dù kết thúc theo cách nào. */
export interface ProcedureInstanceCompletedEventPayload {
  readonly instanceId: string;
  readonly instanceCode: string;
  readonly status: 'completed' | 'rejected' | 'cancelled';
  readonly sourceType?: string;
  readonly sourceId?: string;
  readonly completedAt?: string;
  /** Người thực hiện hành động kết thúc (người xác nhận xong, người từ chối hoặc huỷ). */
  readonly actorId?: string;
  readonly actorName?: string;
  /** Lý do khi từ chối hoặc huỷ; vắng khi hoàn thành. */
  readonly reason?: string;
  /** Bước bị từ chối/huỷ, hoặc bước cuối khi hoàn thành. */
  readonly finalStepName?: string;
}

export interface MaintenanceProcedureCatalogEntry {
  readonly definitionId: string;
  readonly code: string;
  readonly name: string;
  readonly versionNumber: number;
  readonly status: 'published' | 'archived';
  readonly synchronizedAt: string;
}

export interface MaintenanceDashboardMetrics {
  readonly activeSchedules: number;
  readonly upcomingOccurrences: number;
  readonly generatedOccurrences: number;
  readonly completedOccurrences: number;
  /** Sự cố chưa xử lý xong — con số cần nổi bật nhất trên dashboard. */
  readonly openIncidents: number;
}

export interface MaintenanceWorkspace {
  readonly tenantId: string;
  readonly actor: { readonly id: string; readonly name: string };
  readonly permissions: {
    readonly canManageSchedules: boolean;
    readonly canDeleteSchedules?: boolean;
    readonly canOverrideOccurrences?: boolean;
    readonly canDeleteAttachments?: boolean;
    readonly canManageOccurrences: boolean;
  };
  readonly schedules: readonly MaintenanceSchedule[];
  readonly occurrences: readonly MaintenanceOccurrence[];
  readonly procedureCatalog: readonly MaintenanceProcedureCatalogEntry[];
  readonly metrics: MaintenanceDashboardMetrics;
}

/** Read-only organization data exposed by Maintenance to its own web client. */
export interface MaintenanceOrganizationContext {
  readonly version: number;
  readonly source: string;
  readonly tenantId: string;
  readonly members: readonly { readonly userId: string; readonly displayName: string }[];
  readonly units: readonly { readonly id: string; readonly name: string }[];
}

export interface CreateMaintenanceScheduleRequest {
  readonly assetCode: string;
  readonly procedureDefinitionId?: string;
  readonly frequency: MaintenanceFrequency;
  readonly priority?: MaintenancePriority;
  /**
   * Ngày bắt đầu `YYYY-MM-DD`, cũng là ngày neo của nhịp (lịch tháng/quý/năm luôn rơi vào ngày này của tháng, tháng ngắn
   * thì lấy ngày cuối tháng). Ngày đã qua vẫn được lưu nguyên, nhưng hạn đầu tiên dời tới mốc chu kỳ sắp tới (không sinh bù).
   */
  readonly startDate: string;
  readonly timezone?: string;
  readonly activate?: boolean;
  readonly assigneeId?: string;
  readonly assigneeName?: string;
}

export interface UpdateMaintenanceScheduleRequest {
  readonly status?: MaintenanceScheduleStatus;
  readonly priority?: MaintenancePriority;
  readonly procedureDefinitionId?: string | null;
  /** `null` là bỏ người phụ trách; không có khoá này là giữ nguyên. */
  readonly assigneeId?: string | null;
  readonly assigneeName?: string | null;
}

/** Thiết bị lấy từ Kho; Bảo trì chỉ giữ mã, không sao chép cây tài sản. */
export interface MaintenanceMatrixAsset {
  readonly code: string;
  readonly name: string;
  readonly type: string;
  readonly parentCode?: string;
  readonly orgUnitId?: string;
  /**
   * Số đầu việc mặc định đang khai báo trong Kho.
   *
   * `undefined` nghĩa là KHÔNG ĐỌC ĐƯỢC từ Kho, khác hẳn `0` là đọc được và
   * thiết bị thật sự chưa khai báo đầu việc nào. Gộp hai trường hợp này lại thì
   * lúc Kho hỏng, mọi thiết bị đều hiện "0 đầu việc" và người dùng tưởng dữ liệu
   * bị mất.
   */
  readonly taskCount?: number;
}

export interface MaintenanceMatrixCell {
  readonly scheduleId: string;
  readonly status: MaintenanceScheduleStatus;
  readonly nextDueAt?: string;
}

export interface MaintenanceMatrixRow {
  readonly asset: MaintenanceMatrixAsset;
  /** Người phụ trách chung của các lịch của thiết bị này. */
  readonly assigneeId?: string;
  readonly assigneeName?: string;
  /**
   * Có lịch của thiết bị bị hệ thống tự tạm dừng: `PROCEDURE_DEFINITION_UNAVAILABLE` (quy trình đã ngừng dùng),
   * `PROCEDURE_ENTITLEMENT_DISABLED` (tenant chưa bật module Quy trình), `ASSET_DISPOSED` (Kho đã thanh lý thiết bị) hoặc
   * `ASSET_RESTORED` (thiết bị đã khôi phục, chờ bật lại lịch bằng tay). Để giao diện giải thích vì sao ô tick đang trống.
   */
  readonly pausedReason?:
    | 'PROCEDURE_DEFINITION_UNAVAILABLE'
    | 'PROCEDURE_ENTITLEMENT_DISABLED'
    | 'ASSET_DISPOSED'
    | 'ASSET_RESTORED';
  /** Chu kỳ đang bật; một thiết bị có thể có nhiều chu kỳ cùng lúc. */
  readonly cells: Readonly<Partial<Record<MaintenanceFrequency, MaintenanceMatrixCell>>>;
  readonly procedureDefinitionId?: string;
  readonly priority: MaintenancePriority;
}

export interface MaintenanceMatrix {
  /**
   * Thiết bị của Kho CHƯA có lịch nào (để thêm vào ma trận). Thiết bị đã có lịch nằm ở `rows`.
   */
  readonly availableAssets: readonly MaintenanceMatrixAsset[];
  readonly rows: readonly MaintenanceMatrixRow[];
  readonly procedureCatalog: readonly MaintenanceProcedureCatalogEntry[];
  /** Sai khi chưa nối được sang Kho: bảng vẫn hiện nhưng chỉ gồm thiết bị đã có lịch. */
  readonly assetDirectoryAvailable: boolean;
}

export interface SaveMaintenanceMatrixRequest {
  readonly entries: ReadonlyArray<{
    readonly assetCode: string;
    /**
     * Các tần suất đang bật của thiết bị. Tần suất ĐANG BẬT trong danh mục mà vắng mặt ở đây thì lịch bị tạm dừng; lịch
     * của tần suất đã tắt hoặc đã xoá khỏi danh mục giữ nguyên trạng thái (ma trận không hiện cột đó).
     */
    readonly frequencies: readonly MaintenanceFrequency[];
    /**
     * Ngày bắt đầu cho từng tần suất, dạng `YYYY-MM-DD` (sai định dạng thì 400).
     *
     * Thiếu thì server lấy hôm nay. Ngày đã qua không sinh phiếu bù: hạn dời tới mốc chu kỳ sắp tới, đúng nhịp từ ngày đã
     * chọn.
     *
     * Chỉ áp cho lịch MỚI tạo hoặc lịch được BẬT LẠI từ tạm dừng; lịch đang chạy giữ nguyên hạn của nó, nếu không mỗi
     * lần lưu ma trận là mọi lịch bị đẩy về cùng một ngày.
     */
    readonly startDates?: Readonly<Record<string, string>>;
    readonly procedureDefinitionId?: string;
    readonly priority?: MaintenancePriority;
    /** Người phụ trách cho mọi lịch của thiết bị; `null` là bỏ, không gửi là giữ nguyên. */
    readonly assigneeId?: string | null;
    readonly assigneeName?: string | null;
  }>;
}

export interface SaveMaintenanceMatrixResult {
  readonly created: number;
  readonly reactivated: number;
  readonly paused: number;
  readonly updated: number;
}

export const MAINTENANCE_PERMISSIONS = [
  'maintenance.access',
  'maintenance.schedule.view',
  'maintenance.schedule.manage',
  'maintenance.occurrence.view',
  'maintenance.occurrence.manage',
] as const;

export type MaintenancePermission =
  (typeof MAINTENANCE_PERMISSIONS)[number];

export interface ProcedureDefinitionPublishedEventPayload {
  readonly definitionId: string;
  readonly code: string;
  readonly name: string;
  readonly versionNumber: number;
}

export interface ProcedureStartRequestedEventPayload {
  readonly occurrenceId: string;
  readonly scheduleId: string;
  readonly definitionId: string;
  readonly definitionVersion: number;
  readonly title: string;
  readonly idempotencyKey: string;
  readonly equipment: {
    readonly id: string;
    readonly code: string;
    readonly name: string;
  };
}

export interface ProcedureInstanceStartedEventPayload {
  readonly occurrenceId: string;
  readonly scheduleId: string;
  readonly instanceId: string;
  readonly instanceCode: string;
}


// ---------------------------------------------------------------- Cấu hình module

/**
 * Khoá cấu hình của module Bảo trì.
 *
 * Union đóng, cùng lý do với Kho: bảng lưu là khoá–giá trị nên đây là lớp chặn
 * duy nhất giữ nó không trôi thành kho dữ liệu tự do.
 */
export const MAINTENANCE_SETTINGS_KEYS = [
  'dashboard.cards',
  'catalog.frequency',
  /** SLA sự cố theo mức ưu tiên (`MaintenanceIncidentSlaPolicy`). */
  'incident.sla',
] as const;

export type MaintenanceSettingsKey = (typeof MAINTENANCE_SETTINGS_KEYS)[number];

/** Danh sách id thẻ dashboard admin đã chọn. Thứ tự trong mảng là thứ tự hiển thị. */
export interface MaintenanceDashboardCardSelection {
  readonly cardIds: readonly string[];
}

/**
 * Một tần suất do admin định nghĩa.
 *
 * `intervalUnit` và `intervalCount` là phần thật sự quan trọng: ngày đến hạn kế
 * tiếp được tính từ hai trường này, nên đổi nhãn không ảnh hưởng lịch còn đổi
 * hai trường này thì có.
 */
export interface MaintenanceFrequencyOption {
  readonly code: string;
  readonly label: string;
  readonly intervalUnit: 'day' | 'week' | 'month' | 'year';
  readonly intervalCount: number;
  readonly sortOrder: number;
  readonly isActive: boolean;
}

export interface MaintenanceFrequencyCatalog {
  readonly options: readonly MaintenanceFrequencyOption[];
}

export interface MaintenanceSettings {
  readonly 'dashboard.cards': MaintenanceDashboardCardSelection;
  readonly 'catalog.frequency': MaintenanceFrequencyCatalog;
  readonly 'incident.sla': MaintenanceIncidentSlaPolicy;
}

export interface MaintenanceSettingsEntry<TValue> {
  readonly key: string;
  readonly value: TValue;
  readonly version: number;
  readonly updatedAt: string;
  readonly updatedBy?: string;
}

/** Đọc cả module: mọi khoá đều có mặt, khoá thiếu dòng được điền mặc định. */
export type MaintenanceSettingsSnapshot = {
  readonly [K in MaintenanceSettingsKey]: MaintenanceSettingsEntry<MaintenanceSettings[K]>;
};

export interface UpdateMaintenanceSettingsRequest<TValue> {
  readonly value: TValue;
  /** Version đã đọc; lệch thì trả 409. Bỏ trống là ghi đè bất chấp. */
  readonly expectedVersion?: number;
}

/**
 * Thẻ Tổng quan do từng người tự chọn. `cardIds: null` nghĩa là người này chưa tuỳ chỉnh,
 * client dùng mặc định của tenant rồi mới tới mặc định của catalog.
 */
export interface MaintenanceMyDashboardCards {
  readonly cardIds: readonly string[] | null;
}

/** Định dạng tệp cho phép đính kèm phiếu bảo trì / sự cố. */
export const MAINTENANCE_ATTACHMENT_TYPES: Readonly<Record<string, string>> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
  txt: 'text/plain',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
};

export const MAINTENANCE_ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;

export interface OccurrenceAttachment {
  readonly id: string;
  readonly occurrenceId: string;
  readonly fileName: string;
  readonly contentType: string;
  readonly sizeBytes?: number;
  readonly note?: string;
  readonly uploadedBy: string;
  readonly createdAt: string;
}

export interface CreateOccurrenceAttachmentRequest {
  readonly fileName: string;
  readonly contentType: string;
  readonly sizeBytes?: number;
  readonly note?: string;
}

export interface CreateOccurrenceAttachmentResponse {
  readonly attachment: OccurrenceAttachment;
  readonly uploadUrl: string;
  readonly expiresInSeconds: number;
}

