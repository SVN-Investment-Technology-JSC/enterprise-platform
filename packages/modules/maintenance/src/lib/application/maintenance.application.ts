import type {
  AssignMaintenanceOccurrenceRequest,
  CreateMaintenanceIncidentRequest,
  CreateMaintenanceScheduleRequest,
  MaintenanceHistoryFilter,
  MaintenanceFrequency,
  MaintenanceMatrix,
  MaintenanceMatrixAsset,
  MaintenanceMatrixRow,
  MaintenanceFleetAvailability,
  MaintenanceTransport,
  MaintenanceTransportInput,
  MaintenanceWorkspace,
  OccurrenceEvent,
  OccurrenceProcedureProgress,
  SaveMaintenanceMatrixRequest,
  SaveMaintenanceMatrixResult,
  UpdateMaintenanceScheduleRequest,
} from '@enterprise-platform/contracts-maintenance';
import {
  DEFAULT_MAINTENANCE_INCIDENT_SLA,
  incidentSlaDue,
  MAINTENANCE_PRIORITIES,
  MAINTENANCE_SCHEDULE_PRIORITIES,
  MAINTENANCE_SETTINGS_KEYS,
  normalizeIncidentSlaPolicy,
  type MaintenanceIncidentOptions,
  type MaintenanceIncidentSlaPolicy,
  type MaintenanceMyDashboardCards,
  type MaintenanceSettingsEntry,
  type MaintenanceSettingsKey,
  type MaintenanceSettingsSnapshot,
  type UpdateMaintenanceSettingsRequest,
} from '@enterprise-platform/contracts-maintenance';
import { MaintenanceError } from '../domain/maintenance.error.js';
import { resolveIncidentOccurredAt } from '../domain/incident-time.js';
import { isDateOnly } from '../domain/next-due.js';
import { isUuid } from '../domain/uuid.js';
import { todayInVietnam } from '../domain/vietnam-date.js';
import {
  MAINTENANCE_SETTINGS_DEFAULTS,
  isMaintenanceSettingsKey,
  normalizeMaintenanceSetting,
} from './maintenance-settings.js';
import { validateFrequencyCatalog } from './frequency-catalog-validation.js';
import type { AssetDirectory } from './asset-directory.port.js';
import { parseTransport, type FleetTransportService } from './fleet-transport.service.js';
import type { MaintenanceActor, MaintenanceStore } from './maintenance-store.port.js';
import { mapProcedureProgress, projectionProgress } from './procedure-progress-mapper.js';
import type { ProcedureProgressReader, ProcedureProgressSnapshot } from './procedure-progress.port.js';

/** Khoá tuỳ chọn cá nhân lưu danh sách thẻ Tổng quan (bảng `user_preferences`). */
const DASHBOARD_CARDS_PREFERENCE = 'dashboard.cards';

/** Lời báo khi quy trình không dùng được: đã ngừng dùng, hay không có trong danh mục (chưa công bố hoặc không tồn tại). */
function procedureNotUsableMessage(entry?: { status: string; code?: string }): string {
  const name = entry?.code ? `Quy trình ${entry.code}` : 'Quy trình đã chọn';
  return entry?.status === 'archived'
    ? `${name} đã ngừng dùng. Hãy chọn một quy trình đang công bố.`
    : `${name} chưa được công bố hoặc không còn trong danh mục. Hãy chọn một quy trình đang công bố.`;
}

const SCHEDULE_PRIORITIES: ReadonlySet<string> = new Set(MAINTENANCE_SCHEDULE_PRIORITIES);
const INCIDENT_PRIORITIES: ReadonlySet<string> = new Set(MAINTENANCE_PRIORITIES);

/**
 * Giá trị ngoài danh sách sẽ làm hỏng ràng buộc CHECK ở DB và trả 500; chặn sớm bằng 400. Lịch định kỳ: High/Normal/Low; sự cố có thêm
 * Emergency (Khẩn cấp, migration 0013).
 */
function requirePriority(priority: string | undefined, kind: 'schedule' | 'incident' = 'schedule'): void {
  const allowed = kind === 'incident' ? INCIDENT_PRIORITIES : SCHEDULE_PRIORITIES;
  if (priority !== undefined && !allowed.has(priority)) {
    throw new MaintenanceError(
      'validation',
      kind === 'incident' ? 'Mức ưu tiên phải là Emergency, High, Normal hoặc Low.' : 'Mức ưu tiên phải là High, Normal hoặc Low.',
    );
  }
}

/** Ghi chú ngắn (check-in, nghiệm thu): cắt khoảng trắng, rỗng thành null, quá dài cắt bớt. */
function shortText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, max) : null;
}

export class MaintenanceApplication {
  constructor(
    private readonly store: MaintenanceStore,
    private readonly assets?: AssetDirectory,
    private readonly fleet?: FleetTransportService,
    /** Đọc tiến độ hồ sơ từ API nội bộ của Quy trình; thiếu thì chi tiết tiến độ chỉ trả bản chiếu đã lưu. */
    private readonly procedureProgress?: ProcedureProgressReader,
  ) {}

  /** Xe và tài xế còn trống (kèm khoảng bận) trong một khung giờ; dữ liệu do HRM trả lời. */
  fleetAvailability(
    actor: MaintenanceActor,
    query: { from?: string; to?: string; excludeIncidentId?: string },
  ): Promise<MaintenanceFleetAvailability> {
    return this.requireFleet().availability(actor, query);
  }

  /** Phương tiện hiện có của một phiếu sự cố (`null` nếu chưa chọn). */
  incidentTransport(actor: MaintenanceActor, incidentId: string): Promise<MaintenanceTransport | null> {
    return this.requireFleet().find(actor, incidentId);
  }

  /** Đổi hoặc bỏ phương tiện của phiếu sự cố đang xử lý (`null` bỏ và trả xe). */
  async setIncidentTransport(
    actor: MaintenanceActor,
    incidentId: string,
    transport: MaintenanceTransportInput | null,
  ): Promise<MaintenanceTransport | null> {
    this.requireOccurrenceHandler(actor);
    const fleet = this.requireFleet();
    const incident = await this.store.findOccurrence(actor.tenantId, incidentId);
    if (!incident || incident.kind !== 'incident') {
      throw new MaintenanceError('not_found', 'Không tìm thấy phiếu sự cố.');
    }
    if (incident.status === 'completed') {
      throw new MaintenanceError('conflict', 'Phiếu đã hoàn thành, không đổi phương tiện được.');
    }
    const parsed = transport === null ? null : parseTransport(transport);
    await fleet.apply(actor, { id: incident.id, label: `${incident.code ?? ''} ${incident.title ?? ''}`.trim() }, parsed);
    return fleet.find(actor, incident.id);
  }

  private requireFleet(): FleetTransportService {
    if (!this.fleet) throw new MaintenanceError('unavailable', 'Chưa kết nối được lịch xe.');
    return this.fleet;
  }

  /**
   * Ma trận bảo trì: hàng là thiết bị (lấy từ Kho), cột là chu kỳ. Một thiết bị
   * có thể bật nhiều chu kỳ cùng lúc, mỗi chu kỳ là một lịch riêng.
   */
  /**
   * Đầu việc bảo trì mặc định của một thiết bị, đọc thẳng từ Kho.
   *
   * Có route riêng ở Bảo trì để người dùng xem tại chỗ thay vì bị đá sang module
   * Kho — nhưng dữ liệu vẫn chỉ có một nguồn, Bảo trì không lưu bản sao nào.
   */
  async getAssetTasks(
    actor: MaintenanceActor,
    assetCode: string,
  ): Promise<{ assetCode: string; assetName?: string; tasks: readonly Record<string, unknown>[] }> {
    if (!this.assets) {
      throw new MaintenanceError('conflict', 'Chưa kết nối được module Kho.');
    }
    const code = assetCode.trim();
    if (!code) throw new MaintenanceError('validation', 'Thiếu mã thiết bị.');

    // Phân biệt "Kho không phản hồi" với "Kho trả lời là không có thiết bị này".
    // Gộp lại thì người dùng thấy "không tìm thấy thiết bị" trong khi thực ra
    // module Kho đang chết, và họ sẽ đi sửa nhầm chỗ.
    let directory;
    try {
      directory = await this.assets.listAssets(actor.tenantId);
    } catch (cause) {
      throw new MaintenanceError(
        'conflict',
        `Không đọc được danh mục thiết bị từ Kho: ${cause instanceof Error ? cause.message : 'lỗi không rõ'}`,
      );
    }
    const asset = directory.find((candidate) => candidate.code === code);
    if (!asset) {
      throw new MaintenanceError('not_found', `Không tìm thấy thiết bị ${code} trong Kho.`);
    }
    return {
      assetCode: asset.code,
      assetName: asset.name,
      tasks: await this.assets.readTaskTemplate(actor.tenantId, code),
    };
  }

  /**
   * Bỏ qua lần bảo trì kế tiếp của một lịch.
   *
   * Dùng khi lần đó đã thuê bên ngoài làm, hoặc thiết bị đang ngừng vận hành —
   * những tình huống mà sinh phiếu ra chỉ tạo việc giả cho nhân viên.
   */
  async skipNextOccurrence(actor: MaintenanceActor, scheduleId: string) {
    this.requireManager(actor);
    return this.store.skipNextOccurrence(actor.tenantId, scheduleId);
  }

  async getMatrix(actor: MaintenanceActor): Promise<MaintenanceMatrix> {
    const state = await this.store.read(actor.tenantId);

    let directory: MaintenanceMatrixAsset[] = [];
    let available = false;
    if (this.assets) {
      try {
        directory = await this.assets.listAssets(actor.tenantId);
        available = true;
      } catch {
        // Kho không sẵn sàng vẫn phải xem được cấu hình đang có, nên chỉ hạ cờ
        // rồi dựng bảng từ chính các lịch đã lưu.
        available = false;
      }
    }

    // 1. Tập hợp các thiết bị đã có lịch bảo trì (schedules)
    const scheduledAssetCodes = new Set(state.schedules.map((s) => s.assetCode));
    const directoryByCode = new Map(directory.map((asset) => [asset.code, asset]));

    // 2. Dòng ma trận (rows): Chỉ bao gồm các thiết bị THỰC SỰ có lịch bảo trì
    const scheduledAssets: MaintenanceMatrixAsset[] = [];
    for (const code of scheduledAssetCodes) {
      const fromDir = directoryByCode.get(code);
      if (fromDir) {
        scheduledAssets.push(fromDir);
      } else {
        // Thiết bị có lịch nhưng chưa có trong danh mục Kho (fallback)
        scheduledAssets.push({
          code,
          name: code,
          type: 'UNKNOWN',
          taskCount: undefined,
        });
      }
    }

    const rows: MaintenanceMatrixRow[] = scheduledAssets
      .sort((left, right) => left.name.localeCompare(right.name, 'vi'))
      .map((asset) => {
        const own = state.schedules.filter((schedule) => schedule.assetCode === asset.code);
        const cells: Partial<Record<MaintenanceFrequency, MaintenanceMatrixRow['cells'][MaintenanceFrequency]>> = {};
        for (const schedule of own) {
          // Tạm dừng hoặc nháp đều là "chưa bật": thiết bị vừa thêm từ Kho (nháp) không được tick sẵn rồi bị bật ở lần
          // Lưu bất kỳ.
          if (schedule.status === 'paused' || schedule.status === 'draft') continue;
          cells[schedule.frequency] = {
            scheduleId: schedule.id,
            status: schedule.status,
            nextDueAt: schedule.nextDueAt,
          };
        }
        const assigned = own.find((schedule) => schedule.assigneeId);
        // Thiết bị đã thanh lý/khôi phục là lý do nặng nhất nên đứng trước lý do về quy trình.
        const autoPaused = (reasons: readonly string[]) =>
          own.find((schedule) => schedule.status === 'paused' && reasons.includes(String(schedule.pausedReason)));
        const autoPausedSchedule =
          autoPaused(['ASSET_DISPOSED', 'ASSET_RESTORED']) ??
          autoPaused(['PROCEDURE_DEFINITION_UNAVAILABLE', 'PROCEDURE_ENTITLEMENT_DISABLED']);
        return {
          asset,
          assigneeId: assigned?.assigneeId,
          assigneeName: assigned?.assigneeName,
          pausedReason: autoPausedSchedule?.pausedReason as MaintenanceMatrixRow['pausedReason'],
          cells,
          procedureDefinitionId: own.find((schedule) => schedule.procedureDefinitionId)
            ?.procedureDefinitionId,
          priority: own[0]?.priority ?? 'Normal',
        };
      });

    // 3. Thiết bị khả dụng từ Kho (availableAssets): Các thiết bị trong Kho chưa được thêm vào ma trận
    const availableAssets = directory.filter((asset) => !scheduledAssetCodes.has(asset.code));

    return {
      rows,
      availableAssets,
      procedureCatalog: state.procedureCatalog,
      assetDirectoryAvailable: available,
    };
  }

  /**
   * Gỡ một thiết bị khỏi ma trận: lưu trữ mọi lịch của nó (không xoá).
   *
   * Khác với bỏ tick một chu kỳ — cái đó chỉ tạm dừng và hàng vẫn nằm trong bảng. Gỡ thiết bị là nói rằng nó không còn
   * thuộc kế hoạch bảo trì nữa, nên hàng biến mất khỏi bảng và lịch ngừng sinh phiếu; nhưng phiếu và tệp đã có vẫn giữ
   * trong Lịch sử, vì đó là hồ sơ thật về công việc đã làm.
   */
  async removeAssetFromMatrix(actor: MaintenanceActor, assetCode: string): Promise<{ removed: number }> {
    this.requireManager(actor);
    this.requireScheduleDeleter(actor);
    const code = assetCode.trim();
    if (!code) throw new MaintenanceError('validation', 'Thiếu mã thiết bị.');
    return { removed: await this.store.removeSchedulesForAsset(actor.tenantId, code) };
  }

  /**
   * Bảo trì ngay: đẩy hạn của các lịch đang chạy về hiện tại rồi cho scheduler
   * chạy một lượt.
   *
   * Cố ý đi qua đúng đường sinh phiếu thường ngày thay vì tạo phiếu bằng tay:
   * nhờ vậy phiếu vẫn được đánh mã, vẫn mở hồ sơ bên Quy trình theo cấu hình, và
   * ngày đến hạn kế tiếp vẫn được dời đúng theo tần suất.
   */
  async runMaintenanceNow(
    actor: MaintenanceActor,
    assetCode: string,
    frequency?: string,
  ): Promise<{ generated: number }> {
    this.requireManager(actor);
    const code = assetCode.trim();
    if (!code) throw new MaintenanceError('validation', 'Thiếu mã thiết bị.');
    const due = await this.store.markSchedulesDueNow(actor.tenantId, code, frequency);
    if (due === 0) {
      throw new MaintenanceError(
        'validation',
        frequency
          ? `Thiết bị ${code} không có chu kỳ bảo trì "${frequency}" đang chạy.`
          : `Thiết bị ${code} chưa có chu kỳ bảo trì nào đang chạy.`,
      );
    }
    return { generated: await this.store.generateDueOccurrences(actor.tenantId, new Date()) };
  }

  /**
   * Lưu cả bảng một lần. Bỏ tick không xoá lịch mà chuyển sang 'paused': lịch đã
   * sinh phiếu công việc, xoá đi sẽ làm mồ côi các phiếu đó.
   */
  async saveMatrix(
    actor: MaintenanceActor,
    input: SaveMaintenanceMatrixRequest,
  ): Promise<SaveMaintenanceMatrixResult> {
    this.requireManager(actor);
    // Body sai hình dạng phải trả 400 với lý do, không phải 500 "Internal server
    // error": người gọi API không đoán được mình gửi thiếu gì.
    // Kiểm trên biến cục bộ để phép thu hẹp kiểu không làm mất kiểu phần tử của
    // `input.entries` ở vòng lặp bên dưới.
    const rows: unknown = input?.entries;
    if (!Array.isArray(rows)) {
      throw new MaintenanceError('validation', 'Thiếu danh sách “entries” trong yêu cầu lưu ma trận.');
    }
    for (const row of rows as { assetCode?: string; frequencies?: unknown; startDates?: Record<string, unknown> }[]) {
      if (!row?.assetCode?.trim()) {
        throw new MaintenanceError('validation', 'Mỗi dòng ma trận phải có mã thiết bị.');
      }
      if (!Array.isArray(row.frequencies)) {
        throw new MaintenanceError(
          'validation',
          `Dòng “${row.assetCode}” thiếu danh sách tần suất.`,
        );
      }
      // Kiểm trước khi ghi bất cứ dòng nào, để một ngày sai không làm lưu dở dang.
      for (const [frequency, date] of Object.entries(row.startDates ?? {})) {
        if (date !== undefined && date !== null && !isDateOnly(date)) {
          throw new MaintenanceError(
            'validation',
            `Thiết bị ${row.assetCode}: ngày bắt đầu của tần suất “${frequency}” phải là ngày hợp lệ dạng YYYY-MM-DD.`,
          );
        }
      }
    }

    const state = await this.store.read(actor.tenantId);
    const today = todayInVietnam();
    const procedureStatus = new Map(state.procedureCatalog.map((entry) => [entry.definitionId, entry]));
    /** Quy trình gắn vào lịch phải là bản đang công bố; bản nháp hoặc đã ngừng dùng thì lịch sinh phiếu ra cũng lỗi. */
    const assertPublished = (definitionId: string | undefined | null, assetCode: string) => {
      if (!definitionId) return;
      const entry = procedureStatus.get(definitionId);
      if (entry?.status !== 'published') {
        throw new MaintenanceError(
          'validation',
          `Thiết bị ${assetCode}: ${procedureNotUsableMessage(entry)}`,
        );
      }
    };
    const result = { created: 0, reactivated: 0, paused: 0, updated: 0 };
    // Ma trận chỉ hiện cột của các tần suất đang BẬT trong danh mục, nên chỉ những tần suất đó mới được tạm dừng khi
    // vắng mặt trong danh sách gửi lên. Lịch của tần suất đã tắt hoặc đã bị xoá khỏi danh mục giữ nguyên trạng thái:
    // người dùng không thấy cột đó nên không thể "bỏ tick" nó. Đọc một lần, và chỉ khi thật sự cần.
    let activeFrequencies: Promise<ReadonlySet<string>> | undefined;
    const activeFrequencyCodes = () =>
      (activeFrequencies ??= this.getSettings(actor).then(
        (settings) =>
          new Set(
            settings['catalog.frequency'].value.options
              .filter((option) => option.isActive)
              .map((option) => option.code.trim().toLowerCase()),
          ),
      ));

    for (const entry of input.entries) {
      const wanted = new Set(entry.frequencies);
      const existing = state.schedules.filter(
        (schedule) => schedule.assetCode === entry.assetCode,
      );

      for (const frequency of wanted) {
        const match = existing.find((schedule) => schedule.frequency === frequency);
        if (!match) {
          assertPublished(entry.procedureDefinitionId, entry.assetCode);
          await this.store.createSchedule(actor.tenantId, {
            assetCode: entry.assetCode,
            procedureDefinitionId: entry.procedureDefinitionId,
            frequency,
            priority: entry.priority ?? 'Normal',
            // Ngày người dùng chọn cho đúng ô này; không có thì mới lấy hôm nay.
            startDate: entry.startDates?.[frequency] ?? today,
            activate: true,
            assigneeId: entry.assigneeId ?? undefined,
            assigneeName: entry.assigneeName ?? undefined,
          });
          result.created += 1;
          continue;
        }

        const patch: { -readonly [K in keyof UpdateMaintenanceScheduleRequest]: UpdateMaintenanceScheduleRequest[K] } = {};
        if (match.status !== 'active') patch.status = 'active';
        if ((match.procedureDefinitionId ?? undefined) !== entry.procedureDefinitionId) {
          patch.procedureDefinitionId = entry.procedureDefinitionId ?? null;
        }
        if (entry.priority && match.priority !== entry.priority) patch.priority = entry.priority;
        // Không gửi assigneeId (client cũ) thì giữ nguyên; gửi null là bỏ người phụ trách.
        if (entry.assigneeId !== undefined && (match.assigneeId ?? null) !== (entry.assigneeId ?? null)) {
          patch.assigneeId = entry.assigneeId;
          patch.assigneeName = entry.assigneeName ?? null;
        }
        if (Object.keys(patch).length === 0) continue;
        // Bật lại lịch hoặc đổi quy trình: quy trình đích phải còn dùng được. Lịch đang chạy mà chỉ sửa ưu tiên hay
        // người phụ trách thì không bị chặn vì một quy trình đã cũ.
        if (patch.status === 'active' || 'procedureDefinitionId' in patch) {
          assertPublished(entry.procedureDefinitionId, entry.assetCode);
        }

        // Bật lại lịch: áp ngày bắt đầu người dùng chọn cho đúng ô này (nếu có) thay vì giữ hạn cũ.
        await this.store.updateSchedule(
          actor.tenantId,
          match.id,
          patch,
          patch.status === 'active' ? { nextDueAt: entry.startDates?.[frequency] } : undefined,
        );
        if (patch.status === 'active') result.reactivated += 1;
        else result.updated += 1;
      }

      for (const schedule of existing) {
        if (wanted.has(schedule.frequency) || schedule.status === 'paused') continue;
        if (!(await activeFrequencyCodes()).has(schedule.frequency.trim().toLowerCase())) continue;
        await this.store.updateSchedule(actor.tenantId, schedule.id, { status: 'paused' });
        result.paused += 1;
      }
    }

    return result;
  }

  async workspace(actor: MaintenanceActor): Promise<MaintenanceWorkspace> {
    const state = await this.store.read(actor.tenantId);
    return {
      tenantId: actor.tenantId,
      actor: { id: actor.userId, name: actor.displayName },
      permissions: {
        canManageSchedules: actor.canManage,
        canDeleteSchedules: actor.canManage && actor.canDeleteSchedules === true,
        canOverrideOccurrences: (actor.canHandleOccurrences ?? actor.canManage) && actor.canOverrideOccurrences === true,
        canDeleteAttachments: (actor.canHandleOccurrences ?? actor.canManage) && actor.canDeleteAttachments === true,
        canManageOccurrences: actor.canHandleOccurrences ?? actor.canManage,
      },
      ...state,
      metrics: {
        activeSchedules: state.schedules.filter((item) => item.status === 'active').length,
        upcomingOccurrences: state.occurrences.filter((item) => item.status === 'planned').length,
        generatedOccurrences: state.occurrences.filter((item) => item.status === 'generated').length,
        completedOccurrences: state.occurrences.filter((item) => item.status === 'completed').length,
        openIncidents: state.occurrences.filter(
          (item) => item.kind === 'incident' && item.status !== 'completed',
        ).length,
      },
    };
  }

  readHistory(actor: MaintenanceActor, filter: MaintenanceHistoryFilter) {
    return this.store.readHistory(actor.tenantId, filter);
  }

  async getOccurrence(actor: MaintenanceActor, id: string) {
    const occurrence = await this.store.findOccurrence(actor.tenantId, id);
    if (!occurrence) throw new MaintenanceError('not_found', 'Không tìm thấy phiếu bảo trì.');
    return occurrence;
  }

  /**
   * Đóng phiếu do NGƯỜI DÙNG bấm: bắt buộc ghi nội dung đã thực hiện (giao diện cũng đòi, nhưng gọi API trực tiếp thì
   * không qua giao diện). Chưa có đường tự động nào đóng phiếu từ sự kiện Quy trình; nếu sau này có thì gọi thẳng
   * `store.completeOccurrence` (nội dung không bắt buộc) thay vì đi qua hàm này.
   *
   * Phiếu gắn hồ sơ Quy trình chỉ hoàn thành khi hồ sơ hoàn thành: bấm đóng tay khi hồ sơ chưa xong là 409
   * `PROCEDURE_NOT_COMPLETED` (store kiểm trong transaction và ghi lịch sử). Ngoại lệ `override: true` chỉ cho người có quyền
   * người được cấp quyền đóng tay phiếu, bắt buộc kèm lý do ở `note`.
   */
  async completeOccurrence(actor: MaintenanceActor, id: string, note?: string, options: { readonly override?: boolean } = {}) {
    this.requireOccurrenceHandler(actor);
    if (options.override && actor.canOverrideOccurrences !== true) {
      throw new MaintenanceError(
        'forbidden',
        'Bạn không có quyền đóng tay phiếu khi hồ sơ Quy trình chưa hoàn thành.',
      );
    }
    const trimmed = typeof note === 'string' ? note.trim() : '';
    if (!trimmed) {
      throw new MaintenanceError(
        'validation',
        options.override ? 'Phải ghi lý do đóng tay khi hồ sơ Quy trình chưa hoàn thành.' : 'Phải ghi nội dung đã thực hiện.',
      );
    }
    return options.override
      ? this.store.completeOccurrence(actor.tenantId, actor, id, trimmed, { override: true })
      : this.store.completeOccurrence(actor.tenantId, actor, id, trimmed);
  }

  /** Lịch sử từng thao tác của phiếu, cũ trước. Ai xem được phiếu đều xem được. */
  async getOccurrenceEvents(actor: MaintenanceActor, id: string): Promise<OccurrenceEvent[]> {
    const events = await this.store.listOccurrenceEvents(actor.tenantId, id);
    if (!events) throw new MaintenanceError('not_found', 'Không tìm thấy phiếu bảo trì.');
    return events;
  }

  /**
   * Gửi lại Quy trình cho phiếu có hồ sơ bị từ chối hoặc huỷ (lần duyệt kế tiếp). `note` (việc đã sửa/bổ sung) bắt buộc.
   * Quyền như đóng phiếu. Điều kiện trạng thái do store kiểm trong transaction (409 `NOT_RESUBMITTABLE`).
   */
  async resubmitOccurrence(actor: MaintenanceActor, id: string, input: { readonly note?: string }) {
    this.requireOccurrenceHandler(actor);
    const note = typeof input?.note === 'string' ? input.note.trim() : '';
    if (!note) throw new MaintenanceError('validation', 'Phải ghi việc đã sửa hoặc bổ sung trước khi gửi lại Quy trình.');
    return this.store.resubmitOccurrence(actor.tenantId, actor, id, note);
  }

  /**
   * Tiến độ đầy đủ của hồ sơ Quy trình gắn với phiếu, đọc trực tiếp từ Quy trình (server-với-server). Quy trình lỗi hoặc tắt
   * KHÔNG làm vỡ: trả bản chiếu đã lưu với `source: 'projection'`. Đọc được thì ghi nhẹ vào bản chiếu nếu khác.
   * Phiếu không gắn hồ sơ: 404 `PROCEDURE_NOT_ATTACHED`.
   */
  async getProcedureProgress(actor: MaintenanceActor, id: string, now: Date = new Date()): Promise<OccurrenceProcedureProgress> {
    const occurrence = await this.getOccurrence(actor, id);
    if (!occurrence.procedureInstanceId) {
      throw new MaintenanceError('not_found', 'Phiếu này không gắn hồ sơ Quy trình.', 'PROCEDURE_NOT_ATTACHED');
    }
    let raw = null;
    try {
      raw = (await this.procedureProgress?.read(actor.tenantId, occurrence.procedureInstanceId)) ?? null;
    } catch {
      raw = null;
    }
    if (!raw) return projectionProgress(occurrence, now);
    // Hồ sơ đã kết thúc mà phiếu chưa biết (sự kiện của Quy trình bị lỡ): áp luôn, phiếu tự hoàn thành / mở lại.
    if (occurrence.status !== 'completed') {
      await this.applyOutcomeFrom(actor.tenantId, occurrence.id, occurrence.procedureInstanceId, occurrence.procedureInstanceCode, raw);
    }
    const mapped = mapProcedureProgress(raw, occurrence, now);
    if (mapped.projection) {
      try {
        await this.store.saveProcedureProjection(actor.tenantId, occurrence.id, occurrence.procedureInstanceId, mapped.projection);
      } catch {
        // Ghi bản chiếu chỉ là tiện ích; đọc tiến độ vẫn thành công.
      }
    }
    return mapped.progress;
  }

  /**
   * Đối chiếu định kỳ kết quả hồ sơ Quy trình với các phiếu còn mở: hồ sơ đã hoàn thành thì phiếu tự hoàn thành, bị từ chối
   * hoặc huỷ thì phiếu mở lại. Là lưới an toàn cho sự kiện của Quy trình bị lỡ (worker tắt, hàng đợi chưa có binding...);
   * đường chính vẫn là sự kiện. Chạy lặp an toàn. Trả số phiếu đã áp.
   */
  async reconcileProcedureResults(tenantId: string, limit = 20): Promise<number> {
    if (!this.procedureProgress) return 0;
    let applied = 0;
    for (const candidate of await this.store.listProcedureResultsToReconcile(tenantId, limit)) {
      let raw = null;
      try {
        raw = (await this.procedureProgress.read(tenantId, candidate.instanceId)) ?? null;
      } catch {
        raw = null;
      }
      if (!raw) continue;
      if (await this.applyOutcomeFrom(tenantId, candidate.occurrenceId, candidate.instanceId, candidate.instanceCode, raw)) {
        applied += 1;
      } else if (candidate.procedureStatus !== 'completed' && raw.status === 'running') {
        // Còn chạy: ghi nhận đã kiểm để lượt sau xét phiếu khác, không để một nhóm phiếu chiếm hết lượt đối chiếu.
        try {
          await this.store.saveProcedureProjection(tenantId, candidate.occurrenceId, candidate.instanceId, { status: 'running' });
        } catch {
          // Chỉ là dấu thời gian.
        }
      }
    }
    return applied;
  }

  /** Hồ sơ kết thúc (hoàn thành, từ chối, huỷ) thì áp lên phiếu. Trả `true` khi đã áp. */
  private async applyOutcomeFrom(
    tenantId: string,
    occurrenceId: string,
    instanceId: string,
    instanceCode: string | undefined,
    raw: ProcedureProgressSnapshot,
  ): Promise<boolean> {
    const status = raw.status;
    if (status !== 'completed' && status !== 'rejected' && status !== 'cancelled') return false;
    const doneSteps = (raw.steps ?? []).filter((step) => step.status === 'completed' && step.completedByName);
    const last = doneSteps[doneSteps.length - 1];
    try {
      const outcome = await this.store.applyProcedureOutcome(tenantId, {
        occurrenceId,
        instanceId,
        instanceCode: instanceCode ?? raw.instanceCode,
        status,
        completedAt: raw.completedAt,
        actorName: status === 'completed' ? last?.completedByName : raw.rejection?.byName,
        reason: status === 'completed' ? undefined : raw.rejection?.reason,
        finalStepName: status === 'completed' ? last?.name : raw.rejection?.stepName,
      });
      return outcome === 'applied';
    } catch {
      return false;
    }
  }

  /**
   * Giao, đổi hoặc bỏ người phụ trách của một phiếu chưa đóng. `assigneeId` là uuid hợp lệ hoặc `null` (bỏ người, xoá
   * cả tên); tên hiển thị lấy từ yêu cầu.
   */
  async assignOccurrence(actor: MaintenanceActor, id: string, input: AssignMaintenanceOccurrenceRequest) {
    this.requireOccurrenceHandler(actor);
    const assigneeId: unknown = input?.assigneeId;
    if (assigneeId !== null && !isUuid(assigneeId)) {
      throw new MaintenanceError('validation', 'Người phụ trách không hợp lệ.');
    }
    return this.store.assignOccurrence(actor.tenantId, actor, id, {
      assigneeId: assigneeId as string | null,
      assigneeName: assigneeId === null || typeof input.assigneeName !== 'string' ? null : input.assigneeName.trim() || null,
    });
  }

  /** Gửi lại phiếu đã báo lỗi sang Quy trình (nút "Thử lại tạo phiếu"). */
  async retryDispatch(actor: MaintenanceActor, id: string) {
    this.requireOccurrenceHandler(actor);
    return this.store.retryDispatch(actor.tenantId, id, actor);
  }

  async createIncident(actor: MaintenanceActor, input: CreateMaintenanceIncidentRequest, now: Date = new Date()) {
    this.requireOccurrenceHandler(actor);
    const assetCode = input.assetCode?.trim();
    if (!assetCode || !input.title?.trim()) {
      throw new MaintenanceError('validation', 'Mã thiết bị và tiêu đề sự cố là bắt buộc.');
    }
    requirePriority(input.priority, 'incident');
    const occurredAt = resolveIncidentOccurredAt(input.occurredAt, now);
    await this.requirePublishedProcedure(actor.tenantId, input.procedureDefinitionId);

    // Sự cố từ chat khách (ERP Connect): khách hàng CRM + chat phiếu + tin gốc phải là uuid.
    const fromCustomer = input.crmCustomerId !== undefined || input.connect !== undefined;
    if (input.crmCustomerId !== undefined && !isUuid(input.crmCustomerId)) throw new MaintenanceError('validation', 'Khách hàng không hợp lệ.');
    if (input.connect !== undefined && (!isUuid(input.connect?.conversationId) || (input.connect.messageId !== undefined && !isUuid(input.connect.messageId)))) {
      throw new MaintenanceError('validation', 'Mã hội thoại hoặc tin nhắn không hợp lệ.');
    }
    // Thiết bị của KHÁCH (gõ tự do ở form chat) không có trong Kho của mình: chỉ nhận khi sự cố gắn khách.
    const unlisted = input.unlistedAsset === true && fromCustomer;

    // Mã thiết bị phải có thật (AC-INC-02). Kho hỏng thì bỏ qua kiểm thay vì chặn
    // ghi nhận sự cố — cùng cách xuống thang mà getMatrix đang dùng. Sự cố lúc 2
    // giờ sáng không nên bị chặn chỉ vì một service khác đang chập chờn.
    if (this.assets && !unlisted) {
      try {
        const known = await this.assets.listAssets(actor.tenantId);
        if (known.length > 0 && !known.some((asset) => asset.code === assetCode)) {
          throw new MaintenanceError('validation', `Không tìm thấy thiết bị “${assetCode}” trong Kho.`);
        }
      } catch (error) {
        if (error instanceof MaintenanceError) throw error;
      }
    }

    // Kiểm hình thức phương tiện trước khi lưu phiếu để lỗi nhập liệu không để lại phiếu dở dang.
    const { transport, ...incidentInput } = input;
    const parsedTransport = transport ? parseTransport(transport) : undefined;
    // SLA tính từ lúc ghi nhận theo mức đã chọn (cấu hình `incident.sla`); form nhập tay thì thắng cấu hình.
    const sla = incidentSlaDue(now, input.priority ?? 'High', await this.incidentSlaPolicy(actor.tenantId), {
      ...(input.slaResponseMinutes !== undefined ? { responseMinutes: input.slaResponseMinutes } : {}),
      ...(input.slaResolveMinutes !== undefined ? { resolveMinutes: input.slaResolveMinutes } : {}),
    });
    const created = await this.store.createIncident(actor.tenantId, actor, {
      ...incidentInput,
      assetCode: assetCode.slice(0, 80),
      occurredAt,
      ...(sla ? { slaResponseDueAt: sla.responseDueAt, slaResolveDueAt: sla.resolveDueAt } : {}),
    });
    await this.fleet?.apply(
      actor,
      { id: created.id, label: `${created.code ?? ''} ${created.title ?? ''}`.trim() },
      parsedTransport,
    );
    return created;
  }

  /** Cấu hình SLA sự cố của tenant; đọc lỗi (DB chưa có bảng cài đặt...) thì dùng mặc định chứ không chặn ghi nhận sự cố. */
  private async incidentSlaPolicy(tenantId: string): Promise<MaintenanceIncidentSlaPolicy> {
    try {
      const entry = (await this.store.listSettings(tenantId)).find((item) => item.key === 'incident.sla');
      return entry ? normalizeIncidentSlaPolicy(entry.value) : DEFAULT_MAINTENANCE_INCIDENT_SLA;
    } catch {
      return DEFAULT_MAINTENANCE_INCIDENT_SLA;
    }
  }

  /**
   * Dữ liệu form sự cố từ chat (ERP Connect gọi bằng phiên của nhân viên): thiết bị trong Kho, số phiếu chưa đóng của từng người (gợi ý
   * "đang rảnh"), SLA mặc định. Kho hỏng thì danh sách thiết bị rỗng và `assetDirectoryAvailable: false` (form cho gõ tự do).
   */
  async incidentOptions(actor: MaintenanceActor): Promise<MaintenanceIncidentOptions> {
    let assets: { code: string; name: string }[] = [];
    let assetDirectoryAvailable = Boolean(this.assets);
    if (this.assets) {
      try {
        assets = (await this.assets.listAssets(actor.tenantId)).map((asset) => ({ code: asset.code, name: asset.name }));
      } catch {
        assetDirectoryAvailable = false;
      }
    }
    return {
      assets,
      assetDirectoryAvailable,
      openByAssignee: await this.store.openOccurrencesByAssignee(actor.tenantId),
      sla: await this.incidentSlaPolicy(actor.tenantId),
    };
  }

  /** Người xử lý báo đã tới hiện trường: chính người được giao, hoặc người quản lý Bảo trì. */
  async checkInOccurrence(actor: MaintenanceActor, id: string, input: { readonly note?: unknown }) {
    this.requireOccurrenceHandler(actor);
    const occurrence = await this.getOccurrence(actor, id);
    if (occurrence.status === 'completed') throw new MaintenanceError('conflict', 'Phiếu đã hoàn thành.');
    if (!actor.canManage && occurrence.assigneeId?.toLowerCase() !== actor.userId.toLowerCase()) {
      throw new MaintenanceError('forbidden', 'Chỉ người được giao phiếu mới check-in được.');
    }
    return this.store.checkInOccurrence(actor.tenantId, actor, id, shortText(input?.note, 200));
  }

  /**
   * Khách nghiệm thu (chỉ dịch vụ gọi dịch vụ: ERP Connect chuyển nút bấm trên thẻ "Báo cáo xử lý", đã kiểm khách thuộc chat phiếu).
   * "Chưa đạt" bắt buộc ghi chú và mở lại phiếu.
   */
  async recordAcceptance(actor: MaintenanceActor, id: string, input: { readonly decision?: unknown; readonly note?: unknown; readonly byName?: unknown }) {
    const decision = input?.decision;
    if (decision !== 'accepted' && decision !== 'rejected') throw new MaintenanceError('validation', 'Kết quả nghiệm thu không hợp lệ.');
    const note = shortText(input?.note, 1000);
    if (decision === 'rejected' && !note) throw new MaintenanceError('validation', 'Vui lòng ghi rõ điểm chưa đạt.');
    if (!isUuid(id)) throw new MaintenanceError('not_found', 'Không tìm thấy phiếu bảo trì.');
    return this.store.recordAcceptance(actor.tenantId, actor, id, { decision, note, byName: shortText(input?.byName, 180) });
  }

  /** Quy trình gắn vào lịch hoặc sự cố phải có trong danh mục và đang công bố. */
  private async requirePublishedProcedure(tenantId: string, definitionId?: string | null): Promise<void> {
    if (!definitionId) return;
    const status = await this.store.getProcedureStatus(tenantId, definitionId);
    if (status !== 'published') {
      throw new MaintenanceError('validation', procedureNotUsableMessage(status ? { status } : undefined));
    }
  }

  /**
   * `verifyProcedure: false` chỉ dành cho nhập dữ liệu hàng loạt: quy trình vừa được nhập bên Procedure nên danh mục của
   * Bảo trì (đồng bộ bằng sự kiện) có thể chưa kịp có nó.
   */
  async createSchedule(
    actor: MaintenanceActor,
    input: CreateMaintenanceScheduleRequest,
    options: { readonly verifyProcedure?: boolean } = {},
  ) {
    this.requireManager(actor);
    if (!input.assetCode?.trim() || !input.startDate) {
      throw new MaintenanceError('validation', 'Mã thiết bị (assetCode) và ngày bắt đầu là bắt buộc.');
    }
    requirePriority(input.priority);
    if (options.verifyProcedure !== false) {
      await this.requirePublishedProcedure(actor.tenantId, input.procedureDefinitionId);
    }
    return this.store.createSchedule(actor.tenantId, input);
  }

  /**
   * Xoá một lịch chưa sinh phiếu nào (nhập nhầm, tạo thử). Lịch đã sinh phiếu thì 409: phải giữ lịch sử, hãy tạm dừng.
   * Module chưa có bảng nhật ký thao tác nên không ghi thêm gì ngoài việc xoá dòng.
   */
  async deleteSchedule(actor: MaintenanceActor, id: string): Promise<void> {
    this.requireManager(actor);
    this.requireScheduleDeleter(actor);
    await this.store.deleteSchedule(actor.tenantId, id);
  }

  async updateSchedule(actor: MaintenanceActor, id: string, input: UpdateMaintenanceScheduleRequest) {
    this.requireManager(actor);
    requirePriority(input.priority);
    await this.requirePublishedProcedure(actor.tenantId, input.procedureDefinitionId);
    // Bật lại một lịch mà không đổi quy trình: quy trình đang gắn vẫn phải còn công bố. Nếu không, lịch chạy lại sẽ
    // sinh phiếu rồi lỗi tạo hồ sơ (`saveMatrix` đã chặn từ trước; đường sửa lịch thì chưa).
    if (input.status === 'active' && input.procedureDefinitionId === undefined) {
      const state = await this.store.read(actor.tenantId);
      const definitionId = state.schedules.find((schedule) => schedule.id === id)?.procedureDefinitionId;
      if (definitionId) {
        const entry = state.procedureCatalog.find((candidate) => candidate.definitionId === definitionId);
        if (entry?.status !== 'published') throw new MaintenanceError('validation', procedureNotUsableMessage(entry));
      }
    }
    return this.store.updateSchedule(actor.tenantId, id, input);
  }

  async generateDueOccurrences(tenantId: string, now = new Date()) {
    return this.store.generateDueOccurrences(tenantId, now);
  }

  async reconcileStuckDispatches(tenantId: string, now = new Date()) {
    return this.store.reconcileStuckDispatches(tenantId, now);
  }

  /**
   * Đọc cả cấu hình module. Khoá chưa có dòng trả về mặc định với `version: 0`,
   * nên client vẫn gửi lại được `expectedVersion` ở lần ghi đầu tiên.
   */
  async getSettings(actor: MaintenanceActor): Promise<MaintenanceSettingsSnapshot> {
    const stored = new Map(
      (await this.store.listSettings(actor.tenantId)).map((entry) => [entry.key, entry]),
    );
    const snapshot = {} as Record<string, MaintenanceSettingsEntry<unknown>>;
    for (const key of MAINTENANCE_SETTINGS_KEYS) {
      const entry = stored.get(key);
      snapshot[key] = entry
        ? { ...entry, value: normalizeMaintenanceSetting(key, entry.value) }
        : {
            key,
            value: MAINTENANCE_SETTINGS_DEFAULTS[key],
            version: 0,
            updatedAt: new Date(0).toISOString(),
          };
    }
    return snapshot as MaintenanceSettingsSnapshot;
  }

  async updateSetting(
    actor: MaintenanceActor,
    key: MaintenanceSettingsKey,
    input: UpdateMaintenanceSettingsRequest<unknown>,
  ): Promise<MaintenanceSettingsEntry<unknown>> {
    this.requireManager(actor);
    if (!isMaintenanceSettingsKey(key)) {
      throw new MaintenanceError('validation', `Khoá cấu hình ${key} không hợp lệ.`);
    }

    // Danh mục tần suất: từ chối dòng hỏng và việc bỏ tần suất đang có lịch dùng, thay vì để chuẩn hoá lặng lẽ bỏ dòng
    // (cột tần suất biến khỏi ma trận cùng các ô đã tick).
    if (key === 'catalog.frequency') {
      const errors = validateFrequencyCatalog(input?.value);
      if (errors.length > 0) throw new MaintenanceError('validation', errors.join(' '));
      const kept = new Set(
        (input.value as { options: { code: string }[] }).options.map((option) => option.code.trim().toLowerCase()),
      );
      const inUse = [...new Set((await this.store.read(actor.tenantId)).schedules.map((schedule) => schedule.frequency))]
        .filter((code) => !kept.has(code));
      if (inUse.length > 0) {
        throw new MaintenanceError(
          'validation',
          `Không thể bỏ tần suất đang có lịch bảo trì dùng: ${inUse.join(', ')}. Hãy tắt kích hoạt thay vì xoá.`,
        );
      }
    }

    // Chuẩn hoá trước khi ghi: bảng là khoá–giá trị nên đây là chỗ duy nhất ngăn
    // một payload lạ nằm nguyên trạng trong database.
    const value = normalizeMaintenanceSetting(key, input?.value);
    // version 0 nghĩa là "lúc đọc chưa có dòng nào". Vẫn phải gửi xuống SQL chứ
    // không được bỏ qua: không dòng nào mang version 0, nên mệnh đề WHERE sẽ
    // chặn đúng trường hợp hai admin cùng đọc "chưa có" rồi cùng ghi. Chỉ khi
    // client không gửi gì mới là cố ý ghi đè bất chấp.
    const raw = input?.expectedVersion;
    const expected = Number.isInteger(raw) && Number(raw) >= 0 ? Number(raw) : undefined;
    const saved = await this.store.putSetting(
      actor.tenantId,
      key,
      value,
      actor.userId,
      expected,
    );
    if (!saved) {
      throw new MaintenanceError(
        'conflict',
        `Cấu hình ${key} đã được người khác sửa; tải lại rồi lưu lại.`,
      );
    }
    return { ...saved, value: normalizeMaintenanceSetting(key, saved.value) };
  }

  /** Thẻ Tổng quan của chính người dùng này. Không cần quyền quản lý: chỉ đổi cách xem của riêng mình. */
  async getMyDashboardCards(actor: MaintenanceActor): Promise<MaintenanceMyDashboardCards> {
    const stored = await this.store.getUserPreference(actor.tenantId, actor.userId, DASHBOARD_CARDS_PREFERENCE);
    if (stored === undefined) return { cardIds: null };
    return { cardIds: normalizeMaintenanceSetting('dashboard.cards', stored).cardIds };
  }

  async setMyDashboardCards(actor: MaintenanceActor, input: unknown): Promise<MaintenanceMyDashboardCards> {
    const raw = (input as { cardIds?: unknown } | null)?.cardIds;
    // null là "quay về mặc định"; mảng rỗng là "cố ý không hiện thẻ nào".
    if (raw === null) {
      await this.store.deleteUserPreference(actor.tenantId, actor.userId, DASHBOARD_CARDS_PREFERENCE);
      return { cardIds: null };
    }
    if (!Array.isArray(raw)) {
      throw new MaintenanceError('validation', 'Danh sách thẻ không hợp lệ.');
    }
    const value = normalizeMaintenanceSetting('dashboard.cards', { cardIds: raw });
    await this.store.setUserPreference(actor.tenantId, actor.userId, DASHBOARD_CARDS_PREFERENCE, value);
    return { cardIds: value.cardIds };
  }

  /** Cổng cho xử lý phiếu — rộng hơn quyền sửa cấu hình. */
  private requireOccurrenceHandler(actor: MaintenanceActor): void {
    if (!(actor.canHandleOccurrences ?? actor.canManage)) {
      throw new MaintenanceError('forbidden', 'Bạn không có quyền xử lý phiếu bảo trì.');
    }
  }

  private requireScheduleDeleter(actor: MaintenanceActor): void {
    if (actor.canDeleteSchedules !== true) throw new MaintenanceError('forbidden', 'Bạn không có quyền xoá lịch bảo trì.');
  }

  private requireManager(actor: MaintenanceActor): void {
    if (!actor.canManage) throw new MaintenanceError('forbidden', 'Bạn không có quyền sửa cấu hình bảo trì.');
  }
}
