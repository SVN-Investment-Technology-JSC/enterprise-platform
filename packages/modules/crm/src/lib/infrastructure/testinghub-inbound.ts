import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { TESTINGHUB_VOLUME_STATUS_LABELS, type QuoteStatus } from '@enterprise-platform/contracts-crm';
import type { CatalogMaterial } from '../application/pricing-store.port.js';
import type { QuoteLineRecord, QuoteVersionWrite } from '../application/quote-store.port.js';
import { currentQuoteChange } from '../application/quote.service.js';
import type { CustomerStore } from '../application/sales-store.port.js';
import { vietnamToday } from '../application/pricing.service.js';
import {
  inboundDetailHash,
  inboundIndicatorProblems,
  inboundPriceCodes,
  inboundQuoteStatus,
  inboundServices,
  normalizePartyName,
  type InboundService,
  type TestinghubVolumeDetail,
} from '../domain/testinghub-inbound.js';
import { CrmError } from '../domain/crm.error.js';
import { applyQuoteAdjustments } from '../domain/quote-totals.js';
import { quoteTotals } from '../domain/quote-version.js';
import { writeAuditLog, type CrmSqlClient } from './audit-log.js';
import type { CrmDatabase } from './crm.database.js';
import { TestinghubUnavailableError, type TestinghubChange, type TestinghubClient } from './http-testinghub-client.js';
import { insertQuote, QUOTE_AUDIT_ENTITY, type PostgresQuoteStore } from './postgres-quote.store.js';

const SYSTEM = 'testinghub';
const PROCESS_BATCH = 20;
/** Số dịch vụ tối đa Kho nhận trong một lời gọi tạo. */
const CREATE_SERVICES_BATCH = 200;
/** Phiếu chưa ghi được (thiếu mã ở Kho...) thử lại sau chừng này, hoặc ngay khi phiếu đổi. */
const RETRY_AFTER = '1 hour';
const ALL_SCOPE = { kind: 'all' } as const;

export interface TestinghubInboundDeps {
  readonly database: CrmDatabase;
  readonly client: TestinghubClient;
  readonly quotes: PostgresQuoteStore;
  readonly customers: Pick<CustomerStore, 'createCustomer'>;
  /** Mặt hàng Kho theo mã (khoá mã in hoa). */
  readonly materialsByCode: (tenantId: string, codes: readonly string[]) => Promise<ReadonlyMap<string, CatalogMaterial>>;
  /** Thêm dịch vụ vào danh mục Kho; mã đã có thì giữ nguyên. */
  readonly createServices: (tenantId: string, services: readonly InboundService[]) => Promise<void>;
  /** Email (chữ thường) → userId người đang làm. */
  readonly userIdsByEmail: (tenantId: string) => Promise<ReadonlyMap<string, string>>;
  /** Người phụ trách khi email người lập phiếu không khớp ai (`TESTINGHUB_DEFAULT_OWNER_ID`). */
  readonly defaultOwnerId: string | null;
  readonly now?: () => Date;
}

interface InboundRow {
  external_id: string;
  root_id: string | null;
  version_no: number;
}

interface LinkedVersion {
  version_id: string;
  quote_id: string;
  version_no: number;
  version_status: QuoteStatus;
  current_version: number;
  quote_status: QuoteStatus;
  converted_at: Date | null;
  owner_user_id: string;
  /** Mã băm nội dung phiếu đã ghi vào phiên bản hiện tại; rỗng là chưa ghi xong. */
  external_hash: string | null;
  /** Tên khách trên phiếu lúc ghi gần nhất. */
  inbound_customer: string | null;
}

/** Không ghi được phiếu thành báo giá: lý do ghi vào hàng đợi, thử lại sau. */
class InboundProblem extends Error {}

export interface TestinghubInboundResult {
  readonly written: number;
  readonly failed: number;
}

/**
 * Phiếu khối lượng lập bên Testinghub thành báo giá ERP (đường ghi riêng: không qua bảng giá, chính sách, duyệt; VAT 0;
 * đơn giá là giá của phiếu). Một phiếu ↔ một phiên bản báo giá:
 * - phiếu đầu (bản 1) tạo báo giá mới, khách khớp theo tên (chuẩn hoá) hoặc tạo khách mới, người phụ trách là người lập
 *   phiếu (khớp email) hoặc người mặc định;
 * - phiếu đã liên kết đổi nội dung khi phiên bản ERP còn Nháp thì ghi lại tại chỗ; trạng thái luôn theo phiếu (nháp →
 *   Nháp, đã chốt → Khách chấp nhận, đã huỷ → Khách từ chối);
 * - bản điều chỉnh (bản 2 trở đi): bản trước chưa chốt thì thành phiên bản mới của cùng báo giá; bản trước đã chốt thì
 *   thành báo giá mới liên kết báo giá cũ; bản trước chưa sang ERP (bỏ dở) thì thành báo giá mới. Đã có bản mới hơn ở
 *   ERP thì bản cũ không ghi nữa.
 * Báo giá và liên kết phiếu ghi trong cùng một transaction, nên lượt lỗi giữa chừng được làm tiếp, không tạo trùng.
 * Báo giá này bị chặn sửa ở ERP (`QUOTE_MANAGED_BY_TESTINGHUB`).
 */
export class TestinghubInbound {
  constructor(private readonly deps: TestinghubInboundDeps) {}

  /**
   * Ghi phiếu đổi vào hàng đợi. Phiếu gửi từ ERP (có `externalRef`) bỏ qua. Bản 1 chỉ nhận khi tạo từ lúc bật chiều
   * này; bản điều chỉnh chỉ nhận khi nhóm phiếu đã sang ERP. Phiếu đã xoá chỉ nhận khi đã có trong hàng đợi.
   */
  async enqueue(pool: Pool, items: readonly TestinghubChange[], enabledAt: Date): Promise<number> {
    let queued = 0;
    // Bản 1 trước: bản điều chỉnh chỉ nhận khi đã biết nhóm phiếu, mà danh sách xếp theo lần đổi cuối.
    for (const item of [...items].sort((left, right) => left.versionNo - right.versionNo)) {
      if (item.externalRef) continue;
      const root = item.rootVolumeListId ?? item.volumeListId;
      const known = await pool.query(
        `SELECT 1 FROM crm_schema.external_inbound WHERE system = $1 AND (external_id = $2 OR root_id = $3) LIMIT 1`,
        [SYSTEM, item.volumeListId, root],
      );
      if (!known.rowCount) {
        if (item.deleted) continue;
        const fresh = item.versionNo <= 1 && item.createdAt !== null && new Date(item.createdAt).getTime() >= enabledAt.getTime();
        if (!fresh) continue;
      }
      await pool.query(
        `INSERT INTO crm_schema.external_inbound (system, external_id, root_id, version_no, status, next_attempt_at)
         VALUES ($1, $2, $3, $4, 'PENDING', now())
         ON CONFLICT (system, external_id) DO UPDATE
            SET status = 'PENDING', next_attempt_at = now(), attempts = 0, root_id = EXCLUDED.root_id,
                version_no = EXCLUDED.version_no, updated_at = now()`,
        [SYSTEM, item.volumeListId, root, item.versionNo],
      );
      queued += 1;
    }
    return queued;
  }

  /** Ghi các phiếu đến hạn trong hàng đợi. Không gọi được Testinghub thì ném `TestinghubUnavailableError` (dừng lượt). */
  async process(tenantId: string, pool: Pool): Promise<TestinghubInboundResult> {
    const due = await pool.query<InboundRow>(
      `SELECT external_id, root_id, version_no
         FROM crm_schema.external_inbound
        WHERE system = $1 AND status <> 'DONE' AND next_attempt_at <= now()
        ORDER BY root_id, version_no, external_id
        LIMIT $2`,
      [SYSTEM, PROCESS_BATCH],
    );
    let written = 0;
    let failed = 0;
    for (const row of due.rows) {
      let detail: TestinghubVolumeDetail | null = null;
      try {
        detail = await this.deps.client.volumeList(row.external_id);
        if (!detail) {
          await this.closeRemoved(tenantId, row);
          continue;
        }
        const result = await this.write(tenantId, pool, detail, inboundDetailHash(detail));
        await this.done(pool, row.external_id, result.quoteId, detail);
        if (result.changed) written += 1;
      } catch (error) {
        if (error instanceof TestinghubUnavailableError) throw error;
        const reason = error instanceof InboundProblem ? error.message : `Lỗi ghi báo giá: ${(error as Error).message}`;
        await pool.query(
          `UPDATE crm_schema.external_inbound
              SET status = 'ERROR', error = $3, attempts = attempts + 1, next_attempt_at = now() + $4::interval,
                  title = COALESCE($5, title), updated_at = now()
            WHERE system = $1 AND external_id = $2`,
          [SYSTEM, row.external_id, reason.slice(0, 1000), RETRY_AFTER, detail ? inboundTitle(detail) : null],
        );
        failed += 1;
      }
    }
    return { written, failed };
  }

  private async done(pool: Pool, externalId: string, quoteId: string, detail: TestinghubVolumeDetail) {
    await pool.query(
      `UPDATE crm_schema.external_inbound
          SET status = 'DONE', quote_id = $3, title = $4, customer_name = $5, error = NULL, updated_at = now()
        WHERE system = $1 AND external_id = $2`,
      [SYSTEM, externalId, quoteId, inboundTitle(detail), detail.customerName.slice(0, 500)],
    );
  }

  /** Phiếu không còn bên Testinghub: báo giá đã liên kết thành Khách từ chối. */
  private async closeRemoved(tenantId: string, row: InboundRow): Promise<void> {
    const pool = await this.deps.database.pool(tenantId);
    const linked = await this.linkedVersion(pool, row.external_id);
    if (linked?.converted_at) throw new InboundProblem('Phiếu đã xoá bên Testinghub nhưng báo giá đã chuyển thành hợp đồng.');
    if (linked) await this.mirrorStatus(tenantId, linked, 'deleted', row.external_id);
    await pool.query(
      `UPDATE crm_schema.external_inbound SET status = 'DONE', error = NULL, updated_at = now() WHERE system = $1 AND external_id = $2`,
      [SYSTEM, row.external_id],
    );
  }

  private async linkedVersion(pool: Pool, externalId: string): Promise<LinkedVersion | null> {
    const result = await pool.query<LinkedVersion>(
      `SELECT v.id AS version_id, v.quote_id, v.version_no, v.status AS version_status, q.current_version, q.status AS quote_status,
              q.converted_at, q.owner_user_id, q.external_hash, i.customer_name AS inbound_customer
         FROM crm_schema.quote_versions v JOIN crm_schema.quotes q ON q.id = v.quote_id
         LEFT JOIN crm_schema.external_inbound i ON i.system = $2 AND i.external_id = v.external_id
        WHERE v.external_id = $1`,
      [externalId, SYSTEM],
    );
    return result.rows[0] ?? null;
  }

  private async write(
    tenantId: string,
    pool: Pool,
    detail: TestinghubVolumeDetail,
    hash: string,
  ): Promise<{ readonly quoteId: string; readonly changed: boolean }> {
    const linked = await this.linkedVersion(pool, detail.id);
    if (linked && linked.version_no !== linked.current_version) return this.outdated(linked.quote_id, linked.version_status, detail);
    if (linked && linked.external_hash === hash && linked.quote_status === inboundQuoteStatus(detail.status)) {
      await this.markQuote(pool, linked.quote_id, detail, hash);
      return { quoteId: linked.quote_id, changed: false };
    }
    if (linked?.converted_at) throw new InboundProblem('Phiếu đổi sau khi báo giá đã chuyển thành hợp đồng; báo giá giữ nguyên.');
    if (!linked) {
      const newer = await this.groupVersion(pool, detail, 'newer');
      if (newer) return this.outdated(newer.quote_id, null, detail);
    }

    if (!linked || linked.external_hash !== hash) {
      // Chưa có người phụ trách thì chưa thành báo giá được: dừng trước khi tạo dịch vụ ở Kho.
      if (!linked) await this.ownerOf(tenantId, detail);
      const materials = await this.materialsOf(tenantId, detail);
      const target = linked ?? (await this.createLinked(tenantId, pool, detail, materials));
      // Phiếu mở lại rồi sửa giữa hai lượt: về Nháp trước, ghi nội dung, rồi mới áp trạng thái của phiếu.
      if (target.version_status !== 'DRAFT') await this.mirrorStatus(tenantId, target, 'draft', detail.id);
      if (target.inbound_customer !== null && normalizePartyName(target.inbound_customer) !== normalizePartyName(detail.customerName)) {
        const customerId = await this.customerFor(tenantId, pool, detail, target.owner_user_id);
        await pool.query(`UPDATE crm_schema.quotes SET customer_id = $2 WHERE id = $1`, [target.quote_id, customerId]);
      }
      await this.writeVersion(tenantId, target.quote_id, target.version_no, 'IN_PLACE', detail, materials, target.owner_user_id);
    }
    const current = await this.requireLinked(pool, detail.id);
    await this.markQuote(pool, current.quote_id, detail, hash);
    await this.mirrorStatus(tenantId, current, detail.status, detail.id);
    return { quoteId: current.quote_id, changed: true };
  }

  /** Bản cũ của phiếu khi báo giá đã theo bản mới hơn: không ghi; bản cũ được chốt thì báo để xử lý bên Testinghub. */
  private outdated(quoteId: string, versionStatus: QuoteStatus | null, detail: TestinghubVolumeDetail) {
    if (detail.status === 'confirmed' && versionStatus !== 'ACCEPTED') {
      throw new InboundProblem(`Bản ${detail.versionNo} được chốt nhưng báo giá đang theo bản mới hơn của phiếu.`);
    }
    return { quoteId, changed: false };
  }

  /** Mặt hàng Kho của mọi mã giá trong phiếu, mã chưa có thì tạo dịch vụ ở Kho; phiếu chưa đủ thì báo lý do. */
  private async materialsOf(tenantId: string, detail: TestinghubVolumeDetail): Promise<ReadonlyMap<string, CatalogMaterial>> {
    if (!detail.devices.some((device) => device.indicators.length)) throw new InboundProblem('Phiếu chưa có chỉ tiêu nào.');
    const problems = inboundIndicatorProblems(detail);
    if (problems.length) throw new InboundProblem(`Phiếu chưa đủ: ${problems.slice(0, 5).join('; ')}${problems.length > 5 ? '…' : ''}.`);
    const codes = inboundPriceCodes(detail);
    const known = await this.deps.materialsByCode(tenantId, codes);
    const missing = codes.filter((code) => !known.has(code));
    if (!missing.length) return known;
    try {
      // Kho giữ nguyên mã đã có, nên lô sau lỗi thì lượt sau gọi lại từ đầu vẫn an toàn.
      const services = inboundServices(detail, missing);
      for (let start = 0; start < services.length; start += CREATE_SERVICES_BATCH) {
        await this.deps.createServices(tenantId, services.slice(start, start + CREATE_SERVICES_BATCH));
      }
    } catch (error) {
      if (error instanceof CrmError && error.code === 'INVENTORY_REJECTED') {
        throw new InboundProblem(`Kho ERP không tạo được dịch vụ ${missing.join(', ')}: ${error.message}`);
      }
      throw error;
    }
    const materials = await this.deps.materialsByCode(tenantId, codes);
    const blocked = codes.filter((code) => !materials.has(code));
    // Kho đã có mã này nhưng là thiết bị, tài sản: không bán được nên không trả về.
    if (blocked.length) throw new InboundProblem(`Mã đang dùng cho thiết bị, tài sản trong Kho ERP: ${blocked.join(', ')}.`);
    return materials;
  }

  /**
   * Phiên bản Nháp mới gắn phiếu `detail.id`: phiên bản kế tiếp của báo giá bản trước (chưa chốt), hoặc báo giá mới. Báo
   * giá mới và liên kết phiếu ghi cùng transaction; nội dung ghi sau, lỗi thì lượt sau ghi tiếp vào đúng phiên bản này.
   */
  private async createLinked(
    tenantId: string,
    pool: Pool,
    detail: TestinghubVolumeDetail,
    materials: ReadonlyMap<string, CatalogMaterial>,
  ): Promise<LinkedVersion> {
    const owner = await this.ownerOf(tenantId, detail);
    const previous = detail.versionNo > 1 ? await this.groupVersion(pool, detail, 'older') : null;
    if (previous && previous.quote_status !== 'ACCEPTED') {
      // Báo giá này không sửa được ở ERP, nên phiên bản hiện tại chưa gắn phiếu chỉ có thể do lượt trước lỗi giữa chừng.
      const pending = await pool.query(
        `SELECT 1 FROM crm_schema.quote_versions WHERE quote_id = $1 AND version_no = $2 AND external_id IS NULL`,
        [previous.quote_id, previous.current_version],
      );
      if (!pending.rowCount) await this.writeVersion(tenantId, previous.quote_id, previous.current_version, 'NEW_VERSION', detail, materials, owner);
      await this.deps.database.transaction(tenantId, (client) => this.linkCurrent(client, previous.quote_id, detail));
      return this.requireLinked(pool, detail.id);
    }
    const customerId = await this.customerFor(tenantId, pool, detail, owner);
    await this.deps.database.transaction(tenantId, async (client) => {
      const quoteId = await insertQuote(
        client,
        {
          opportunityId: null,
          customerId,
          ownerUserId: owner,
          validUntil: null,
          note: detail.note,
          quoteName: detail.scopeName.slice(0, 300) || null,
          quoteDate: detail.receivedDate,
        },
        owner,
      );
      await this.linkCurrent(client, quoteId, detail);
      if (previous) {
        // Bản trước đã chốt: liên kết hai chiều với báo giá cũ.
        await client.query(
          `INSERT INTO crm_schema.quote_links (quote_id, target_type, target_id, created_by)
           VALUES ($1, 'QUOTE', $2, $3), ($2, 'QUOTE', $1, $3)
           ON CONFLICT (quote_id, target_type, target_id) DO NOTHING`,
          [quoteId, previous.quote_id, owner],
        );
      }
    });
    return this.requireLinked(pool, detail.id);
  }

  /** Gắn phiếu vào phiên bản hiện tại của báo giá; mã băm để rỗng tới khi ghi xong nội dung. */
  private async linkCurrent(client: CrmSqlClient, quoteId: string, detail: TestinghubVolumeDetail): Promise<void> {
    await client.query(
      `UPDATE crm_schema.quote_versions v SET external_id = $2
         FROM crm_schema.quotes q WHERE q.id = $1 AND v.quote_id = q.id AND v.version_no = q.current_version`,
      [quoteId, detail.id],
    );
    await this.markQuote(client, quoteId, detail, null);
    await writeAuditLog(client, {
      entityType: QUOTE_AUDIT_ENTITY,
      entityId: quoteId,
      action: 'testinghub-created',
      actorId: null,
      reason: `Phiếu #${detail.id}${detail.code ? ` (${detail.code})` : ''}`,
      metadata: { volumeListId: detail.id, versionNo: detail.versionNo },
    });
  }

  private async requireLinked(pool: Pool, externalId: string): Promise<LinkedVersion> {
    const linked = await this.linkedVersion(pool, externalId);
    if (!linked) throw new Error(`Phiếu ${externalId} chưa gắn phiên bản báo giá.`);
    return linked;
  }

  /** Bản liền trước (`older`) hoặc mới nhất phía sau (`newer`) của cùng nhóm phiếu đã sang ERP. */
  private async groupVersion(pool: Pool, detail: TestinghubVolumeDetail, side: 'older' | 'newer'): Promise<LinkedVersion | null> {
    const found = await pool.query<{ external_id: string }>(
      `SELECT i.external_id
         FROM crm_schema.external_inbound i JOIN crm_schema.quote_versions v ON v.external_id = i.external_id
        WHERE i.system = $1 AND i.root_id = $2 AND i.version_no ${side === 'older' ? '<' : '>'} $3
        ORDER BY i.version_no DESC LIMIT 1`,
      [SYSTEM, detail.rootId ?? detail.id, detail.versionNo],
    );
    return found.rows[0] ? this.linkedVersion(pool, found.rows[0].external_id) : null;
  }

  private async markQuote(client: CrmSqlClient, quoteId: string, detail: TestinghubVolumeDetail, hash: string | null): Promise<void> {
    await client.query(
      `UPDATE crm_schema.quotes
          SET external_system = $2, external_id = COALESCE(external_id, $3), external_origin = 'EXTERNAL', external_status = $4,
              external_hash = $5, external_synced_at = now(), external_error = NULL, external_error_at = NULL
        WHERE id = $1`,
      [quoteId, SYSTEM, detail.id, detail.status, hash],
    );
  }

  /** Trạng thái báo giá theo phiếu; đổi thì ghi lịch sử. */
  private async mirrorStatus(tenantId: string, linked: LinkedVersion, volumeStatus: string, externalId: string): Promise<void> {
    const target = inboundQuoteStatus(volumeStatus);
    if (linked.version_no !== linked.current_version || linked.quote_status === target) return;
    await this.deps.database.transaction(tenantId, async (client) => {
      await client.query(
        `UPDATE crm_schema.quote_versions
            SET status = $2, responded_at = CASE WHEN $2::varchar IN ('ACCEPTED', 'DECLINED') THEN now() ELSE NULL END,
                revision = revision + 1, updated_at = now()
          WHERE id = $1`,
        [linked.version_id, target],
      );
      await client.query(
        `UPDATE crm_schema.quotes
            SET status = $2, accepted_version = CASE WHEN $2::varchar = 'ACCEPTED' THEN current_version ELSE NULL END,
                external_status = $3, updated_at = now()
          WHERE id = $1`,
        [linked.quote_id, target, volumeStatus],
      );
      await writeAuditLog(client, {
        entityType: QUOTE_AUDIT_ENTITY,
        entityId: linked.quote_id,
        fromStatus: linked.quote_status,
        toStatus: target,
        action: 'testinghub-status',
        actorId: null,
        reason: `Phiếu #${externalId}: ${TESTINGHUB_VOLUME_STATUS_LABELS[volumeStatus] ?? (volumeStatus === 'deleted' ? 'Đã xoá' : volumeStatus)}`,
        metadata: { versionNo: linked.version_no, volumeListId: externalId, volumeStatus },
      });
    });
  }

  private async ownerOf(tenantId: string, detail: TestinghubVolumeDetail): Promise<string> {
    const byEmail = detail.createdByEmail ? (await this.deps.userIdsByEmail(tenantId)).get(detail.createdByEmail) : undefined;
    const owner = byEmail ?? this.deps.defaultOwnerId;
    if (!owner) {
      throw new InboundProblem(
        `Không tìm được người phụ trách: ${detail.createdByName ?? 'người lập phiếu'}${detail.createdByEmail ? ` (${detail.createdByEmail})` : ''} không khớp nhân viên ERP nào.`,
      );
    }
    return owner;
  }

  /** Khách CRM trùng tên (bỏ dấu, hoa thường, khoảng trắng); không có thì tạo khách mới. */
  private async customerFor(tenantId: string, pool: Pool, detail: TestinghubVolumeDetail, owner: string): Promise<string> {
    const wanted = normalizePartyName(detail.customerName);
    if (!wanted) throw new InboundProblem('Phiếu chưa có tên khách.');
    const customers = await pool.query<{ id: string; name: string }>(`SELECT id, name FROM crm_schema.customers ORDER BY created_at, id`);
    const match = customers.rows.find((customer) => normalizePartyName(customer.name) === wanted);
    if (match) return match.id;
    return this.deps.customers.createCustomer(
      tenantId,
      null,
      {
        name: detail.customerName.trim().slice(0, 300),
        taxCode: null,
        address: detail.customerAddress?.slice(0, 500) ?? null,
        province: null,
        region: null,
        industry: null,
        phone: null,
        email: null,
        groupId: null,
        kind: 'CUSTOMER',
        creditLimit: null,
        paymentTermDays: null,
        note: `Tạo từ phiếu khối lượng Testinghub #${detail.id}.`,
        ownerUserId: owner,
      },
      owner,
    );
  }

  /** Ghi dòng và tổng của phiếu vào phiên bản `versionNo` (tại chỗ) hoặc sinh phiên bản kế tiếp. */
  private async writeVersion(
    tenantId: string,
    quoteId: string,
    versionNo: number,
    plan: 'IN_PLACE' | 'NEW_VERSION',
    detail: TestinghubVolumeDetail,
    materials: ReadonlyMap<string, CatalogMaterial>,
    actorId: string,
  ): Promise<void> {
    const editable = await this.deps.quotes.loadForEdit(tenantId, ALL_SCOPE, quoteId, versionNo);
    if (!editable) throw new Error(`Không đọc được báo giá ${quoteId}.`);
    const change = currentQuoteChange(editable);
    const lines = inboundLineRecords(detail, materials);
    const discount = Math.min(100, Math.max(0, detail.discountPercent));
    const discountMode = discount > 0 ? 'ORDER' : change.form.discountMode;
    const orderDiscount = discount > 0 ? { percent: discount, amount: null } : { percent: null, amount: null };
    const gross = lines.reduce((sum, line) => sum + line.lineAmount, 0);
    const adjusted = applyQuoteAdjustments({
      discountMode,
      taxMode: change.form.taxMode,
      pricing: { grossAmount: gross, discountAmount: 0, netAmount: gross, shippingAmount: 0, vatAmount: 0, totalAmount: gross },
      shippingVatAmount: 0,
      orderDiscount,
      orderTax: { percent: null, amount: null },
      fees: [],
    });
    const totals = quoteTotals(
      adjusted.totals,
      lines.map((line) => ({ estUnitCost: line.estUnitCost, estCost: line.estCost, margin: line.margin, costMissing: false })),
      0,
    );
    const write: QuoteVersionWrite = {
      validUntil: change.validUntil,
      priceDate: null,
      pricedOn: vietnamToday(this.deps.now?.() ?? new Date()),
      priceListId: change.priceListId,
      note: detail.note,
      shipping: { amount: 0, vatRate: 0, cost: 0 },
      totals,
      lines,
      form: {
        ...change.form,
        quoteName: (detail.scopeName || change.form.quoteName || '').slice(0, 300) || null,
        quoteDate: detail.receivedDate ?? change.form.quoteDate,
        discountMode,
        orderDiscount,
        orderTax: { percent: null, amount: null },
        fees: [],
        lineValues: {},
        orderDiscountTotal: adjusted.orderDiscount.amount,
        orderTaxTotal: 0,
        feesAmount: 0,
      },
    };
    const version = editable.version;
    await this.deps.quotes.saveVersion(
      tenantId,
      quoteId,
      { versionId: version.id, versionNo: version.versionNo, status: version.status, revision: version.revision },
      plan,
      write,
      actorId,
    );
  }
}

/** "Mã phiếu · khách · phạm vi" để người dùng nhận ra phiếu. */
function inboundTitle(detail: TestinghubVolumeDetail): string {
  return [detail.code ?? `Phiếu #${detail.id}`, detail.customerName, detail.scopeName].filter(Boolean).join(' · ').slice(0, 600);
}

/** Dòng báo giá từ chỉ tiêu của phiếu: giá nhập tay (giá của phiếu), VAT 0, gắn thiết bị. */
export function inboundLineRecords(detail: TestinghubVolumeDetail, materials: ReadonlyMap<string, CatalogMaterial>): QuoteLineRecord[] {
  const records: QuoteLineRecord[] = [];
  for (const device of detail.devices) {
    for (const indicator of device.indicators) {
      const material = materials.get((indicator.priceCode ?? '').trim().toUpperCase());
      if (!material || indicator.unitPrice === null) continue;
      const price = Math.round(indicator.unitPrice);
      const quantity = Math.round(indicator.quantity * 1000) / 1000;
      const amount = Math.round(price * quantity);
      const unitCost = material.avgCost ?? null;
      records.push({
        id: randomUUID(),
        lineNo: records.length + 1,
        materialId: material.id,
        materialCode: material.code,
        materialName: material.name,
        unit: material.unit ?? 'Lần',
        materialKind: material.kind ?? 'SERVICE',
        category: material.category,
        quantity,
        listPrice: price,
        priceSource: 'MANUAL',
        priceReferenceId: null,
        priceReferenceCode: null,
        appliedPolicies: [],
        policyPercent: 0,
        discountPercent: 0,
        cappedAt: null,
        overridden: false,
        overrideUnitPrice: price,
        overrideDiscountPercent: null,
        overrideVatRate: 0,
        unitPrice: price,
        grossAmount: amount,
        discountAmount: 0,
        vatRate: 0,
        lineAmount: amount,
        vatAmount: 0,
        lineTotal: amount,
        estUnitCost: unitCost,
        estCost: unitCost === null ? 0 : Math.round(unitCost * quantity),
        margin: amount > 0 && unitCost !== null ? Math.round(((amount - unitCost * quantity) / amount) * 10_000) / 100 : null,
        plantName: device.plantName || null,
        voltageKv: device.voltageKv,
        deviceName: device.deviceName || null,
      });
    }
  }
  return records;
}
