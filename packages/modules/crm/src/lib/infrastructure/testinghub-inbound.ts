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
  normalizePartyName,
  type TestinghubVolumeDetail,
} from '../domain/testinghub-inbound.js';
import { applyQuoteAdjustments } from '../domain/quote-totals.js';
import { quoteTotals } from '../domain/quote-version.js';
import { writeAuditLog } from './audit-log.js';
import type { CrmDatabase } from './crm.database.js';
import { TestinghubUnavailableError, type TestinghubChange, type TestinghubClient } from './http-testinghub-client.js';
import { insertQuote, QUOTE_AUDIT_ENTITY, type PostgresQuoteStore } from './postgres-quote.store.js';

const SYSTEM = 'testinghub';
const PROCESS_BATCH = 20;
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
  quote_id: string | null;
  detail_hash: string | null;
  attempts: number;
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
 *   thành báo giá mới liên kết báo giá cũ.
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
    for (const item of items) {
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
      `SELECT external_id, root_id, version_no, quote_id, detail_hash, attempts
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
        const hash = inboundDetailHash(detail);
        if (row.quote_id && row.detail_hash === hash) {
          await this.done(pool, row.external_id, row.quote_id, hash, detail);
          continue;
        }
        const quoteId = await this.write(tenantId, pool, detail, hash);
        await this.done(pool, row.external_id, quoteId, hash, detail);
        written += 1;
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

  private async done(pool: Pool, externalId: string, quoteId: string, hash: string, detail: TestinghubVolumeDetail) {
    const title = inboundTitle(detail);
    await pool.query(
      `UPDATE crm_schema.external_inbound
          SET status = 'DONE', quote_id = $3, detail_hash = $4, title = $5, error = NULL, updated_at = now()
        WHERE system = $1 AND external_id = $2`,
      [SYSTEM, externalId, quoteId, hash, title],
    );
  }

  /** Phiếu không còn bên Testinghub: báo giá đã liên kết thành Khách từ chối (nếu chưa chuyển hợp đồng). */
  private async closeRemoved(tenantId: string, row: InboundRow): Promise<void> {
    const pool = await this.deps.database.pool(tenantId);
    const linked = await this.linkedVersion(pool, row.external_id);
    if (linked && !linked.converted_at) await this.mirrorStatus(tenantId, linked, 'deleted', row.external_id);
    await pool.query(
      `UPDATE crm_schema.external_inbound SET status = 'DONE', error = NULL, updated_at = now() WHERE system = $1 AND external_id = $2`,
      [SYSTEM, row.external_id],
    );
  }

  private async linkedVersion(pool: Pool, externalId: string): Promise<LinkedVersion | null> {
    const result = await pool.query<LinkedVersion>(
      `SELECT v.id AS version_id, v.quote_id, v.version_no, v.status AS version_status, q.current_version, q.status AS quote_status,
              q.converted_at, q.owner_user_id
         FROM crm_schema.quote_versions v JOIN crm_schema.quotes q ON q.id = v.quote_id
        WHERE v.external_id = $1`,
      [externalId],
    );
    return result.rows[0] ?? null;
  }

  private async write(tenantId: string, pool: Pool, detail: TestinghubVolumeDetail, hash: string): Promise<string> {
    const problems = inboundIndicatorProblems(detail);
    if (!detail.devices.length || !detail.devices.some((device) => device.indicators.length)) throw new InboundProblem('Phiếu chưa có chỉ tiêu nào.');
    if (problems.length) throw new InboundProblem(`Phiếu chưa đủ: ${problems.slice(0, 5).join('; ')}${problems.length > 5 ? '…' : ''}.`);
    const codes = inboundPriceCodes(detail);
    const materials = await this.deps.materialsByCode(tenantId, codes);
    const missing = codes.filter((code) => !materials.has(code));
    if (missing.length) throw new InboundProblem(`Mã dịch vụ chưa có trong danh mục Kho ERP: ${missing.join(', ')}.`);

    const linked = await this.linkedVersion(pool, detail.id);
    if (linked) {
      // Nội dung chỉ ghi lại khi phiên bản ERP là phiên bản hiện tại và còn Nháp; trạng thái luôn theo phiếu.
      if (linked.version_no === linked.current_version && linked.version_status === 'DRAFT') {
        await this.writeVersion(tenantId, linked.quote_id, linked.version_no, 'IN_PLACE', detail, materials, linked.owner_user_id);
      }
      await this.markQuote(pool, linked.quote_id, detail, hash);
      if (!linked.converted_at) await this.mirrorStatus(tenantId, await this.requireLinked(pool, detail.id), detail.status, detail.id);
      return linked.quote_id;
    }

    const owner = await this.ownerOf(tenantId, detail);
    const previous = detail.versionNo > 1 ? await this.previousLinked(pool, detail) : null;
    if (detail.versionNo > 1 && !previous) throw new InboundProblem('Bản trước của phiếu chưa sang ERP.');
    let quoteId: string;
    if (previous && previous.quote_status !== 'ACCEPTED') {
      // Bản trước chưa chốt: bản điều chỉnh là phiên bản mới của cùng báo giá.
      quoteId = previous.quote_id;
      await this.writeVersion(tenantId, quoteId, previous.current_version, 'NEW_VERSION', detail, materials, owner);
    } else {
      const customerId = await this.customerFor(tenantId, pool, detail, owner);
      quoteId = await this.deps.database.transaction(tenantId, (client) =>
        insertQuote(
          client,
          {
            opportunityId: null,
            customerId,
            ownerUserId: owner,
            validUntil: null,
            note: detail.note,
            quoteName: detail.scopeName || null,
            quoteDate: detail.receivedDate,
          },
          owner,
        ),
      );
      await this.writeVersion(tenantId, quoteId, 1, 'IN_PLACE', detail, materials, owner);
      if (previous) {
        // Bản trước đã chốt: báo giá mới, liên kết hai chiều với báo giá cũ.
        await pool.query(
          `INSERT INTO crm_schema.quote_links (quote_id, target_type, target_id, created_by)
           VALUES ($1, 'QUOTE', $2, $3), ($2, 'QUOTE', $1, $3)
           ON CONFLICT (quote_id, target_type, target_id) DO NOTHING`,
          [quoteId, previous.quote_id, owner],
        );
      }
    }
    const current = await pool.query<{ version_id: string }>(
      `SELECT v.id AS version_id FROM crm_schema.quote_versions v JOIN crm_schema.quotes q ON q.id = v.quote_id AND v.version_no = q.current_version
        WHERE q.id = $1`,
      [quoteId],
    );
    await pool.query(`UPDATE crm_schema.quote_versions SET external_id = $2 WHERE id = $1`, [current.rows[0].version_id, detail.id]);
    await this.markQuote(pool, quoteId, detail, hash);
    await writeAuditLog(pool, {
      entityType: QUOTE_AUDIT_ENTITY,
      entityId: quoteId,
      action: 'testinghub-created',
      actorId: null,
      reason: `Phiếu #${detail.id}${detail.code ? ` (${detail.code})` : ''}`,
      metadata: { volumeListId: detail.id, versionNo: detail.versionNo },
    });
    await this.mirrorStatus(tenantId, await this.requireLinked(pool, detail.id), detail.status, detail.id);
    return quoteId;
  }

  private async requireLinked(pool: Pool, externalId: string): Promise<LinkedVersion> {
    const linked = await this.linkedVersion(pool, externalId);
    if (!linked) throw new Error(`Phiếu ${externalId} chưa gắn phiên bản báo giá.`);
    return linked;
  }

  /** Bản trước gần nhất (cùng nhóm, số bản nhỏ hơn) đã sang ERP. */
  private async previousLinked(pool: Pool, detail: TestinghubVolumeDetail): Promise<LinkedVersion | null> {
    const root = detail.rootId ?? detail.id;
    const previous = await pool.query<{ external_id: string }>(
      `SELECT external_id FROM crm_schema.external_inbound
        WHERE system = $1 AND (root_id = $2 OR external_id = $2) AND version_no < $3 AND quote_id IS NOT NULL
        ORDER BY version_no DESC LIMIT 1`,
      [SYSTEM, root, detail.versionNo],
    );
    return previous.rows[0] ? this.linkedVersion(pool, previous.rows[0].external_id) : null;
  }

  private async markQuote(pool: Pool, quoteId: string, detail: TestinghubVolumeDetail, hash: string): Promise<void> {
    await pool.query(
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
