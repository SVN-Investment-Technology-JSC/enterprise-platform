import {
  PostgresPoolRegistry,
  TenantDatabaseRegistry,
  inTransaction,
} from '@enterprise-platform/adapter-database';
import type {
  InventoryTransaction,
  PostedStockDocument,
  QualityStatus,
  StockDocument,
  StockDocumentLine,
  StockDocumentListQuery,
  StockDocumentLotInput,
  StockDocumentPage,
  StockDocumentEventAction,
  StockDocumentType,
  TransactionType,
} from '@enterprise-platform/contracts-inventory';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { randomUUID } from 'node:crypto';
import type {
  IdempotentDocumentRef,
  NewStockDocumentInput,
  PostOptions,
  ReturnDraftContext,
  StockDocumentChange,
  StockDocumentLineDraft,
  StockDocumentPatch,
  StockDocumentStore,
} from '../application/stock-document-store.port.js';
import {
  DocumentIdempotencyConflictError,
  InsufficientAvailableStockError,
  InventoryError,
  MaterialNotFoundError,
  ReservationIssueError,
  ServiceMaterialNotStockedError,
  StockDocumentNotFoundError,
  WarehouseNotFoundError,
} from '../domain/inventory.error.js';
import {
  averageAfterIssue,
  averageAfterReceipt,
  costAmount,
  inboundUnitCost,
  outboundUnitCost,
  zeroCostIssueMessage,
} from '../domain/costing.js';
import {
  assertPostable,
  assertSerializedLine,
  documentRequiresApproval,
  isExemptOrigin,
  requiresSerialsAtPosting,
  stockEventKind,
} from '../domain/stock-document-policy.js';
import { assertReturnWithinIssued, type IssuedSourceLine } from '../domain/sales-return-policy.js';
import {
  documentPendingApprovalEvent,
  issueRequestCreatedEvent,
  lowStockNotificationEvent,
  returnRequestCreatedEvent,
} from './inventory-notification-events.js';
import { stockDocumentCancelledEvent, stockDocumentPostedEvent } from './inventory-stock-events.js';
import { mapTransaction, writeInventoryOutbox } from './postgres-inventory-store.js';
import { StockDocumentTracking } from './postgres-stock-tracking.js';

type Row = QueryResultRow & Record<string, unknown>;
type Queryable = Pick<PoolClient, 'query'>;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;

const str = (value: unknown): string => String(value);
const opt = (value: unknown): string | undefined =>
  value == null ? undefined : String(value);
const num = (value: unknown): number => Number(value ?? 0);
const optNum = (value: unknown): number | undefined =>
  value == null ? undefined : Number(value);
const iso = (value: unknown): string =>
  value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
const optIso = (value: unknown): string | undefined => (value == null ? undefined : iso(value));
/** Số lượng là NUMERIC(12,3): làm tròn 3 chữ số để cộng dồn số thực không lệch kiểu 0,1 + 0,2. */
const round3 = (value: number): number => Math.round(value * 1000) / 1000;

/** Tiền tố mã theo nhóm chứng từ: phiếu nhập, phiếu xuất, phiếu chuyển, phiếu điều chỉnh. */
function codePrefix(docType: StockDocumentType): string {
  if (docType === 'TRANSFER') return 'PC';
  if (docType === 'ADJUSTMENT') return 'PDC';
  return docType.startsWith('RECEIPT_') ? 'PN' : 'PX';
}

/** Số chứng từ đọc được: `PN-2026-12-0001` (<tiền tố>-<năm>-<tháng>-<4 số>), định dạng từ tiền tố, kỳ và số thứ tự. */
export function formatDocumentCode(prefix: string, period: string, sequence: number): string {
  return `${prefix}-${period.slice(0, 4)}-${period.slice(4, 6)}-${String(sequence).padStart(4, '0')}`;
}

/**
 * Cấp số chứng từ kế tiếp của loại (`PN`, `PX`, `PC`, `PDC`) theo tháng của ngày chứng từ, đánh lại từ 0001 mỗi tháng.
 * Bộ đếm là một dòng bảng tăng trong CÙNG giao dịch tạo chứng từ: dòng bị khoá tới hết giao dịch nên hai người tạo
 * song song cùng loại và tháng xếp hàng, không lấy trùng số; giao dịch lùi thì số cũng lùi.
 */
export async function nextDocumentCode(
  client: Queryable,
  docType: StockDocumentType,
  documentDate: string | undefined,
): Promise<string> {
  const prefix = codePrefix(docType);
  const row = (
    await client.query<Row>(
      `INSERT INTO inventory_schema.document_counters (prefix, period, last_value)
       VALUES ($1, to_char(COALESCE($2::date, CURRENT_DATE), 'YYYYMM'), 1)
       ON CONFLICT (prefix, period)
       DO UPDATE SET last_value = inventory_schema.document_counters.last_value + 1
       RETURNING period, last_value`,
      [prefix, documentDate ?? null],
    )
  ).rows[0];
  return formatDocumentCode(prefix, str(row.period), num(row.last_value));
}

/**
 * Mã bút toán. Một chứng từ sinh nhiều dòng sổ trong cùng mili giây, nên phần
 * đuôi lấy từ UUID chứ không phải ba chữ số ngẫu nhiên như `append` cũ.
 */
function newLedgerCode(): string {
  return `TXN-${Date.now()}-${randomUUID().slice(0, 8)}`;
}

const DOCUMENT_SELECT = `
  SELECT d.*, d.document_date::text AS document_date_text,
         w.code AS warehouse_code, tw.code AS target_warehouse_code
    FROM inventory_schema.stock_documents d
    JOIN inventory_schema.warehouses w ON w.id = d.warehouse_id
    LEFT JOIN inventory_schema.warehouses tw ON tw.id = d.target_warehouse_id`;

function mapLine(row: Row): StockDocumentLine {
  return {
    id: str(row.id),
    lineNo: num(row.line_no),
    materialId: str(row.material_id),
    materialCode: str(row.material_code),
    materialName: str(row.material_name),
    unit: opt(row.unit),
    quantity: num(row.quantity),
    direction: row.direction as StockDocumentLine['direction'],
    unitCost: num(row.unit_cost),
    costAmount: optNum(row.cost_amount),
    reservationId: opt(row.reservation_id),
    lotId: opt(row.lot_id),
    lotNo: opt(row.lot_no),
    lotExpiresOn: opt(row.lot_expires_on),
    serials: Array.isArray(row.serial_numbers) ? row.serial_numbers.map(str) : undefined,
    sourceLineId: opt(row.source_line_id),
    note: opt(row.note),
  };
}

function mapDocument(row: Row, lines: StockDocumentLine[]): StockDocument {
  return {
    id: str(row.id),
    code: str(row.code),
    docType: row.doc_type as StockDocument['docType'],
    status: row.status as StockDocument['status'],
    warehouseId: str(row.warehouse_id),
    warehouseCode: str(row.warehouse_code),
    targetWarehouseId: opt(row.target_warehouse_id),
    targetWarehouseCode: opt(row.target_warehouse_code),
    sourceType: opt(row.source_type),
    sourceId: opt(row.source_id),
    idempotencyKey: opt(row.idempotency_key),
    documentDate: str(row.document_date_text),
    note: opt(row.note),
    rejectReason: opt(row.reject_reason),
    reversesDocumentId: opt(row.reverses_document_id),
    createdBy: str(row.created_by),
    submittedBy: opt(row.submitted_by),
    submittedAt: optIso(row.submitted_at),
    approvedBy: opt(row.approved_by),
    approvedAt: optIso(row.approved_at),
    rejectedBy: opt(row.rejected_by),
    rejectedAt: optIso(row.rejected_at),
    postedBy: opt(row.posted_by),
    postedAt: optIso(row.posted_at),
    cancelledBy: opt(row.cancelled_by),
    cancelledAt: optIso(row.cancelled_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    lines,
  };
}

/** Cột người và thời điểm ghi theo trạng thái đích; hằng số, không lấy từ input. */
const TRANSITION_COLUMNS = {
  PENDING: ['submitted_by', 'submitted_at'],
  APPROVED: ['approved_by', 'approved_at'],
  REJECTED: ['rejected_by', 'rejected_at'],
  CANCELLED: ['cancelled_by', 'cancelled_at'],
} as const;

const TRANSITION_EVENT: Readonly<Record<keyof typeof TRANSITION_COLUMNS, StockDocumentEventAction>> = {
  PENDING: 'SUBMITTED',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  CANCELLED: 'CANCELLED',
};

/** Ghi một dòng nhật ký xử lý chứng từ (bảng chỉ ghi thêm), trong cùng transaction với thay đổi. */
async function recordDocumentEvent(
  client: Queryable,
  documentId: string,
  action: StockDocumentEventAction,
  actorId: string | null | undefined,
  options: { readonly note?: string | null; readonly selfApproved?: boolean } = {},
): Promise<void> {
  await client.query(
    `INSERT INTO inventory_schema.stock_document_events (document_id, action, actor_id, self_approved, note)
     VALUES ($1, $2, $3, $4, $5)`,
    [documentId, action, actorId && UUID_PATTERN.test(actorId) ? actorId : null, options.selfApproved === true, options.note?.trim() || null],
  );
}

/** Ghi chú nhật ký cho đường ghi sổ tin cậy (không qua người duyệt). */
const ORIGIN_NOTE: Readonly<Partial<Record<string, string>>> = {
  procedure_requisition: 'Ghi sổ theo yêu cầu cấp vật tư đã duyệt ở Quy trình.',
  procedure_purchase: 'Ghi sổ theo hồ sơ mua đã duyệt ở Quy trình.',
  purchase_order: 'Ghi sổ theo đơn mua đã duyệt của Kho.',
  asset_install: 'Ghi sổ khi lắp vật tư vào thiết bị.',
  opening_balance: 'Ghi sổ số dư đầu kỳ.',
  stocktake: 'Ghi sổ theo đợt kiểm kê đã duyệt.',
  reversal: 'Ghi sổ chứng từ đảo.',
};

/** Một lần cộng hoặc trừ tồn khi ghi sổ, kèm bút toán sinh ra cho nó. */
interface Movement {
  readonly warehouseId: string;
  readonly warehouseCode: string;
  readonly materialId: string;
  readonly materialCode: string;
  readonly delta: number;
  readonly type: TransactionType;
  readonly unitCost: number;
  readonly note?: string;
  /** Vế nhập của điều chuyển: tham chiếu bút toán vế xuất như đường cũ. */
  readonly transferInOf?: number;
  readonly transferFromCode?: string;
  /** Dòng xuất trừ vào giữ hàng: giảm cả tồn lẫn phần đã giữ. */
  readonly reservationId?: string;
  readonly lineNo: number;
  readonly lineId: string;
  readonly lotId?: string;
  readonly lotNo?: string;
  readonly serials?: readonly string[];
  /** Dòng nhập trả: dòng xuất gốc để lấy giá vốn. */
  readonly sourceLineId?: string;
}

interface Balance {
  readonly id: string;
  quantity: number;
  reserved: number;
  /** Phần không Đạt (lô, serial Cách ly, Lỗi, Chờ kiểm định). */
  blocked: number;
  /** Giá vốn bình quân của dòng tồn, cập nhật theo từng movement. */
  avgCost: number;
}

/** Giá vốn của một movement lúc ghi sổ. */
interface MovementCost {
  readonly unitCost: number;
  readonly costAmount: number;
}

/** Dòng giữ hàng đã khoá, kèm phần chưa xuất còn lại trong lượt ghi sổ này. */
interface LockedReservationItem {
  readonly id: string;
  readonly reservationId: string;
  readonly warehouseId: string;
  readonly materialId: string;
  outstanding: number;
  issued: number;
}

/**
 * Thông tin lô khai trên dòng nhập lúc lưu nháp, lưu ở cột `lot_draft` (JSONB).
 * Lô chỉ được tạo, hạn dùng còn thiếu chỉ được điền lúc ghi sổ (ISS-BE-066).
 */
interface DraftLot extends StockDocumentLotInput {
  readonly copyLotFrom?: string;
  readonly newLotQuality?: QualityStatus;
}

/** Dòng chứng từ để ghi vào thông báo lỗi lô. */
interface LotLineRef {
  readonly materialCode: string;
  readonly lineNo: number;
}

function lotNotFound(ref: LotLineRef, lotNo: string): InventoryError {
  return new InventoryError(
    'LOT_NOT_FOUND',
    `Dòng ${ref.lineNo}: không tìm thấy lô ${lotNo} của vật tư ${ref.materialCode}.`,
    404,
  );
}

/** Lô đã có hạn dùng hay ngày sản xuất khác thông tin khai trên dòng thì 409. */
function assertLotCompatible(row: Row, lot: StockDocumentLotInput, ref: LotLineRef): void {
  const conflicts: string[] = [];
  if (lot.expiresOn && row.expires_on && lot.expiresOn !== str(row.expires_on)) {
    conflicts.push(`hạn dùng ${str(row.expires_on)}`);
  }
  if (lot.manufacturedOn && row.manufactured_on && lot.manufacturedOn !== str(row.manufactured_on)) {
    conflicts.push(`ngày sản xuất ${str(row.manufactured_on)}`);
  }
  if (conflicts.length > 0) {
    throw new InventoryError(
      'LOT_ATTRIBUTE_CONFLICT',
      `Dòng ${ref.lineNo}: lô ${lot.lotNo} của ${ref.materialCode} đã có ${conflicts.join(', ')}, khác thông tin trên dòng.`,
      409,
    );
  }
}

const RESERVATION_STATUS_LABELS:Readonly<Record<string, string>> = {
  PENDING: 'chờ giữ',
  COMPLETED: 'xuất đủ',
  CANCELLED: 'bị huỷ',
  EXPIRED: 'hết hạn',
};

/**
 * Chứng từ kho trên Postgres. Mọi thay đổi trạng thái khoá dòng chứng từ
 * `FOR UPDATE` trước, nên hai người cùng bấm ghi sổ thì người sau chờ, đọc thấy
 * Đã ghi sổ và bị từ chối — tồn chỉ đổi một lần.
 */
/** Yêu cầu xuất nháp từ phân hệ nguồn (Bán hàng, Bảo hành) chứ không phải phiếu lập tay. */
function isIssueRequestDraft(document: StockDocument): boolean {
  return (
    document.status === 'DRAFT' &&
    Boolean(document.sourceType && document.sourceId) &&
    (document.docType === 'ISSUE_SALES' || document.docType === 'ISSUE_WARRANTY')
  );
}

function documentEventInput(document: StockDocument, actorUserId: string | null | undefined) {
  return {
    documentId: document.id,
    documentCode: document.code,
    docType: document.docType,
    warehouseCode: document.warehouseCode,
    sourceType: document.sourceType ?? null,
    sourceId: document.sourceId ?? null,
    actorUserId: actorUserId ?? null,
  };
}

export class PostgresStockDocumentStore implements StockDocumentStore {
  constructor(
    private readonly references: TenantDatabaseRegistry,
    private readonly pools: PostgresPoolRegistry,
  ) {}

  /** Throws if the tenant's database reference was never registered by the guard. */
  protected poolFor(tenantId: string): Promise<Pool> {
    return this.pools.forTenant(this.references.require(tenantId));
  }

  async list(tenantId: string, query: StockDocumentListQuery): Promise<StockDocumentPage> {
    const pool = await this.poolFor(tenantId);
    const limit = Math.min(
      Math.max(Math.trunc(Number(query.limit) || DEFAULT_PAGE_SIZE), 1),
      MAX_PAGE_SIZE,
    );
    const offset = Math.max(Math.trunc(Number(query.offset) || 0), 0);
    const where: string[] = [];
    const values: unknown[] = [];
    if (query.docType) {
      values.push(query.docType);
      where.push(`d.doc_type = $${values.length}`);
    }
    if (query.docTypes?.length) {
      values.push([...query.docTypes]);
      where.push(`d.doc_type = ANY($${values.length}::text[])`);
    }
    if (query.status) {
      values.push(query.status);
      where.push(`d.status = $${values.length}`);
    }
    if (query.warehouseCode) {
      values.push(query.warehouseCode);
      where.push(`(w.code = $${values.length} OR tw.code = $${values.length})`);
    }
    if (query.sourceType) {
      values.push(query.sourceType);
      where.push(`d.source_type = $${values.length}`);
    }
    if (query.fromDate) {
      values.push(query.fromDate);
      where.push(`d.document_date >= $${values.length}::date`);
    }
    if (query.toDate) {
      values.push(query.toDate);
      where.push(`d.document_date <= $${values.length}::date`);
    }
    const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = await pool.query<Row>(
      `SELECT count(*)::int AS n
         FROM inventory_schema.stock_documents d
         JOIN inventory_schema.warehouses w ON w.id = d.warehouse_id
         LEFT JOIN inventory_schema.warehouses tw ON tw.id = d.target_warehouse_id
         ${filter}`,
      values,
    );
    const rows = await pool.query<Row>(
      `${DOCUMENT_SELECT} ${filter}
        ORDER BY d.created_at DESC, d.id
        LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, limit, offset],
    );
    const lines = await this.loadLines(
      pool,
      rows.rows.map((row) => str(row.id)),
    );
    return {
      items: rows.rows.map((row) => mapDocument(row, lines.get(str(row.id)) ?? [])),
      total: num(total.rows[0]?.n),
      limit,
      offset,
    };
  }

  async get(tenantId: string, key: string): Promise<StockDocument | null> {
    const pool = await this.poolFor(tenantId);
    const document = await this.load(pool, key, false);
    if (!document) return null;
    const events = await pool.query<Row>(
      `SELECT action, actor_id, self_approved, note, occurred_at
         FROM inventory_schema.stock_document_events
        WHERE document_id = $1
        ORDER BY occurred_at, id`,
      [document.id],
    );
    return {
      ...document,
      events: events.rows.map((row) => ({
        action: str(row.action) as StockDocumentEventAction,
        ...(opt(row.actor_id) ? { actorId: opt(row.actor_id) } : {}),
        selfApproved: row.self_approved === true,
        ...(opt(row.note) ? { note: opt(row.note) } : {}),
        occurredAt: iso(row.occurred_at),
      })),
    };
  }

  async findByIdempotencyPrefixes(
    tenantId: string,
    prefixes: readonly string[],
  ): Promise<IdempotentDocumentRef[]> {
    const keys = [...new Set(prefixes.map((prefix) => prefix.trim()).filter(Boolean))];
    if (!keys.length) return [];
    const pool = await this.poolFor(tenantId);
    // Khoá gốc khớp đúng; chứng từ con khớp `<khoá>:%` (thoát ký tự đặc biệt của LIKE).
    const patterns = keys.map((key) => `${key.replace(/[\\%_]/g, (char) => `\\${char}`)}:%`);
    const result = await pool.query<Row>(
      `SELECT id, code, status, idempotency_key, request_hash, source_type, source_id
         FROM inventory_schema.stock_documents
        WHERE idempotency_key = ANY($1::text[])
           OR idempotency_key LIKE ANY($2::text[])
        ORDER BY idempotency_key`,
      [keys, patterns],
    );
    return result.rows.map((row) => ({
      id: str(row.id),
      code: str(row.code),
      status: str(row.status) as StockDocument['status'],
      idempotencyKey: str(row.idempotency_key),
      requestHash: opt(row.request_hash),
      sourceType: opt(row.source_type),
      sourceId: opt(row.source_id),
    }));
  }

  async listBySources(tenantId: string, sourceType: string, sourceIds: readonly string[]): Promise<StockDocument[]> {
    const ids = [...new Set(sourceIds.map((value) => value.trim().toLowerCase()).filter((value) => UUID_PATTERN.test(value)))];
    if (!ids.length) return [];
    const pool = await this.poolFor(tenantId);
    const found = await pool.query<Row>(
      `SELECT id FROM inventory_schema.stock_documents
        WHERE source_type = $1 AND source_id = ANY($2::uuid[])
        ORDER BY created_at DESC, id DESC
        LIMIT 500`,
      [sourceType, ids],
    );
    const documents: StockDocument[] = [];
    for (const row of found.rows) {
      const document = await this.load(pool, str(row.id), false);
      if (document) documents.push(document);
    }
    return documents;
  }

  async create(tenantId: string, input: NewStockDocumentInput): Promise<StockDocument> {
    const pool = await this.poolFor(tenantId);
    return inTransaction(pool, async (client) => {
      const replayed = await this.keyExists(client, input.idempotencyKey);
      const id = await this.insertDocument(client, input);
      const document = await this.load(client, id, false);
      if (!document) throw new StockDocumentNotFoundError(id);
      // Yêu cầu xuất mới từ Bán hàng/Bảo hành (chứng từ nháp có nguồn): báo người nhận đã cấu hình, đúng một lần.
      if (!replayed && isIssueRequestDraft(document)) {
        await writeInventoryOutbox(client as PoolClient, tenantId, issueRequestCreatedEvent(documentEventInput(document, input.createdBy)));
      }
      return document;
    });
  }

  /** Khoá chống lặp đã có chứng từ (lần gọi lại): không phát lại thông báo. */
  private async keyExists(client: Queryable, key: string | undefined): Promise<boolean> {
    if (!key) return false;
    const found = await client.query<Row>(
      `SELECT 1 FROM inventory_schema.stock_documents WHERE idempotency_key = $1`,
      [key],
    );
    return found.rows.length > 0;
  }

  async change(
    tenantId: string,
    key: string,
    decide: (current: StockDocument) => StockDocumentChange,
    options: PostOptions = {},
  ): Promise<PostedStockDocument> {
    const pool = await this.poolFor(tenantId);
    return inTransaction(pool, async (client) => {
      const current = await this.load(client, key, true);
      if (!current) throw new StockDocumentNotFoundError(key);
      const change = decide(current);
      let transactions: InventoryTransaction[] = [];
      if (change.kind === 'update') {
        await this.applyPatch(client, current, change.patch);
        await recordDocumentEvent(client, current.id, 'UPDATED', change.actorId);
      } else if (change.kind === 'transition') {
        const [byColumn, atColumn] = TRANSITION_COLUMNS[change.to];
        const updated = await client.query<Row>(
          `UPDATE inventory_schema.stock_documents
              SET status = $2::varchar, ${byColumn} = $3, ${atColumn} = now(),
                  reject_reason = CASE WHEN $2::varchar = 'REJECTED' THEN $4 ELSE reject_reason END,
                  updated_at = now()
            WHERE id = $1
          RETURNING ${atColumn} AS changed_at`,
          [current.id, change.to, change.actorId, change.reason ?? null],
        );
        await recordDocumentEvent(client, current.id, TRANSITION_EVENT[change.to], change.actorId, {
          note: change.reason ?? null,
          selfApproved: change.to === 'APPROVED' && change.actorId === current.createdBy,
        });
        if (change.to === 'APPROVED' && change.postAfter === true) {
          // Duyệt và ghi sổ một bước: đọc lại chứng từ đã Đã duyệt (cùng transaction, đang khoá) rồi ghi sổ.
          const approved = await this.load(client, current.id, true);
          if (!approved) throw new StockDocumentNotFoundError(key);
          transactions = await this.postLocked(client, tenantId, approved, change.actorId, options);
        }
        if (change.to === 'PENDING') {
          await writeInventoryOutbox(
            client as PoolClient,
            tenantId,
            documentPendingApprovalEvent(documentEventInput(current, change.actorId)),
          );
        }
        if (change.to === 'CANCELLED') {
          // Chứng từ có nguồn (yêu cầu xuất của đơn bán, bảo hành...) bị huỷ: báo phân hệ nguồn trong cùng transaction.
          const cancelled = stockDocumentCancelledEvent({
            document: current,
            previousStatus: current.status,
            cancelledAt: iso(updated.rows[0]?.changed_at ?? new Date()),
            reason: change.reason?.trim() || null,
            actorUserId: change.eventActorId === undefined ? change.actorId : change.eventActorId,
            cancelledBySource: change.bySource === true,
          });
          if (cancelled) await writeInventoryOutbox(client as PoolClient, tenantId, cancelled);
        }
      } else if (change.kind === 'withdraw') {
        // Thu hồi: Chờ duyệt → Nháp. Chưa ghi sổ nên không có bút toán tồn; bỏ dấu gửi duyệt để vòng sau tính lại.
        await client.query(
          `UPDATE inventory_schema.stock_documents
              SET status = 'DRAFT', submitted_by = NULL, submitted_at = NULL, updated_at = now()
            WHERE id = $1 AND status = 'PENDING'`,
          [current.id],
        );
        await recordDocumentEvent(client, current.id, 'WITHDRAWN', change.actorId);
      } else {
        transactions = await this.postLocked(client, tenantId, current, change.actorId, options);
      }
      const document = await this.load(client, current.id, false);
      if (!document) throw new StockDocumentNotFoundError(key);
      return { document, transactions };
    });
  }

  async createAndPost(
    tenantId: string,
    input: NewStockDocumentInput,
    postedBy: string,
    options: PostOptions = {},
  ): Promise<PostedStockDocument> {
    const pool = await this.poolFor(tenantId);
    return inTransaction(pool, (client) => this.createAndPostIn(client, tenantId, input, postedBy, options));
  }

  /**
   * Như `createAndPost` nhưng chạy trên transaction của bên gọi (không BEGIN/COMMIT riêng): lỗi ở đâu thì bên gọi
   * rollback cả chứng từ lẫn việc của nó. Dùng cho ghi sổ kiểm kê, nơi chứng từ điều chỉnh và việc đánh dấu đợt Đã ghi
   * sổ phải cùng thành công hoặc cùng không.
   */
  async createAndPostIn(
    client: Queryable,
    tenantId: string,
    input: NewStockDocumentInput,
    postedBy: string,
    options: PostOptions = {},
  ): Promise<PostedStockDocument> {
    const id = await this.insertDocument(client, input);
    const created = await this.load(client, id, true);
    if (!created) throw new StockDocumentNotFoundError(id);
    // Gọi lại cùng khoá chống lặp: chứng từ đã ghi sổ thì trả lại kết quả cũ.
    if (created.status === 'POSTED') {
      return { document: created, transactions: await this.loadLedger(client, id) };
    }
    // Chứng từ cần duyệt (ISS-BE-006): không ghi sổ ngay, chỉ gửi duyệt. Gọi
    // lại cùng khoá thì trả chứng từ ở trạng thái hiện tại.
    if (documentRequiresApproval(created, options.approvalWaivedFor?.(created.docType)) && !isExemptOrigin(created, options.origin)) {
      if (created.status === 'DRAFT') {
        await client.query(
          `UPDATE inventory_schema.stock_documents
              SET status = 'PENDING', submitted_by = $2, submitted_at = now(), updated_at = now()
            WHERE id = $1`,
          [id, postedBy],
        );
        await recordDocumentEvent(client, id, 'SUBMITTED', postedBy);
        await writeInventoryOutbox(
          client as PoolClient,
          tenantId,
          documentPendingApprovalEvent(documentEventInput(created, postedBy)),
        );
      }
      const pending = await this.load(client, id, false);
      if (!pending) throw new StockDocumentNotFoundError(id);
      return { document: pending, transactions: [] };
    }
    const ready = options.autoPickSerials ? await this.pickSerials(client, created) : created;
    const transactions = await this.postLocked(client, tenantId, ready, postedBy, options);
    const document = await this.load(client, id, false);
    if (!document) throw new StockDocumentNotFoundError(id);
    return { document, transactions };
  }

  async createReturnDraft(
    tenantId: string,
    originalKey: string,
    replay: { readonly idempotencyKey: string; readonly requestHash: string },
    build: (original: StockDocument, context: ReturnDraftContext) => NewStockDocumentInput,
  ): Promise<StockDocument> {
    const pool = await this.poolFor(tenantId);
    return inTransaction(pool, async (client) => {
      // Khoá chứng từ gốc trước: hai yêu cầu nhập trả cùng lúc chạy tuần tự, bên sau thấy phiếu của bên trước.
      const original = await this.load(client, originalKey, true);
      if (!original) throw new StockDocumentNotFoundError(originalKey);
      const existing = await client.query<Row>(
        `SELECT id, request_hash FROM inventory_schema.stock_documents WHERE idempotency_key = $1`,
        [replay.idempotencyKey],
      );
      if (existing.rows[0]) {
        const id = this.replayed(existing.rows[0], replay);
        const document = await this.load(client, id, false);
        if (!document) throw new StockDocumentNotFoundError(id);
        return document;
      }
      const reversal = await client.query<Row>(
        `SELECT code FROM inventory_schema.stock_documents WHERE reverses_document_id = $1 LIMIT 1`,
        [original.id],
      );
      const input = build(original, {
        reversedByCode: reversal.rows[0] ? str(reversal.rows[0].code) : null,
        returned: await this.returnedUsage(
          client,
          original.lines.map((line) => line.id),
          ['DRAFT', 'PENDING', 'APPROVED', 'REJECTED', 'POSTED'],
        ),
      });
      const id = await this.insertDocument(client, input);
      const document = await this.load(client, id, false);
      if (!document) throw new StockDocumentNotFoundError(id);
      // Báo người nhận "Phiếu nhập trả chờ thủ kho" đã cấu hình (thay cho việc báo mọi người có quyền ghi phiếu).
      await writeInventoryOutbox(client as PoolClient, tenantId, returnRequestCreatedEvent(documentEventInput(document, input.createdBy)));
      return document;
    });
  }

  async reverse(
    tenantId: string,
    key: string,
    actorId: string,
    check: (original: StockDocument) => void,
  ): Promise<PostedStockDocument> {
    const pool = await this.poolFor(tenantId);
    return inTransaction(pool, async (client) => {
      const original = await this.load(client, key, true);
      if (!original) throw new StockDocumentNotFoundError(key);
      check(original);
      const existing = await client.query<Row>(
        `SELECT code FROM inventory_schema.stock_documents WHERE reverses_document_id = $1`,
        [original.id],
      );
      if (existing.rows[0]) {
        throw new InventoryError(
          'STOCK_DOCUMENT_ALREADY_REVERSED',
          `Chứng từ ${original.code} đã được đảo bằng chứng từ ${str(existing.rows[0].code)}.`,
          409,
        );
      }
      // Chứng từ xuất đã có phiếu nhập trả (chưa huỷ, chưa bị đảo): đảo nữa thì hàng về kho hai lần.
      if (original.docType.startsWith('ISSUE_')) {
        const returns = await client.query<Row>(
          `SELECT DISTINCT d.code
             FROM inventory_schema.stock_document_lines l
             JOIN inventory_schema.stock_documents d ON d.id = l.document_id
            WHERE l.source_line_id = ANY($1::uuid[]) AND d.doc_type = 'RECEIPT_SALES_RETURN' AND d.status <> 'CANCELLED'
              AND NOT EXISTS (SELECT 1 FROM inventory_schema.stock_documents x WHERE x.reverses_document_id = d.id)
            ORDER BY d.code
            LIMIT 5`,
          [original.lines.map((line) => line.id)],
        );
        if (returns.rows.length) {
          throw new InventoryError(
            'STOCK_DOCUMENT_HAS_RETURNS',
            `Chứng từ ${original.code} đã có phiếu nhập trả ${returns.rows.map((row) => str(row.code)).join(', ')}; huỷ hoặc đảo phiếu nhập trả trước khi đảo chứng từ xuất.`,
            409,
          );
        }
      }

      // Điều chuyển đảo bằng cách đổi chiều kho; loại khác giữ kho, lật chiều từng dòng.
      const isTransfer = original.docType === 'TRANSFER';
      const id = await this.insertDocument(
        client,
        {
          docType: original.docType,
          warehouseCode: isTransfer
            ? (original.targetWarehouseCode ?? original.warehouseCode)
            : original.warehouseCode,
          targetWarehouseCode: isTransfer ? original.warehouseCode : original.targetWarehouseCode,
          sourceType: original.sourceType,
          sourceId: original.sourceId,
          note: `Đảo chứng từ ${original.code}`,
          createdBy: actorId,
          lines: original.lines.map((line) => ({
            materialCode: line.materialCode,
            quantity: line.quantity,
            direction: isTransfer ? line.direction : line.direction === 'IN' ? 'OUT' : 'IN',
            unitCost: line.unitCost,
            serials: line.serials,
            lot: line.lotNo ? { lotNo: line.lotNo } : undefined,
            note: line.note,
          })),
        },
        original.id,
      );
      const reversal = await this.load(client, id, true);
      if (!reversal) throw new StockDocumentNotFoundError(id);
      const transactions = await this.postLocked(client, tenantId, reversal, actorId, {
        origin: 'reversal',
      });
      await recordDocumentEvent(client, original.id, 'REVERSED', actorId, {
        note: `Đảo bằng chứng từ ${reversal.code}`,
        selfApproved: actorId === original.createdBy,
      });
      const document = await this.load(client, id, false);
      if (!document) throw new StockDocumentNotFoundError(id);
      return { document, transactions };
    });
  }

  // ------------------------------------------------------------------ nội bộ

  /**
   * Ghi serial cho dòng xuất của mặt hàng theo serial còn trống serial (xem
   * `PostOptions.autoPickSerials`). Chọn tất định: serial Trong kho, Đạt tại kho
   * xuất, nhập trước trước (`created_at`), rồi theo số serial; khoá FOR UPDATE nên
   * hai lần lắp cùng lúc không lấy trùng serial. Trả chứng từ đã đọc lại.
   */
  private async pickSerials(client: Queryable, document: StockDocument): Promise<StockDocument> {
    const pending = document.lines.filter(
      (line) => line.direction === 'OUT' && !line.serials?.length && !line.lotId,
    );
    if (pending.length === 0) return document;
    const serialized = await client.query<Row>(
      `SELECT id FROM inventory_schema.materials WHERE id = ANY($1::uuid[]) AND is_serialized`,
      [[...new Set(pending.map((line) => line.materialId))]],
    );
    const serializedIds = new Set(serialized.rows.map((row) => str(row.id)));
    let picked = false;
    for (const line of pending) {
      if (!serializedIds.has(line.materialId)) continue;
      if (!Number.isInteger(line.quantity)) {
        throw new InventoryError(
          'VALIDATION',
          `Dòng ${line.lineNo}: ${line.materialCode} theo dõi theo serial nên số lượng phải là số nguyên.`,
        );
      }
      const taken = document.lines.flatMap((other) => other.serials ?? []);
      const rows = await client.query<Row>(
        `SELECT s.serial_number
           FROM inventory_schema.serial_tracking s
          WHERE s.material_id = $1 AND s.current_warehouse_id = $2
            AND s.stock_state = 'IN_STOCK' AND s.quality_status = 'PASSED'
            AND NOT (upper(btrim(s.serial_number)) = ANY($3::text[]))
          ORDER BY s.created_at, upper(btrim(s.serial_number)), s.id
          LIMIT $4
          FOR UPDATE OF s`,
        [line.materialId, document.warehouseId, taken.map((serial) => serial.trim().toUpperCase()), line.quantity],
      );
      if (rows.rows.length < line.quantity) {
        throw new InventoryError(
          'SERIALS_REQUIRED',
          `${line.materialCode} theo dõi theo serial: kho ${document.warehouseCode} chỉ còn ${rows.rows.length} serial Trong kho, Đạt, không đủ ${line.quantity}. Nhập kho kèm serial hoặc chọn serial cụ thể.`,
        );
      }
      const serials = rows.rows.map((row) => str(row.serial_number));
      await client.query(
        `UPDATE inventory_schema.stock_document_lines SET serial_numbers = $2 WHERE id = $1`,
        [line.id, serials],
      );
      picked = true;
    }
    if (!picked) return document;
    const reloaded = await this.load(client, document.id, false);
    if (!reloaded) throw new StockDocumentNotFoundError(document.id);
    return reloaded;
  }

  private async load(
    client: Queryable,
    key: string,
    lock: boolean,
  ): Promise<StockDocument | null> {
    const column = UUID_PATTERN.test(key) ? 'd.id' : 'd.code';
    const result = await client.query<Row>(
      `${DOCUMENT_SELECT} WHERE ${column} = $1 ${lock ? 'FOR UPDATE OF d' : ''}`,
      [key],
    );
    const row = result.rows[0];
    if (!row) return null;
    const lines = await this.loadLines(client, [str(row.id)]);
    return mapDocument(row, lines.get(str(row.id)) ?? []);
  }

  private async loadLines(
    client: Queryable,
    documentIds: string[],
  ): Promise<Map<string, StockDocumentLine[]>> {
    const grouped = new Map<string, StockDocumentLine[]>();
    if (documentIds.length === 0) return grouped;
    const result = await client.query<Row>(
      `SELECT l.*, m.code AS material_code, m.name AS material_name, m.unit,
              COALESCE(lot.lot_no, l.lot_draft->>'lotNo') AS lot_no,
              COALESCE(lot.expires_on::text, l.lot_draft->>'expiresOn') AS lot_expires_on
         FROM inventory_schema.stock_document_lines l
         JOIN inventory_schema.materials m ON m.id = l.material_id
         LEFT JOIN inventory_schema.lots lot ON lot.id = l.lot_id
        WHERE l.document_id = ANY($1::uuid[])
        ORDER BY l.document_id, l.line_no`,
      [documentIds],
    );
    for (const row of result.rows) {
      const key = str(row.document_id);
      const list = grouped.get(key) ?? [];
      list.push(mapLine(row));
      grouped.set(key, list);
    }
    return grouped;
  }

  private async loadLedger(client: Queryable, documentId: string): Promise<InventoryTransaction[]> {
    const result = await client.query<Row>(
      `SELECT * FROM inventory_schema.inventory_transactions
        WHERE document_id = $1 ORDER BY created_at, transaction_code`,
      [documentId],
    );
    return result.rows.map(mapTransaction);
  }

  private async warehouseId(client: Queryable, code: string): Promise<string> {
    const result = await client.query<Row>(
      `SELECT id FROM inventory_schema.warehouses WHERE code = $1 LIMIT 1`,
      [code],
    );
    if (!result.rows[0]) throw new WarehouseNotFoundError(code);
    return str(result.rows[0].id);
  }

  private async materialIds(
    client: Queryable,
    lines: readonly StockDocumentLineDraft[],
  ): Promise<Map<string, string>> {
    const codes = [...new Set(lines.map((line) => line.materialCode))];
    const result = await client.query<Row>(
      `SELECT id, code, kind FROM inventory_schema.materials
        WHERE code = ANY($1::text[]) AND kind IN ('STOCK', 'SERVICE')`,
      [codes],
    );
    const kinds = new Map(result.rows.map((row) => [str(row.code), str(row.kind)]));
    const ids = new Map(result.rows.map((row) => [str(row.code), str(row.id)]));
    for (const code of codes) {
      if (!ids.has(code)) throw new MaterialNotFoundError(code);
      // D6: dịch vụ không có dòng tồn, chứng từ kho không nhận.
      if (kinds.get(code) === 'SERVICE') throw new ServiceMaterialNotStockedError(code);
    }
    return ids;
  }

  /** Chèn chứng từ Nháp và các dòng; trả id. Trùng khoá chống lặp thì trả id cũ. */
  private async insertDocument(
    client: Queryable,
    input: NewStockDocumentInput,
    reversesDocumentId?: string,
  ): Promise<string> {
    if (input.idempotencyKey) {
      const existing = await client.query<Row>(
        `SELECT id, request_hash FROM inventory_schema.stock_documents WHERE idempotency_key = $1`,
        [input.idempotencyKey],
      );
      if (existing.rows[0]) return this.replayed(existing.rows[0], input);
    }
    const warehouseId = await this.warehouseId(client, input.warehouseCode);
    const targetId = input.targetWarehouseCode
      ? await this.warehouseId(client, input.targetWarehouseCode)
      : null;
    const materials = await this.materialIds(client, input.lines);
    const inserted = await client.query<Row>(
      `INSERT INTO inventory_schema.stock_documents
         (code, doc_type, status, warehouse_id, target_warehouse_id, source_type, source_id,
          idempotency_key, document_date, note, reverses_document_id, created_by, request_hash)
       VALUES ($1, $2, 'DRAFT', $3, $4, $5, $6, $7, COALESCE($8::date, CURRENT_DATE), $9, $10, $11, $12)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING id`,
      [
        await nextDocumentCode(client, input.docType, input.documentDate),
        input.docType,
        warehouseId,
        targetId,
        input.sourceType ?? null,
        input.sourceId ?? null,
        input.idempotencyKey ?? null,
        input.documentDate ?? null,
        input.note ?? null,
        reversesDocumentId ?? null,
        input.createdBy,
        input.requestHash ?? null,
      ],
    );
    if (!inserted.rows[0]) {
      // Hai lời gọi cùng khoá chạy song song: bên thua đọc lại chứng từ của bên thắng.
      const winner = await client.query<Row>(
        `SELECT id, request_hash FROM inventory_schema.stock_documents WHERE idempotency_key = $1`,
        [input.idempotencyKey],
      );
      return this.replayed(winner.rows[0] ?? {}, input);
    }
    const id = str(inserted.rows[0].id);
    await this.insertLines(client, id, input.lines, materials);
    await recordDocumentEvent(client, id, 'CREATED', input.createdBy);
    return id;
  }

  /** Gọi lại cùng khoá: API nội bộ (có dấu nội dung) khác dấu thì 409. */
  private replayed(row: Row, input: Pick<NewStockDocumentInput, 'idempotencyKey' | 'requestHash'>): string {
    if (input.requestHash && opt(row.request_hash) !== input.requestHash) {
      throw new DocumentIdempotencyConflictError(String(input.idempotencyKey));
    }
    return str(row.id);
  }

  private async insertLines(
    client: Queryable,
    documentId: string,
    lines: readonly StockDocumentLineDraft[],
    materials: Map<string, string>,
  ): Promise<void> {
    for (const [index, line] of lines.entries()) {
      const materialId = materials.get(line.materialCode) as string;
      const lot = line.lot
        ? await this.checkLot(client, line, materialId, index + 1)
        : { lotId: null, draft: null };
      await client.query(
        `INSERT INTO inventory_schema.stock_document_lines
           (document_id, line_no, material_id, quantity, direction, unit_cost, reservation_id, note,
            lot_id, serial_numbers, source_line_id, lot_draft)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)`,
        [
          documentId,
          index + 1,
          materialId,
          line.quantity,
          line.direction,
          line.unitCost,
          line.reservationId ?? null,
          line.note ?? null,
          lot.lotId,
          line.serials?.length ? [...line.serials] : null,
          line.sourceLineId ?? null,
          lot.draft ? JSON.stringify(lot.draft) : null,
        ],
      );
    }
  }

  /**
   * Lô của dòng lúc lưu nháp, chỉ đọc (ISS-BE-066). Dòng nhập: lô cùng số lô đã
   * có (T1-17) mà khai hạn dùng hay ngày sản xuất khác thì 409; thông tin lô khai
   * trên dòng lưu vào `lot_draft`, lô mới hay hạn dùng còn thiếu chỉ ghi vào bảng
   * lô lúc ghi sổ (`materializeDraftLots`). Dòng xuất chỉ dùng lô có sẵn.
   */
  private async checkLot(
    client: Queryable,
    line: StockDocumentLineDraft,
    materialId: string,
    lineNo: number,
  ): Promise<{ lotId: string | null; draft: DraftLot | null }> {
    const lot = line.lot as NonNullable<StockDocumentLineDraft['lot']>;
    const ref = { materialCode: line.materialCode, lineNo };
    if (line.direction !== 'IN') {
      const row = await this.findLot(client, materialId, lot.lotNo);
      if (!row) throw lotNotFound(ref, lot.lotNo);
      return { lotId: str(row.id), draft: null };
    }
    const draft: DraftLot = {
      ...lot,
      copyLotFrom: line.copyLotFrom,
      newLotQuality: line.newLotQuality,
    };
    if (draft.copyLotFrom) await this.lotTemplate(client, materialId, draft, ref);
    const row = await this.findLot(client, materialId, lot.lotNo);
    if (row) assertLotCompatible(row, draft, ref);
    return { lotId: row ? str(row.id) : null, draft };
  }

  /**
   * Lúc ghi sổ: tạo lô mới và điền hạn dùng, ngày sản xuất còn thiếu của lô có sẵn
   * theo thông tin lô nháp của các dòng nhập, gán `lot_id` cho dòng rồi đọc lại
   * chứng từ. Dòng cũ đã có `lot_id` mà không có `lot_draft` giữ nguyên.
   */
  private async materializeDraftLots(
    client: Queryable,
    document: StockDocument,
    actorId: string,
  ): Promise<StockDocument> {
    const pending = await client.query<Row>(
      `SELECT l.id, l.line_no, l.material_id, l.lot_id, l.lot_draft, m.code AS material_code
         FROM inventory_schema.stock_document_lines l
         JOIN inventory_schema.materials m ON m.id = l.material_id
        WHERE l.document_id = $1 AND l.direction = 'IN' AND l.lot_draft IS NOT NULL
        ORDER BY l.line_no`,
      [document.id],
    );
    if (pending.rows.length === 0) return document;
    for (const row of pending.rows) {
      const lotId = await this.ensureLot(
        client,
        str(row.material_id),
        row.lot_draft as DraftLot,
        { materialCode: str(row.material_code), lineNo: num(row.line_no) },
        actorId,
      );
      if (opt(row.lot_id) !== lotId) {
        await client.query(
          `UPDATE inventory_schema.stock_document_lines SET lot_id = $2 WHERE id = $1`,
          [str(row.id), lotId],
        );
      }
    }
    const reloaded = await this.load(client, document.id, false);
    if (!reloaded) throw new StockDocumentNotFoundError(document.id);
    return reloaded;
  }

  /**
   * Tạo lô mới hoặc dùng lô cùng số lô; khai khác hạn dùng, ngày sản xuất đã có
   * thì 409, lô chưa có thì nhận giá trị mới. Lô mới của hàng trả về chép thông
   * tin lô gốc (nếu có) để giữ hạn dùng.
   */
  private async ensureLot(
    client: Queryable,
    materialId: string,
    lot: DraftLot,
    ref: LotLineRef,
    actorId: string,
  ): Promise<string> {
    const template = lot.copyLotFrom
      ? await this.lotTemplate(client, materialId, lot, ref)
      : undefined;
    await client.query(
      `INSERT INTO inventory_schema.lots
         (material_id, lot_no, manufactured_on, expires_on, supplier, certificate_no, created_by,
          quality_status, note)
       VALUES ($1, $2, $3::date, $4::date, $5, $6, $7, $8, $9)
       ON CONFLICT (material_id, lot_no) DO NOTHING`,
      [
        materialId,
        lot.lotNo,
        lot.manufacturedOn ?? opt(template?.manufactured_on) ?? null,
        lot.expiresOn ?? opt(template?.expires_on) ?? null,
        lot.supplier ?? opt(template?.supplier) ?? null,
        lot.certificateNo ?? opt(template?.certificate_no) ?? null,
        actorId,
        lot.newLotQuality ?? 'PASSED',
        lot.copyLotFrom ? `Hàng trả về từ lô ${lot.copyLotFrom}` : null,
      ],
    );
    const row = await this.findLot(client, materialId, lot.lotNo);
    if (!row) throw lotNotFound(ref, lot.lotNo);
    assertLotCompatible(row, lot, ref);
    if ((lot.expiresOn && !row.expires_on) || (lot.manufacturedOn && !row.manufactured_on)) {
      await client.query(
        `UPDATE inventory_schema.lots
            SET expires_on = COALESCE(expires_on, $2::date),
                manufactured_on = COALESCE(manufactured_on, $3::date),
                updated_at = now()
          WHERE id = $1`,
        [str(row.id), lot.expiresOn ?? null, lot.manufacturedOn ?? null],
      );
    }
    return str(row.id);
  }

  private async findLot(client: Queryable, materialId: string, lotNo: string): Promise<Row | undefined> {
    const found = await client.query<Row>(
      `SELECT id, manufactured_on::text AS manufactured_on, expires_on::text AS expires_on
         FROM inventory_schema.lots
        WHERE material_id = $1 AND lot_no = $2`,
      [materialId, lotNo],
    );
    return found.rows[0];
  }

  /** Lô gốc để chép thông tin sang lô mới của hàng trả về; không có thì 404. */
  private async lotTemplate(
    client: Queryable,
    materialId: string,
    lot: DraftLot,
    ref: LotLineRef,
  ): Promise<Row> {
    const template = (
      await client.query<Row>(
        `SELECT manufactured_on::text AS manufactured_on, expires_on::text AS expires_on,
                supplier, certificate_no
           FROM inventory_schema.lots WHERE material_id = $1 AND lot_no = $2`,
        [materialId, lot.copyLotFrom],
      )
    ).rows[0];
    if (!template) throw lotNotFound(ref, String(lot.copyLotFrom));
    return template;
  }

  /** Sửa nháp, hoặc sửa chứng từ bị từ chối và đưa nó về Nháp. */
  private async applyPatch(
    client: Queryable,
    current: StockDocument,
    patch: StockDocumentPatch,
  ): Promise<void> {
    const warehouseId = patch.warehouseCode
      ? await this.warehouseId(client, patch.warehouseCode)
      : current.warehouseId;
    const targetId =
      patch.targetWarehouseCode !== undefined
        ? patch.targetWarehouseCode
          ? await this.warehouseId(client, patch.targetWarehouseCode)
          : null
        : (current.targetWarehouseId ?? null);
    await client.query(
      `UPDATE inventory_schema.stock_documents
          SET status = 'DRAFT', warehouse_id = $2, target_warehouse_id = $3,
              document_date = COALESCE($4::date, document_date),
              note = $5, updated_at = now()
        WHERE id = $1`,
      [
        current.id,
        warehouseId,
        targetId,
        patch.documentDate ?? null,
        patch.note !== undefined ? patch.note || null : (current.note ?? null),
      ],
    );
    if (patch.lines) {
      const materials = await this.materialIds(client, patch.lines);
      await client.query(
        `DELETE FROM inventory_schema.stock_document_lines WHERE document_id = $1`,
        [current.id],
      );
      await this.insertLines(client, current.id, patch.lines, materials);
    }
  }

  private movements(document: StockDocument): Movement[] {
    const result: Movement[] = [];
    for (const line of document.lines) {
      const note = line.note ?? document.note;
      if (document.docType === 'TRANSFER') {
        const to = document.targetWarehouseCode ?? '';
        const outIndex = result.length;
        result.push({
          warehouseId: document.warehouseId,
          warehouseCode: document.warehouseCode,
          materialId: line.materialId,
          materialCode: line.materialCode,
          delta: -line.quantity,
          type: 'EXPORT',
          unitCost: line.unitCost,
          note: note ? `${note} (Xuất chuyển đến kho ${to})` : `Xuất chuyển đến kho ${to}`,
          lineNo: line.lineNo,
          lineId: line.id,
          lotId: line.lotId,
          lotNo: line.lotNo,
          serials: line.serials,
        });
        result.push({
          warehouseId: document.targetWarehouseId ?? '',
          warehouseCode: to,
          materialId: line.materialId,
          materialCode: line.materialCode,
          delta: line.quantity,
          type: 'IMPORT',
          unitCost: line.unitCost,
          note,
          transferInOf: outIndex,
          transferFromCode: document.warehouseCode,
          lineNo: line.lineNo,
          lineId: line.id,
          lotId: line.lotId,
          lotNo: line.lotNo,
          serials: line.serials,
        });
        continue;
      }
      const inbound = line.direction === 'IN';
      result.push({
        warehouseId: document.warehouseId,
        warehouseCode: document.warehouseCode,
        materialId: line.materialId,
        materialCode: line.materialCode,
        delta: inbound ? line.quantity : -line.quantity,
        type: document.docType === 'ADJUSTMENT' ? 'ADJUST' : inbound ? 'IMPORT' : 'EXPORT',
        unitCost: line.unitCost,
        note,
        reservationId: inbound ? undefined : line.reservationId,
        lineNo: line.lineNo,
        lineId: line.id,
        lotId: line.lotId,
        lotNo: line.lotNo,
        serials: line.serials,
        sourceLineId: inbound ? line.sourceLineId : undefined,
      });
    }
    return result;
  }

  /**
   * Ghi sổ chứng từ đã khoá: khoá dòng tồn theo thứ tự (warehouse_id,
   * material_id) để hai chứng từ chạm cùng các mã không khoá chéo nhau, kiểm tồn
   * khả dụng, cộng trừ tồn, chèn bút toán mang document_id, rồi đặt Đã ghi sổ.
   * Một dòng lỗi thì ném lỗi và transaction của bên gọi rollback cả chứng từ.
   * `options.physicalCount` (chỉ ADJUSTMENT nguồn kiểm kê): dòng giảm kiểm tồn THỰC TẾ không âm thay vì tồn khả dụng.
   */
  private async postLocked(
    client: Queryable,
    tenantId: string,
    document: StockDocument,
    postedBy: string,
    options: PostOptions = {},
  ): Promise<InventoryTransaction[]> {
    if (document.lines.length === 0) {
      throw new InventoryError('VALIDATION', 'Chứng từ không có dòng nào để ghi sổ.');
    }
    // Mọi đường ghi sổ (ghi ngay, ghi chứng từ đã duyệt, đảo) cùng kiểm duyệt ở đây.
    assertPostable(document, {
      origin: options.origin,
      approvalWaived: options.approvalWaivedFor?.(document.docType),
    });
    const isReversal = Boolean(document.reversesDocumentId);
    // Kiểm kê phản ánh tồn thực tế: chỉ chứng từ điều chỉnh của đợt kiểm kê mới được bỏ kiểm khả dụng.
    const physicalCount = options.physicalCount === true;
    if (
      physicalCount &&
      !(document.docType === 'ADJUSTMENT' && document.sourceType === 'stocktake' && Boolean(document.sourceId))
    ) {
      throw new InventoryError(
        'VALIDATION',
        'Chỉ chứng từ điều chỉnh của đợt kiểm kê mới được ghi sổ theo tồn thực tế.',
      );
    }
    const materialKinds = await this.assertPostableMaterials(client, document);

    // ISS-BE-066: lô mới, hạn dùng còn thiếu của dòng nhập chỉ ghi vào bảng lô lúc này.
    document = await this.materializeDraftLots(client, document, postedBy);

    const movements = this.movements(document);
    const sourceLineCosts = await this.sourceLineCosts(client, movements);
    // Nhập trả hàng bán: tổng nhập trả của mỗi dòng xuất gốc không vượt số đã xuất, chứng từ gốc chưa bị đảo.
    const returnsDocumentId = await this.assertReturnsWithinIssued(client, document, movements);
    // Khoá giữ hàng trước dòng tồn, cùng thứ tự với nhả hàng và job hết hạn.
    const reservationItems = await this.lockReservations(client, document, movements);
    // Serial rồi lô: khoá, kiểm và tính phần không Đạt của từng movement.
    const tracking = await StockDocumentTracking.prepare(
      client,
      document,
      movements,
      options.inboundQuality,
    );
    const keyOf = (warehouseId: string, materialId: string) => `${warehouseId}|${materialId}`;
    const keys = [
      ...new Map(
        movements.map((movement) => [
          keyOf(movement.warehouseId, movement.materialId),
          movement,
        ]),
      ).values(),
    ].sort((left, right) =>
      left.warehouseId === right.warehouseId
        ? left.materialId.localeCompare(right.materialId)
        : left.warehouseId.localeCompare(right.warehouseId),
    );

    // Dòng nhận hàng chưa có dòng tồn thì dựng trước, theo cùng thứ tự khoá.
    const inboundKeys = new Set(
      movements
        .filter((movement) => movement.delta > 0)
        .map((movement) => keyOf(movement.warehouseId, movement.materialId)),
    );
    for (const key of keys) {
      if (!inboundKeys.has(keyOf(key.warehouseId, key.materialId))) continue;
      await client.query(
        `INSERT INTO inventory_schema.material_inventory
           (id, warehouse_id, location_id, material_id, quantity, quantity_reserved, updated_at)
         VALUES (gen_random_uuid(), $1, NULL, $2, 0, 0, now())
         ON CONFLICT (warehouse_id, location_id, material_id) DO NOTHING`,
        [key.warehouseId, key.materialId],
      );
    }

    const locked = await client.query<Row>(
      `SELECT b.id, b.warehouse_id, b.material_id, b.quantity, b.quantity_reserved, b.quantity_blocked,
              b.avg_cost
         FROM inventory_schema.material_inventory b
         JOIN unnest($1::uuid[], $2::uuid[]) AS k(warehouse_id, material_id)
           ON k.warehouse_id = b.warehouse_id AND k.material_id = b.material_id
        WHERE b.location_id IS NULL
        ORDER BY b.warehouse_id, b.material_id
        FOR UPDATE OF b`,
      [keys.map((key) => key.warehouseId), keys.map((key) => key.materialId)],
    );
    const balances = new Map<string, Balance>(
      locked.rows.map((row) => [
        keyOf(str(row.warehouse_id), str(row.material_id)),
        {
          id: str(row.id),
          quantity: num(row.quantity),
          reserved: num(row.quantity_reserved),
          blocked: num(row.quantity_blocked),
          avgCost: num(row.avg_cost),
        },
      ]),
    );
    const costs: MovementCost[] = [];
    // Tổng tồn theo lô của cặp (kho, vật tư) có dòng xuất không ghi lô: phần không
    // theo lô (tồn trừ tổng lô) phải đủ, để xuất không lô không ăn vào hàng của lô.
    const lotTotals = await this.lotTotals(
      client,
      movements.filter((movement) => movement.delta < 0 && !movement.lotId),
    );

    // Kiểm theo thứ tự dòng trên số dư trong bộ nhớ: dòng đã khoá nên số này là
    // số thật, và hai dòng cùng mã trong một chứng từ được cộng dồn đúng.
    //
    // `blocked` là phần hàng không Đạt trong số lượng của movement: xuất phần đó
    // không cần tồn khả dụng (nó vốn không nằm trong khả dụng), chỉ trừ khỏi
    // `quantity_blocked`; nhập phần đó thì cộng vào `quantity_blocked`.
    for (const [index, movement] of movements.entries()) {
      const key = keyOf(movement.warehouseId, movement.materialId);
      const balance = balances.get(key);
      const blocked = tracking.blocked[index];
      const quantity = Math.abs(movement.delta);
      // Giá vốn tính trên số dư TRƯỚC movement này, rồi cập nhật bình quân (D4).
      costs[index] = this.priceMovement(document, movement, balance, costs, sourceLineCosts, isReversal);
      // Thiếu dòng tồn thì để lỗi thiếu tồn bên dưới báo; có tồn mà giá vốn bình quân 0 thì chặn xuất bán, bảo hành.
      const zeroCost =
        movement.delta < 0 && balance && balance.quantity > 0
          ? zeroCostIssueMessage({
              docType: document.docType,
              materialKind: materialKinds.get(movement.materialId),
              materialCode: movement.materialCode,
              unitCost: costs[index].unitCost,
              isReversal,
            })
          : null;
      if (zeroCost) throw new InventoryError('ISSUE_ZERO_COST', `Dòng ${movement.lineNo}: ${zeroCost}`, 409);
      if (movement.lotId && lotTotals.has(key)) {
        lotTotals.set(key, round3((lotTotals.get(key) ?? 0) + movement.delta));
      }
      if (movement.delta < 0 && !movement.lotId && lotTotals.has(key)) {
        const unlotted = round3((balance?.quantity ?? 0) - (lotTotals.get(key) ?? 0));
        if (round3(unlotted - quantity) < 0) {
          throw new InventoryError(
            'LOT_REQUIRED',
            `Dòng ${movement.lineNo}: ${movement.materialCode} tại kho ${movement.warehouseCode} quản lý theo lô; phần không theo lô chỉ còn ${Math.max(unlotted, 0)}, không đủ cho ${quantity}. Hãy chọn lô.`,
          );
        }
      }
      if (movement.reservationId) {
        // Xuất theo giữ hàng lấy chính phần đã giữ: tồn và phần giữ cùng giảm,
        // khả dụng không đổi. Chỉ cần tồn thực tế Đạt đủ.
        const usable = balance ? round3(balance.quantity - balance.blocked) : 0;
        if (!balance || round3(usable - (quantity - blocked)) < 0) {
          throw new InsufficientAvailableStockError(
            movement.materialCode,
            quantity,
            Math.max(usable, 0),
            movement.warehouseCode,
          );
        }
        balance.quantity = round3(balance.quantity - quantity);
        balance.reserved = Math.max(round3(balance.reserved - quantity), 0);
        balance.blocked = Math.max(round3(balance.blocked - blocked), 0);
        continue;
      }
      if (movement.delta < 0 && physicalCount) {
        // Điều chỉnh giảm của kiểm kê trừ vào tồn THỰC TẾ (gồm cả hàng không Đạt); phần giữ chỗ không chặn, khả dụng có
        // thể âm sau đó và người bán xử lý giữ chỗ. Tồn thực tế vẫn không được âm.
        const physical = balance ? round3(balance.quantity) : 0;
        if (!balance || round3(physical - quantity) < 0) {
          throw new InventoryError(
            'INSUFFICIENT_PHYSICAL_STOCK',
            `Dòng ${movement.lineNo}: kho ${movement.warehouseCode} chỉ còn ${Math.max(physical, 0)} ${movement.materialCode} thực tế, không đủ để điều chỉnh giảm ${quantity}.`,
            409,
          );
        }
        balance.blocked = Math.max(round3(balance.blocked - blocked), 0);
      } else if (movement.delta < 0) {
        const available = balance ? round3(balance.quantity - balance.reserved - balance.blocked) : 0;
        if (!balance || round3(available - (quantity - blocked)) < 0) {
          throw new InsufficientAvailableStockError(
            movement.materialCode,
            quantity,
            Math.max(available, 0),
            movement.warehouseCode,
          );
        }
        balance.blocked = Math.max(round3(balance.blocked - blocked), 0);
      } else if (balance) {
        balance.blocked = round3(balance.blocked + blocked);
      }
      if (balance) balance.quantity = round3(balance.quantity + movement.delta);
    }

    for (const balance of balances.values()) {
      await client.query(
        `UPDATE inventory_schema.material_inventory
            SET quantity = $2, quantity_reserved = $3, quantity_blocked = $4, avg_cost = $5,
                updated_at = now()
          WHERE id = $1`,
        [balance.id, balance.quantity, balance.reserved, balance.blocked, balance.avgCost],
      );
    }
    // Giá vốn của dòng: movement đầu của dòng (vế xuất với điều chuyển).
    const lineCosts = new Map<string, MovementCost>();
    movements.forEach((movement, index) => {
      if (!lineCosts.has(movement.lineId)) lineCosts.set(movement.lineId, costs[index]);
    });
    for (const [lineId, cost] of lineCosts) {
      await client.query(
        `UPDATE inventory_schema.stock_document_lines
            SET unit_cost = $2, cost_amount = $3
          WHERE id = $1`,
        [lineId, cost.unitCost, cost.costAmount],
      );
    }
    await tracking.apply(client);
    await this.recordReservationIssue(client, reservationItems);

    const ledger: InventoryTransaction[] = [];
    for (const [index, movement] of movements.entries()) {
      const outLeg = movement.transferInOf !== undefined ? ledger[movement.transferInOf] : undefined;
      const note = outLeg
        ? movement.note
          ? `${movement.note} (Nhập chuyển từ kho ${movement.transferFromCode} theo ${outLeg.transactionCode})`
          : `Nhập chuyển từ kho ${movement.transferFromCode} theo ${outLeg.transactionCode}`
        : movement.note;
      // Đối tác của dòng sổ cái: khách khai thì ghi nguyên; điều chuyển tự gán kho đối ứng ở cả hai vế.
      const counterparty = options.counterparty;
      let counterpartyType: string | null = counterparty?.type ?? null;
      let counterpartyName: string | null = counterparty?.name ?? null;
      let counterpartyWarehouseId: string | null = null;
      const inboundOfThis = movements.find((candidate) => candidate.transferInOf === index);
      if (outLeg) {
        counterpartyType = 'WAREHOUSE';
        counterpartyName = movement.transferFromCode ?? null;
        counterpartyWarehouseId = outLeg.warehouseId;
      } else if (inboundOfThis) {
        counterpartyType = 'WAREHOUSE';
        counterpartyName = document.targetWarehouseCode ?? null;
        counterpartyWarehouseId = inboundOfThis.warehouseId;
      }
      const inserted = await client.query<Row>(
        `INSERT INTO inventory_schema.inventory_transactions
           (id, transaction_code, warehouse_id, material_id, type, quantity, unit_cost,
            reference_type, reference_id, workflow_status, note, created_by, document_id,
            counterparty_type, counterparty_name, counterparty_address,
            counterparty_warehouse_id, document_number)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, 'APPROVED', $9, $10, $11,
                 $12, $13, $14, $15, $16)
         RETURNING *`,
        [
          newLedgerCode(),
          movement.warehouseId,
          movement.materialId,
          options.returnToStock && movement.delta > 0 ? 'RETURN' : movement.type,
          movement.delta,
          costs[index].unitCost,
          outLeg ? 'inventory_transaction' : (document.sourceType ?? null),
          outLeg ? outLeg.id : (document.sourceId ?? null),
          note ?? null,
          postedBy,
          document.id,
          counterpartyType,
          counterpartyName,
          counterparty?.address ?? null,
          counterpartyWarehouseId,
          counterparty?.documentNumber ?? null,
        ],
      );
      ledger.push(mapTransaction(inserted.rows[0]));
    }

    const posted = await client.query<Row>(
      `UPDATE inventory_schema.stock_documents
          SET status = 'POSTED', posted_by = $2, posted_at = now(), updated_at = now()
        WHERE id = $1
      RETURNING posted_at`,
      [document.id, postedBy],
    );
    await recordDocumentEvent(client, document.id, 'POSTED', postedBy, {
      note: options.origin ? (ORIGIN_NOTE[options.origin] ?? null) : null,
    });
    await tracking.record(client, postedBy, options.returnToStock ? 'RETURN' : undefined);

    // T1-27: sự kiện xuất kho, nhập trả trong cùng transaction với ghi sổ.
    const eventKind = stockEventKind(document.docType);
    if (eventKind) {
      await writeInventoryOutbox(
        client as PoolClient,
        tenantId,
        stockDocumentPostedEvent({
          kind: eventKind,
          document,
          postedAt: iso(posted.rows[0]?.posted_at ?? new Date()),
          firstTransactionCode: ledger[0]?.transactionCode ?? '',
          lineCosts,
          qualityStatus: options.inboundQuality ?? 'PASSED',
          actorUserId: postedBy,
          returnsDocumentId,
        }),
      );
    }

    await this.notifyLowStock(client, tenantId, movements, ledger);
    return ledger;
  }

  /**
   * Giá vốn một movement và bình quân mới của dòng tồn (D4). Xuất: bình quân hiện
   * tại (đảo phiếu nhập: giá dòng gốc). Nhập: xem `inboundUnitCost`. Dòng tồn
   * chưa có (xuất thiếu tồn) thì trả giá 0; lỗi thiếu tồn được ném ngay sau đó.
   */
  private priceMovement(
    document: StockDocument,
    movement: Movement,
    balance: Balance | undefined,
    priced: readonly MovementCost[],
    sourceLineCosts: ReadonlyMap<string, number>,
    isReversal: boolean,
  ): MovementCost {
    const quantity = Math.abs(movement.delta);
    const currentAverage = balance?.avgCost ?? 0;
    if (movement.delta < 0) {
      const unitCost = outboundUnitCost({ entered: movement.unitCost, currentAverage, isReversal });
      if (balance) balance.avgCost = averageAfterIssue(balance, quantity, unitCost);
      return { unitCost, costAmount: costAmount(quantity, unitCost) };
    }
    const unitCost = inboundUnitCost({
      docType: document.docType,
      entered: movement.unitCost,
      currentAverage,
      isReversal,
      transferCost:
        movement.transferInOf !== undefined ? priced[movement.transferInOf]?.unitCost : undefined,
      sourceLineCost: movement.sourceLineId ? sourceLineCosts.get(movement.sourceLineId) : undefined,
    });
    if (balance) balance.avgCost = averageAfterReceipt(balance, quantity, unitCost);
    return { unitCost, costAmount: costAmount(quantity, unitCost) };
  }

  /**
   * Giá vốn của các dòng xuất gốc mà dòng nhập trả tham chiếu. Dòng gốc phải là
   * dòng xuất của chứng từ xuất đã ghi sổ, cùng mặt hàng.
   */
  private async sourceLineCosts(
    client: Queryable,
    movements: readonly Movement[],
  ): Promise<Map<string, number>> {
    const costs = new Map<string, number>();
    const wanted = movements.filter((movement) => movement.sourceLineId);
    if (wanted.length === 0) return costs;
    const result = await client.query<Row>(
      `SELECT l.id, l.material_id, l.unit_cost
         FROM inventory_schema.stock_document_lines l
         JOIN inventory_schema.stock_documents d ON d.id = l.document_id
        WHERE l.id = ANY($1::uuid[])
          AND l.direction = 'OUT' AND d.status = 'POSTED' AND left(d.doc_type, 6) = 'ISSUE_'`,
      [[...new Set(wanted.map((movement) => movement.sourceLineId))]],
    );
    const found = new Map(result.rows.map((row) => [str(row.id), row]));
    for (const movement of wanted) {
      const row = found.get(movement.sourceLineId as string);
      if (!row || str(row.material_id) !== movement.materialId) {
        throw new InventoryError(
          'RETURN_SOURCE_LINE_INVALID',
          `Dòng ${movement.lineNo}: dòng xuất gốc không phải dòng xuất đã ghi sổ của ${movement.materialCode}.`,
        );
      }
      costs.set(str(row.id), num(row.unit_cost));
    }
    return costs;
  }

  /**
   * Phần đã nhập trả của các dòng xuất gốc: cộng các dòng nhập trả (chiều IN) tham chiếu chúng, của phiếu nhập trả ở
   * các trạng thái `statuses` và chưa bị đảo; `excludeDocumentId` bỏ chính phiếu đang ghi sổ.
   */
  private async returnedUsage(
    client: Queryable,
    sourceLineIds: readonly string[],
    statuses: readonly string[],
    excludeDocumentId?: string,
  ): Promise<{ sourceLineId: string; quantity: number; serials: string[] }[]> {
    if (!sourceLineIds.length) return [];
    const result = await client.query<Row>(
      `SELECT l.source_line_id, l.quantity, l.serial_numbers
         FROM inventory_schema.stock_document_lines l
         JOIN inventory_schema.stock_documents d ON d.id = l.document_id
        WHERE l.source_line_id = ANY($1::uuid[]) AND l.direction = 'IN'
          AND d.doc_type = 'RECEIPT_SALES_RETURN' AND d.status = ANY($2::text[])
          AND ($3::uuid IS NULL OR d.id <> $3::uuid)
          AND NOT EXISTS (SELECT 1 FROM inventory_schema.stock_documents x WHERE x.reverses_document_id = d.id)`,
      [[...sourceLineIds], [...statuses], excludeDocumentId ?? null],
    );
    return result.rows.map((row) => ({
      sourceLineId: str(row.source_line_id),
      quantity: num(row.quantity),
      serials: Array.isArray(row.serial_numbers) ? row.serial_numbers.map(str) : [],
    }));
  }

  /**
   * Ghi sổ phiếu nhập trả hàng bán: khoá các chứng từ xuất gốc mà dòng tham chiếu (thứ tự id), chặn khi chứng từ gốc
   * đã bị đảo (409 `STOCK_DOCUMENT_ALREADY_REVERSED`) hoặc tổng nhập trả đã ghi sổ cộng phiếu này vượt số đã xuất của
   * dòng gốc (409 `RETURN_EXCEEDS_ISSUED`). Trả id chứng từ xuất gốc của dòng đầu (cho `inventory.stock.returned`);
   * chứng từ khác, chứng từ đảo, phiếu không tham chiếu dòng gốc thì null.
   */
  private async assertReturnsWithinIssued(
    client: Queryable,
    document: StockDocument,
    movements: readonly Movement[],
  ): Promise<string | null> {
    if (document.docType !== 'RECEIPT_SALES_RETURN' || document.reversesDocumentId) return null;
    const returning = new Map<string, number>();
    for (const movement of movements) {
      if (!movement.sourceLineId || movement.delta <= 0) continue;
      returning.set(movement.sourceLineId, round3((returning.get(movement.sourceLineId) ?? 0) + movement.delta));
    }
    if (!returning.size) return null;
    const lineIds = [...returning.keys()];
    const found = await client.query<Row>(
      `SELECT l.id, l.document_id, l.line_no, l.quantity, d.code, m.code AS material_code
         FROM inventory_schema.stock_document_lines l
         JOIN inventory_schema.stock_documents d ON d.id = l.document_id
         JOIN inventory_schema.materials m ON m.id = l.material_id
        WHERE l.id = ANY($1::uuid[])`,
      [lineIds],
    );
    const documentIds = [...new Set(found.rows.map((row) => str(row.document_id)))].sort();
    if (documentIds.length) {
      await client.query(
        `SELECT id FROM inventory_schema.stock_documents WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
        [documentIds],
      );
      const reversed = await client.query<Row>(
        `SELECT o.code AS original_code, r.code AS reversal_code
           FROM inventory_schema.stock_documents r
           JOIN inventory_schema.stock_documents o ON o.id = r.reverses_document_id
          WHERE r.reverses_document_id = ANY($1::uuid[])
          LIMIT 1`,
        [documentIds],
      );
      if (reversed.rows[0]) {
        throw new InventoryError(
          'STOCK_DOCUMENT_ALREADY_REVERSED',
          `Chứng từ xuất ${str(reversed.rows[0].original_code)} đã được đảo bằng chứng từ ${str(reversed.rows[0].reversal_code)}; không nhập trả theo nó được.`,
          409,
        );
      }
    }
    const sources: IssuedSourceLine[] = found.rows.map((row) => ({
      lineId: str(row.id),
      documentCode: str(row.code),
      lineNo: num(row.line_no),
      materialCode: str(row.material_code),
      quantity: num(row.quantity),
    }));
    const already = new Map<string, number>();
    for (const entry of await this.returnedUsage(client, lineIds, ['POSTED'], document.id)) {
      already.set(entry.sourceLineId, round3((already.get(entry.sourceLineId) ?? 0) + entry.quantity));
    }
    assertReturnWithinIssued(sources, already, returning);
    const first = movements.find((movement) => movement.sourceLineId)?.sourceLineId;
    const row = found.rows.find((candidate) => str(candidate.id) === first);
    return row ? str(row.document_id) : null;
  }

  /**
   * Kiểm mặt hàng trước khi ghi sổ: dịch vụ không ghi sổ kho (D6, phòng mã đổi
   * loại sau khi lập nháp); mặt hàng theo serial phải có số lượng nguyên và đủ
   * serial ở mọi loại chứng từ, dòng nhập lẫn dòng xuất (ISS-BE-005). Điều chuyển
   * chỉ có dòng xuất; vế nhập ở kho đích dùng đúng serial của dòng xuất.
   */
  private async assertPostableMaterials(
    client: Queryable,
    document: StockDocument,
  ): Promise<ReadonlyMap<string, string>> {
    const result = await client.query<Row>(
      `SELECT id, code, kind, is_serialized FROM inventory_schema.materials WHERE id = ANY($1::uuid[])`,
      [[...new Set(document.lines.map((line) => line.materialId))]],
    );
    const materials = new Map(result.rows.map((row) => [str(row.id), row]));
    const serialsRequired = requiresSerialsAtPosting(document);
    for (const line of document.lines) {
      const material = materials.get(line.materialId);
      if (material && str(material.kind) === 'SERVICE') {
        throw new ServiceMaterialNotStockedError(line.materialCode);
      }
      if (serialsRequired && material && Boolean(material.is_serialized)) {
        assertSerializedLine(line, line.serials?.length ?? 0, 'posting');
      }
    }
    return new Map([...materials].map(([id, row]) => [id, str(row.kind)]));
  }

  /** Tổng tồn các lô theo (kho, vật tư); chỉ trả cặp đang có lô. */
  private async lotTotals(
    client: Queryable,
    movements: readonly Movement[],
  ): Promise<Map<string, number>> {
    const totals = new Map<string, number>();
    if (movements.length === 0) return totals;
    const result = await client.query<Row>(
      `SELECT b.warehouse_id, l.material_id, SUM(b.quantity) AS quantity
         FROM inventory_schema.lot_balances b
         JOIN inventory_schema.lots l ON l.id = b.lot_id
         JOIN (SELECT DISTINCT warehouse_id, material_id
                 FROM unnest($1::uuid[], $2::uuid[]) AS k(warehouse_id, material_id)) k
           ON k.warehouse_id = b.warehouse_id AND k.material_id = l.material_id
        GROUP BY b.warehouse_id, l.material_id
       HAVING SUM(b.quantity) > 0`,
      [movements.map((movement) => movement.warehouseId), movements.map((movement) => movement.materialId)],
    );
    for (const row of result.rows) {
      totals.set(`${str(row.warehouse_id)}|${str(row.material_id)}`, num(row.quantity));
    }
    return totals;
  }

  /**
   * Khoá các giữ hàng mà dòng xuất tham chiếu (theo id) và dòng của chúng, rồi
   * phân số xuất vào phần chưa xuất. Lỗi khi giữ hàng không có, đã đóng, không
   * giữ đúng vật tư tại đúng kho, hoặc xuất quá phần còn giữ.
   */
  private async lockReservations(
    client: Queryable,
    document: StockDocument,
    movements: readonly Movement[],
  ): Promise<LockedReservationItem[]> {
    const ids = [
      ...new Set(
        movements
          .map((movement) => movement.reservationId)
          .filter((id): id is string => Boolean(id)),
      ),
    ].sort();
    if (ids.length === 0) return [];
    const headers = await client.query<Row>(
      `SELECT id, reservation_code, status FROM inventory_schema.reservations
        WHERE id = ANY($1::uuid[])
        ORDER BY id
        FOR UPDATE`,
      [ids],
    );
    const itemRows = await client.query<Row>(
      `SELECT id, reservation_id, warehouse_id, material_id, quantity_reserved, quantity_issued
         FROM inventory_schema.reservation_items
        WHERE reservation_id = ANY($1::uuid[])
        ORDER BY reservation_id, id
        FOR UPDATE`,
      [ids],
    );
    const byId = new Map(headers.rows.map((row) => [str(row.id), row]));
    const items: LockedReservationItem[] = itemRows.rows.map((row) => ({
      id: str(row.id),
      reservationId: str(row.reservation_id),
      warehouseId: str(row.warehouse_id),
      materialId: str(row.material_id),
      outstanding: round3(num(row.quantity_reserved) - num(row.quantity_issued)),
      issued: 0,
    }));

    for (const movement of movements) {
      if (!movement.reservationId) continue;
      const header = byId.get(movement.reservationId);
      if (!header) {
        throw new ReservationIssueError(
          'RESERVATION_NOT_FOUND',
          `Dòng ${movement.lineNo}: không tìm thấy giữ hàng ${movement.reservationId}.`,
          404,
        );
      }
      const code = str(header.reservation_code);
      const status = str(header.status);
      if (status !== 'RESERVED' && status !== 'PARTIALLY_ISSUED') {
        throw new ReservationIssueError(
          'RESERVATION_CLOSED',
          `Dòng ${movement.lineNo}: giữ hàng ${code} đã ${RESERVATION_STATUS_LABELS[status] ?? status}, không xuất theo được.`,
        );
      }
      const matching = items.filter(
        (item) =>
          item.reservationId === movement.reservationId &&
          item.warehouseId === movement.warehouseId &&
          item.materialId === movement.materialId,
      );
      if (matching.length === 0) {
        throw new ReservationIssueError(
          'RESERVATION_MISMATCH',
          `Dòng ${movement.lineNo}: giữ hàng ${code} không giữ ${movement.materialCode} tại kho ${document.warehouseCode}.`,
        );
      }
      let remaining = Math.abs(movement.delta);
      const outstanding = round3(matching.reduce((sum, item) => sum + item.outstanding, 0));
      if (round3(outstanding - remaining) < 0) {
        throw new ReservationIssueError(
          'RESERVATION_OVER_ISSUE',
          `Dòng ${movement.lineNo}: giữ hàng ${code} chỉ còn ${Math.max(outstanding, 0)} ${movement.materialCode} chưa xuất, không xuất được ${remaining}.`,
        );
      }
      for (const item of matching) {
        if (remaining <= 0) break;
        const take = Math.min(item.outstanding, remaining);
        if (take <= 0) continue;
        item.outstanding = round3(item.outstanding - take);
        item.issued = round3(item.issued + take);
        remaining = round3(remaining - take);
      }
    }
    return items;
  }

  /** Cộng số đã xuất vào dòng giữ hàng, đặt Xuất một phần hoặc Xuất đủ. */
  private async recordReservationIssue(
    client: Queryable,
    items: readonly LockedReservationItem[],
  ): Promise<void> {
    const touched = items.filter((item) => item.issued > 0);
    if (touched.length === 0) return;
    for (const item of touched) {
      await client.query(
        `UPDATE inventory_schema.reservation_items
            SET quantity_issued = quantity_issued + $2
          WHERE id = $1`,
        [item.id, item.issued],
      );
    }
    await client.query(
      `UPDATE inventory_schema.reservations r
          SET status = CASE
                WHEN EXISTS (
                  SELECT 1 FROM inventory_schema.reservation_items i
                   WHERE i.reservation_id = r.id AND i.quantity_issued < i.quantity_reserved
                ) THEN 'PARTIALLY_ISSUED'
                ELSE 'COMPLETED'
              END
        WHERE r.id = ANY($1::uuid[])`,
      [[...new Set(touched.map((item) => item.reservationId))]],
    );
  }

  /** Cảnh báo tồn thấp như `append` cũ, mỗi mã một lần cho cả chứng từ. */
  private async notifyLowStock(
    client: Queryable,
    tenantId: string,
    movements: Movement[],
    ledger: InventoryTransaction[],
  ): Promise<void> {
    const firstEntry = new Map<string, string>();
    movements.forEach((movement, index) => {
      if (!firstEntry.has(movement.materialId)) firstEntry.set(movement.materialId, ledger[index].id);
    });
    for (const [materialId, alertId] of firstEntry) {
      const lowStock = await client.query<Row>(
        `SELECT material.id, material.code, material.name, material.min_stock,
                COALESCE(SUM(balance.available), 0) AS available
           FROM inventory_schema.materials material
           LEFT JOIN inventory_schema.material_inventory balance
             ON balance.material_id = material.id
          WHERE material.id = $1
          GROUP BY material.id, material.code, material.name, material.min_stock
         HAVING material.min_stock > 0
            AND COALESCE(SUM(balance.available), 0) < material.min_stock`,
        [materialId],
      );
      const row = lowStock.rows[0];
      if (!row) continue;
      await writeInventoryOutbox(
        client as PoolClient,
        tenantId,
        lowStockNotificationEvent({
          alertId,
          materialId: str(row.id),
          materialCode: str(row.code),
          materialName: str(row.name),
          available: num(row.available),
          minimum: num(row.min_stock),
        }),
      );
    }
  }
}
