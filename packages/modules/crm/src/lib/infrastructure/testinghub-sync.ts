import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { TESTINGHUB_VOLUME_STATUS_LABELS, type QuoteStatus } from '@enterprise-platform/contracts-crm';
import { buildTestinghubProposal } from '../domain/quote-volume.js';
import { buildTestinghubVolume, testinghubRejectionText, type TestinghubQuoteLine } from '../domain/testinghub-volume.js';
import { writeAuditLog } from './audit-log.js';
import type { CrmDatabase } from './crm.database.js';
import {
  TestinghubRejectedError,
  TestinghubUnavailableError,
  type TestinghubClient,
  type TestinghubConfig,
  type TestinghubImported,
} from './http-testinghub-client.js';
import { QUOTE_AUDIT_ENTITY } from './postgres-quote.store.js';
import { readQuoteVolumes } from './postgres-quote-volume.store.js';
import type { TestinghubInbound } from './testinghub-inbound.js';
import { schemaReady } from '@enterprise-platform/adapter-database';

const SYSTEM = 'testinghub';
/** Khoá advisory của job: hai worker cùng chạy thì một bên bỏ lượt. */
const LOCK_KEY = 'crm.testinghub-sync';
/** Mỗi lượt gửi tối đa chừng này báo giá; còn thì lượt sau. */
const SEND_BATCH = 50;
/** Báo giá bị Testinghub từ chối được gửi lại sau chừng này, hoặc ngay khi báo giá đổi. */
const REJECTED_RETRY = '1 hour';
/** Đọc lùi chừng này so với lần gửi trước: giao dịch sửa báo giá mở trước lúc đọc có thể ghi xong sau đó. */
const CHANGE_OVERLAP = '10 minutes';
/** Đọc lại danh mục loại thiết bị của Testinghub sau chừng này. */
const DEVICE_TYPES_TTL = '1 hour';
const REMOVED_ACTION = 'testinghub-removed';
const CHANGES_PAGE = 200;
const CHANGES_PAGES_PER_RUN = 10;

export interface TestinghubSyncResult {
  /** Phiếu vừa tạo / phiếu ghi lại theo báo giá đã đổi / phiếu gỡ vì báo giá bị xoá. */
  readonly sent: number;
  readonly updated: number;
  readonly removed: number;
  readonly rejected: number;
  readonly statusChanges: number;
  /** Phiếu lập bên Testinghub đã ghi thành báo giá / chưa ghi được ở lượt này. */
  readonly received: number;
  readonly receiveFailed: number;
  /** Lỗi kết nối của lượt này (đã ghi vào `external_sync_state.last_error`); rỗng là chạy trọn. */
  readonly error: string | null;
}

interface DueQuote {
  id: string;
  code: string;
  status: QuoteStatus;
  external_id: string | null;
  external_hash: string | null;
  /** Giờ máy chủ CSDL lúc đọc: mốc so thay đổi của lần sau. */
  read_at: Date;
  version_id: string;
  quote_name: string | null;
  quote_date: string | null;
  note: string | null;
  total_amount: string;
  customer_name: string;
  customer_address: string | null;
}

interface LineRow {
  material_code: string;
  material_name: string;
  unit: string | null;
  quantity: string;
  plant_name: string | null;
  voltage_kv: string | null;
  device_name: string | null;
}

/**
 * Đồng bộ báo giá với Testinghub cho tenant đã cấu hình (`TESTINGHUB_*`), worker gọi mỗi vài phút:
 *
 * 1. Báo giá lập ở ERP từ lúc bật đồng bộ, chưa có phiếu: gửi ngay thành phiếu khối lượng nháp
 *    (`POST /integrations/erp/volume-lists`, chống lặp theo id báo giá), ghi id phiếu lên báo giá. Báo giá đổi thì gửi
 *    lại nội dung tới khi phiếu chốt; khách từ chối thì phiếu huỷ, báo giá xoá thì phiếu gỡ. Kèm đề xuất nhà máy, thiết
 *    bị, hạng mục từ cột Thiết bị và tệp đính kèm đã đọc xong.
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
    /** Chiều Testinghub → ERP; vắng là chỉ gửi báo giá sang. */
    private readonly inbound?: TestinghubInbound,
  ) {}

  /** Rỗng khi tenant không phải tenant đã cấu hình, migration 0043 chưa chạy, hoặc worker khác đang chạy lượt này. */
  async run(tenantId: string): Promise<TestinghubSyncResult | null> {
    if (tenantId.toLowerCase() !== this.config.tenantId) return null;
    const pool = await this.database.pool(tenantId);
    if (!(await schemaReady(pool, `SELECT to_regclass('crm_schema.external_sync_state') IS NOT NULL AS ready`))) return null;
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
    let updated = 0;
    let removed = 0;
    let rejected = 0;
    let statusChanges = 0;
    let received = 0;
    let receiveFailed = 0;
    let error: string | null = null;
    try {
      const proposals = await this.refreshDeviceTypes(pool);
      ({ sent, updated, rejected } = await this.sendQuotes(tenantId, pool, enabledAt, proposals));
      removed = await this.removeDeleted(tenantId, pool);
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
    return { sent, updated, removed, rejected, statusChanges, received, receiveFailed, error };
  }

  /** Danh mục loại thiết bị cho Trợ lý xếp loại khi đọc tệp. Trả về Testinghub có nhận đề xuất không. */
  private async refreshDeviceTypes(pool: Pool): Promise<boolean> {
    const state = await pool.query<{ known: boolean; fresh: boolean }>(
      `SELECT device_types IS NOT NULL AS known, COALESCE(device_types_at > now() - $2::interval, false) AS fresh
         FROM crm_schema.external_sync_state WHERE system = $1`,
      [SYSTEM, DEVICE_TYPES_TTL],
    );
    if (state.rows[0]?.known && state.rows[0].fresh) return true;
    const names = await this.client.deviceTypes();
    await pool.query(`UPDATE crm_schema.external_sync_state SET device_types = $2::jsonb, device_types_at = now() WHERE system = $1`, [
      SYSTEM,
      names && JSON.stringify(names),
    ]);
    return names !== null;
  }

  /**
   * Báo giá lập ở ERP chưa có phiếu, hoặc đã đổi từ lần gửi trước (nội dung, trạng thái, tên khách): gửi nội dung hiện
   * tại. Phiếu đã chốt thì thôi. So mã băm nên đọc lại một báo giá không đổi thì không gọi Testinghub.
   */
  private async sendQuotes(
    tenantId: string,
    pool: Pool,
    enabledAt: Date,
    proposals: boolean,
  ): Promise<{ sent: number; updated: number; rejected: number }> {
    const due = await pool.query<DueQuote>(
      `SELECT q.id, q.code, q.status, q.external_id, q.external_hash, now() AS read_at, v.id AS version_id, v.quote_name,
              v.quote_date::text AS quote_date, v.note, v.total_amount, c.name AS customer_name, c.address AS customer_address
         FROM crm_schema.quotes q
         JOIN crm_schema.quote_versions v ON v.quote_id = q.id AND v.version_no = q.current_version
         JOIN crm_schema.customers c ON c.id = q.customer_id
        CROSS JOIN LATERAL (SELECT GREATEST(q.updated_at, v.updated_at, c.updated_at, q.volume_changed_at) AS at) changed
        WHERE q.external_origin IS DISTINCT FROM 'EXTERNAL'
          AND CASE WHEN q.external_id IS NULL
                THEN q.created_at >= $1 AND q.status <> 'DECLINED'
                ELSE q.external_status IS DISTINCT FROM 'confirmed'
                     AND (q.external_synced_at IS NULL OR changed.at > q.external_synced_at - $2::interval) END
          AND (q.external_error_at IS NULL OR q.external_error_at < now() - $3::interval OR changed.at > q.external_error_at)
        ORDER BY changed.at, q.id
        LIMIT $4`,
      [enabledAt, CHANGE_OVERLAP, REJECTED_RETRY, SEND_BATCH],
    );
    let sent = 0;
    let updated = 0;
    let rejected = 0;
    for (const quote of due.rows) {
      const lines = await pool.query<LineRow>(
        `SELECT material_code, material_name, unit, quantity, plant_name, voltage_kv, device_name
           FROM crm_schema.quote_lines WHERE version_id = $1 ORDER BY line_no`,
        [quote.version_id],
      );
      const quoteLines = lines.rows.map(toLine);
      const content = buildTestinghubVolume({
        id: quote.id,
        code: quote.code,
        status: quote.status,
        quoteName: quote.quote_name,
        customerName: quote.customer_name,
        customerAddress: quote.customer_address,
        quoteDate: quote.quote_date,
        note: quote.note,
        totalAmount: Number(quote.total_amount),
        lines: quoteLines,
      });
      const payload = proposals
        ? {
            ...content,
            proposal: buildTestinghubProposal({ lines: quoteLines, files: await readQuoteVolumes(pool, quote.id), scopeName: content.scope_name }),
          }
        : content;
      const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
      if (quote.external_id && quote.external_hash === hash) continue;
      try {
        const imported = await this.client.importVolumeList(payload);
        if (quote.external_id) {
          // Trạng thái phiếu lấy từ danh sách thay đổi, để lịch sử báo giá ghi đủ mỗi lần đổi.
          await pool.query(
            `UPDATE crm_schema.quotes
                SET external_hash = $2, external_synced_at = $3, external_error = NULL, external_error_at = NULL
              WHERE id = $1`,
            [quote.id, hash, quote.read_at],
          );
          updated += 1;
        } else if (await this.link(tenantId, quote, imported, hash)) {
          sent += 1;
        } else {
          // Báo giá vừa bị xoá trong lúc gửi: nhật ký xoá không biết có phiếu này, nên gỡ phiếu luôn.
          await this.client.importVolumeList({ external_ref: quote.id, quote_state: 'deleted' });
        }
      } catch (error) {
        if (!(error instanceof TestinghubRejectedError)) throw error;
        await pool.query(`UPDATE crm_schema.quotes SET external_error = $2, external_error_at = now() WHERE id = $1`, [
          quote.id,
          testinghubRejectionText(error.body),
        ]);
        rejected += 1;
      }
    }
    return { sent, updated, rejected };
  }

  /** Ghi phiếu vừa tạo lên báo giá, phiên bản và lịch sử; `false` khi báo giá không còn. */
  private link(tenantId: string, quote: DueQuote, imported: TestinghubImported, hash: string): Promise<boolean> {
    return this.database.transaction(tenantId, async (client) => {
      const linked = await client.query<{ id: string }>(
        `UPDATE crm_schema.quotes
            SET external_system = $2, external_id = $3, external_origin = 'ERP', external_status = $4, external_hash = $5,
                external_synced_at = $6, external_error = NULL, external_error_at = NULL
          WHERE id = $1 RETURNING id`,
        [quote.id, SYSTEM, imported.volumeListId, imported.volumeStatus, hash, quote.read_at],
      );
      if (!linked.rows.length) return false;
      await client.query(`UPDATE crm_schema.quote_versions SET external_id = $2 WHERE id = $1`, [quote.version_id, imported.volumeListId]);
      await writeAuditLog(client, {
        entityType: QUOTE_AUDIT_ENTITY,
        entityId: quote.id,
        action: 'testinghub-sent',
        actorId: null,
        reason: `Phiếu #${imported.volumeListId}`,
        metadata: { volumeListId: imported.volumeListId, created: imported.created },
      });
      return true;
    });
  }

  /** Báo giá đã xoá ở ERP mà có phiếu: nhật ký xoá giữ id phiếu (`testinghubId`); gỡ xong thì ghi một dòng để không gửi lại. */
  private async removeDeleted(tenantId: string, pool: Pool): Promise<number> {
    const deleted = await pool.query<{ entity_id: string; testinghub_id: string }>(
      `SELECT a.entity_id, a.metadata->>'testinghubId' AS testinghub_id
         FROM crm_schema.audit_log a
        WHERE a.entity_type = $1 AND a.action = 'delete' AND a.metadata->>'testinghubId' IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM crm_schema.audit_log done
                           WHERE done.entity_type = a.entity_type AND done.entity_id = a.entity_id AND done.action = $2)
        ORDER BY a.at
        LIMIT $3`,
      [QUOTE_AUDIT_ENTITY, REMOVED_ACTION, SEND_BATCH],
    );
    for (const row of deleted.rows) {
      const result = await this.client.importVolumeList({ external_ref: row.entity_id, quote_state: 'deleted' });
      await this.database.transaction(tenantId, (client) =>
        writeAuditLog(client, {
          entityType: QUOTE_AUDIT_ENTITY,
          entityId: row.entity_id,
          action: REMOVED_ACTION,
          actorId: null,
          reason: `Phiếu #${row.testinghub_id}`,
          metadata: { volumeListId: row.testinghub_id, volumeStatus: result.volumeStatus },
        }),
      );
    }
    return deleted.rows.length;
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
            `UPDATE crm_schema.quotes SET external_status = $3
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
}

function toLine(row: LineRow): TestinghubQuoteLine {
  return {
    materialCode: row.material_code,
    materialName: row.material_name,
    unit: row.unit,
    quantity: Number(row.quantity),
    plantName: row.plant_name,
    voltageKv: row.voltage_kv === null ? null : Number(row.voltage_kv),
    deviceName: row.device_name,
  };
}
