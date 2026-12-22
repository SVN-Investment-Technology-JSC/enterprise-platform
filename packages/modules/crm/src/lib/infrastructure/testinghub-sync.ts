import type { Pool } from 'pg';
import { TESTINGHUB_VOLUME_STATUS_LABELS } from '@enterprise-platform/contracts-crm';
import type { PeopleDirectory } from '../application/sales-store.port.js';
import {
  buildTestinghubVolume,
  TestinghubPayloadError,
  testinghubRejectionText,
  type TestinghubQuoteLine,
} from '../domain/testinghub-volume.js';
import { writeAuditLog } from './audit-log.js';
import type { CrmDatabase } from './crm.database.js';
import {
  TestinghubRejectedError,
  TestinghubUnavailableError,
  type TestinghubClient,
  type TestinghubConfig,
} from './http-testinghub-client.js';
import { QUOTE_AUDIT_ENTITY } from './postgres-quote.store.js';
import type { TestinghubInbound } from './testinghub-inbound.js';

const SYSTEM = 'testinghub';
/** Khoá advisory của job: hai worker cùng chạy thì một bên bỏ lượt. */
const LOCK_KEY = 'crm.testinghub-sync';
/** Mỗi lượt gửi tối đa chừng này báo giá; còn thì lượt sau. */
const SEND_BATCH = 20;
/** Báo giá bị Testinghub từ chối được gửi lại sau chừng này (Testinghub có thể đã thêm mã giá). */
const REJECTED_RETRY = '1 hour';
const CHANGES_PAGE = 200;
const CHANGES_PAGES_PER_RUN = 10;

export interface TestinghubSyncResult {
  readonly sent: number;
  readonly rejected: number;
  readonly statusChanges: number;
  /** Phiếu lập bên Testinghub đã ghi thành báo giá / chưa ghi được ở lượt này. */
  readonly received: number;
  readonly receiveFailed: number;
  /** Lỗi kết nối của lượt này (đã ghi vào `external_sync_state.last_error`); rỗng là chạy trọn. */
  readonly error: string | null;
}

interface PendingQuote {
  id: string;
  code: string;
  version_id: string;
  quote_name: string | null;
  quote_date: string | null;
  note: string | null;
  order_discount_percent: string | null;
  order_discount_total: string;
  customer_name: string;
  customer_address: string | null;
  owner_user_id: string;
}

interface LineRow {
  material_code: string;
  material_name: string;
  quantity: string;
  unit_price: string;
  line_amount: string;
  plant_name: string | null;
  voltage_kv: string | null;
  device_name: string | null;
}

/**
 * Đồng bộ báo giá với Testinghub cho tenant đã cấu hình (`TESTINGHUB_*`), worker gọi mỗi vài phút:
 *
 * 1. Báo giá khách chấp nhận từ lúc bật đồng bộ, có dòng gắn thiết bị, chưa có phiếu: gửi phiếu khối lượng nháp
 *    (`POST /integrations/erp/volume-lists`, chống lặp theo mã báo giá), ghi id phiếu lên báo giá và phiên bản chấp nhận.
 *    Testinghub từ chối (mã giá chưa có...) thì ghi lý do lên báo giá, gửi lại sau một giờ.
 * 2. Đọc danh sách phiếu đổi (`GET /integrations/erp/changes`) từ con trỏ đã lưu: phiếu gửi từ ERP đổi trạng thái (chốt,
 *    huỷ) thì ghi trạng thái lên báo giá và lịch sử.
 *
 * Không gọi được Testinghub thì dừng lượt, ghi lỗi vào `external_sync_state`, lượt sau làm lại; báo giá không bị đánh lỗi.
 */
export class TestinghubSync {
  constructor(
    private readonly database: CrmDatabase,
    private readonly client: TestinghubClient,
    private readonly config: TestinghubConfig,
    private readonly people?: PeopleDirectory,
    /** Chiều Testinghub → ERP; vắng là chỉ gửi báo giá sang. */
    private readonly inbound?: TestinghubInbound,
  ) {}

  /** Rỗng khi tenant không phải tenant đã cấu hình, migration 0043 chưa chạy, hoặc worker khác đang chạy lượt này. */
  async run(tenantId: string): Promise<TestinghubSyncResult | null> {
    if (tenantId.toLowerCase() !== this.config.tenantId) return null;
    const pool = await this.database.pool(tenantId);
    const ready = await pool.query<{ ready: boolean }>(`SELECT to_regclass('crm_schema.external_sync_state') IS NOT NULL AS ready`);
    if (ready.rows[0]?.ready !== true) return null;
    const lock = await pool.connect();
    try {
      const locked = await lock.query<{ ok: boolean }>(`SELECT pg_try_advisory_lock(hashtext($1)) AS ok`, [LOCK_KEY]);
      if (locked.rows[0]?.ok !== true) return null;
      try {
        return await this.runLocked(tenantId, pool);
      } finally {
        await lock.query(`SELECT pg_advisory_unlock(hashtext($1))`, [LOCK_KEY]).catch(() => undefined);
      }
    } finally {
      lock.release();
    }
  }

  private async runLocked(tenantId: string, pool: Pool): Promise<TestinghubSyncResult> {
    await pool.query(`INSERT INTO crm_schema.external_sync_state (system) VALUES ($1) ON CONFLICT (system) DO NOTHING`, [SYSTEM]);
    // Chiều Testinghub → ERP: lần chạy đầu ghi mốc bật (migration 0044); phiếu tạo trước mốc này không sang.
    if (this.inbound) {
      await pool.query(
        `UPDATE crm_schema.external_sync_state SET inbound_enabled_at = now() WHERE system = $1 AND inbound_enabled_at IS NULL`,
        [SYSTEM],
      );
    }
    const state = await pool.query<{ enabled_at: Date; changes_cursor: string | null; inbound_enabled_at: Date | null }>(
      `SELECT enabled_at, changes_cursor, ${this.inbound ? 'inbound_enabled_at' : 'NULL::timestamptz AS inbound_enabled_at'}
         FROM crm_schema.external_sync_state WHERE system = $1`,
      [SYSTEM],
    );
    const { enabled_at: enabledAt, changes_cursor: cursor, inbound_enabled_at: inboundEnabledAt } = state.rows[0];
    let sent = 0;
    let rejected = 0;
    let statusChanges = 0;
    let received = 0;
    let receiveFailed = 0;
    let error: string | null = null;
    try {
      ({ sent, rejected } = await this.sendAccepted(tenantId, pool, enabledAt));
      statusChanges = await this.readChanges(tenantId, pool, cursor, inboundEnabledAt);
      if (this.inbound) ({ written: received, failed: receiveFailed } = await this.inbound.process(tenantId, pool));
    } catch (caught) {
      if (!(caught instanceof TestinghubUnavailableError)) throw caught;
      error = caught.message.slice(0, 1000);
    }
    await pool.query(
      `UPDATE crm_schema.external_sync_state
          SET last_run_at = now(), last_success_at = CASE WHEN $2::text IS NULL THEN now() ELSE last_success_at END,
              last_error = $2, updated_at = now()
        WHERE system = $1`,
      [SYSTEM, error],
    );
    return { sent, rejected, statusChanges, received, receiveFailed, error };
  }

  private async sendAccepted(tenantId: string, pool: Pool, enabledAt: Date): Promise<{ sent: number; rejected: number }> {
    const pending = await pool.query<PendingQuote>(
      `SELECT q.id, q.code, v.id AS version_id, v.quote_name, v.quote_date::text AS quote_date, v.note,
              v.order_discount_percent, v.order_discount_total, c.name AS customer_name, c.address AS customer_address,
              q.owner_user_id
         FROM crm_schema.quotes q
         JOIN crm_schema.quote_versions v ON v.quote_id = q.id AND v.version_no = q.accepted_version
         JOIN crm_schema.customers c ON c.id = q.customer_id
        WHERE q.status = 'ACCEPTED' AND q.external_id IS NULL
          AND v.responded_at >= $1
          AND (q.external_error_at IS NULL OR q.external_error_at < now() - $2::interval)
          AND EXISTS (SELECT 1 FROM crm_schema.quote_lines l
                       WHERE l.version_id = v.id AND l.plant_name IS NOT NULL AND l.device_name IS NOT NULL)
        ORDER BY v.responded_at, q.id
        LIMIT $3`,
      [enabledAt, REJECTED_RETRY, SEND_BATCH],
    );
    if (!pending.rows.length) return { sent: 0, rejected: 0 };
    const names = await this.ownerNames(tenantId);
    let sent = 0;
    let rejected = 0;
    for (const quote of pending.rows) {
      const lines = await pool.query<LineRow>(
        `SELECT material_code, material_name, quantity, unit_price, line_amount, plant_name, voltage_kv, device_name
           FROM crm_schema.quote_lines WHERE version_id = $1 ORDER BY line_no`,
        [quote.version_id],
      );
      try {
        const payload = buildTestinghubVolume({
          code: quote.code,
          quoteName: quote.quote_name,
          customerName: quote.customer_name,
          customerAddress: quote.customer_address,
          ownerName: names.get(quote.owner_user_id) ?? null,
          quoteDate: quote.quote_date,
          note: quote.note,
          orderDiscountPercent: quote.order_discount_percent === null ? null : Number(quote.order_discount_percent),
          orderDiscountTotal: Number(quote.order_discount_total),
          lines: lines.rows.map(toLine),
        });
        if (!payload) continue;
        const imported = await this.client.importVolumeList(payload);
        await this.database.transaction(tenantId, async (client) => {
          const linked = await client.query(
            `UPDATE crm_schema.quotes
                SET external_system = $2, external_id = $3, external_origin = 'ERP', external_status = $4,
                    external_synced_at = now(), external_error = NULL, external_error_at = NULL
              WHERE id = $1 AND external_id IS NULL`,
            [quote.id, SYSTEM, imported.volumeListId, imported.volumeStatus],
          );
          if (!linked.rowCount) return;
          await client.query(`UPDATE crm_schema.quote_versions SET external_id = $2 WHERE id = $1 AND external_id IS NULL`, [
            quote.version_id,
            imported.volumeListId,
          ]);
          await writeAuditLog(client, {
            entityType: QUOTE_AUDIT_ENTITY,
            entityId: quote.id,
            action: 'testinghub-sent',
            actorId: null,
            reason: `Phiếu #${imported.volumeListId}`,
            metadata: { volumeListId: imported.volumeListId, created: imported.created },
          });
        });
        sent += 1;
      } catch (error) {
        const reason =
          error instanceof TestinghubRejectedError
            ? testinghubRejectionText(error.body)
            : error instanceof TestinghubPayloadError
              ? error.message
              : null;
        if (reason === null) throw error;
        await pool.query(`UPDATE crm_schema.quotes SET external_error = $2, external_error_at = now() WHERE id = $1`, [
          quote.id,
          reason.slice(0, 1000),
        ]);
        rejected += 1;
      }
    }
    return { sent, rejected };
  }

  /**
   * Phiếu gửi từ ERP đổi trạng thái bên Testinghub: ghi lên báo giá. Phiếu lập bên Testinghub: vào hàng đợi ghi báo giá
   * (khi bật chiều này).
   */
  private async readChanges(tenantId: string, pool: Pool, start: string | null, inboundEnabledAt: Date | null): Promise<number> {
    let cursor = start;
    let changed = 0;
    for (let page = 0; page < CHANGES_PAGES_PER_RUN; page += 1) {
      const result = await this.client.changes(cursor, CHANGES_PAGE);
      if (this.inbound && inboundEnabledAt) await this.inbound.enqueue(pool, result.items, inboundEnabledAt);
      for (const item of result.items) {
        if (!item.externalRef) continue;
        const status = item.deleted ? 'deleted' : item.volumeStatus;
        const ids = [item.volumeListId, item.rootVolumeListId].filter((id): id is string => Boolean(id));
        changed += await this.database.transaction(tenantId, async (client) => {
          const updated = await client.query<{ id: string }>(
            `UPDATE crm_schema.quotes SET external_status = $3, external_synced_at = now()
              WHERE external_system = $1 AND external_id = ANY($2::varchar[]) AND external_status IS DISTINCT FROM $3
              RETURNING id`,
            [SYSTEM, ids, status],
          );
          for (const row of updated.rows) {
            await writeAuditLog(client, {
              entityType: QUOTE_AUDIT_ENTITY,
              entityId: row.id,
              action: 'testinghub-status',
              actorId: null,
              reason: `Phiếu #${item.volumeListId}: ${TESTINGHUB_VOLUME_STATUS_LABELS[status] ?? (status === 'deleted' ? 'Đã xoá' : status)}`,
              metadata: { volumeListId: item.volumeListId, volumeStatus: status },
            });
          }
          return updated.rowCount ?? 0;
        });
      }
      cursor = result.cursor;
      await pool.query(`UPDATE crm_schema.external_sync_state SET changes_cursor = $2, updated_at = now() WHERE system = $1`, [
        SYSTEM,
        cursor,
      ]);
      if (!result.hasMore) break;
    }
    return changed;
  }

  private async ownerNames(tenantId: string): Promise<Map<string, string>> {
    if (!this.people) return new Map();
    const people = await this.people.people(tenantId).catch(() => []);
    return new Map(people.map((person) => [person.userId, person.displayName]));
  }
}

function toLine(row: LineRow): TestinghubQuoteLine {
  return {
    materialCode: row.material_code,
    materialName: row.material_name,
    quantity: Number(row.quantity),
    unitPrice: Number(row.unit_price),
    lineAmount: Number(row.line_amount),
    plantName: row.plant_name,
    voltageKv: row.voltage_kv === null ? null : Number(row.voltage_kv),
    deviceName: row.device_name,
  };
}
