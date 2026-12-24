import {
  PostgresPoolRegistry,
  TenantDatabaseRegistry,
  inTransaction,
} from '@enterprise-platform/adapter-database';
import type {
  AssignMaintenanceOccurrenceRequest,
  CreateMaintenanceScheduleRequest,
  MaintenanceHistoryFilter,
  MaintenanceHistoryPage,
  MaintenanceFrequency,
  MaintenanceOccurrence,
  MaintenanceProcedureCatalogEntry,
  MaintenanceSchedule,
  MaintenanceSettingsEntry,
  OccurrenceEvent,
  OccurrenceProcedureSummary,
  UpdateMaintenanceScheduleRequest,
} from '@enterprise-platform/contracts-maintenance';
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { createIncidentTransportStore } from './postgres-fleet-transport.js';
import { maintenanceOccurrenceEvent } from './maintenance-notification-events.js';
import { applyProcedureEvent } from './maintenance-procedure-events.js';
import { writeMaintenanceOutbox } from './maintenance-outbox.js';
import { connectColumnsReady, writeIncidentConnectSync } from './maintenance-connect-sync.js';
import {
  actorLabel,
  formatVietnamDate,
  mapOccurrenceEvent,
  writeOccurrenceEvent,
} from '../application/occurrence-events.js';
import type {
  CreateIncidentRecord,
  MaintenanceActor,
  MaintenanceSnapshot,
  MaintenanceStore,
  ProcedureOutcome,
  ProcedureProjectionUpdate,
  ProcedureReconcileCandidate,
} from '../application/maintenance-store.port.js';
import {
  completionBlockedMessage,
  isProcedureAttached,
  isProcedureStatus,
  procedurePositionText,
} from '../domain/procedure-tracking.js';
import { MaintenanceError } from '../domain/maintenance.error.js';
import { anchorDayOf, addCycle, firstDueDate, isDateOnly } from '../domain/next-due.js';
import { isUuid } from '../domain/uuid.js';
import { todayInVietnam } from '../domain/vietnam-date.js';
import { dateOnly } from './date-only.js';
import {
  DEFAULT_FREQUENCY_CATALOG,
  normalizeMaintenanceSetting,
} from '../application/maintenance-settings.js';

type Row = QueryResultRow & Record<string, unknown>;

function mapSettingsEntry(row: Row): MaintenanceSettingsEntry<unknown> {
  return {
    key: String(row.key),
    value: row.value,
    version: Number(row.version ?? 0),
    updatedAt:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : new Date(String(row.updated_at)).toISOString(),
    updatedBy: row.updated_by == null ? undefined : String(row.updated_by),
  };
}

/** Id người dùng hợp lệ (uuid) hoặc null: cột assignee_id kiểu uuid, giá trị lạ phải thành NULL chứ không làm vỡ câu lệnh. */
function asUuid(value: string | null | undefined): string | null {
  return isUuid(value) ? value : null;
}

/** Thoát `\`, `%`, `_` để chuỗi người dùng gõ được so khớp nguyên văn trong ILIKE (dùng cùng `ESCAPE '\'`). */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

/** Độ dài tối đa của từ khoá tìm Lịch sử. */
const HISTORY_SEARCH_MAX = 100;

/** Múi giờ để hiểu ngày trong bộ lọc Lịch sử; cùng múi giờ mặc định của lịch bảo trì. */
const HISTORY_TIMEZONE = 'Asia/Ho_Chi_Minh';

/**
 * Ngày bắt đầu/hạn của lịch là 00:00 GIỜ VIỆT NAM của ngày đó, nói rõ ra thay vì `::date::timestamptz` (hiểu theo múi
 * giờ của phiên DB, lệch tới 7 tiếng nếu phiên chạy UTC).
 */
const vietnamMidnight = (placeholder: string) =>
  `(${placeholder}::date::timestamp AT TIME ZONE '${HISTORY_TIMEZONE}')`;

/** Chuỗi thời điểm của người gọi thành Date; sai định dạng là lỗi 400 chứ không phải lỗi 500 của DB. */
function parseInstant(value: string, message: string): Date {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new MaintenanceError('validation', message);
  return parsed;
}
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Tiêu đề phiếu cho thông báo trong `UPDATE ... RETURNING` của bảng occurrences: phiếu định kỳ không có tiêu đề riêng
 * (lấy từ lịch cha), nên chỉ đọc cột `title` thì thông báo ra "Phiếu bảo trì" chung chung.
 */
const NOTIFICATION_TITLE_SQL = `COALESCE(title, (SELECT s.title FROM maintenance_schema.schedules s WHERE s.id = maintenance_schema.occurrences.schedule_id))`;

/** Lời báo khi xoá lịch đã sinh phiếu; cũng là gợi ý đường thay thế. */
export const SCHEDULE_HAS_OCCURRENCES_MESSAGE = 'Lịch đã sinh phiếu, không xoá được; hãy tạm dừng lịch';

/** Số lần gửi tối đa cho lỗi tạm thời trước khi phiếu chuyển 'failed' để người dùng xử lý. */
const MAX_DISPATCH_ATTEMPTS = 5;

/**
 * Khoá idempotency gửi sang Quy trình. Lần gửi đầu dùng khoá gốc của phiếu; mỗi lần GỬI LẠI (sau khi hồ sơ bị từ chối hoặc
 * huỷ) dùng `<khoá gốc>:attempt-<n>` để Quy trình mở hồ sơ MỚI thay vì trả lại hồ sơ cũ.
 */
export function dispatchIdempotencyKey(baseKey: string, attempt: number): string {
  return attempt > 1 ? `${baseKey}:attempt-${attempt}` : baseKey;
}

/** An occurrence claimed in phase 1, awaiting the phase 2 HTTP dispatch. */
interface DispatchTarget {
  readonly occurrenceId: string;
  readonly idempotencyKey: string;
  readonly title: string;
  /** null when the schedule has no published procedure to start. */
  readonly definitionId: string | null;
  /**
   * Thiết bị mà phiếu này thực sự làm trên đó.
   *
   * Quy trình dùng nó để nạp đầu việc của ĐÚNG máy này, thay vì mã thiết bị gõ
   * tay vào popover vai E lúc thiết kế. Thiếu nó thì một quy trình bảo trì dùng
   * chung cho cả dãy máy sẽ sinh phiếu nào cũng ra đầu việc của máy đầu tiên.
   */
  readonly assetCode: string | null;
  /**
   * Người được giao phiếu (người thực hiện). Gửi sang Quy trình làm NGƯỜI KHỞI TẠO hồ sơ để các bước "quản lý trực tiếp
   * của người khởi tạo" tra đúng quản lý của người này. Không gửi thì hồ sơ do hệ thống khởi tạo, chuỗi quản lý trống và
   * bước rơi về phương án dự phòng của quy trình (một chức danh cố định).
   */
  readonly assigneeId: string | null;
  readonly assigneeName: string | null;
}

export class PostgresMaintenanceStore implements MaintenanceStore {
  constructor(
    private readonly references: TenantDatabaseRegistry,
    private readonly pools: PostgresPoolRegistry,
    private readonly procedureApiUrl: string = process.env['PROCEDURE_API_URL'] || 'http://localhost:3334/api/procedure',
  ) {}

  readonly fleetTransport = createIncidentTransportStore(async (tenantId) =>
    (await this.pools.forTenant(this.references.require(tenantId))) as unknown as Pool,
  );

  async read(tenantId: string): Promise<MaintenanceSnapshot> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    const [schedules, occurrences, procedureCatalog] = await Promise.all([
      pool.query<Row>(`SELECT s.*, p.code AS procedure_code, p.name AS procedure_name
        FROM maintenance_schema.schedules s
        LEFT JOIN maintenance_schema.procedure_catalog p ON p.definition_id = s.procedure_definition_id
        WHERE s.archived_at IS NULL
        ORDER BY s.created_at DESC`),
      // LEFT JOIN: sự cố không có lịch cha, INNER JOIN sẽ làm chúng biến mất
      // khỏi mọi màn hình. COALESCE để phiếu định kỳ vẫn lấy được thiết bị và
      // tiêu đề từ lịch, còn sự cố dùng của chính nó.
      pool.query<Row>(`SELECT o.*, s.title AS schedule_title,
          COALESCE(o.asset_code, s.asset_code) AS asset_code,
          COALESCE(o.title, s.title) AS display_title
        FROM maintenance_schema.occurrences o
        LEFT JOIN maintenance_schema.schedules s ON s.id = o.schedule_id
        ORDER BY o.due_at DESC`),
      pool.query<Row>('SELECT * FROM maintenance_schema.procedure_catalog ORDER BY code'),
    ]);
    return {
      schedules: schedules.rows.map(mapSchedule),
      occurrences: occurrences.rows.map(mapOccurrence),
      procedureCatalog: procedureCatalog.rows.map(mapProcedureCatalog),
    };
  }

  async readHistory(
    tenantId: string,
    filter: MaintenanceHistoryFilter,
  ): Promise<MaintenanceHistoryPage> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    const requestedLimit = Number(filter.limit ?? 50);
    const limit = Math.min(Math.max(Number.isFinite(requestedLimit) ? Math.trunc(requestedLimit) : 50, 1), 100);

    const where: string[] = [];
    const params: unknown[] = [];
    const add = (clause: string, value: unknown) => {
      params.push(value);
      where.push(clause.replace('?', `$${params.length}`));
    };

    if (filter.assetCode?.trim()) {
      add("COALESCE(o.asset_code, s.asset_code) ILIKE ? ESCAPE '\\'", `%${escapeLike(filter.assetCode.trim())}%`);
    }
    // Tìm tự do trên máy chủ để phân trang không làm sót kết quả: tiêu đề, mã sự cố, mã thiết bị, mã hồ sơ Quy trình,
    // người phụ trách. Một tham số dùng chung cho cả năm cột.
    const keyword = typeof filter.q === 'string' ? filter.q.trim().slice(0, HISTORY_SEARCH_MAX).trim() : '';
    if (keyword) {
      params.push(`%${escapeLike(keyword)}%`);
      const like = `$${params.length} ESCAPE '\\'`;
      where.push(
        `(COALESCE(o.title, s.title) ILIKE ${like}` +
          ` OR o.code ILIKE ${like}` +
          ` OR COALESCE(o.asset_code, s.asset_code) ILIKE ${like}` +
          ` OR o.procedure_instance_code ILIKE ${like}` +
          ` OR o.assignee_name ILIKE ${like})`,
      );
    }
    if (filter.kind) add('o.kind = ?', filter.kind);
    if (filter.status) add('o.status = ?', filter.status);
    // Ngày dạng YYYY-MM-DD (từ ô chọn ngày) tính theo giờ địa phương: "từ" là đầu ngày đó, "đến" gồm CẢ ngày đó (nhỏ hơn đầu
    // ngày kế). new Date('2026-11-10') là 00:00 UTC nên trước đây "Đến ngày" loại mất chính ngày được chọn còn "Từ ngày"
    // lệch 7 tiếng. Giá trị có kèm giờ thì giữ nguyên nghĩa cũ.
    if (filter.from) {
      if (DATE_ONLY.test(filter.from)) add(`o.due_at >= ${vietnamMidnight('?')}`, filter.from);
      else add('o.due_at >= ?', parseInstant(filter.from, 'Từ ngày không hợp lệ.'));
    }
    if (filter.to) {
      if (DATE_ONLY.test(filter.to)) add(`o.due_at < ((?::date + 1)::timestamp AT TIME ZONE '${HISTORY_TIMEZONE}')`, filter.to);
      else add('o.due_at <= ?', parseInstant(filter.to, 'Đến ngày không hợp lệ.'));
    }

    // Keyset thay OFFSET: danh sách sắp theo (due_at, id) giảm dần, nên trang sau
    // chỉ cần "nhỏ hơn con trỏ". OFFSET sẽ nhảy cóc hoặc lặp khi có phiếu mới chèn vào.
    if (filter.cursor) {
      const [dueAt, id] = filter.cursor.split('|');
      if (!isUuid(id)) throw new MaintenanceError('validation', 'Con trỏ trang không hợp lệ.');
      params.push(parseInstant(dueAt ?? '', 'Con trỏ trang không hợp lệ.'), id);
      where.push(`(o.due_at, o.id) < ($${params.length - 1}, $${params.length})`);
    }

    const predicate = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    // Thống kê tính trên toàn bộ tập lọc, không theo trang — Flow B cần "tổng số
    // lần" và "tỷ lệ đúng hạn" của cả kết quả lọc.
    const statsPredicate = predicate
      .replace(/ AND \(o\.due_at, o\.id\) < \(\$\d+, \$\d+\)/, '')
      .replace(/WHERE \(o\.due_at, o\.id\) < \(\$\d+, \$\d+\)/, '');
    const statsParams = filter.cursor ? params.slice(0, -2) : params;

    const [rows, stats] = await Promise.all([
      pool.query<Row>(
        `SELECT o.*, s.title AS schedule_title,
            COALESCE(o.asset_code, s.asset_code) AS asset_code,
            COALESCE(o.title, s.title) AS display_title
           FROM maintenance_schema.occurrences o
           LEFT JOIN maintenance_schema.schedules s ON s.id = o.schedule_id
           ${predicate}
          ORDER BY o.due_at DESC, o.id DESC
          LIMIT ${limit + 1}`,
        params,
      ),
      pool.query<Row>(
        `SELECT count(*) AS total,
                count(*) FILTER (WHERE o.status = 'completed') AS completed,
                count(*) FILTER (WHERE o.status = 'completed' AND o.completed_at <= o.due_at) AS on_time
           FROM maintenance_schema.occurrences o
           LEFT JOIN maintenance_schema.schedules s ON s.id = o.schedule_id
           ${statsPredicate}`,
        statsParams,
      ),
    ]);

    const items = rows.rows.slice(0, limit).map(mapOccurrence);
    const last = items[items.length - 1];
    const stat = stats.rows[0];
    const completed = Number(stat?.completed ?? 0);

    return {
      items,
      nextCursor:
        rows.rows.length > limit && last ? `${last.dueAt}|${last.id}` : undefined,
      stats: {
        total: Number(stat?.total ?? 0),
        completed,
        onTimeRate: completed > 0 ? Math.round((Number(stat?.on_time ?? 0) / completed) * 100) : 0,
      },
    };
  }

  async findOccurrence(tenantId: string, id: string): Promise<MaintenanceOccurrence | undefined> {
    // Cột id kiểu uuid: chuỗi lạ phải thành "không thấy" (404) chứ không phải lỗi 500 của DB.
    if (!isUuid(id)) return undefined;
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    const result = await pool.query<Row>(
      `SELECT o.*, s.title AS schedule_title,
          COALESCE(o.asset_code, s.asset_code) AS asset_code,
          COALESCE(o.title, s.title) AS display_title
         FROM maintenance_schema.occurrences o
         LEFT JOIN maintenance_schema.schedules s ON s.id = o.schedule_id
        WHERE o.id = $1`,
      [id],
    );
    return result.rows[0] ? mapOccurrence(result.rows[0]) : undefined;
  }

  /** Actor nội bộ có userId 'system' — không phải uuid, ghi NULL thay vì vỡ kiểu. */
  /**
   * Gỡ thiết bị khỏi ma trận bằng cách LƯU TRỮ lịch, không xoá: lịch ẩn khỏi ma trận và ngừng sinh phiếu, còn các phiếu
   * đã sinh (kể cả phiếu hoàn thành, nhật ký và tệp đính kèm) vẫn nằm trong Lịch sử. Trả về số lịch vừa lưu trữ.
   */
  async removeSchedulesForAsset(tenantId: string, assetCode: string): Promise<number> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    const result = await pool.query(
      `UPDATE maintenance_schema.schedules
          SET archived_at = now(), status = 'paused', paused_reason = 'MANUAL', updated_at = now()
        WHERE asset_code = $1 AND archived_at IS NULL`,
      [assetCode],
    );
    return result.rowCount ?? 0;
  }

  async markSchedulesDueNow(
    tenantId: string,
    assetCode: string,
    frequency?: string,
  ): Promise<number> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    const params: unknown[] = [assetCode];
    let query = `UPDATE maintenance_schema.schedules
        SET next_due_at = now(), updated_at = now()
      WHERE asset_code = $1 AND status = 'active'`;
    if (frequency) {
      params.push(frequency);
      query += ` AND frequency = $2`;
    }
    const result = await pool.query(query, params);
    return result.rowCount ?? 0;
  }

  /**
   * Bỏ qua đúng MỘT lần bảo trì: đẩy hạn sang chu kỳ kế, không sinh phiếu.
   *
   * Dùng khi lần đó đã thuê bên thứ ba làm, hoặc thiết bị đang ngừng vận hành.
   * Khác "ngưng tạo lịch" ở chỗ lịch vẫn chạy tiếp — chỉ nhảy qua một kỳ.
   *
   * Tính hạn mới từ hạn HIỆN TẠI chứ không từ hôm nay: lịch quý đến hạn ngày 1/9
   * mà bỏ qua vào ngày 15/9 thì kỳ sau vẫn phải là 1/12, không phải 15/12 — nếu
   * không, mỗi lần bỏ qua là lịch trôi đi vài ngày và sau vài năm lệch hẳn mùa.
   */
  async skipNextOccurrence(tenantId: string, scheduleId: string): Promise<MaintenanceSchedule> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    const current = await pool.query<Row>(
      `SELECT * FROM maintenance_schema.schedules WHERE id = $1`,
      [scheduleId],
    );
    const row = current.rows[0];
    if (!row) throw new MaintenanceError('not_found', 'Không tìm thấy lịch bảo trì.');

    const catalog = await readFrequencyCatalog(pool);
    const next = nextDue(asDate(row.next_due_at), String(row.frequency), catalog, anchorDayOf(dateOnly(row.start_date)));
    const updated = await pool.query<Row>(
      `UPDATE maintenance_schema.schedules
          SET next_due_at = $2, updated_at = now()
        WHERE id = $1 RETURNING *`,
      [scheduleId, next],
    );
    const saved = updated.rows[0];
    if (!saved) throw new MaintenanceError('not_found', 'Không cập nhật được lịch bảo trì.');
    return mapSchedule(saved);
  }

  async listSettings(tenantId: string): Promise<MaintenanceSettingsEntry<unknown>[]> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    const result = await pool.query<Row>(
      `SELECT key, value, version, updated_at, updated_by
         FROM maintenance_schema.module_settings
        ORDER BY key`,
    );
    return result.rows.map(mapSettingsEntry);
  }

  async putSetting(
    tenantId: string,
    key: string,
    value: unknown,
    updatedBy: string,
    expectedVersion?: number,
  ): Promise<MaintenanceSettingsEntry<unknown> | undefined> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    // WHERE nằm trên nhánh DO UPDATE: dòng chưa có thì INSERT đi thẳng, dòng đã
    // có mà version lệch thì không update và không trả dòng nào — bên gọi đọc
    // "không có dòng" thành xung đột version.
    const result = await pool.query<Row>(
      `INSERT INTO maintenance_schema.module_settings (key, value, version, updated_at, updated_by)
       VALUES ($1, $2::jsonb, 1, now(), $3)
       ON CONFLICT (key) DO UPDATE
          SET value = EXCLUDED.value,
              version = maintenance_schema.module_settings.version + 1,
              updated_at = now(),
              updated_by = EXCLUDED.updated_by
        WHERE $4::int IS NULL OR maintenance_schema.module_settings.version = $4::int
       RETURNING key, value, version, updated_at, updated_by`,
      [key, JSON.stringify(value), updatedBy, expectedVersion ?? null],
    );
    return result.rows[0] ? mapSettingsEntry(result.rows[0]) : undefined;
  }

  async getUserPreference(tenantId: string, userId: string, key: string): Promise<unknown | undefined> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    const result = await pool.query<Row>(
      `SELECT value FROM maintenance_schema.user_preferences WHERE user_id = $1 AND key = $2`,
      [userId, key],
    );
    return result.rows[0]?.value;
  }

  async setUserPreference(tenantId: string, userId: string, key: string, value: unknown): Promise<void> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    await pool.query(
      `INSERT INTO maintenance_schema.user_preferences (user_id, key, value, updated_at)
       VALUES ($1, $2, $3::jsonb, now())
       ON CONFLICT (user_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [userId, key, JSON.stringify(value)],
    );
  }

  async deleteUserPreference(tenantId: string, userId: string, key: string): Promise<void> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    await pool.query(
      `DELETE FROM maintenance_schema.user_preferences WHERE user_id = $1 AND key = $2`,
      [userId, key],
    );
  }

  private actorUuid(actor: MaintenanceActor): string | null {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(actor.userId)
      ? actor.userId
      : null;
  }

  async completeOccurrence(
    tenantId: string,
    actor: MaintenanceActor,
    id: string,
    note?: string,
    options?: { readonly override?: boolean },
  ): Promise<MaintenanceOccurrence> {
    if (!isUuid(id)) throw new MaintenanceError('not_found', 'Không tìm thấy phiếu bảo trì.');
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    const cleanNote = note?.trim() || null;
    const outcome = await inTransaction(pool, async (client) => {
      // Khoá dòng phiếu: kiểm hồ sơ Quy trình và đóng trong cùng một bước, sự kiện hoàn thành của Quy trình không chen vào giữa.
      const current = (
        await client.query<Row>(
          `SELECT o.id, o.status, o.procedure_instance_id, o.procedure_instance_code, o.procedure_status,
                  o.procedure_attempt, o.procedure_step_name
             FROM maintenance_schema.occurrences o
            WHERE o.id = $1
              FOR UPDATE OF o`,
          [id],
        )
      ).rows[0];
      if (!current) return { kind: 'missing' as const };
      if (current.status === 'completed') return { kind: 'closed' as const };

      const procedureStatus = current.procedure_status == null ? null : String(current.procedure_status);
      const attached = isProcedureAttached({
        procedureInstanceId: optional(current.procedure_instance_id),
        procedureStatus,
        procedureAttempt: Number(current.procedure_attempt ?? 1),
      });
      const procedureDone = procedureStatus === 'completed';
      const instanceCode = optional(current.procedure_instance_code);
      const stepName = optional(current.procedure_step_name);
      // Hồ sơ chưa có bản chiếu (phiếu có từ trước) mà đã gắn hồ sơ thì coi là đang chạy.
      const effectiveStatus = procedureStatus ?? 'running';

      if (attached && !procedureDone && !options?.override) {
        const message = completionBlockedMessage({ instanceCode, procedureStatus: effectiveStatus, stepName });
        await writeOccurrenceEvent(client, {
          occurrenceId: id,
          type: 'completion_blocked',
          actorId: this.actorUuid(actor),
          actorName: actor.displayName,
          summary: `${actorLabel(actor)} định hoàn thành phiếu nhưng bị chặn: hồ sơ Quy trình ${instanceCode ?? ''} ${procedurePositionText(effectiveStatus, stepName)}.`.replace(/\s+/g, ' '),
          detail: { instanceCode, procedureStatus: effectiveStatus, stepName, note: cleanNote },
        });
        return { kind: 'blocked' as const, message };
      }

      const mode: 'manual' | 'override' = attached && !procedureDone ? 'override' : 'manual';
      const result = await client.query<Row>(
        `UPDATE maintenance_schema.occurrences
          SET status = 'completed', completed_at = now(), completion_note = $2,
              completed_by = $3, completed_by_name = $4, completion_mode = $5
        WHERE id = $1 AND status <> 'completed'
        RETURNING id, code, ${NOTIFICATION_TITLE_SQL} AS title, assignee_id, created_by`,
        [id, cleanNote, this.actorUuid(actor), actor.displayName, mode],
      );
      const row = result.rows[0];
      if (!row) return { kind: 'closed' as const };
      await writeOccurrenceEvent(client, {
        occurrenceId: id,
        type: 'completed',
        actorId: this.actorUuid(actor),
        actorName: actor.displayName,
        summary:
          mode === 'override'
            ? `Quản trị đóng tay khi hồ sơ chưa hoàn thành: ${cleanNote ?? ''}`.trim()
            : `${actorLabel(actor)} hoàn thành phiếu${cleanNote ? `: ${cleanNote}` : '.'}`,
        detail: { completionMode: mode, note: cleanNote, instanceCode, procedureStatus },
      });
      await writeMaintenanceOutbox(
        client,
        tenantId,
        maintenanceOccurrenceEvent('completed', {
          occurrenceId: String(row.id),
          code: row.code ? String(row.code) : undefined,
          title: row.title ? String(row.title) : 'Phiếu bảo trì',
          assigneeUserId: row.assignee_id ? String(row.assignee_id) : undefined,
          actorUserId: this.actorUuid(actor) ?? undefined,
          recipientUserIds: row.created_by ? [String(row.created_by)] : [],
        }),
      );
      return { kind: 'done' as const };
    });
    if (outcome.kind === 'blocked') {
      throw new MaintenanceError('conflict', outcome.message, 'PROCEDURE_NOT_COMPLETED');
    }
    if (outcome.kind !== 'done') {
      throw new MaintenanceError(
        outcome.kind === 'closed' ? 'conflict' : 'not_found',
        outcome.kind === 'closed' ? 'Phiếu này đã được đánh dấu hoàn thành.' : 'Không tìm thấy phiếu bảo trì.',
      );
    }
    const saved = await this.findOccurrence(tenantId, id);
    if (!saved) throw new MaintenanceError('not_found', 'Không tìm thấy phiếu bảo trì.');
    return saved;
  }

  async listOccurrenceEvents(tenantId: string, id: string): Promise<OccurrenceEvent[] | undefined> {
    if (!isUuid(id)) return undefined;
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    const [occurrence, events] = await Promise.all([
      pool.query<Row>(
        `SELECT o.id, o.kind, o.code, o.created_at, o.created_by, o.created_by_name,
                COALESCE(o.title, s.title) AS title
           FROM maintenance_schema.occurrences o
           LEFT JOIN maintenance_schema.schedules s ON s.id = o.schedule_id
          WHERE o.id = $1`,
        [id],
      ),
      pool.query<Row>(
        `SELECT id, occurrence_id, at, type, actor_id, actor_name, summary, detail
           FROM maintenance_schema.occurrence_events
          WHERE occurrence_id = $1
          ORDER BY at, seq`,
        [id],
      ),
    ]);
    const base = occurrence.rows[0];
    if (!base) return undefined;
    const items = events.rows.map(mapOccurrenceEvent);
    // Phiếu có từ trước khi có lịch sử: dựng một dòng 'created' từ ngày tạo để màn hình không trống.
    if (!items.some((item) => item.type === 'created')) {
      const title = base.title ? String(base.title) : 'Phiếu bảo trì';
      items.unshift({
        id: `synthetic:created:${String(base.id)}`,
        occurrenceId: String(base.id),
        at: iso(base.created_at),
        type: 'created',
        actorId: optional(base.created_by),
        actorName: optional(base.created_by_name),
        summary:
          base.kind === 'incident'
            ? `Ghi nhận sự cố${base.code ? ` ${String(base.code)}` : ''}: ${title}`
            : `Phiếu bảo trì định kỳ “${title}” được sinh theo lịch`,
      });
    }
    return items;
  }

  async saveProcedureProjection(
    tenantId: string,
    id: string,
    instanceId: string,
    projection: ProcedureProjectionUpdate,
  ): Promise<void> {
    if (!isUuid(id) || !isUuid(instanceId) || !isProcedureStatus(projection.status)) return;
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    // `undefined` giữ nguyên cột, `null` xoá; cờ boolean đi kèm để phân biệt hai trường hợp trong một câu lệnh.
    const field = (value: unknown) => [value !== undefined, value ?? null] as const;
    const [hasStep, step] = field(projection.stepName);
    const [hasLabel, label] = field(projection.assigneeLabel);
    const [hasDone, done] = field(projection.stepsDone);
    const [hasTotal, total] = field(projection.stepsTotal);
    const [hasCDone, cDone] = field(projection.checklistDone);
    const [hasCTotal, cTotal] = field(projection.checklistTotal);
    const [hasReason, reason] = field(projection.rejectionReason);
    await pool.query(
      `UPDATE maintenance_schema.occurrences
          SET procedure_status = $3,
              procedure_step_name = CASE WHEN $4::boolean THEN $5 ELSE procedure_step_name END,
              procedure_assignee_label = CASE WHEN $6::boolean THEN $7 ELSE procedure_assignee_label END,
              procedure_steps_done = CASE WHEN $8::boolean THEN $9::int ELSE procedure_steps_done END,
              procedure_steps_total = CASE WHEN $10::boolean THEN $11::int ELSE procedure_steps_total END,
              procedure_checklist_done = CASE WHEN $12::boolean THEN $13::int ELSE procedure_checklist_done END,
              procedure_checklist_total = CASE WHEN $14::boolean THEN $15::int ELSE procedure_checklist_total END,
              procedure_rejection_reason = CASE WHEN $16::boolean THEN $17 ELSE procedure_rejection_reason END,
              procedure_updated_at = now()
        WHERE id = $1 AND procedure_instance_id = $2 AND status <> 'completed'`,
      [id, instanceId, projection.status, hasStep, step, hasLabel, label, hasDone, done, hasTotal, total,
        hasCDone, cDone, hasCTotal, cTotal, hasReason, reason],
    );
  }

  async listProcedureResultsToReconcile(tenantId: string, limit: number): Promise<ProcedureReconcileCandidate[]> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    const result = await pool.query(
      `SELECT id, procedure_instance_id, procedure_instance_code, procedure_status
         FROM maintenance_schema.occurrences
        WHERE status <> 'completed'
          AND procedure_instance_id IS NOT NULL
          AND (procedure_status IS NULL OR procedure_status IN ('running', 'completed'))
        ORDER BY COALESCE(procedure_updated_at, created_at) ASC
        LIMIT $1`,
      [Math.max(1, Math.min(200, limit))],
    ).catch((error: { code?: string }) => {
      // DB chưa có migration 0012 (cột procedure_status): không có gì để đối chiếu.
      if (error?.code === '42703') return { rows: [] as Record<string, unknown>[] };
      throw error;
    });
    return result.rows.map((row: Record<string, unknown>) => ({
      occurrenceId: String(row['id']),
      instanceId: String(row['procedure_instance_id']),
      instanceCode: row['procedure_instance_code'] ? String(row['procedure_instance_code']) : undefined,
      procedureStatus: (row['procedure_status'] as string | null) ?? null,
    }));
  }

  async applyProcedureOutcome(tenantId: string, outcome: ProcedureOutcome): Promise<'applied' | 'ignored' | 'not_ready'> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    return applyProcedureEvent(pool, tenantId, 'procedure.instance.completed', {
      sourceType: 'maintenance_occurrence',
      sourceId: outcome.occurrenceId,
      instanceId: outcome.instanceId,
      instanceCode: outcome.instanceCode,
      status: outcome.status,
      completedAt: outcome.completedAt,
      actorName: outcome.actorName,
      reason: outcome.reason,
      finalStepName: outcome.finalStepName,
    });
  }

  async createIncident(
    tenantId: string,
    actor: MaintenanceActor,
    input: CreateIncidentRecord,
  ): Promise<MaintenanceOccurrence> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    const id = randomUUID();
    const code = `INC-${new Date().getFullYear()}-${id.slice(0, 4).toUpperCase()}`;
    const hasProcedure = Boolean(input.procedureDefinitionId);
    // Cột assignee_id kiểu uuid: id lạ thành NULL (như createSchedule) chứ không làm vỡ câu lệnh bằng lỗi 500.
    const assigneeId = asUuid(input.assigneeId);

    await inTransaction(pool, async (client) => {
      // Cột của migration 0013 (khách CRM, chat Connect, SLA): DB chưa chạy 0013 thì ghi như cũ; mức Khẩn cấp chưa nhận được.
      const extended = await connectColumnsReady(client, tenantId);
      if (!extended && input.priority === 'Emergency') {
        throw new MaintenanceError('unavailable', 'Bảo trì chưa cập nhật cơ sở dữ liệu (0013): chưa dùng được mức Khẩn cấp.');
      }
      await client.query(
        `INSERT INTO maintenance_schema.occurrences
        (id, schedule_id, kind, code, title, asset_code, description, due_at, status,
         priority, procedure_definition_id, assignee_id, assignee_name,
         idempotency_key, created_by, created_by_name)
       VALUES ($1, NULL, 'incident', $2, $3, $4, $5, COALESCE($14::timestamptz, now()), $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        id, code, input.title.trim(), input.assetCode.trim(), input.description?.trim() || null,
        hasProcedure ? 'dispatch_pending' : 'in_progress',
        input.priority ?? 'High',
        input.procedureDefinitionId ?? null,
        assigneeId, assigneeId ? input.assigneeName?.trim().slice(0, 180) || null : null,
        `maintenance:incident:${id}`,
        this.actorUuid(actor), actor.displayName,
        // Giờ xảy ra sự cố (đã được tầng ứng dụng kiểm); bỏ trống là lúc ghi nhận.
        input.occurredAt ?? null,
        ],
      );
      if (extended && (input.crmCustomerId || input.connect || input.slaResolveDueAt)) {
        await client.query(
          `UPDATE maintenance_schema.occurrences
              SET crm_customer_id = $2::uuid, connect_conversation_id = $3::uuid, connect_message_id = $4::uuid,
                  sla_response_due_at = $5::timestamptz, sla_resolve_due_at = $6::timestamptz
            WHERE id = $1`,
          [
            id, asUuid(input.crmCustomerId), asUuid(input.connect?.conversationId), asUuid(input.connect?.messageId),
            input.slaResponseDueAt ?? null, input.slaResolveDueAt ?? null,
          ],
        );
      }
      await writeOccurrenceEvent(client, {
        occurrenceId: id,
        type: 'created',
        actorId: this.actorUuid(actor),
        actorName: actor.displayName,
        summary: `${actorLabel(actor)} ghi nhận sự cố ${code}: ${input.title.trim()}`,
        detail: {
          kind: 'incident',
          assetCode: input.assetCode.trim(),
          priority: input.priority ?? 'High',
          occurredAt: input.occurredAt,
          procedureDefinitionId: input.procedureDefinitionId,
        },
      });
      if (assigneeId) {
        const assigneeName = input.assigneeName?.trim().slice(0, 180) || null;
        await writeOccurrenceEvent(client, {
          occurrenceId: id,
          type: 'assigned',
          actorId: this.actorUuid(actor),
          actorName: actor.displayName,
          summary: `${actorLabel(actor)} giao phiếu cho ${assigneeName ?? 'người phụ trách'}`,
          detail: { toId: assigneeId, toName: assigneeName },
        });
        await writeMaintenanceOutbox(
          client,
          tenantId,
          maintenanceOccurrenceEvent('assigned', {
            occurrenceId: id,
            code,
            title: input.title.trim(),
            assigneeUserId: assigneeId,
            actorUserId: this.actorUuid(actor) ?? undefined,
          }),
          // Sự cố vừa tạo từ chat: Connect tự dựng thẻ phiếu và dòng "đã điều …" đầu tiên, không đồng bộ lần này.
          { connectSync: false },
        );
      }
    });

    // Dispatch nằm ngoài transaction chèn, đúng như generateDueOccurrences: giữ
    // một lời gọi HTTP bên trong transaction sẽ khoá hàng suốt vòng round-trip.
    if (hasProcedure) {
      await this.dispatchToProcedure(pool, tenantId, {
        occurrenceId: id,
        idempotencyKey: `maintenance:incident:${id}`,
        title: input.title.trim(),
        definitionId: input.procedureDefinitionId as string,
        assetCode: input.assetCode.trim() || null,
        assigneeId,
        assigneeName: assigneeId ? input.assigneeName?.trim().slice(0, 180) || null : null,
      });
    }

    const saved = await this.findOccurrence(tenantId, id);
    if (!saved) throw new MaintenanceError('not_found', 'Không đọc lại được sự cố vừa tạo.');
    return saved;
  }

  async checkInOccurrence(tenantId: string, actor: MaintenanceActor, id: string, note: string | null): Promise<MaintenanceOccurrence> {
    if (!isUuid(id)) throw new MaintenanceError('not_found', 'Không tìm thấy phiếu bảo trì.');
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    await inTransaction(pool, async (client) => {
      if (!(await connectColumnsReady(client, tenantId))) {
        throw new MaintenanceError('unavailable', 'Bảo trì chưa cập nhật cơ sở dữ liệu (0013): chưa check-in được.');
      }
      const result = await client.query<Row>(
        `UPDATE maintenance_schema.occurrences SET checked_in_at = now(), check_in_note = $2
          WHERE id = $1 AND status <> 'completed' RETURNING id`,
        [id, note],
      );
      if (!result.rows[0]) throw new MaintenanceError('conflict', 'Phiếu đã hoàn thành hoặc không còn.');
      const who = actorLabel(actor);
      await writeOccurrenceEvent(client, {
        occurrenceId: id,
        type: 'checked_in',
        actorId: this.actorUuid(actor),
        actorName: actor.displayName,
        summary: `${who} đã check-in${note ? ` tại ${note}` : ' tại hiện trường'}`,
        detail: { note },
      });
      await writeIncidentConnectSync(client, tenantId, id, 'checked_in', { actorName: actor.displayName });
    });
    const saved = await this.findOccurrence(tenantId, id);
    if (!saved) throw new MaintenanceError('not_found', 'Không tìm thấy phiếu bảo trì.');
    return saved;
  }

  async recordAcceptance(
    tenantId: string,
    actor: MaintenanceActor,
    id: string,
    input: { readonly decision: 'accepted' | 'rejected'; readonly note: string | null; readonly byName: string | null },
  ): Promise<MaintenanceOccurrence> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    await inTransaction(pool, async (client) => {
      if (!(await connectColumnsReady(client, tenantId))) {
        throw new MaintenanceError('unavailable', 'Bảo trì chưa cập nhật cơ sở dữ liệu (0013): chưa nghiệm thu được.');
      }
      const current = (
        await client.query<Row>(
          `SELECT id, kind, status, acceptance_decision FROM maintenance_schema.occurrences WHERE id = $1 FOR UPDATE`,
          [id],
        )
      ).rows[0];
      if (!current) throw new MaintenanceError('not_found', 'Không tìm thấy phiếu bảo trì.');
      if (current.status !== 'completed') throw new MaintenanceError('conflict', 'Phiếu chưa hoàn thành nên chưa nghiệm thu được.');
      if (current.acceptance_decision === 'accepted') throw new MaintenanceError('conflict', 'Phiếu đã được nghiệm thu.');
      const by = input.byName ?? 'Khách hàng';
      if (input.decision === 'accepted') {
        await client.query(
          `UPDATE maintenance_schema.occurrences
              SET acceptance_decision = 'accepted', acceptance_note = $2, acceptance_by_name = $3, acceptance_at = now()
            WHERE id = $1`,
          [id, input.note, by],
        );
        await writeOccurrenceEvent(client, {
          occurrenceId: id,
          type: 'accepted',
          actorName: by,
          summary: `${by} nghiệm thu phiếu${input.note ? `: ${input.note}` : ''}`,
          detail: { note: input.note, via: 'connect' },
        });
        await writeIncidentConnectSync(client, tenantId, id, 'accepted', { actorName: by });
        return;
      }
      // Chưa đạt: phiếu mở lại để xử lý tiếp (giữ người được giao, bỏ mốc hoàn thành).
      await client.query(
        `UPDATE maintenance_schema.occurrences
            SET acceptance_decision = 'rejected', acceptance_note = $2, acceptance_by_name = $3, acceptance_at = now(),
                status = 'in_progress', completed_at = NULL, completed_by = NULL, completed_by_name = NULL, completion_mode = NULL
          WHERE id = $1`,
        [id, input.note, by],
      );
      await writeOccurrenceEvent(client, {
        occurrenceId: id,
        type: 'acceptance_rejected',
        actorName: by,
        summary: `${by} báo chưa đạt${input.note ? `: ${input.note}` : ''}. Phiếu mở lại để xử lý tiếp.`,
        detail: { note: input.note, via: 'connect' },
      });
      await writeIncidentConnectSync(client, tenantId, id, 'acceptance_rejected', { actorName: by, summary: input.note });
    });
    void actor;
    const saved = await this.findOccurrence(tenantId, id);
    if (!saved) throw new MaintenanceError('not_found', 'Không tìm thấy phiếu bảo trì.');
    return saved;
  }

  async openOccurrencesByAssignee(tenantId: string): Promise<{ userId: string; open: number }[]> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    const result = await pool.query<Row>(
      `SELECT assignee_id::text AS user_id, count(*)::int AS open
         FROM maintenance_schema.occurrences
        WHERE assignee_id IS NOT NULL AND status <> 'completed'
        GROUP BY assignee_id`,
    );
    return result.rows.map((row: Row) => ({ userId: String(row.user_id), open: Number(row.open ?? 0) }));
  }

  /**
   * `options.now` chỉ để kiểm thử cố định "hôm nay".
   *
   * Ngày bắt đầu đã qua không được sinh phiếu bù cho các kỳ đã qua: `start_date` giữ đúng ngày người dùng chọn, còn hạn
   * đầu tiên (`next_due_at`) dời tới mốc chu kỳ đầu tiên từ hôm nay trở đi, vẫn đúng nhịp xuất phát từ ngày đã chọn.
   */
  async createSchedule(
    tenantId: string,
    input: CreateMaintenanceScheduleRequest,
    options?: { readonly now?: Date },
  ): Promise<MaintenanceSchedule> {
    if (!isDateOnly(input.startDate)) {
      throw new MaintenanceError('validation', 'Ngày bắt đầu phải là ngày hợp lệ dạng YYYY-MM-DD.');
    }
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    const id = randomUUID();
    const code = `SCH-${id.slice(0, 8).toUpperCase()}`;
    const title = input.procedureDefinitionId
      ? `Bảo trì ${input.assetCode}`
      : `Quản lý ${input.assetCode}`;
    // Một thiết bị chỉ có MỘT lịch cho mỗi tần suất: lịch thứ hai sinh phiếu trùng mỗi kỳ và làm ma trận (mỗi ô một lịch)
    // hiển thị sai. Muốn đổi thì bật lại hoặc sửa lịch hiện có.
    const existing = (
      await pool.query<Row>(
        `SELECT code, status FROM maintenance_schema.schedules
          WHERE asset_code = $1 AND frequency = $2 AND archived_at IS NULL LIMIT 1`,
        [input.assetCode, input.frequency],
      )
    ).rows[0];
    if (existing) {
      throw new MaintenanceError(
        'conflict',
        `Thiết bị ${input.assetCode} đã có lịch tần suất "${input.frequency}" (${String(existing.code)}${
          existing.status === 'active' ? '' : ', đang ' + (existing.status === 'paused' ? 'tạm dừng' : 'ở trạng thái nháp')
        }). Hãy bật hoặc sửa lịch đó thay vì tạo thêm.`,
      );
    }
    const interval = (await readFrequencyCatalog(pool)).get(input.frequency) ?? { unit: 'month', count: 1 };
    const firstDue = firstDueDate(input.startDate, todayInVietnam(options?.now), interval.unit, interval.count);
    try {
      const result = await pool.query<Row>(`INSERT INTO maintenance_schema.schedules
        (id, code, title, asset_code, procedure_definition_id, frequency, priority, status, start_date, timezone, next_due_at, assignee_id, assignee_name)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,${vietnamMidnight('$11')},$12,$13) RETURNING *`, [
        id, code, title, input.assetCode, input.procedureDefinitionId ?? null, input.frequency,
        input.priority ?? 'Normal', input.activate ? 'active' : 'draft', input.startDate,
        input.timezone ?? 'Asia/Ho_Chi_Minh', firstDue,
        asUuid(input.assigneeId), asUuid(input.assigneeId) ? (input.assigneeName?.trim() || null) : null,
      ]);
      if (!result.rows[0]) throw new MaintenanceError('not_found', 'Không thể tạo lịch bảo trì.');
      return mapSchedule(result.rows[0]);
    } catch (error) {
      if (error instanceof MaintenanceError) throw error;
      this.translateDatabaseError(error, 'Lỗi tạo lịch bảo trì.');
    }
  }

  async updateSchedule(
    tenantId: string,
    id: string,
    input: UpdateMaintenanceScheduleRequest,
    options?: { readonly nextDueAt?: string; readonly now?: Date },
  ): Promise<MaintenanceSchedule> {
    if (options?.nextDueAt !== undefined && !isDateOnly(options.nextDueAt)) {
      throw new MaintenanceError('validation', 'Ngày bắt đầu phải là ngày hợp lệ dạng YYYY-MM-DD.');
    }
    const pool = await this.pools.forTenant(this.references.require(tenantId));

    // Bật lại một lịch đang tạm dừng/nháp: hạn cũ có thể đã qua nhiều kỳ, để nguyên thì scheduler sinh dồn phiếu quá
    // hạn từng phút một. Dời sang mốc chu kỳ đầu tiên từ hôm nay trở đi, vẫn đúng nhịp: xuất phát từ ngày người dùng chọn
    // (cũng là ngày bắt đầu mới của lịch) hoặc, không chọn thì từ ngày bắt đầu hiện có.
    let nextDueDate: string | null = null;
    let startDate: string | null = null;
    if (input.status === 'active') {
      const current = (
        await pool.query<Row>(
          `SELECT status, frequency, next_due_at, start_date FROM maintenance_schema.schedules WHERE id = $1`,
          [id],
        )
      ).rows[0];
      if (current && current.status !== 'active') {
        const today = todayInVietnam(options?.now);
        const chosen = options?.nextDueAt;
        const rhythmStart = chosen ?? dateOnly(current.start_date);
        const lapsed = !current.next_due_at || todayInVietnam(asDate(current.next_due_at)) < today;
        if ((chosen || lapsed) && isDateOnly(rhythmStart)) {
          const interval = (await readFrequencyCatalog(pool)).get(String(current.frequency)) ?? { unit: 'month', count: 1 };
          nextDueDate = firstDueDate(rhythmStart, today, interval.unit, interval.count);
          if (chosen) startDate = chosen;
        }
      }
    }

    const result = await pool.query<Row>(`UPDATE maintenance_schema.schedules SET
      status=COALESCE($2,status),
      priority=COALESCE($3,priority),
      paused_reason=CASE WHEN $2='paused' THEN 'MANUAL' WHEN $2='active' THEN NULL ELSE paused_reason END,
      procedure_definition_id=CASE WHEN $4::boolean THEN $5 ELSE procedure_definition_id END,
      next_due_at=COALESCE(${vietnamMidnight('$6')},next_due_at),
      start_date=COALESCE($7::date,start_date),
      assignee_id=CASE WHEN $8::boolean THEN $9::uuid ELSE assignee_id END,
      assignee_name=CASE WHEN $8::boolean THEN $10 ELSE assignee_name END,
      updated_at=now() WHERE id=$1 RETURNING *`, [
      id, input.status ?? null, input.priority ?? null,
      'procedureDefinitionId' in input, input.procedureDefinitionId ?? null,
      nextDueDate, startDate,
      'assigneeId' in input, asUuid(input.assigneeId),
      asUuid(input.assigneeId) ? (input.assigneeName?.trim() || null) : null,
    ]);
    if (!result.rows[0]) throw new MaintenanceError('not_found', 'Không tìm thấy lịch bảo trì.');
    return mapSchedule(result.rows[0]);
  }

  /**
   * Xoá THẬT một lịch, chỉ khi lịch chưa sinh phiếu nào. Đã có phiếu thì giữ lịch (phiếu còn tham chiếu và Lịch sử cần
   * nó): người dùng phải tạm dừng hoặc gỡ thiết bị khỏi ma trận (lưu trữ) thay vì xoá.
   */
  async deleteSchedule(tenantId: string, id: string): Promise<void> {
    if (!isUuid(id)) throw new MaintenanceError('not_found', 'Không tìm thấy lịch bảo trì.');
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    const alreadyGenerated = new MaintenanceError('conflict', SCHEDULE_HAS_OCCURRENCES_MESSAGE);
    let deleted: number;
    try {
      // Một câu lệnh: kiểm "chưa có phiếu" và xoá cùng lúc, không để scheduler chen vào giữa. Phiếu sinh ra sau thời
      // điểm kiểm sẽ bị ràng buộc khoá ngoại chặn (23503) và cũng thành 409.
      const result = await pool.query(
        `DELETE FROM maintenance_schema.schedules s
          WHERE s.id = $1
            AND NOT EXISTS (SELECT 1 FROM maintenance_schema.occurrences o WHERE o.schedule_id = s.id)`,
        [id],
      );
      deleted = result.rowCount ?? 0;
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && String(error.code) === '23503') throw alreadyGenerated;
      throw error;
    }
    if (deleted > 0) return;
    const exists = await pool.query<Row>(`SELECT 1 FROM maintenance_schema.schedules WHERE id = $1`, [id]);
    if (!exists.rows[0]) throw new MaintenanceError('not_found', 'Không tìm thấy lịch bảo trì.');
    throw alreadyGenerated;
  }

  /**
   * Giao, đổi hoặc bỏ người phụ trách của một phiếu CHƯA ĐÓNG. Khoá dòng để so với người cũ và đổi cùng một transaction
   * với sự kiện 'assigned': chỉ báo cho người MỚI được giao; bỏ người hoặc giao lại đúng người cũ thì không báo.
   * Bỏ người (`assigneeId` null) xoá cả tên.
   */
  async assignOccurrence(
    tenantId: string,
    actor: MaintenanceActor,
    id: string,
    input: AssignMaintenanceOccurrenceRequest,
  ): Promise<MaintenanceOccurrence> {
    if (!isUuid(id)) throw new MaintenanceError('not_found', 'Không tìm thấy phiếu bảo trì.');
    const assigneeId = asUuid(input.assigneeId);
    const assigneeName = assigneeId ? input.assigneeName?.trim().slice(0, 180) || null : null;
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    await inTransaction(pool, async (client) => {
      const current = (
        await client.query<Row>(
          `SELECT o.id, o.code, o.status, o.assignee_id, o.assignee_name, COALESCE(o.title, s.title) AS title
             FROM maintenance_schema.occurrences o
             LEFT JOIN maintenance_schema.schedules s ON s.id = o.schedule_id
            WHERE o.id = $1
              FOR UPDATE OF o`,
          [id],
        )
      ).rows[0];
      if (!current) throw new MaintenanceError('not_found', 'Không tìm thấy phiếu bảo trì.');
      if (current.status === 'completed') {
        throw new MaintenanceError('conflict', 'Phiếu đã hoàn thành, không đổi người phụ trách được.');
      }
      await client.query(
        `UPDATE maintenance_schema.occurrences SET assignee_id = $2, assignee_name = $3 WHERE id = $1`,
        [id, assigneeId, assigneeName],
      );
      const previous = current.assignee_id ? String(current.assignee_id).toLowerCase() : null;
      const previousName = current.assignee_name ? String(current.assignee_name) : null;
      if (previous !== (assigneeId ? assigneeId.toLowerCase() : null) || previousName !== assigneeName) {
        const who = actorLabel(actor);
        const summary = !assigneeId
          ? `${who} bỏ người phụ trách${previousName ? ` (${previousName})` : ''}`
          : previous && previous !== assigneeId.toLowerCase()
            ? `${who} đổi người phụ trách từ ${previousName ?? 'người cũ'} sang ${assigneeName ?? 'người mới'}`
            : previous
              ? `${who} cập nhật tên người phụ trách thành ${assigneeName ?? '(trống)'}`
              : `${who} giao phiếu cho ${assigneeName ?? 'người phụ trách'}`;
        await writeOccurrenceEvent(client, {
          occurrenceId: id,
          type: 'assigned',
          actorId: this.actorUuid(actor),
          actorName: actor.displayName,
          summary,
          detail: { fromId: current.assignee_id ?? null, fromName: previousName, toId: assigneeId, toName: assigneeName },
        });
      }
      if (assigneeId && assigneeId.toLowerCase() !== previous) {
        await writeMaintenanceOutbox(
          client,
          tenantId,
          maintenanceOccurrenceEvent('assigned', {
            occurrenceId: id,
            code: current.code ? String(current.code) : undefined,
            title: current.title ? String(current.title) : 'Phiếu bảo trì',
            assigneeUserId: assigneeId,
            actorUserId: this.actorUuid(actor) ?? undefined,
          }),
        );
      }
    });
    const saved = await this.findOccurrence(tenantId, id);
    if (!saved) throw new MaintenanceError('not_found', 'Không tìm thấy phiếu bảo trì.');
    return saved;
  }

  /**
   * Runs in two phases on purpose.
   *
   * Phase 1 (one transaction): claim due schedules, insert occurrences, advance
   * next_due_at. Phase 2 (no transaction): call Procedure over HTTP and record the
   * outcome per occurrence.
   *
   * They must stay separate. Doing the HTTP call inside the transaction would hold
   * row locks across a network round trip, and — worse — a failed call aborts the
   * transaction, so the "mark as failed" recovery write would itself fail with
   * "current transaction is aborted".
   */
  async generateDueOccurrences(tenantId: string, now: Date): Promise<number> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));

    const pending = await inTransaction(pool, async (client) => {
      const lock = await client.query<{ acquired: boolean }>(
        `SELECT pg_try_advisory_xact_lock(hashtext('maintenance-scheduler')) AS acquired`,
      );
      if (!lock.rows[0]?.acquired) return [];
      const due = await client.query<Row>(`SELECT s.*, p.version_number AS procedure_version
        FROM maintenance_schema.schedules s
        LEFT JOIN maintenance_schema.procedure_catalog p ON p.definition_id=s.procedure_definition_id
        WHERE s.status='active' AND s.next_due_at <= $1 FOR UPDATE OF s SKIP LOCKED`, [now]);

      // Đọc một lần cho cả lượt: mọi lịch trong lượt này dùng chung một bản
      // danh mục tần suất.
      const frequencyCatalog = await readFrequencyCatalog(client);
      const claimed: DispatchTarget[] = [];
      for (const schedule of due.rows) {
        const target = await this.insertOccurrence(client, schedule, frequencyCatalog, tenantId);
        if (target) claimed.push(target);
      }
      return claimed;
    });

    for (const target of pending) {
      if (target.definitionId) await this.dispatchToProcedure(pool, tenantId, target);
    }
    return pending.length;
  }

  /**
   * Re-dispatches occurrences left in 'dispatch_pending'.
   *
   * There is no distributed transaction with Procedure, so a crash between the
   * HTTP call and the status write strands an occurrence: the work order may or
   * may not exist. Retrying is safe because idempotencyKey is derived from
   * (scheduleId, dueAt) — Procedure returns the existing instance rather than
   * creating a second one, so this converges either way.
   *
   * `staleAfterMs` keeps the sweep off occurrences the scheduler is dispatching
   * right now; only ones stuck longer than that are retried.
   */
  async reconcileStuckDispatches(
    tenantId: string,
    now: Date,
    staleAfterMs = 5 * 60_000,
    limit = 50,
  ): Promise<number> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    const staleBefore = new Date(now.getTime() - staleAfterMs);

    const stuck = await pool.query<Row>(
      // LEFT JOIN + COALESCE: sự cố không có lịch, quy trình xử lý nằm ngay trên
      // chính nó. INNER JOIN sẽ khiến sự cố kẹt dispatch không bao giờ được gửi lại.
      `SELECT o.id, o.idempotency_key, o.procedure_attempt,
              COALESCE(o.title, s.title) AS title,
              COALESCE(o.procedure_definition_id, s.procedure_definition_id) AS procedure_definition_id,
              COALESCE(o.asset_code, s.asset_code) AS asset_code,
              o.assignee_id, o.assignee_name
         FROM maintenance_schema.occurrences o
         LEFT JOIN maintenance_schema.schedules s ON s.id = o.schedule_id
        WHERE o.status = 'dispatch_pending'
          AND o.procedure_instance_id IS NULL
          AND COALESCE(o.procedure_definition_id, s.procedure_definition_id) IS NOT NULL
          AND COALESCE(o.dispatch_attempted_at, o.created_at) < $1
        ORDER BY o.created_at
        LIMIT $2`,
      [staleBefore, limit],
    );

    let recovered = 0;
    for (const row of stuck.rows) {
      await this.dispatchToProcedure(pool, tenantId, {
        occurrenceId: String(row.id),
        idempotencyKey: dispatchIdempotencyKey(String(row.idempotency_key), Number(row.procedure_attempt ?? 1)),
        title: String(row.title),
        definitionId: String(row.procedure_definition_id),
        assetCode: row.asset_code ? String(row.asset_code) : null,
        assigneeId: row.assignee_id ? String(row.assignee_id) : null,
        assigneeName: row.assignee_id && row.assignee_name ? String(row.assignee_name) : null,
      });
      recovered += 1;
    }
    return recovered;
  }

  /** Inserts the occurrence and moves the schedule forward. No network I/O here. */
  private async insertOccurrence(
    client: PoolClient,
    schedule: Row,
    frequencyCatalog: ReadonlyMap<string, { unit: string; count: number }>,
    tenantId: string,
  ): Promise<DispatchTarget | null> {
    const occurrenceId = randomUUID();
    const dueAt = asDate(schedule.next_due_at);
    const idempotencyKey = `maintenance:${String(schedule.id)}:${dueAt.toISOString()}`;
    const hasProcedure = Boolean(schedule.procedure_definition_id && schedule.procedure_version);

    // Phiếu định kỳ nhận người phụ trách của lịch, để "Việc của tôi" và thông báo được giao việc dùng được.
    const assigneeId = asUuid(schedule.assignee_id as string | null | undefined);
    const assigneeName = assigneeId && schedule.assignee_name ? String(schedule.assignee_name) : null;
    const inserted = await client.query(`INSERT INTO maintenance_schema.occurrences
      (id, schedule_id, due_at, status, idempotency_key, priority, assignee_id, assignee_name)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING id`, [
      occurrenceId, schedule.id, dueAt, hasProcedure ? 'dispatch_pending' : 'planned',
      idempotencyKey, schedule.priority ?? 'Normal', assigneeId, assigneeName,
    ]);
    if (inserted.rowCount) {
      await writeOccurrenceEvent(client, {
        occurrenceId,
        type: 'created',
        summary: `Hệ thống sinh phiếu theo lịch “${String(schedule.title)}”, hạn ${formatVietnamDate(dueAt)}`,
        detail: { kind: 'preventive', scheduleId: String(schedule.id), dueAt: dueAt.toISOString() },
      });
      if (assigneeId) {
        await writeOccurrenceEvent(client, {
          occurrenceId,
          type: 'assigned',
          summary: `Hệ thống giao phiếu cho ${assigneeName ?? 'người phụ trách'} theo người phụ trách của lịch`,
          detail: { toId: assigneeId, toName: assigneeName },
        });
      }
    }
    if (inserted.rowCount && assigneeId) {
      await writeMaintenanceOutbox(
        client,
        tenantId,
        maintenanceOccurrenceEvent('assigned', {
          occurrenceId,
          title: String(schedule.title),
          assigneeUserId: assigneeId,
        }),
      );
    }

    await client.query(`UPDATE maintenance_schema.schedules SET next_due_at=$2,updated_at=now() WHERE id=$1`, [
      // Ngày neo là ngày trong tháng của start_date để lịch tháng không trôi sau tháng ngắn (31/01 -> 28/02 -> 31/03).
      schedule.id, nextDue(dueAt, String(schedule.frequency), frequencyCatalog, anchorDayOf(dateOnly(schedule.start_date))),
    ]);

    if (!inserted.rowCount) return null;
    return {
      occurrenceId,
      idempotencyKey,
      title: String(schedule.title),
      definitionId: hasProcedure ? String(schedule.procedure_definition_id) : null,
      assetCode: schedule.asset_code ? String(schedule.asset_code) : null,
      assigneeId,
      assigneeName,
    };
  }

  /** Each occurrence gets its own statement, so one failure cannot poison the rest. */
  private async dispatchToProcedure(
    pool: Awaited<ReturnType<PostgresPoolRegistry['forTenant']>>,
    tenantId: string,
    target: DispatchTarget,
  ): Promise<void> {
    // Nhận lượt gửi: chỉ phiếu còn chờ mới được gửi (đã đóng, đã có hồ sơ thì bỏ qua), đồng thời đếm lần thử.
    const claimed = await pool.query<Row>(
      `UPDATE maintenance_schema.occurrences
          SET dispatch_attempts = dispatch_attempts + 1, dispatch_attempted_at = now()
        WHERE id = $1 AND status = 'dispatch_pending'
        RETURNING dispatch_attempts`,
      [target.occurrenceId],
    );
    if (!claimed.rows[0]) return;
    const attempts = Number(claimed.rows[0].dispatch_attempts);

    try {
      const response = await fetch(`${this.procedureApiUrl}/v1/internal/instances`, {
        method: 'POST',
        // Worker chạy bước này trong vòng tick chung: một lời gọi treo sẽ chặn cả vòng, nên phải có giới hạn thời gian.
        signal: AbortSignal.timeout(10_000),
        headers: {
          'Content-Type': 'application/json',
          'X-Tenant-ID': tenantId,
          'x-service-token': process.env['INTERNAL_SERVICE_TOKEN'] ?? '',
        },
        body: JSON.stringify({
          definitionId: target.definitionId,
          title: target.title,
          sourceType: 'maintenance_occurrence',
          sourceId: target.occurrenceId,
          idempotencyKey: target.idempotencyKey,
          assetCode: target.assetCode ?? undefined,
          // Người thực hiện làm người khởi tạo: bước "quản lý trực tiếp của người khởi tạo" ra đúng quản lý của họ.
          initiatedBy: target.assigneeId ?? undefined,
          initiatedByName: target.assigneeName ?? undefined,
        }),
      });

      if (!response.ok) {
        // 5xx, 429 và 408 là lỗi tạm thời: giữ phiếu ở 'dispatch_pending' cho reconcile gửi lại. 4xx khác là lỗi
        // dữ liệu (quy trình không hợp lệ...), thử lại cũng vô ích nên báo lỗi ngay.
        const transient = response.status >= 500 || response.status === 429 || response.status === 408;
        // Kèm lời nhắn của Quy trình (nếu có) để người xem biết vì sao, thay vì chỉ một mã số.
        const detail = await response
          .json()
          .then((body) => (typeof (body as { message?: unknown })?.message === 'string' ? (body as { message: string }).message : ''))
          .catch(() => '');
        await this.markDispatchFailed(pool, tenantId, target.occurrenceId, `Procedure API trả về ${response.status}${detail ? `: ${detail}` : '.'}`, {
          retryable: transient,
          attempts,
        });
        return;
      }

      const instance = (await response.json()) as { id: string; code: string };
      // `status = 'dispatch_pending'`: phiếu đã bị đóng trong lúc chờ thì không được kéo ngược về 'generated'.
      // Cập nhật phiếu và ghi dòng lịch sử 'dispatched' trong MỘT câu lệnh (nguyên tử); sự kiện `started` của Quy trình về
      // sau thấy phiếu không còn dispatch_pending nên không ghi lần nữa (và khoá dedupe cũng chặn trùng).
      await pool.query(
        `WITH updated AS (
           UPDATE maintenance_schema.occurrences
              SET procedure_instance_id=$2::uuid, procedure_instance_code=$3::text, status='generated', failure_reason=NULL,
                  procedure_status='running', procedure_updated_at=now()
            WHERE id=$1 AND status='dispatch_pending'
        RETURNING id, procedure_attempt)
         INSERT INTO maintenance_schema.occurrence_events (id, occurrence_id, type, summary, detail, dedupe_key)
         SELECT $4::uuid, id, 'dispatched',
                'Đã mở hồ sơ Quy trình ' || $3::text || CASE WHEN procedure_attempt > 1 THEN ' (lần ' || procedure_attempt || ')' ELSE '' END,
                jsonb_build_object('instanceId', $2::text, 'instanceCode', $3::text, 'attempt', procedure_attempt),
                'dispatched:' || $2::text
           FROM updated
         ON CONFLICT DO NOTHING`,
        [target.occurrenceId, instance.id, instance.code, randomUUID()],
      );
    } catch (error) {
      // Lỗi mạng, timeout: tạm thời.
      await this.markDispatchFailed(
        pool,
        tenantId,
        target.occurrenceId,
        error instanceof Error ? error.message : String(error),
        { retryable: true, attempts },
      );
    }
  }

  async getProcedureStatus(tenantId: string, definitionId: string): Promise<'published' | 'archived' | undefined> {
    // definition_id kiểu uuid: chuỗi lạ phải thành "không có" chứ không làm vỡ câu lệnh.
    if (!asUuid(definitionId)) return undefined;
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    const result = await pool.query<Row>(
      `SELECT status FROM maintenance_schema.procedure_catalog WHERE definition_id = $1`,
      [definitionId],
    );
    const status = result.rows[0]?.status;
    return status === 'published' || status === 'archived' ? status : undefined;
  }

  /**
   * Thử lại tay một phiếu đã báo lỗi gửi sang Quy trình. An toàn khi gọi lặp: idempotencyKey giữ nguyên nên Quy trình
   * trả lại hồ sơ cũ thay vì tạo thêm. Chỉ phiếu 'failed' chưa có hồ sơ mới thử lại được.
   */
  async retryDispatch(tenantId: string, id: string, actor?: MaintenanceActor): Promise<MaintenanceOccurrence> {
    // Cột id kiểu uuid: chuỗi lạ phải thành "không thấy" (404) chứ không phải lỗi 500 của DB.
    if (!isUuid(id)) throw new MaintenanceError('not_found', 'Không tìm thấy phiếu bảo trì.');
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    // Đặt lại lượt gửi và ghi dòng lịch sử trong một câu lệnh.
    const reset = await pool.query<Row>(
      `WITH reset AS (
         UPDATE maintenance_schema.occurrences
            SET status = 'dispatch_pending', dispatch_attempts = 0, dispatch_attempted_at = NULL
          WHERE id = $1 AND status = 'failed' AND procedure_instance_id IS NULL
      RETURNING id)
       INSERT INTO maintenance_schema.occurrence_events (id, occurrence_id, type, actor_id, actor_name, summary)
       SELECT $2::uuid, id, 'note', $3::uuid, $4::varchar, $5::text FROM reset
       RETURNING occurrence_id AS id`,
      [id, randomUUID(), actor ? this.actorUuid(actor) : null, actor?.displayName ?? null, `${actorLabel(actor)} thử gửi lại phiếu sang Quy trình`],
    );
    if (!reset.rows[0]) {
      const existing = await this.findOccurrence(tenantId, id);
      if (!existing) throw new MaintenanceError('not_found', 'Không tìm thấy phiếu bảo trì.');
      throw new MaintenanceError('conflict', 'Chỉ phiếu gửi sang Quy trình bị lỗi mới thử lại được.');
    }

    const row = (
      await pool.query<Row>(
        `SELECT o.id, o.idempotency_key, o.procedure_attempt,
                COALESCE(o.title, s.title) AS title,
                COALESCE(o.procedure_definition_id, s.procedure_definition_id) AS procedure_definition_id,
                COALESCE(o.asset_code, s.asset_code) AS asset_code,
                o.assignee_id, o.assignee_name
           FROM maintenance_schema.occurrences o
           LEFT JOIN maintenance_schema.schedules s ON s.id = o.schedule_id
          WHERE o.id = $1`,
        [id],
      )
    ).rows[0];
    if (!row?.procedure_definition_id) {
      // Không có quy trình để gửi: trả về 'failed' thay vì để phiếu kẹt ở dispatch_pending mãi.
      await pool.query(`UPDATE maintenance_schema.occurrences SET status = 'failed' WHERE id = $1`, [id]);
      throw new MaintenanceError('validation', 'Phiếu không gắn quy trình nên không có gì để gửi lại.');
    }

    await this.dispatchToProcedure(pool, tenantId, {
      occurrenceId: String(row.id),
      idempotencyKey: dispatchIdempotencyKey(String(row.idempotency_key), Number(row.procedure_attempt ?? 1)),
      title: String(row.title),
      definitionId: String(row.procedure_definition_id),
      assetCode: row.asset_code ? String(row.asset_code) : null,
      assigneeId: row.assignee_id ? String(row.assignee_id) : null,
      assigneeName: row.assignee_id && row.assignee_name ? String(row.assignee_name) : null,
    });

    const saved = await this.findOccurrence(tenantId, id);
    if (!saved) throw new MaintenanceError('not_found', 'Không đọc lại được phiếu sau khi gửi lại.');
    return saved;
  }

  /**
   * Gửi lại Quy trình cho phiếu có hồ sơ bị từ chối hoặc huỷ. Hai pha như `generateDueOccurrences`: pha 1 (transaction) khoá
   * phiếu, kiểm điều kiện, tăng lần gửi, xoá bản chiếu cũ và ghi dòng 'resubmitted' (lý do bị từ chối cũ vẫn nằm trong lịch
   * sử); pha 2 (ngoài transaction) mở hồ sơ MỚI qua đường gửi sẵn có với khoá idempotency mới. Gửi lỗi tạm thời thì
   * phiếu nằm ở 'dispatch_pending' và scheduler gửi lại bằng đúng khoá của lần này.
   */
  async resubmitOccurrence(
    tenantId: string,
    actor: MaintenanceActor,
    id: string,
    note: string,
  ): Promise<MaintenanceOccurrence> {
    if (!isUuid(id)) throw new MaintenanceError('not_found', 'Không tìm thấy phiếu bảo trì.');
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    const target = await inTransaction(pool, async (client): Promise<DispatchTarget> => {
      const current = (
        await client.query<Row>(
          `SELECT o.id, o.status, o.idempotency_key, o.procedure_attempt, o.procedure_status, o.procedure_instance_id,
                  o.procedure_instance_code, o.procedure_rejection_reason, o.assignee_id, o.assignee_name,
                  COALESCE(o.title, s.title) AS title,
                  COALESCE(o.procedure_definition_id, s.procedure_definition_id) AS procedure_definition_id,
                  COALESCE(o.asset_code, s.asset_code) AS asset_code
             FROM maintenance_schema.occurrences o
             LEFT JOIN maintenance_schema.schedules s ON s.id = o.schedule_id
            WHERE o.id = $1
              FOR UPDATE OF o`,
          [id],
        )
      ).rows[0];
      if (!current) throw new MaintenanceError('not_found', 'Không tìm thấy phiếu bảo trì.');
      if (current.status === 'completed') {
        throw new MaintenanceError('conflict', 'Phiếu đã hoàn thành, không gửi lại Quy trình được.', 'NOT_RESUBMITTABLE');
      }
      const procedureStatus = current.procedure_status == null ? null : String(current.procedure_status);
      if (procedureStatus !== 'rejected' && procedureStatus !== 'cancelled' && procedureStatus !== 'reversed') {
        throw new MaintenanceError(
          'conflict',
          'Chỉ phiếu có hồ sơ Quy trình bị từ chối, đã huỷ hoặc bị huỷ hiệu lực mới gửi lại được.',
          'NOT_RESUBMITTABLE',
        );
      }
      if (!current.procedure_definition_id) {
        throw new MaintenanceError('validation', 'Phiếu không gắn quy trình nên không có gì để gửi lại.');
      }
      const attempt = Number(current.procedure_attempt ?? 1) + 1;
      const previousCode = optional(current.procedure_instance_code);
      await client.query(
        `UPDATE maintenance_schema.occurrences
            SET status = 'dispatch_pending', dispatch_attempts = 0, dispatch_attempted_at = NULL, failure_reason = NULL,
                procedure_attempt = $2, procedure_instance_id = NULL, procedure_instance_code = NULL,
                procedure_status = NULL, procedure_step_name = NULL, procedure_assignee_label = NULL,
                procedure_steps_done = NULL, procedure_steps_total = NULL,
                procedure_checklist_done = NULL, procedure_checklist_total = NULL,
                procedure_rejection_reason = NULL, procedure_last_sequence = 0, procedure_updated_at = now()
          WHERE id = $1`,
        [id, attempt],
      );
      await writeOccurrenceEvent(client, {
        occurrenceId: id,
        type: 'resubmitted',
        actorId: this.actorUuid(actor),
        actorName: actor.displayName,
        summary: `${actorLabel(actor)} gửi lại Quy trình (lần ${attempt}): ${note}`,
        detail: {
          attempt,
          note,
          previousInstanceId: optional(current.procedure_instance_id),
          previousInstanceCode: previousCode,
          previousStatus: procedureStatus,
          previousReason: optional(current.procedure_rejection_reason),
        },
      });
      return {
        occurrenceId: id,
        idempotencyKey: dispatchIdempotencyKey(String(current.idempotency_key), attempt),
        title: String(current.title),
        definitionId: String(current.procedure_definition_id),
        assetCode: current.asset_code ? String(current.asset_code) : null,
        assigneeId: current.assignee_id ? String(current.assignee_id) : null,
        assigneeName: current.assignee_id && current.assignee_name ? String(current.assignee_name) : null,
      };
    });

    await this.dispatchToProcedure(pool, tenantId, target);

    const saved = await this.findOccurrence(tenantId, id);
    if (!saved) throw new MaintenanceError('not_found', 'Không đọc lại được phiếu sau khi gửi lại.');
    return saved;
  }

  private async markDispatchFailed(
    pool: Awaited<ReturnType<PostgresPoolRegistry['forTenant']>>,
    tenantId: string,
    occurrenceId: string,
    reason: string,
    options: { readonly retryable: boolean; readonly attempts: number },
  ): Promise<void> {
    // Lỗi tạm thời còn lượt thử: giữ 'dispatch_pending', ghi lý do để người xem biết, và không báo lỗi ra ngoài.
    if (options.retryable && options.attempts < MAX_DISPATCH_ATTEMPTS) {
      await pool.query(
        `UPDATE maintenance_schema.occurrences SET failure_reason = $2
          WHERE id = $1 AND status = 'dispatch_pending'`,
        [occurrenceId, `Đang thử lại (${options.attempts}/${MAX_DISPATCH_ATTEMPTS}): ${reason}`.slice(0, 1000)],
      );
      return;
    }
    await inTransaction(pool, async (client) => {
      const result = await client.query<Row>(
        `UPDATE maintenance_schema.occurrences
            SET status='failed', failure_reason=$2
          WHERE id=$1 AND status='dispatch_pending'
          RETURNING id, code, ${NOTIFICATION_TITLE_SQL} AS title, assignee_id, created_by`,
        [occurrenceId, reason.slice(0, 1000)],
      );
      const row = result.rows[0];
      if (!row) return;
      await writeOccurrenceEvent(client, {
        occurrenceId,
        type: 'dispatch_failed',
        summary: `Không gửi được phiếu sang Quy trình: ${reason.slice(0, 500)}`,
        detail: { reason: reason.slice(0, 1000), attempts: options.attempts },
      });
      await writeMaintenanceOutbox(
        client,
        tenantId,
        maintenanceOccurrenceEvent('dispatch-failed', {
          occurrenceId: String(row.id),
          code: row.code ? String(row.code) : undefined,
          title: row.title ? String(row.title) : 'Phiếu bảo trì',
          assigneeUserId: row.assignee_id
            ? String(row.assignee_id)
            : undefined,
          recipientUserIds: row.created_by ? [String(row.created_by)] : [],
          summary: reason.slice(0, 1_000),
        }),
      );
    });
  }

  private translateDatabaseError(error: unknown, message: string): never {
    const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
    if (code === '23505' || code === '23503') throw new MaintenanceError('conflict', message);
    throw error;
  }
}

const iso = (value: unknown): string => asDate(value).toISOString();
const optional = (value: unknown): string | undefined => value == null ? undefined : String(value);
function asDate(value: unknown): Date { return value instanceof Date ? value : new Date(String(value)); }

function mapSchedule(row?: Row): MaintenanceSchedule {
  if (!row) throw new MaintenanceError('conflict', 'Database không trả về lịch vừa lưu.');
  return {
    id: String(row.id),
    code: String(row.code),
    title: String(row.title),
    assetCode: String(row.asset_code),
    procedureDefinitionId: optional(row.procedure_definition_id),
    procedureDefinitionCode: optional(row.procedure_code),
    procedureDefinitionName: optional(row.procedure_name),
    frequency: row.frequency as MaintenanceSchedule['frequency'],
    priority: row.priority as MaintenanceSchedule['priority'],
    status: row.status as MaintenanceSchedule['status'],
    pausedReason: row.paused_reason as MaintenanceSchedule['pausedReason'],
    startDate: dateOnly(row.start_date),
    timezone: String(row.timezone),
    nextDueAt: row.next_due_at ? iso(row.next_due_at) : undefined,
    assigneeId: optional(row.assignee_id),
    assigneeName: optional(row.assignee_name),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function mapOccurrence(row: Row): MaintenanceOccurrence {
  return {
    id: String(row.id),
    kind: (row.kind as MaintenanceOccurrence['kind']) ?? 'preventive',
    code: optional(row.code),
    scheduleId: optional(row.schedule_id),
    scheduleTitle: optional(row.schedule_title),
    title: String(row.display_title ?? row.title ?? row.schedule_title ?? ''),
    description: optional(row.description),
    assetCode: String(row.asset_code ?? ''),
    dueAt: iso(row.due_at),
    priority: row.priority as MaintenanceOccurrence['priority'],
    status: row.status as MaintenanceOccurrence['status'],
    procedureInstanceId: optional(row.procedure_instance_id),
    procedureInstanceCode: optional(row.procedure_instance_code),
    failureReason: optional(row.failure_reason),
    idempotencyKey: optional(row.idempotency_key),
    assigneeId: optional(row.assignee_id),
    assigneeName: optional(row.assignee_name),
    completionNote: optional(row.completion_note),
    completedBy: optional(row.completed_by),
    completedByName: optional(row.completed_by_name),
    createdBy: optional(row.created_by),
    createdByName: optional(row.created_by_name),
    createdAt: iso(row.created_at),
    completedAt: row.completed_at ? iso(row.completed_at) : undefined,
    procedure: mapProcedureSummary(row),
    completionMode: isCompletionMode(row.completion_mode) ? row.completion_mode : undefined,
    // Cột của migration 0013 (vắng ở DB cũ thì `o.*` không có, các trường này rỗng).
    crmCustomerId: optional(row.crm_customer_id),
    connect: row.connect_conversation_id
      ? { conversationId: String(row.connect_conversation_id), ...(row.connect_message_id ? { messageId: String(row.connect_message_id) } : {}) }
      : undefined,
    slaResponseDueAt: row.sla_response_due_at ? iso(row.sla_response_due_at) : undefined,
    slaResolveDueAt: row.sla_resolve_due_at ? iso(row.sla_resolve_due_at) : undefined,
    checkedInAt: row.checked_in_at ? iso(row.checked_in_at) : undefined,
    checkInNote: optional(row.check_in_note),
    acceptance:
      row.acceptance_decision === 'accepted' || row.acceptance_decision === 'rejected'
        ? {
            decision: row.acceptance_decision,
            note: optional(row.acceptance_note),
            byName: optional(row.acceptance_by_name),
            at: iso(row.acceptance_at ?? row.completed_at ?? row.created_at),
          }
        : undefined,
  };
}

function isCompletionMode(value: unknown): value is NonNullable<MaintenanceOccurrence['completionMode']> {
  return value === 'procedure' || value === 'manual' || value === 'override';
}

const optionalInt = (value: unknown): number | undefined => (value == null ? undefined : Number(value));

/**
 * Tóm tắt hồ sơ Quy trình từ bản chiếu trên phiếu. Chỉ có khi phiếu đang có hồ sơ; phiếu có từ trước khi có bản chiếu
 * thì suy trạng thái từ trạng thái phiếu (đã đóng = hoàn thành, còn lại = đang chạy).
 */
export function mapProcedureSummary(row: Row): OccurrenceProcedureSummary | undefined {
  const instanceId = optional(row.procedure_instance_id);
  if (!instanceId) return undefined;
  const status = isProcedureStatus(row.procedure_status)
    ? row.procedure_status
    : row.status === 'completed' ? 'completed' : 'running';
  return {
    attempt: Number(row.procedure_attempt ?? 1),
    instanceId,
    instanceCode: optional(row.procedure_instance_code) ?? '',
    status,
    currentStepName: optional(row.procedure_step_name),
    currentAssigneeLabel: optional(row.procedure_assignee_label),
    stepsDone: optionalInt(row.procedure_steps_done),
    stepsTotal: optionalInt(row.procedure_steps_total),
    checklistDone: optionalInt(row.procedure_checklist_done),
    checklistTotal: optionalInt(row.procedure_checklist_total),
    rejectionReason: optional(row.procedure_rejection_reason),
    updatedAt: iso(row.procedure_updated_at ?? row.created_at),
  };
}
function mapProcedureCatalog(row: Row): MaintenanceProcedureCatalogEntry {
  return { definitionId:String(row.definition_id),code:String(row.code),name:String(row.name),versionNumber:Number(row.version_number),
    status:row.status as MaintenanceProcedureCatalogEntry['status'],synchronizedAt:iso(row.synchronized_at) };
}
/**
 * Ngày đến hạn kế tiếp, tính từ interval trong danh mục tần suất.
 *
 * Đây là phần thật sự quan trọng khi cho admin tự định nghĩa tần suất: đổi nhãn
 * không ảnh hưởng gì, nhưng đổi `intervalUnit`/`intervalCount` là đổi lịch. Mã
 * không có trong danh mục thì rơi về mặc định dựng sẵn, và nếu vẫn không khớp
 * thì lùi một tháng — thà sinh phiếu hơi thưa còn hơn đứng im không sinh nữa.
 */
function nextDue(
  date: Date,
  frequency: MaintenanceFrequency,
  catalog: ReadonlyMap<string, { unit: string; count: number }>,
  anchorDay?: number,
): Date {
  const interval = catalog.get(frequency) ?? { unit: 'month', count: 1 };
  return addCycle(date, interval.unit, interval.count, anchorDay);
}

/**
 * Đọc danh mục tần suất từ cấu hình module.
 *
 * Đọc trong chính transaction sinh phiếu để mọi lịch trong một lượt dùng cùng
 * một bản danh mục; admin sửa giữa chừng cũng không làm nửa lượt tính theo bản
 * cũ, nửa lượt theo bản mới.
 */
async function readFrequencyCatalog(
  client: Pick<PoolClient, 'query'>,
): Promise<Map<string, { unit: string; count: number }>> {
  const fallback = new Map(
    DEFAULT_FREQUENCY_CATALOG.options.map((option) => [
      option.code,
      { unit: option.intervalUnit, count: option.intervalCount },
    ]),
  );
  try {
    const result = await client.query<Row>(
      `SELECT value FROM maintenance_schema.module_settings WHERE key = 'catalog.frequency' LIMIT 1`,
    );
    const raw = result.rows[0]?.value;
    if (!raw) return fallback;
    const normalized = normalizeMaintenanceSetting('catalog.frequency', raw);
    const map = new Map(
      normalized.options.map((option) => [
        option.code,
        { unit: option.intervalUnit, count: option.intervalCount },
      ]),
    );
    // Giữ luôn các mã mặc định làm nền: một lịch đang chạy theo mã mà admin vừa
    // xoá khỏi danh mục vẫn phải tính được ngày kế tiếp.
    for (const [code, interval] of fallback) if (!map.has(code)) map.set(code, interval);
    return map;
  } catch {
    return fallback;
  }
}
