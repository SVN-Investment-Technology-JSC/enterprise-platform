import type {
  AssignMaintenanceOccurrenceRequest,
  CreateMaintenanceIncidentRequest,
  CreateMaintenanceScheduleRequest,
  MaintenanceHistoryFilter,
  MaintenanceHistoryPage,
  MaintenanceOccurrence,
  MaintenanceProcedureCatalogEntry,
  MaintenanceSchedule,
  MaintenanceSettingsEntry,
  MaintenanceTransport,
  MaintenanceTransportMode,
  OccurrenceEvent,
  UpdateMaintenanceScheduleRequest,
} from '@enterprise-platform/contracts-maintenance';

export const MAINTENANCE_STORE = Symbol('MAINTENANCE_STORE');

/** Sự cố cần ghi: yêu cầu của người dùng + hạn SLA đã tính ở tầng ứng dụng. */
export type CreateIncidentRecord = CreateMaintenanceIncidentRequest & {
  readonly slaResponseDueAt?: string | null;
  readonly slaResolveDueAt?: string | null;
};

/** Lựa chọn phương tiện của phiếu sự cố đã kiểm tra, sẵn sàng ghi. Xe công ty có đủ xe, tài xế và khung giờ. */
export interface SaveIncidentTransport {
  readonly incidentId: string;
  readonly sourceLabel: string;
  readonly requesterUserId: string;
  readonly mode: MaintenanceTransportMode;
  readonly detail?: string | null;
  readonly vehicleId?: string;
  readonly driverId?: string;
  readonly startAt?: string;
  readonly endAt?: string;
  readonly destination?: string | null;
}

/**
 * Phương tiện của phiếu sự cố. Xe công ty chỉ được GIỮ ở HRM: lựa chọn và sự kiện `maintenance.fleet-booking.*`
 * được ghi trong cùng một transaction, HRM trả lời `confirmed` hoặc `conflicted`.
 */
export interface IncidentTransportStore {
  find(tenantId: string, incidentId: string): Promise<MaintenanceTransport | undefined>;
  /** Ghi lựa chọn mới; không đổi gì so với bản đang giữ thì không phát lại sự kiện. */
  save(tenantId: string, input: SaveIncidentTransport): Promise<MaintenanceTransport>;
  /** Bỏ phương tiện của phiếu; đang giữ xe thì trả xe. */
  clear(tenantId: string, incidentId: string): Promise<void>;
}

export interface MaintenanceActor {
  readonly canDeleteSchedules?: boolean;
  readonly canOverrideOccurrences?: boolean;
  readonly canDeleteAttachments?: boolean;
  readonly tenantId: string;
  readonly userId: string;
  readonly displayName: string;
  /** Sửa cấu hình: lịch bảo trì, ma trận, chạy scheduler. */
  readonly canManage: boolean;
  /**
   * Xử lý phiếu: tạo sự cố, đánh dấu hoàn thành.
   *
   * Tách khỏi `canManage` để kỹ thuật viên làm được việc hằng ngày mà không sửa
   * được lịch của cả công ty (AC-HST-05, AC-INC-01). Bỏ trống = suy theo
   * `canManage`, giữ nguyên hành vi cũ cho nơi gọi chưa cập nhật.
   */
  readonly canHandleOccurrences?: boolean;
}

/** Các trường bản chiếu hồ sơ Quy trình cập nhật khi đọc tiến độ trực tiếp; `undefined` là giữ nguyên, `null` là xoá. */
export interface ProcedureProjectionUpdate {
  readonly status: 'running' | 'completed' | 'rejected' | 'cancelled' | 'reversed';
  readonly stepName?: string | null;
  readonly assigneeLabel?: string | null;
  readonly stepsDone?: number | null;
  readonly stepsTotal?: number | null;
  readonly checklistDone?: number | null;
  readonly checklistTotal?: number | null;
  readonly rejectionReason?: string | null;
}

/** Phiếu còn mở có hồ sơ Quy trình cần đối chiếu kết quả (sự kiện kết thúc của Quy trình có thể đã bị lỡ). */
export interface ProcedureReconcileCandidate {
  readonly occurrenceId: string;
  readonly instanceId: string;
  readonly instanceCode?: string;
  /** Bản chiếu đang lưu trên phiếu (null: chưa có). */
  readonly procedureStatus?: string | null;
}

/** Kết quả kết thúc của hồ sơ Quy trình cần áp lên phiếu (cùng ý nghĩa với sự kiện `procedure.instance.completed`). */
export interface ProcedureOutcome {
  readonly occurrenceId: string;
  readonly instanceId: string;
  readonly instanceCode?: string;
  readonly status: 'completed' | 'rejected' | 'cancelled';
  readonly completedAt?: string;
  readonly actorName?: string;
  readonly reason?: string;
  readonly finalStepName?: string;
}

export interface MaintenanceSnapshot {
  readonly schedules: MaintenanceSchedule[];
  readonly occurrences: MaintenanceOccurrence[];
  readonly procedureCatalog: MaintenanceProcedureCatalogEntry[];
}

export interface MaintenanceStore {
  readonly fleetTransport: IncidentTransportStore;
  read(tenantId: string): Promise<MaintenanceSnapshot>;

  /**
   * Lịch sử bảo trì có lọc và phân trang.
   *
   * Tách khỏi `read()` một cách có chủ ý: `read()` nạp toàn bộ occurrence không
   * giới hạn và đang bị 5 endpoint khác dùng chung, nên không thể gắn WHERE/LIMIT
   * vào đó mà không ảnh hưởng tất cả.
   */
  readHistory(tenantId: string, filter: MaintenanceHistoryFilter): Promise<MaintenanceHistoryPage>;
  findOccurrence(tenantId: string, id: string): Promise<MaintenanceOccurrence | undefined>;
  createIncident(
    tenantId: string,
    actor: MaintenanceActor,
    input: CreateIncidentRecord,
  ): Promise<MaintenanceOccurrence>;
  /**
   * Người xử lý báo đã tới hiện trường (sự cố). Chỉ phiếu chưa đóng; lần check-in sau ghi đè lần trước (ghi lịch sử mỗi lần).
   * DB chưa chạy migration 0013: `unavailable`.
   */
  checkInOccurrence(tenantId: string, actor: MaintenanceActor, id: string, note: string | null): Promise<MaintenanceOccurrence>;
  /**
   * Khách nghiệm thu sự cố đã hoàn thành (qua thẻ trong chat Connect, dịch vụ gọi dịch vụ). `rejected` mở lại phiếu (về Đang xử lý,
   * xoá mốc hoàn thành). Phiếu chưa hoàn thành hoặc đã nghiệm thu: `conflict`.
   */
  recordAcceptance(tenantId: string, actor: MaintenanceActor, id: string, input: { readonly decision: 'accepted' | 'rejected'; readonly note: string | null; readonly byName: string | null }): Promise<MaintenanceOccurrence>;
  /** Số phiếu CHƯA đóng theo người được giao (cho gợi ý "đang rảnh"). */
  openOccurrencesByAssignee(tenantId: string): Promise<{ userId: string; open: number }[]>;
  /**
   * `note` không bắt buộc ở tầng lưu trữ; đường do người dùng gọi bắt buộc ở `MaintenanceApplication.completeOccurrence`.
   *
   * Phiếu gắn hồ sơ Quy trình (có `procedure_instance_id`, đã có bản chiếu hồ sơ hoặc đã gửi lại) mà hồ sơ chưa hoàn thành
   * thì bị chặn: 409 mã `PROCEDURE_NOT_COMPLETED` và ghi dòng lịch sử `completion_blocked`, trừ khi `options.override`
   * (quyền quản trị đã kiểm ở tầng ứng dụng) thì đóng với `completion_mode = 'override'`. Kiểm trong cùng transaction với
   * việc đóng nên không có khe hở giữa kiểm và ghi.
   */
  completeOccurrence(
    tenantId: string,
    actor: MaintenanceActor,
    id: string,
    note?: string,
    options?: { readonly override?: boolean },
  ): Promise<MaintenanceOccurrence>;
  /**
   * Lịch sử các thao tác của phiếu, CŨ TRƯỚC. `undefined` khi không có phiếu. Phiếu cũ chưa có dòng 'created' thì thêm
   * một dòng tổng hợp dựng từ ngày tạo (id bắt đầu bằng `synthetic:`) để giao diện không trống.
   */
  listOccurrenceEvents(tenantId: string, id: string): Promise<OccurrenceEvent[] | undefined>;
  /**
   * Gửi lại Quy trình cho phiếu có hồ sơ bị từ chối hoặc huỷ (và chưa đóng): tăng lần gửi, xoá bản chiếu cũ (lịch sử giữ
   * lý do), ghi dòng 'resubmitted' rồi mở hồ sơ MỚI với idempotencyKey `<key cũ>:attempt-<n>`. Không phải trạng thái đó
   * thì 409 mã `NOT_RESUBMITTABLE`.
   */
  resubmitOccurrence(
    tenantId: string,
    actor: MaintenanceActor,
    id: string,
    note: string,
  ): Promise<MaintenanceOccurrence>;
  /**
   * Ghi lại tiến độ vừa đọc trực tiếp từ Quy trình vào bản chiếu (chỉ khi `instanceId` vẫn là hồ sơ hiện tại của phiếu).
   * Không ghi lịch sử và không đổi trạng thái phiếu.
   */
  saveProcedureProjection(
    tenantId: string,
    id: string,
    instanceId: string,
    projection: ProcedureProjectionUpdate,
  ): Promise<void>;
  /**
   * Phiếu còn mở có hồ sơ mà bản chiếu chưa ghi nhận kết thúc (chưa có, đang chạy, hoặc 'completed' mà phiếu chưa đóng vì
   * sự kiện bị lỡ). Cũ nhất trước, tối đa `limit`. Dùng để đối chiếu định kỳ với Quy trình.
   */
  listProcedureResultsToReconcile(tenantId: string, limit: number): Promise<ProcedureReconcileCandidate[]>;
  /**
   * Áp kết quả kết thúc của hồ sơ lên phiếu: hoàn thành thì đóng phiếu (mode 'procedure'), từ chối/huỷ thì mở lại phiếu.
   * Dùng đúng đường xử lý của sự kiện Quy trình nên chạy lặp an toàn.
   */
  applyProcedureOutcome(tenantId: string, outcome: ProcedureOutcome): Promise<'applied' | 'ignored' | 'not_ready'>;
  /**
   * Ngày bắt đầu đã qua thì `start_date` vẫn giữ ngày đã chọn nhưng hạn đầu tiên dời tới mốc chu kỳ đầu tiên từ hôm nay
   * (giờ Việt Nam) trở đi, đúng nhịp từ ngày đã chọn; không sinh phiếu bù cho các kỳ đã qua. `options.now` để kiểm thử.
   */
  createSchedule(
    tenantId: string,
    input: CreateMaintenanceScheduleRequest,
    options?: { readonly now?: Date },
  ): Promise<MaintenanceSchedule>;
  /**
   * `options.nextDueAt` (YYYY-MM-DD) chỉ có tác dụng khi lịch chuyển sang 'active': đặt ngày bắt đầu theo ngày người dùng
   * chọn và hạn kế tiếp là mốc chu kỳ đầu tiên từ hôm nay trở đi tính từ ngày đó (ngày đã qua không sinh phiếu bù).
   * Không truyền mà hạn cũ đã qua thì store tự dời tới mốc chu kỳ đầu tiên từ hôm nay, theo nhịp của ngày bắt đầu hiện có.
   */
  updateSchedule(
    tenantId: string,
    id: string,
    input: UpdateMaintenanceScheduleRequest,
    options?: { readonly nextDueAt?: string; readonly now?: Date },
  ): Promise<MaintenanceSchedule>;
  /**
   * Xoá thật một lịch chưa sinh phiếu nào. Lịch đã có phiếu thì `conflict` (giữ lịch sử; hãy tạm dừng thay vì xoá);
   * không có lịch thì `not_found`.
   */
  deleteSchedule(tenantId: string, id: string): Promise<void>;
  /**
   * Giao, đổi hoặc bỏ (`assigneeId: null`, xoá cả tên) người phụ trách của phiếu chưa đóng. Phiếu đã hoàn thành thì
   * `conflict`. Sự kiện 'assigned' chỉ phát cho người mới được giao (không phát khi bỏ người hoặc giao lại người cũ).
   */
  assignOccurrence(
    tenantId: string,
    actor: MaintenanceActor,
    id: string,
    input: AssignMaintenanceOccurrenceRequest,
  ): Promise<MaintenanceOccurrence>;
  generateDueOccurrences(tenantId: string, now: Date): Promise<number>;
  /** Retries occurrences stranded in 'dispatch_pending' by a crash mid-dispatch. */
  reconcileStuckDispatches(tenantId: string, now: Date): Promise<number>;
  /** Trạng thái của một quy trình trong danh mục đã đồng bộ; `undefined` khi không có trong danh mục. */
  getProcedureStatus(tenantId: string, definitionId: string): Promise<'published' | 'archived' | undefined>;
  /** Thử lại tay phiếu 'failed' đã gắn quy trình; trả phiếu sau lần gửi mới. `actor` (nếu có) được ghi vào lịch sử phiếu. */
  retryDispatch(tenantId: string, id: string, actor?: MaintenanceActor): Promise<MaintenanceOccurrence>;
  /** Lưu trữ (không xoá) mọi lịch của một thiết bị: lịch ẩn khỏi ma trận, ngừng sinh phiếu; phiếu đã sinh vẫn giữ. Trả về số lịch đã lưu trữ. */
  removeSchedulesForAsset(tenantId: string, assetCode: string): Promise<number>;
  /** Đẩy hạn của các lịch đang chạy của một thiết bị về hiện tại. Trả về số lịch bị đẩy. */
  markSchedulesDueNow(tenantId: string, assetCode: string, frequency?: string): Promise<number>;
  /**
   * Bỏ qua đúng một lần bảo trì: đẩy hạn sang chu kỳ kế, không sinh phiếu.
   * Khác `updateSchedule(status:'paused')` ở chỗ lịch vẫn chạy tiếp.
   */
  skipNextOccurrence(tenantId: string, scheduleId: string): Promise<MaintenanceSchedule>;
  listSettings(tenantId: string): Promise<MaintenanceSettingsEntry<unknown>[]>;
  /**
   * Upsert kèm kiểm tra version. Trả `undefined` khi dòng đã tồn tại mà
   * `expectedVersion` không khớp — bên gọi biến nó thành 409 thay vì ghi đè im
   * lặng lên thay đổi của người khác.
   */
  putSetting(
    tenantId: string,
    key: string,
    value: unknown,
    updatedBy: string,
    expectedVersion?: number,
  ): Promise<MaintenanceSettingsEntry<unknown> | undefined>;
  /** Tuỳ chọn riêng của một người dùng; `undefined` khi người đó chưa đặt. */
  getUserPreference(tenantId: string, userId: string, key: string): Promise<unknown | undefined>;
  setUserPreference(tenantId: string, userId: string, key: string, value: unknown): Promise<void>;
  deleteUserPreference(tenantId: string, userId: string, key: string): Promise<void>;
}
