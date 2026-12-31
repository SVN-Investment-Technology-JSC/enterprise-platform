import { randomUUID } from 'node:crypto';
import {
  CRM_QUOTE_APPROVAL_DECIDED,
  CRM_QUOTE_APPROVAL_REQUESTED,
  CRM_QUOTE_EXPIRED,
  CRM_QUOTE_STATUS_CHANGED,
  QUOTE_STATUS_LABELS,
  quoteDeepLink,
  type AppliedDiscountPolicy,
  type CrmPage,
  type CrmQuoteApprovalDecidedPayload,
  type CrmQuoteApprovalRequestedPayload,
  type CrmQuoteExpiredPayload,
  type CrmQuoteStatusChangedPayload,
  type QuotePromotionSnapshot,
  type DiscountStacking,
  type PriceSource,
  type PricingStatus,
  type ProcedureLinkStatus,
  type QuoteApprovalReason,
  type QuoteAdjustmentMode,
  type QuoteDetail,
  type QuoteFormData,
  type QuoteHistoryEntry,
  type QuoteLine,
  type QuoteExternalLink,
  type QuoteExternalInboundItem,
  type QuoteProcedureLink,
  type QuoteStatus,
  type QuoteSummary,
  type NewQuoteReview,
  type QuoteReviewEntry,
  type QuoteVersion,
  type QuoteVersionSummary,
  type QuoteOrderAmount,
  type QuoteSeller,
  hasQuoteSeller,
  normalizeQuoteSeller,
  type QuoteSortKey,
  QUOTE_PRICE_HISTORY_LIMIT,
  resolveLineColumnOrder,
} from '@enterprise-platform/contracts-crm';
import type { CrmDataScope } from '../application/data-scope.js';
import type {
  EditableQuote,
  NewQuoteRecord,
  PriceHistoryQuery,
  PriceHistoryRecord,
  QuoteDeletion,
  QuoteDeletionLink,
  QuoteFilter,
  QuoteFormWrite,
  QuoteHead,
  QuoteLineRecord,
  QuoteStore,
  QuoteSubmission,
  QuoteTransition,
  QuoteVersionRef,
  QuoteVersionWrite,
} from '../application/quote-store.port.js';
import { CrmConflictError } from '../domain/crm.error.js';
import { decodeStoredCustomFields, encodeStoredCustomFields, extraLabelCounts } from '../domain/extra-fields.js';
import { decodeStoredLineExtras, encodeStoredLineExtras } from '../domain/line-extras.js';
import { formatQuoteCodePattern, parseQuoteCodePattern, QUOTE_CODE_SETTING_KEY } from '../domain/quote-code.js';
import {
  assertQuoteReopenable,
  canQuoteSystemTransition,
  formatQuoteCode,
  QUOTE_OPPORTUNITY_LOST_REASON,
  type QuoteEditPlan,
} from '../domain/quote.js';
import { writeAuditLog, type CrmSqlClient } from './audit-log.js';
import {
  assertPlanStillApproved,
  attachPlanToQuoteSubmit,
  CRM_BUSINESS_PLAN_SOURCE_TYPE,
  syncPlanWithQuoteDecision,
} from './postgres-business-plan.store.js';
import { parseStoredQuoteLayout } from './stored-quote-layout.js';
import {
  SALES_ORGANIZATION_SELLER_COLUMNS,
  sellerFromRow,
  type SalesOrganizationSellerRow,
} from './postgres-sales-organization.store.js';
import type { CrmDatabase } from './crm.database.js';
import { writeCrmOutbox } from './crm-outbox.js';
import { SqlConditions, constraintViolation, cursorAt, prefixPattern, prefixTsQuery, toDateOnly, toIso, toNumber , pagedList, textSort} from './sql-helpers.js';
import { schemaReady } from '@enterprise-platform/adapter-database';

/** Thực thể ghi vào `audit_log`; `metadata.versionNo` là phiên bản liên quan. */
export const QUOTE_AUDIT_ENTITY = 'quote';
/** Nguồn phiên Quy trình của báo giá. */
export const CRM_QUOTE_SOURCE_TYPE = 'crm_quote';

export const STALE = () =>
  new CrmConflictError('STALE_VERSION', 'Báo giá vừa được người khác cập nhật. Vui lòng tải lại rồi thao tác lại.');

interface PriceHistoryRow {
  source: 'QUOTE' | 'ORDER';
  code: string;
  customer_name: string;
  owner_user_id: string;
  at: Date;
  quantity: string;
  unit: string;
  unit_price: string;
  closed: boolean;
  order_discounted: boolean;
}

const PRICE_HISTORY_COLUMNS = 'source, code, customer_name, owner_user_id, at, quantity, unit, unit_price, closed, order_discounted';
/** Đơn đã xác nhận trở đi; Nháp, chờ duyệt hạn mức, đã huỷ không phải giao dịch thật. */
const PRICED_ORDER_STATUSES = `('CONFIRMED', 'DELIVERING', 'PARTIAL', 'DELIVERED', 'DONE')`;
/** Đơn lập từ báo giá, hoặc từ hợp đồng gắn báo giá: giá đó đã có ở báo giá. */
const ORDER_NOT_FROM_QUOTE = `o.source <> 'QUOTE'
         AND NOT EXISTS (SELECT 1 FROM crm_schema.contracts k WHERE k.id = o.contract_id AND k.quote_id IS NOT NULL)`;
const ORDER_PRICE_SELECT = `'ORDER' AS source, o.id AS doc_id, o.code, c.name AS customer_name, o.owner_user_id,
             COALESCE(o.confirmed_at, o.created_at) AS at, l.quantity, l.unit, l.unit_price, TRUE AS closed, FALSE AS order_discounted`;

/**
 * Nhóm khách này: $1 khách, $2 mặt hàng, $3 báo giá đang lập, $4 số giá. Mỗi báo giá góp giá của phiên bản mới nhất đã
 * gửi khách (`sent_at`, vì báo giá Nháp cũng thành "Khách từ chối" khi cơ hội Thua) hoặc đã được chấp nhận (báo giá từ
 * Testinghub không có `sent_at`); phiên bản đó không có mặt hàng thì báo giá không góp giá.
 */
const CUSTOMER_PRICE_SQL = `
  WITH picked AS (
    SELECT DISTINCT ON (q.id) q.id, q.code, q.customer_id, q.owner_user_id, v.id AS version_id, v.status, v.order_discount_total,
           CASE WHEN v.status = 'ACCEPTED' THEN COALESCE(v.responded_at, v.sent_at, v.updated_at) ELSE v.sent_at END AS at
      FROM crm_schema.quotes q
      JOIN crm_schema.quote_versions v ON v.quote_id = q.id
     WHERE q.customer_id = $1 AND q.id <> $3 AND (v.sent_at IS NOT NULL OR v.status = 'ACCEPTED')
     ORDER BY q.id, v.version_no DESC
  )
  SELECT ${PRICE_HISTORY_COLUMNS} FROM (
    SELECT 'QUOTE' AS source, p.id AS doc_id, p.code, c.name AS customer_name, p.owner_user_id, p.at, l.quantity, l.unit, l.unit_price,
           p.status = 'ACCEPTED' AS closed, p.order_discount_total > 0 AS order_discounted
      FROM picked p
      JOIN crm_schema.customers c ON c.id = p.customer_id
     CROSS JOIN LATERAL (SELECT quantity, unit, unit_price FROM crm_schema.quote_lines
                          WHERE version_id = p.version_id AND material_id = $2 ORDER BY line_no LIMIT 1) l
    UNION ALL
    SELECT ${ORDER_PRICE_SELECT}
      FROM crm_schema.sales_orders o
      JOIN crm_schema.customers c ON c.id = o.customer_id
     CROSS JOIN LATERAL (SELECT quantity, unit, unit_price FROM crm_schema.sales_order_lines
                          WHERE order_id = o.id AND material_id = $2 ORDER BY line_no LIMIT 1) l
     WHERE o.customer_id = $1 AND o.status IN ${PRICED_ORDER_STATUSES} AND ${ORDER_NOT_FROM_QUOTE}
  ) prices
  ORDER BY at DESC, doc_id LIMIT $4`;

/** Nhóm hệ thống: $1 mặt hàng, $2 báo giá đang lập, $3 số giá. Đi từ dòng hàng (chỉ mục theo mặt hàng), chỉ giá đã chốt. */
const SYSTEM_PRICE_SQL = `
  SELECT ${PRICE_HISTORY_COLUMNS} FROM (
    (SELECT 'QUOTE' AS source, q.id AS doc_id, q.code, c.name AS customer_name, q.owner_user_id, l.at, l.quantity, l.unit, l.unit_price,
            TRUE AS closed, l.order_discount_total > 0 AS order_discounted
       FROM (SELECT DISTINCT ON (v.id) v.quote_id, v.order_discount_total, COALESCE(v.responded_at, v.sent_at, v.updated_at) AS at,
                    ql.quantity, ql.unit, ql.unit_price
               FROM crm_schema.quote_lines ql
               JOIN crm_schema.quote_versions v ON v.id = ql.version_id
              WHERE ql.material_id = $1 AND v.status = 'ACCEPTED' AND v.quote_id <> $2
              ORDER BY v.id, ql.line_no) l
       JOIN crm_schema.quotes q ON q.id = l.quote_id
       JOIN crm_schema.customers c ON c.id = q.customer_id
      ORDER BY l.at DESC, q.id LIMIT $3)
    UNION ALL
    (SELECT ${ORDER_PRICE_SELECT}
       FROM (SELECT DISTINCT ON (order_id) order_id, quantity, unit, unit_price FROM crm_schema.sales_order_lines
              WHERE material_id = $1 ORDER BY order_id, line_no) l
       JOIN crm_schema.sales_orders o ON o.id = l.order_id
       JOIN crm_schema.customers c ON c.id = o.customer_id
      WHERE o.status IN ${PRICED_ORDER_STATUSES} AND ${ORDER_NOT_FROM_QUOTE}
      ORDER BY at DESC, o.id LIMIT $3)
  ) prices
  ORDER BY at DESC, doc_id LIMIT $3`;

function priceHistoryOf(row: PriceHistoryRow): PriceHistoryRecord {
  return {
    source: row.source,
    code: row.code,
    customerName: row.customer_name,
    ownerUserId: row.owner_user_id,
    at: row.at.toISOString(),
    quantity: Number(row.quantity),
    unit: row.unit,
    unitPrice: Number(row.unit_price),
    closed: row.closed,
    orderDiscounted: row.order_discounted,
  };
}

interface HeadRow {
  tracking?: QuoteSummary['tracking'];
  id: string;
  code: string;
  opportunity_id: string | null;
  opportunity_name: string | null;
  customer_id: string;
  customer_code: string;
  customer_name: string;
  customer_group_id: string | null;
  owner_user_id: string;
  status: QuoteStatus;
  current_version: number;
  quote_name: string | null;
  valid_until: string | null;
  accepted_version: number | null;
  converted_at: Date | null;
  total_amount: string | null;
  created_at: Date;
  updated_at: Date;
  cursor_at: string;
  external_origin: 'ERP' | 'EXTERNAL' | null;
}

interface VersionRow {
  price_parts: QuoteVersion['priceParts'];
  id: string;
  version_no: number;
  status: QuoteStatus;
  revision: number;
  valid_until: string | null;
  price_date: string | null;
  priced_on: string | null;
  price_list_id: string | null;
  price_list_code: string | null;
  price_list_name: string | null;
  price_list_status: PricingStatus | null;
  note: string | null;
  shipping_amount: string;
  shipping_vat_rate: string;
  shipping_cost: string;
  gross_amount: string;
  discount_amount: string;
  net_amount: string;
  vat_amount: string;
  total_amount: string;
  est_cost: string;
  profit: string;
  margin_percent: string | null;
  discount_percent: string;
  requires_approval: boolean;
  approval_reasons: QuoteApprovalReason[] | null;
  submitted_at: Date | null;
  submitted_by: string | null;
  approved_at: Date | null;
  approved_by: string | null;
  rejected_at: Date | null;
  rejected_by: string | null;
  decision_reason: string | null;
  sent_at: Date | null;
  responded_at: Date | null;
  superseded_at: Date | null;
  created_at: Date;
  quote_name: string | null;
  quote_date: string | null;
  template_id: string | null;
  template_name: string | null;
  quote_type_id: string | null;
  quote_type_name: string | null;
  discount_mode: QuoteAdjustmentMode;
  tax_mode: QuoteAdjustmentMode;
  order_discount_percent: string | null;
  order_discount_amount: string | null;
  order_tax_percent: string | null;
  order_tax_amount: string | null;
  order_discount_total: string;
  order_tax_total: string;
  fees_amount: string;
  custom_fields: unknown;
  promotions: QuotePromotionSnapshot[] | null;
  layout_snapshot: unknown;
  organization_id: string | null;
  organization_name: string | null;
  seller: unknown;
  /** Chỉ có ở đường đọc chi tiết (`readVersion(..., true)`); đường sửa để rỗng cho nhẹ. */
  seller_logo: string | null;
}

interface LineRow {
  id: string;
  line_no: number;
  material_id: string;
  material_code: string;
  material_name: string;
  unit: string;
  material_kind: string;
  category: string | null;
  quantity: string;
  list_price: string;
  price_source: PriceSource;
  price_reference_code: string | null;
  policy_percent: string;
  discount_percent: string;
  capped_at: string | null;
  overridden: boolean;
  override_unit_price: string | null;
  override_discount_percent: string | null;
  override_vat_rate: string | null;
  unit_price: string;
  gross_amount: string;
  discount_amount: string;
  vat_rate: string;
  line_amount: string;
  vat_amount: string;
  line_total: string;
  est_unit_cost: string | null;
  est_cost: string;
  margin: string | null;
  plant_name: string | null;
  voltage_kv: string | null;
  device_name: string | null;
}

interface PolicyRow {
  line_id: string;
  policy_id: string;
  code: string;
  name: string;
  stacking: DiscountStacking;
  exclusive: boolean;
  percent: string;
}

const HEAD_COLUMNS = `
  q.id, q.code, q.opportunity_id, o.name AS opportunity_name, q.customer_id, c.code AS customer_code,
  c.name AS customer_name, c.group_id AS customer_group_id, q.owner_user_id, q.status, q.current_version,
  v.quote_name, q.valid_until::text AS valid_until, q.accepted_version, q.converted_at, v.total_amount, q.created_at, q.updated_at,
  q.external_origin, ${cursorAt('q.updated_at')} AS cursor_at`;

const HEAD_FROM = `
  FROM crm_schema.quotes q
  JOIN crm_schema.customers c ON c.id = q.customer_id
  LEFT JOIN crm_schema.opportunities o ON o.id = q.opportunity_id
  LEFT JOIN crm_schema.quote_versions v ON v.quote_id = q.id AND v.version_no = q.current_version`;

/** Cột người dùng chọn sắp xếp danh sách (phân trang theo số trang). */
const QUOTE_SORT_COLUMNS: Record<QuoteSortKey, string> = {
  id: 'q.id',
  code: textSort('q.code'),
  opportunityId: 'q.opportunity_id',
  opportunityName: textSort('o.name'),
  customerId: 'q.customer_id',
  customerCode: textSort('c.code'),
  customerName: textSort('c.name'),
  ownerUserId: 'q.owner_user_id',
  status: textSort('q.status'),
  currentVersion: 'q.current_version',
  quoteName: textSort('v.quote_name'),
  validUntil: 'q.valid_until',
  totalAmount: 'v.total_amount',
  updatedAt: 'q.updated_at',
  tracking: 'q.updated_at',
};

// Chỉ màn theo dõi cần tham chiếu lần gửi gần nhất. Không cộng dồn các phiên bản.
const TRACKING_COLUMNS = `,
  jsonb_build_object(
    'latest', CASE WHEN latest.id IS NOT NULL THEN jsonb_build_object(
      'signal', latest.entry->>'signal', 'text', latest.entry->>'text', 'at', latest.created_at,
      'version', latest.version_no, 'nextAt', latest.entry->>'nextAt') END,
    'lastSent', CASE WHEN sent.version_no IS NOT NULL THEN jsonb_build_object(
      'version', sent.version_no, 'total', sent.total_amount) END,
    'feedbackCount', COALESCE(feedback.count, 0)
  ) AS tracking`;
const TRACKING_FROM = `
  LEFT JOIN LATERAL (SELECT id, entry, created_at, version_no FROM crm_schema.quote_reviews
    WHERE quote_id=q.id ORDER BY id DESC LIMIT 1) latest ON true
  LEFT JOIN LATERAL (SELECT jsonb_array_length(entry->'feedback'->'rows') AS count
    FROM crm_schema.quote_reviews WHERE quote_id=q.id AND version_no = q.current_version
    AND entry ? 'feedback' ORDER BY id DESC LIMIT 1) feedback ON true
  LEFT JOIN LATERAL (SELECT version_no, total_amount FROM crm_schema.quote_versions
    WHERE quote_id=q.id AND sent_at IS NOT NULL ORDER BY version_no DESC LIMIT 1) sent ON true`;

async function insertReview(client: CrmSqlClient, quoteId: string, version: number, review: NewQuoteReview, actorId: string) {
  await client.query(`INSERT INTO crm_schema.quote_reviews (quote_id,version_no,actor_id,entry) VALUES ($1,$2,$3,$4::jsonb)`, [
    quoteId,
    version,
    actorId,
    JSON.stringify(review),
  ]);
}

async function writeReviewData(
  client: CrmSqlClient,
  quoteId: string,
  versionId: string,
  version: number,
  write: QuoteVersionWrite,
  actorId: string,
) {
  if (write.priceParts) {
    await client.query('UPDATE crm_schema.quote_versions SET price_parts=$2::jsonb WHERE id=$1', [
      versionId,
      JSON.stringify(write.priceParts),
    ]);
  }
  if (write.review) await insertReview(client, quoteId, version, write.review, actorId);
}

const VERSION_COLUMNS = `
  v.id, v.version_no, v.status, v.revision, v.valid_until::text AS valid_until, v.price_date::text AS price_date,
  v.priced_on::text AS priced_on, v.price_list_id, pl.code AS price_list_code, pl.name AS price_list_name,
  pl.status AS price_list_status, v.note, v.shipping_amount, v.shipping_vat_rate, v.shipping_cost, v.gross_amount,
  v.discount_amount, v.net_amount, v.vat_amount, v.total_amount, v.est_cost, v.profit, v.margin_percent,
  v.discount_percent, v.requires_approval, v.approval_reasons, v.submitted_at, v.submitted_by, v.approved_at,
  v.approved_by, v.rejected_at, v.rejected_by, v.decision_reason, v.sent_at, v.responded_at, v.superseded_at,
  v.created_at, v.quote_name, v.quote_date::text AS quote_date, v.template_id, t.name AS template_name,
  v.quote_type_id, qt.name AS quote_type_name, v.discount_mode, v.tax_mode, v.order_discount_percent,
  v.order_discount_amount, v.order_tax_percent, v.order_tax_amount, v.order_discount_total, v.order_tax_total,
  v.fees_amount, v.custom_fields, v.promotions, v.layout_snapshot, v.organization_id, so.name AS organization_name,
  v.price_parts, v.seller`;

/**
 * Logo tổ chức in lên báo giá (D3-27): đã gửi thì bản chụp lúc gửi (chuỗi rỗng là lúc gửi không có logo), chưa gửi thì
 * logo hiện tại của tổ chức.
 */
const SELLER_LOGO_COLUMN = `CASE WHEN v.seller_logo_snapshot IS NOT NULL THEN NULLIF(v.seller_logo_snapshot, '') ELSE so.logo END AS seller_logo`;

const num = (value: string | number | null | undefined): number => Number(value ?? 0);

export class PostgresQuoteStore implements QuoteStore {
  constructor(private readonly database: CrmDatabase) {}

  async listQuotes(tenantId: string, scope: CrmDataScope, filter: QuoteFilter): Promise<CrmPage<QuoteSummary>> {
    const where = new SqlConditions();
    // Người được gán một giai đoạn của dự án thấy báo giá của dự án đó (ASG-02), chỉ để đọc.
    where.opportunityScope(scope, 'q.owner_user_id', 'q.opportunity_id', 'q.id');
    if (filter.tracking) {
      where.add("q.status IN ('DRAFT','PENDING','REJECTED','APPROVED','SENT')");
      if (filter.tracking === 'feedback') where.add('feedback.count > 0');
      if (filter.tracking === 'help') where.add("latest.entry->>'signal' = 'HELP'");
      if (filter.tracking === 'likely') where.add("latest.entry->>'signal' = 'LIKELY'");
      if (filter.tracking === 'overdue') where.add("(latest.entry->>'nextAt')::timestamptz < now()");
    }
    if (filter.status) where.add(`q.status = ${where.param(filter.status)}`);
    if (filter.customerId) where.add(`q.customer_id = ${where.param(filter.customerId)}::uuid`);
    if (filter.opportunityId) where.add(`q.opportunity_id = ${where.param(filter.opportunityId)}::uuid`);
    if (filter.ownerUserId) where.add(`q.owner_user_id = ${where.param(filter.ownerUserId)}::uuid`);
    if (filter.ids) where.add(`q.id = ANY(${where.param([...filter.ids])}::uuid[])`);
    // Cùng điều kiện với `assertQuoteLinkable` (quote-contract-source.ts).
    if (filter.contractLinkable) where.add(`q.status = 'ACCEPTED' AND q.accepted_version IS NOT NULL AND q.converted_at IS NULL`);
    if (filter.q) {
      const tsQuery = prefixTsQuery(filter.q);
      const code = `q.code ILIKE ${where.param(prefixPattern(filter.q.toUpperCase()))}`;
      where.add(
        tsQuery
          ? // Tên báo giá, tên dự án, tên khách: danh sách hiện tên nào thì gõ tên đó phải ra.
            `(${code} OR to_tsvector('simple'::regconfig, concat_ws(' ', v.quote_name, o.name, c.name)) @@ to_tsquery('simple'::regconfig, ${where.param(tsQuery)}))`
          : code,
      );
    }
    const pool = await this.database.pool(tenantId);
    return pagedList(
      pool,
      where,
      {
        columns: filter.tracking ? HEAD_COLUMNS + TRACKING_COLUMNS : HEAD_COLUMNS,
        from: filter.tracking ? HEAD_FROM + TRACKING_FROM : HEAD_FROM,
        orderBy: 'q.updated_at DESC, q.id DESC',
        atColumn: 'q.updated_at',
        idColumn: 'q.id',
        sortColumns: filter.tracking ? { ...QUOTE_SORT_COLUMNS, tracking: 'latest.created_at' } : QUOTE_SORT_COLUMNS,
      },
      filter,
      toSummary,
    );
  }

  async priceHistory(tenantId: string, query: PriceHistoryQuery): Promise<{ customer: PriceHistoryRecord[]; system: PriceHistoryRecord[] }> {
    const pool = await this.database.pool(tenantId);
    const [customer, system] = await Promise.all([
      pool.query<PriceHistoryRow>(CUSTOMER_PRICE_SQL, [query.customerId, query.materialId, query.quoteId, QUOTE_PRICE_HISTORY_LIMIT]),
      query.system
        ? pool.query<PriceHistoryRow>(SYSTEM_PRICE_SQL, [query.materialId, query.quoteId, QUOTE_PRICE_HISTORY_LIMIT])
        : Promise.resolve({ rows: [] as PriceHistoryRow[] }),
    ]);
    return { customer: customer.rows.map(priceHistoryOf), system: system.rows.map(priceHistoryOf) };
  }

  async extraFieldLabels(tenantId: string): Promise<{ label: string; count: number }[]> {
    const pool = await this.database.pool(tenantId);
    // Chỉ lấy các phiên bản gần đây có trường thêm nhanh, đủ để gợi ý tên.
    const result = await pool.query<{ custom_fields: unknown }>(
      `SELECT custom_fields FROM crm_schema.quote_versions
        WHERE custom_fields::text LIKE '%"x:%' ORDER BY created_at DESC LIMIT 2000`,
    );
    return extraLabelCounts(result.rows.map((row) => row.custom_fields));
  }

  async getQuote(tenantId: string, scope: CrmDataScope, id: string, versionNo?: number): Promise<QuoteDetail | undefined> {
    const pool = await this.database.pool(tenantId);
    const head = await readHead(pool, scope, id, true);
    if (!head) return undefined;
    const version = await readVersion(pool, id, versionNo ?? head.current_version, true);
    if (!version) return undefined;
    const [versions, link, history, conversion, external] = await Promise.all([
      pool.query<{ version_no: number; status: QuoteStatus; total_amount: string; created_at: Date }>(
        `SELECT version_no, status, total_amount, created_at FROM crm_schema.quote_versions
          WHERE quote_id = $1 ORDER BY version_no DESC`,
        [id],
      ),
      pool.query<{
        id: string;
        status: ProcedureLinkStatus;
        instance_id: string | null;
        instance_code: string | null;
        result: string | null;
        last_error: string | null;
        attempts: number;
      }>(
        `SELECT id, status, instance_id, instance_code, result, last_error, attempts
           FROM crm_schema.procedure_links WHERE source_type = $1 AND source_id = $2`,
        [CRM_QUOTE_SOURCE_TYPE, version.id],
      ),
      pool.query<{
        id: string;
        at: Date;
        action: string;
        from_status: string | null;
        to_status: string | null;
        actor_id: string | null;
        reason: string | null;
        version_no: string | null;
      }>(
        `SELECT id, at, action, from_status, to_status, actor_id, reason, metadata->>'versionNo' AS version_no
           FROM crm_schema.audit_log
          WHERE entity_type = $1 AND entity_id = $2
          ORDER BY at DESC, id DESC
          LIMIT 200`,
        [QUOTE_AUDIT_ENTITY, id],
      ),
      // Đã chuyển: hợp đồng sinh từ báo giá và đơn từ báo giá (rỗng khi báo giá được gắn vào hợp đồng lập tay).
      head.converted_at
        ? pool.query<{ contract_id: string; contract_code: string; order_id: string | null; order_code: string | null }>(
            `SELECT k.id AS contract_id, k.code AS contract_code, o.id AS order_id, o.code AS order_code
               FROM crm_schema.contracts k
               LEFT JOIN crm_schema.sales_orders o ON o.quote_id = k.quote_id AND o.source = 'QUOTE'
              WHERE k.quote_id = $1
              LIMIT 1`,
            [id],
          )
        : Promise.resolve({ rows: [] }),
      readExternalLink(pool, id),
    ]);
    const conversionRow = conversion.rows[0];
    const linkRow = link.rows[0];
    const procedure: QuoteProcedureLink | null = linkRow
      ? {
          id: linkRow.id,
          status: linkRow.status,
          instanceId: linkRow.instance_id,
          instanceCode: linkRow.instance_code,
          result: linkRow.result,
          lastError: linkRow.last_error,
          attempts: linkRow.attempts,
        }
      : null;
    return {
      ...toSummary(head),
      acceptedVersion: head.accepted_version,
      convertedAt: toIso(head.converted_at),
      ...(conversionRow
        ? {
            conversion: {
              contractId: conversionRow.contract_id,
              contractCode: conversionRow.contract_code,
              orderId: conversionRow.order_id,
              orderCode: conversionRow.order_code,
            },
          }
        : {}),
      createdAt: toIso(head.created_at) ?? '',
      versions: versions.rows.map(
        (row): QuoteVersionSummary => ({
          versionNo: row.version_no,
          status: row.status,
          totalAmount: num(row.total_amount),
          createdAt: toIso(row.created_at) ?? '',
        }),
      ),
      version,
      procedure,
      external,
      history: history.rows.map(
        (row): QuoteHistoryEntry => ({
          id: row.id,
          at: toIso(row.at) ?? '',
          action: row.action,
          fromStatus: row.from_status,
          toStatus: row.to_status,
          actorId: row.actor_id,
          reason: row.reason,
          versionNo: row.version_no === null ? null : Number(row.version_no),
        }),
      ),
      approvalCheck: null,
    };
  }

  async loadForEdit(tenantId: string, scope: CrmDataScope, id: string, versionNo: number): Promise<EditableQuote | undefined> {
    const pool = await this.database.pool(tenantId);
    const head = await readHead(pool, scope, id);
    if (!head) return undefined;
    const version = await readVersion(pool, id, versionNo);
    if (!version) return undefined;
    const quoteHead: QuoteHead = {
      id: head.id,
      code: head.code,
      opportunityId: head.opportunity_id,
      customerId: head.customer_id,
      customerName: head.customer_name,
      customerGroupId: head.customer_group_id,
      ownerUserId: head.owner_user_id,
      status: head.status,
      currentVersion: head.current_version,
      externalOrigin: head.external_origin ?? null,
    };
    return { head: quoteHead, version };
  }

  async reviews(tenantId: string, quoteId: string): Promise<QuoteReviewEntry[]> {
    const pool = await this.database.pool(tenantId);
    const result = await pool.query<{ id: string; version_no: number; created_at: Date; entry: NewQuoteReview }>(
      `SELECT id, version_no, created_at, entry FROM crm_schema.quote_reviews
       WHERE quote_id = $1 ORDER BY id DESC LIMIT 50`,
      [quoteId],
    );
    return result.rows.map((row) => ({
      ...row.entry,
      id: String(row.id),
      version: row.version_no,
      at: row.created_at.toISOString(),
    }));
  }

  addReview(tenantId: string, quoteId: string, base: QuoteVersionRef, review: NewQuoteReview, actorId: string): Promise<void> {
    return this.database.transaction(tenantId, async (client) => {
      await lockVersion(client, quoteId, base);
      await insertReview(client, quoteId, base.versionNo, review, actorId);
      await client.query('UPDATE crm_schema.quotes SET updated_at = now() WHERE id = $1', [quoteId]);
    });
  }

  createQuote(tenantId: string, record: NewQuoteRecord, actorId: string): Promise<string> {
    return this.database.transaction(tenantId, (client) => insertQuote(client, record, actorId));
  }

  saveVersion(
    tenantId: string,
    quoteId: string,
    base: QuoteVersionRef,
    plan: QuoteEditPlan,
    write: QuoteVersionWrite,
    actorId: string,
  ): Promise<number> {
    return this.database.transaction(tenantId, async (client) => {
      await lockVersion(client, quoteId, base);
      if (plan === 'IN_PLACE') {
        await client.query(
          `UPDATE crm_schema.quote_versions SET ${VERSION_WRITE_SET}, revision = revision + 1, updated_at = now(), updated_by = $37
            WHERE id = $1`,
          [base.versionId, ...versionWriteValues(write), actorId],
        );
        await client.query(`DELETE FROM crm_schema.quote_lines WHERE version_id = $1`, [base.versionId]);
        await insertLines(client, base.versionId, write.lines, actorId);
        await client.query(`DELETE FROM crm_schema.quote_fees WHERE version_id = $1`, [base.versionId]);
        await insertFees(client, base.versionId, write.form, actorId);
        await writeReviewData(client, quoteId, base.versionId, base.versionNo, write, actorId);
        const renamed = await updateQuoteHead(client, quoteId, write, actorId);
        if (renamed) {
          await writeAuditLog(client, {
            entityType: QUOTE_AUDIT_ENTITY,
            entityId: quoteId,
            action: 'change-code',
            actorId,
            reason: `Đổi mã báo giá thành ${renamed}`,
            metadata: { versionNo: base.versionNo, code: renamed },
          });
        }
        return base.versionNo;
      }
      const nextNo = base.versionNo + 1;
      await client.query(
        `UPDATE crm_schema.quote_versions
            SET status = 'SUPERSEDED', superseded_at = now(), revision = revision + 1, updated_at = now(), updated_by = $2
          WHERE id = $1`,
        [base.versionId, actorId],
      );
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO crm_schema.quote_versions (quote_id, version_no, status, created_by, updated_by)
         VALUES ($1, $2, 'DRAFT', $3, $3) RETURNING id`,
        [quoteId, nextNo, actorId],
      );
      const versionId = inserted.rows[0].id;
      await client.query(
        `UPDATE crm_schema.quote_versions SET ${VERSION_WRITE_SET} WHERE id = $1`,
        [versionId, ...versionWriteValues(write)],
      );
      await insertLines(client, versionId, write.lines, actorId);
      await insertFees(client, versionId, write.form, actorId);
      await writeReviewData(client, quoteId, versionId, nextNo, write, actorId);
      // Khuyến mãi đã chọn (P2I-11) đi theo sang phiên bản mới.
      await client.query(
        `UPDATE crm_schema.quote_versions SET promotions = (SELECT promotions FROM crm_schema.quote_versions WHERE id = $2) WHERE id = $1`,
        [versionId, base.versionId],
      );
      await client.query(
        `UPDATE crm_schema.quotes
            SET current_version = $2, status = 'DRAFT', valid_until = $3, updated_at = now(), updated_by = $4
          WHERE id = $1`,
        [quoteId, nextNo, write.validUntil, actorId],
      );
      await writeAuditLog(client, {
        entityType: QUOTE_AUDIT_ENTITY,
        entityId: quoteId,
        fromStatus: base.status,
        toStatus: 'SUPERSEDED',
        action: 'revise',
        actorId,
        reason: `Sinh phiên bản ${nextNo} để sửa`,
        metadata: { versionNo: base.versionNo, newVersionNo: nextNo },
      });
      return nextNo;
    });
  }

  submit(
    tenantId: string,
    quoteId: string,
    base: QuoteVersionRef,
    submission: QuoteSubmission,
    actorId: string,
  ): Promise<string | null> {
    return this.database.transaction(tenantId, async (client) => {
      await lockVersion(client, quoteId, base, 'DRAFT');
      if (submission.requiredPlan) await assertPlanStillApproved(client, submission.requiredPlan);
      const status: QuoteStatus = submission.outcome;
      await client.query(
        `UPDATE crm_schema.quote_versions
            SET status = $2::varchar, requires_approval = $3, approval_reasons = $4::jsonb, submitted_at = now(),
                submitted_by = $5,
                approved_at = CASE WHEN $2::varchar = 'APPROVED' THEN now() ELSE NULL END,
                decision_reason = $6,
                revision = revision + 1, updated_at = now(), updated_by = $5
          WHERE id = $1`,
        [
          base.versionId,
          status,
          submission.outcome === 'PENDING',
          JSON.stringify(submission.reasons),
          actorId,
          submission.outcome === 'APPROVED' ? (submission.approvedNote ?? 'Không vượt ngưỡng duyệt') : null,
        ],
      );
      await client.query(
        `UPDATE crm_schema.quotes SET status = $2, updated_at = now(), updated_by = $3 WHERE id = $1`,
        [quoteId, status, actorId],
      );
      let linkId: string | null = null;
      if (submission.procedure) {
        linkId = randomUUID();
        await client.query(
          `INSERT INTO crm_schema.procedure_links
             (id, source_type, source_id, definition_id, title, initiated_by, start_idempotency_key)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [linkId, CRM_QUOTE_SOURCE_TYPE, base.versionId, submission.procedure.definitionId, submission.procedure.title, actorId, `crm:${linkId}`],
        );
      }
      await writeAuditLog(client, {
        entityType: QUOTE_AUDIT_ENTITY,
        entityId: quoteId,
        fromStatus: 'DRAFT',
        toStatus: status,
        action: 'submit',
        actorId,
        reason: submission.outcome === 'APPROVED' ? (submission.approvedNote ?? 'Không vượt ngưỡng duyệt, duyệt thẳng') : null,
        metadata: {
          versionNo: base.versionNo,
          reasons: submission.reasons.map((reason) => reason.message),
          ...(linkId ? { procedureLinkId: linkId } : {}),
        },
      });
      if (submission.outcome === 'PENDING' && submission.approvalRequested) {
        const payload: CrmQuoteApprovalRequestedPayload = {
          ...submission.approvalRequested,
          mode: submission.procedure ? 'PROCEDURE' : 'DIRECT',
        };
        await writeCrmOutbox(client, tenantId, {
          type: CRM_QUOTE_APPROVAL_REQUESTED,
          aggregateType: 'crm-quote',
          aggregateId: quoteId,
          payload,
        });
      }
      await writeStatusChanged(client, tenantId, {
        quoteId,
        versionNo: base.versionNo,
        from: 'DRAFT',
        to: status,
        actorId,
        // Cấp trên đã nhận thông báo "cần duyệt".
        excludeUserIds: submission.approvalRequested?.recipientUserIds ?? [],
      });
      if (submission.outcome === 'PENDING' && submission.businessPlan) {
        await attachPlanToQuoteSubmit(client, submission.businessPlan, actorId);
      }
      return linkId;
    });
  }

  transition(
    tenantId: string,
    quoteId: string,
    base: QuoteVersionRef,
    transition: QuoteTransition,
    actorId: string,
  ): Promise<void> {
    return this.database.transaction(tenantId, async (client) => {
      const locked = await lockVersion(client, quoteId, base, transition.from);
      await applyDecision(client, tenantId, locked, transition, actorId);
      // Duyệt tay sau khi Quy trình không tạo được phiên: đóng liên kết để kết quả muộn bị bỏ qua.
      if (transition.to === 'APPROVED' || transition.to === 'REJECTED') {
        await client.query(
          `UPDATE crm_schema.procedure_links SET status = 'CLOSED', lease_until = NULL, updated_at = now()
            WHERE source_type = $1 AND source_id = $2 AND status NOT IN ('APPLIED', 'CLOSED')`,
          [CRM_QUOTE_SOURCE_TYPE, base.versionId],
        );
      }
    });
  }

  reopen(tenantId: string, quoteId: string, base: QuoteVersionRef, reason: string, actorId: string): Promise<void> {
    return this.database.transaction(tenantId, async (client) => {
      const locked = await lockVersion(client, quoteId, base);
      const state = (
        await client.query<{
          converted: boolean;
          external: boolean;
          sent: boolean;
          semantic: 'OPEN' | 'WON' | 'LOST' | null;
          other_accepted: boolean;
        }>(
          `SELECT q.converted_at IS NOT NULL AS converted, COALESCE(q.external_status = 'confirmed', false) AS external, v.sent_at IS NOT NULL AS sent,
                  (SELECT s.semantic FROM crm_schema.opportunities o
                     JOIN crm_schema.pipeline_stages s ON s.id = o.stage_id WHERE o.id = q.opportunity_id) AS semantic,
                  EXISTS (SELECT 1 FROM crm_schema.quotes other
                           WHERE other.opportunity_id = q.opportunity_id AND other.id <> q.id AND other.status = 'ACCEPTED') AS other_accepted
             FROM crm_schema.quotes q
             JOIN crm_schema.quote_versions v ON v.id = $2
            WHERE q.id = $1`,
          [quoteId, locked.versionId],
        )
      ).rows[0];
      assertQuoteReopenable({
        status: locked.status,
        converted: state.converted,
        external: state.external,
        sent: state.sent,
        opportunitySemantic: state.semantic,
        otherAccepted: state.other_accepted,
      });
      // Không đi qua `applyDecision`: lần gửi khách cũ còn nguyên nên giữ ngày gửi, bản chụp bố cục và logo.
      await client.query(
        `UPDATE crm_schema.quote_versions
            SET status = 'SENT', responded_at = NULL,
                decision_reason = CASE WHEN status = 'DECLINED' THEN NULL ELSE decision_reason END,
                revision = revision + 1, updated_at = now(), updated_by = $2
          WHERE id = $1`,
        [locked.versionId, actorId],
      );
      await client.query(
        `UPDATE crm_schema.quotes SET status = 'SENT', accepted_version = NULL, updated_at = now(), updated_by = $2 WHERE id = $1`,
        [quoteId, actorId],
      );
      await writeAuditLog(client, {
        entityType: QUOTE_AUDIT_ENTITY,
        entityId: quoteId,
        fromStatus: locked.status,
        toStatus: 'SENT',
        action: 'reopen',
        actorId,
        reason,
        metadata: { versionNo: locked.versionNo },
      });
      await writeStatusChanged(client, tenantId, { quoteId, versionNo: locked.versionNo, from: locked.status, to: 'SENT', actorId });
    });
  }

  prepareDelete(tenantId: string, quoteId: string): Promise<QuoteDeletion> {
    return this.database.transaction(tenantId, async (client) => {
      const head = await lockDeletableQuote(client, quoteId);
      const links = (
        await client.query<{ id: string; instance_id: string | null; status: string; leased: boolean }>(
          `SELECT l.id, l.instance_id, l.status, (l.instance_id IS NULL AND l.lease_until IS NOT NULL AND l.lease_until > now()) AS leased
             FROM crm_schema.procedure_links l
            WHERE l.status NOT IN ('APPLIED', 'CLOSED')
              AND ((l.source_type = $2 AND l.source_id IN (SELECT id FROM crm_schema.quote_versions WHERE quote_id = $1))
                OR (l.source_type = $3 AND l.source_id IN (SELECT id FROM crm_schema.business_plan_rounds WHERE quote_id = $1)))
            FOR UPDATE OF l`,
          [quoteId, CRM_QUOTE_SOURCE_TYPE, CRM_BUSINESS_PLAN_SOURCE_TYPE],
        )
      ).rows;
      if (links.some((link) => link.leased)) {
        throw new CrmConflictError('QUOTE_PROCEDURE_STARTING', 'Báo giá đang được gửi sang Quy trình; vui lòng thử xoá lại sau ít giây.');
      }
      if (links.length) {
        await client.query(
          `UPDATE crm_schema.procedure_links SET status = 'CLOSED', lease_until = NULL, lease_token = NULL, updated_at = now() WHERE id = ANY($1::uuid[])`,
          [links.map((link) => link.id)],
        );
      }
      return {
        code: head.code,
        links: links.map((link) => ({ id: link.id, instanceId: link.instance_id, previousStatus: link.status })),
      };
    });
  }

  async reopenDeletionLinks(tenantId: string, links: readonly QuoteDeletionLink[]): Promise<void> {
    if (!links.length) return;
    await this.database.transaction(tenantId, async (client) => {
      for (const link of links) {
        await client.query(
          `UPDATE crm_schema.procedure_links SET status = $2, updated_at = now() WHERE id = $1 AND status = 'CLOSED'`,
          [link.id, link.previousStatus],
        );
      }
    });
  }

  deleteQuote(tenantId: string, quoteId: string, actorId: string, reason: string): Promise<void> {
    return this.database.transaction(tenantId, async (client) => {
      const head = await lockDeletableQuote(client, quoteId);
      // Tài liệu đính kèm: xoá bản ghi như khi xoá từng tài liệu; object trên kho còn nguyên, khoá ghi vào nhật ký để
      // job dọn (backlog) xử lý sau.
      const objectKeys = (
        await client.query<{ object_key: string }>(
          `SELECT dv.object_key FROM crm_schema.document_versions dv
             JOIN crm_schema.documents d ON d.id = dv.document_id
            WHERE d.entity_type = 'quote' AND d.entity_id = $1`,
          [quoteId],
        )
      ).rows.map((row) => row.object_key);
      await client.query(`DELETE FROM crm_schema.documents WHERE entity_type = 'quote' AND entity_id = $1`, [quoteId]);
      // Thư mục lồng nhau (`parent_id` RESTRICT kiểm từng dòng): xoá từng tầng, sâu nhất trước.
      const depths = (
        await client.query<{ depth: number }>(
          `SELECT DISTINCT depth FROM crm_schema.document_folders WHERE entity_type = 'quote' AND entity_id = $1 ORDER BY depth DESC`,
          [quoteId],
        )
      ).rows;
      for (const { depth } of depths) {
        await client.query(`DELETE FROM crm_schema.document_folders WHERE entity_type = 'quote' AND entity_id = $1 AND depth = $2`, [quoteId, depth]);
      }
      await client.query(`DELETE FROM crm_schema.quote_links WHERE target_type = 'QUOTE' AND target_id = $1`, [quoteId]);
      await writeAuditLog(client, {
        entityType: QUOTE_AUDIT_ENTITY,
        entityId: quoteId,
        fromStatus: head.status,
        toStatus: 'deleted',
        action: 'delete',
        actorId,
        reason,
        metadata: {
          code: head.code,
          customerId: head.customerId,
          ownerUserId: head.ownerUserId,
          orphanedObjectKeys: objectKeys.slice(0, 200),
          // Job Testinghub đọc để gỡ phiếu của báo giá này.
          ...(head.externalId ? { testinghubId: head.externalId } : {}),
        },
      });
      await client.query(`DELETE FROM crm_schema.quotes WHERE id = $1`, [quoteId]);
    });
  }

  async expireDue(tenantId: string, today: string, limit: number): Promise<number> {
    return this.database.transaction(tenantId, async (client) => {
      const due = await client.query<{
        id: string;
        code: string;
        owner_user_id: string;
        version_id: string;
        version_no: number;
        status: QuoteStatus;
        valid_until: string;
      }>(
        `SELECT q.id, q.code, q.owner_user_id, v.id AS version_id, v.version_no, v.status, v.valid_until::text AS valid_until
           FROM crm_schema.quotes q
           JOIN crm_schema.quote_versions v ON v.quote_id = q.id AND v.version_no = q.current_version
          WHERE q.status IN ('APPROVED', 'SENT') AND v.status IN ('APPROVED', 'SENT')
            AND v.valid_until IS NOT NULL AND v.valid_until < $1::date
          ORDER BY v.valid_until, q.id
          LIMIT $2
          FOR UPDATE OF q, v SKIP LOCKED`,
        [today, limit],
      );
      for (const row of due.rows) {
        await client.query(
          `UPDATE crm_schema.quote_versions SET status = 'EXPIRED', revision = revision + 1, updated_at = now() WHERE id = $1`,
          [row.version_id],
        );
        await client.query(`UPDATE crm_schema.quotes SET status = 'EXPIRED', updated_at = now() WHERE id = $1`, [row.id]);
        await writeAuditLog(client, {
          entityType: QUOTE_AUDIT_ENTITY,
          entityId: row.id,
          fromStatus: row.status,
          toStatus: 'EXPIRED',
          action: 'expire',
          actorId: null,
          reason: `Quá hạn hiệu lực ${row.valid_until.split('-').reverse().join('/')}`,
          metadata: { versionNo: row.version_no },
        });
        const payload: CrmQuoteExpiredPayload = {
          quoteId: row.id,
          quoteCode: row.code,
          versionNo: row.version_no,
          validUntil: row.valid_until,
          actorUserId: null,
          recipientUserIds: [row.owner_user_id],
          summary: `Báo giá ${row.code} đã hết hạn hiệu lực.`,
          deepLink: quoteDeepLink(row.id),
        };
        await writeCrmOutbox(client, tenantId, { type: CRM_QUOTE_EXPIRED, aggregateType: 'crm-quote', aggregateId: row.id, payload });
        await writeStatusChanged(client, tenantId, {
          quoteId: row.id,
          versionNo: row.version_no,
          from: row.status,
          to: 'EXPIRED',
          actorId: null,
          excludeUserIds: [row.owner_user_id],
        });
      }
      return due.rows.length;
    });
  }

  async externalInbound(tenantId: string): Promise<QuoteExternalInboundItem[]> {
    const pool = await this.database.pool(tenantId);
    if (!(await schemaReady(pool, `SELECT to_regclass('crm_schema.external_inbound') IS NOT NULL AS ready`))) return [];
    const result = await pool.query<{
      external_id: string;
      version_no: number;
      status: 'PENDING' | 'ERROR';
      title: string | null;
      error: string | null;
      attempts: number;
      updated_at: Date;
    }>(
      `SELECT external_id, version_no, status, title, error, attempts, updated_at
         FROM crm_schema.external_inbound
        WHERE status <> 'DONE'
        ORDER BY updated_at DESC, external_id
        LIMIT 100`,
    );
    return result.rows.map((row) => ({
      externalId: row.external_id,
      versionNo: row.version_no,
      status: row.status,
      title: row.title,
      error: row.error,
      attempts: row.attempts,
      updatedAt: toIso(row.updated_at) ?? '',
    }));
  }

  async reversalCheck(tenantId: string, instanceOrLinkId: string): Promise<{ allowed: boolean; reason?: string }> {
    const pool = await this.database.pool(tenantId);
    const result = await pool.query<{ code: string; converted_at: Date | null }>(
      // Báo giá theo phiên bản (`crm_quote`) hoặc theo vòng duyệt PAKD trình riêng (`crm_business_plan`, D3-30).
      `SELECT q.code, q.converted_at
         FROM crm_schema.procedure_links l
         LEFT JOIN crm_schema.quote_versions v ON l.source_type = $1 AND v.id = l.source_id
         LEFT JOIN crm_schema.business_plan_rounds r ON l.source_type = $3 AND r.id = l.source_id
         JOIN crm_schema.quotes q ON q.id = COALESCE(v.quote_id, r.quote_id)
        WHERE l.source_type IN ($1, $3) AND (l.instance_id = $2::uuid OR l.id = $2::uuid)
        LIMIT 1`,
      [CRM_QUOTE_SOURCE_TYPE, instanceOrLinkId, 'crm_business_plan'],
    );
    const row = result.rows[0];
    if (row?.converted_at) {
      return { allowed: false, reason: `Báo giá ${row.code} đã chuyển thành hợp đồng, không thu hồi được kết quả duyệt.` };
    }
    return { allowed: true };
  }
}

// ---------------------------------------------------------------------------
// Ghi trong transaction của bên gọi
// ---------------------------------------------------------------------------

/**
 * Tạo báo giá cùng phiên bản 1 ở Nháp và dòng nhật ký, trong transaction của
 * bên gọi (tạo trực tiếp, hoặc khi cơ hội chuyển sang Báo giá). Trả id.
 */
export async function insertQuote(client: CrmSqlClient, record: NewQuoteRecord, actorId: string): Promise<string> {
  const code = record.code ?? (await generateQuoteCode(client));
  let quote;
  try {
    quote = await client.query<{ id: string }>(
      `INSERT INTO crm_schema.quotes (code, opportunity_id, customer_id, owner_user_id, valid_until, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING id`,
      [code, record.opportunityId, record.customerId, record.ownerUserId, record.validUntil, actorId],
    );
  } catch (error) {
    if (constraintViolation(error, '23505', 'uq_crm_quotes_code')) throw quoteCodeExists();
    throw error;
  }
  const id = quote.rows[0]?.id;
  if (!id) throw new Error('crm_schema.quotes insert returned no row.');
  // Mẫu và loại: người dùng chọn thì theo đó, không thì mẫu và loại mặc định đang bật (báo giá tạo tự động khi cơ hội
  // sang giai đoạn Báo giá cũng vậy). Chưa có mẫu nào (DB cũ) thì để rỗng, chế độ theo dòng.
  const form = record.form ?? (await defaultForm(client));
  const organization = record.organization ?? (await defaultOrganization(client));
  await client.query(
    `INSERT INTO crm_schema.quote_versions
       (quote_id, version_no, valid_until, note, quote_name, quote_date, template_id, quote_type_id, discount_mode, tax_mode,
        custom_fields, created_by, updated_by, organization_id, seller, price_list_id)
     VALUES ($1, 1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $11, $12, $13::jsonb, $14)`,
    [
      id,
      record.validUntil,
      record.note,
      record.quoteName ?? `Báo giá ${code}`,
      record.quoteDate ?? null,
      form.templateId,
      form.quoteTypeId,
      form.discountMode,
      form.taxMode,
      JSON.stringify(
        encodeStoredCustomFields(record.customFields ?? {}, record.extraFields, encodeStoredLineExtras(record.lineColumns ?? [], {}, record.lineHidden ?? [], record.lineOrder ?? [])),
      ),
      actorId,
      organization.organizationId,
      sellerJson(organization.seller),
      record.priceListId ?? null,
    ],
  );
  await writeAuditLog(client, {
    entityType: QUOTE_AUDIT_ENTITY,
    entityId: id,
    fromStatus: null,
    toStatus: 'DRAFT',
    action: 'create',
    actorId,
    metadata: {
      versionNo: 1,
      code,
      ...(record.opportunityId ? { opportunityId: record.opportunityId } : {}),
      ...(form.templateId ? { templateId: form.templateId } : {}),
      ...(form.quoteTypeId ? { quoteTypeId: form.quoteTypeId } : {}),
      ...(organization.organizationId ? { organizationId: organization.organizationId } : {}),
      ...(record.priceListId ? { priceListId: record.priceListId } : {}),
    },
  });
  return id;
}

/** Tổ chức mặc định đang bật cho báo giá lập không chọn tổ chức (kể cả báo giá tự tạo); không có thì rỗng. */
async function defaultOrganization(client: CrmSqlClient): Promise<{ organizationId: string | null; seller: QuoteSeller | null }> {
  const result = await client.query<SalesOrganizationSellerRow & { id: string }>(
    `SELECT id, ${SALES_ORGANIZATION_SELLER_COLUMNS} FROM crm_schema.sales_organizations WHERE is_default AND active LIMIT 1`,
  );
  const row = result.rows[0];
  return row ? { organizationId: row.id, seller: sellerFromRow(row) } : { organizationId: null, seller: null };
}

function sellerJson(seller: QuoteSeller | null): string | null {
  return seller ? JSON.stringify(seller) : null;
}

/** Thông tin tổ chức đã lưu trên phiên bản; sai cấu trúc (ghi tay) thì đọc phần dùng được, rỗng hết thì `null`. */
function parseStoredSeller(value: unknown): QuoteSeller | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const seller = normalizeQuoteSeller(value as Record<string, unknown>);
  return hasQuoteSeller(seller) ? seller : null;
}

function quoteCodeExists(): CrmConflictError {
  return new CrmConflictError('QUOTE_CODE_EXISTS', 'Mã báo giá đã tồn tại. Vui lòng nhập mã khác hoặc bấm sinh lại.');
}

async function defaultForm(client: CrmSqlClient): Promise<NonNullable<NewQuoteRecord['form']>> {
  const template = await client.query<{ id: string; discount_mode: QuoteAdjustmentMode; tax_mode: QuoteAdjustmentMode }>(
    `SELECT id, discount_mode, tax_mode FROM crm_schema.quote_templates WHERE is_default AND active LIMIT 1`,
  );
  const type = await client.query<{ id: string }>(`SELECT id FROM crm_schema.quote_types WHERE is_default AND active LIMIT 1`);
  return {
    templateId: template.rows[0]?.id ?? null,
    quoteTypeId: type.rows[0]?.id ?? null,
    discountMode: template.rows[0]?.discount_mode ?? 'LINE',
    taxMode: template.rows[0]?.tax_mode ?? 'LINE',
  };
}

/**
 * Mã báo giá kế tiếp (P2I-05). Có mẫu mã ở Cài đặt (`quote.code`): lấy số thứ tự từ `quote_code_form_seq`, ngày
 * theo giờ Việt Nam, bỏ qua mã đã có. Chưa có mẫu: mã cũ `BG<yy><5 chữ số>` từ `quote_code_seq` như phase 1.
 * Mỗi lần gọi chiếm một số (số bỏ không dùng lại).
 */
export async function generateQuoteCode(client: CrmSqlClient): Promise<string> {
  const setting = await client.query<{ value: unknown }>(`SELECT value FROM crm_schema.settings WHERE key = $1`, [
    QUOTE_CODE_SETTING_KEY,
  ]);
  const pattern = parseQuoteCodePattern(setting.rows[0]?.value);
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const sequence = await client.query<{ seq: string; year: number; month: number; day: number }>(
      `SELECT nextval('crm_schema.${pattern ? 'quote_code_form_seq' : 'quote_code_seq'}') AS seq,
              extract(year FROM (now() AT TIME ZONE 'Asia/Ho_Chi_Minh'))::int AS year,
              extract(month FROM (now() AT TIME ZONE 'Asia/Ho_Chi_Minh'))::int AS month,
              extract(day FROM (now() AT TIME ZONE 'Asia/Ho_Chi_Minh'))::int AS day`,
    );
    const row = sequence.rows[0];
    const code = pattern
      ? formatQuoteCodePattern(pattern, { year: row.year, month: row.month, day: row.day }, Number(row.seq))
      : formatQuoteCode(row.year, Number(row.seq));
    const taken = await client.query(`SELECT 1 FROM crm_schema.quotes WHERE code = $1 LIMIT 1`, [code]);
    if (!taken.rows.length) return code;
  }
  throw new Error('Could not generate a unique quote code.');
}

/**
 * Mã `generateQuoteCode` sẽ trả nếu gọi ngay, không chiếm số: đọc `last_value` của sequence (chưa gọi lần nào thì
 * `is_called = false`, số kế tiếp chính là `last_value`), bỏ qua mã đã có. Hai người tạo cùng lúc vẫn có thể khác.
 */
export async function peekQuoteCode(client: CrmSqlClient): Promise<string> {
  const setting = await client.query<{ value: unknown }>(`SELECT value FROM crm_schema.settings WHERE key = $1`, [
    QUOTE_CODE_SETTING_KEY,
  ]);
  const pattern = parseQuoteCodePattern(setting.rows[0]?.value);
  const sequence = await client.query<{ last_value: string; is_called: boolean; year: number; month: number; day: number }>(
    `SELECT last_value, is_called,
            extract(year FROM (now() AT TIME ZONE 'Asia/Ho_Chi_Minh'))::int AS year,
            extract(month FROM (now() AT TIME ZONE 'Asia/Ho_Chi_Minh'))::int AS month,
            extract(day FROM (now() AT TIME ZONE 'Asia/Ho_Chi_Minh'))::int AS day
       FROM crm_schema.${pattern ? 'quote_code_form_seq' : 'quote_code_seq'}`,
  );
  const row = sequence.rows[0];
  let seq = Number(row.last_value) + (row.is_called ? 1 : 0);
  for (let attempt = 0; attempt < 50; attempt += 1, seq += 1) {
    const code = pattern
      ? formatQuoteCodePattern(pattern, { year: row.year, month: row.month, day: row.day }, seq)
      : formatQuoteCode(row.year, seq);
    const taken = await client.query(`SELECT 1 FROM crm_schema.quotes WHERE code = $1 LIMIT 1`, [code]);
    if (!taken.rows.length) return code;
  }
  throw new Error('Could not preview the next quote code.');
}

interface LockedVersion {
  readonly quoteId: string;
  readonly code: string;
  readonly ownerUserId: string;
  readonly versionId: string;
  readonly versionNo: number;
  readonly status: QuoteStatus;
  readonly submittedBy: string | null;
}

/**
 * Khoá báo giá và phiên bản rồi so với bản service đã đọc: phải là phiên bản
 * hiện tại, cùng trạng thái, cùng `revision` (và đúng `requiredStatus` nếu có).
 */
/** Trạng thái báo giá còn xoá được (chưa gửi khách, chưa duyệt xong). */
export const QUOTE_DELETABLE_STATUSES: readonly QuoteStatus[] = ['DRAFT', 'PENDING'];

/** Khoá báo giá và kiểm còn xoá được: đúng một phiên bản, Nháp hoặc Chờ duyệt, chưa chuyển hợp đồng hay đơn. */
async function lockDeletableQuote(
  client: CrmSqlClient,
  quoteId: string,
): Promise<{ code: string; status: QuoteStatus; customerId: string; ownerUserId: string; externalId: string | null }> {
  const row = (
    await client.query<{
      code: string;
      customer_id: string;
      owner_user_id: string;
      converted_at: unknown;
      external_id: string | null;
      versions: number;
      status: QuoteStatus;
    }>(
      `SELECT q.code, q.customer_id, q.owner_user_id, q.converted_at, q.external_id,
              (SELECT count(*)::int FROM crm_schema.quote_versions v WHERE v.quote_id = q.id) AS versions,
              (SELECT v.status FROM crm_schema.quote_versions v WHERE v.quote_id = q.id AND v.version_no = q.current_version) AS status
         FROM crm_schema.quotes q WHERE q.id = $1 FOR UPDATE OF q`,
      [quoteId],
    )
  ).rows[0];
  if (!row) throw new CrmConflictError('QUOTE_GONE', 'Báo giá không còn; có thể đã bị xoá.');
  if (row.versions > 1) {
    throw new CrmConflictError('QUOTE_DELETE_HAS_VERSIONS', 'Báo giá đã có phiên bản trước (đã duyệt hoặc gửi khách) nên không xoá được.');
  }
  if (!QUOTE_DELETABLE_STATUSES.includes(row.status) || row.converted_at) {
    throw new CrmConflictError('QUOTE_DELETE_STATUS', 'Chỉ xoá được báo giá đang Nháp hoặc Chờ duyệt.');
  }
  return { code: row.code, status: row.status, customerId: row.customer_id, ownerUserId: row.owner_user_id, externalId: row.external_id };
}

export async function lockVersion(
  client: CrmSqlClient,
  quoteId: string,
  base: QuoteVersionRef,
  requiredStatus?: QuoteStatus,
): Promise<LockedVersion> {
  const result = await client.query<{
    code: string;
    owner_user_id: string;
    current_version: number;
    id: string;
    version_no: number;
    status: QuoteStatus;
    revision: number;
    submitted_by: string | null;
  }>(
    `SELECT q.code, q.owner_user_id, q.current_version, v.id, v.version_no, v.status, v.revision, v.submitted_by
       FROM crm_schema.quotes q
       JOIN crm_schema.quote_versions v ON v.quote_id = q.id AND v.id = $2
      WHERE q.id = $1
      FOR UPDATE OF q, v`,
    [quoteId, base.versionId],
  );
  const row = result.rows[0];
  if (!row) throw STALE();
  if (row.current_version !== row.version_no) {
    throw new CrmConflictError('QUOTE_VERSION_READ_ONLY', 'Phiên bản cũ chỉ đọc.');
  }
  if (requiredStatus && row.status !== requiredStatus) {
    throw new CrmConflictError(
      requiredStatus === 'DRAFT' ? 'QUOTE_ALREADY_SUBMITTED' : 'INVALID_QUOTE_TRANSITION',
      requiredStatus === 'DRAFT'
        ? 'Phiên bản này đã được gửi duyệt.'
        : `Báo giá đang ở trạng thái "${QUOTE_STATUS_LABELS[row.status]}", không thực hiện được thao tác này.`,
    );
  }
  if (row.status !== base.status || row.revision !== base.revision) throw STALE();
  return {
    quoteId,
    code: row.code,
    ownerUserId: row.owner_user_id,
    versionId: row.id,
    versionNo: row.version_no,
    status: row.status,
    submittedBy: row.submitted_by,
  };
}

/**
 * Áp một lần chuyển (đã kiểm theo máy trạng thái) lên phiên bản đã khoá: đổi
 * trạng thái, mốc thời gian, nhật ký; duyệt hoặc từ chối thì báo người gửi.
 * Dùng chung cho thao tác của người dùng và kết quả Quy trình.
 */
export async function applyDecision(
  client: CrmSqlClient,
  tenantId: string,
  locked: LockedVersion,
  transition: QuoteTransition,
  actorId: string | null,
  metadata: Readonly<Record<string, unknown>> = {},
): Promise<void> {
  const to = transition.to;
  await client.query(
    `UPDATE crm_schema.quote_versions
        SET status = $2::varchar,
            approved_at = CASE WHEN $2::varchar = 'APPROVED' THEN now() ELSE approved_at END,
            approved_by = CASE WHEN $2::varchar = 'APPROVED' THEN $3::uuid ELSE approved_by END,
            rejected_at = CASE WHEN $2::varchar = 'REJECTED' THEN now() ELSE rejected_at END,
            rejected_by = CASE WHEN $2::varchar = 'REJECTED' THEN $3::uuid ELSE rejected_by END,
            decision_reason = CASE WHEN $2::varchar IN ('APPROVED', 'REJECTED', 'DECLINED') THEN $4::varchar ELSE decision_reason END,
            sent_at = CASE WHEN $2::varchar = 'SENT' THEN now() ELSE sent_at END,
            -- Gửi khách: chụp bố cục của mẫu lúc gửi (phase 3), cùng câu lệnh nên không có bản đã gửi mà chưa chụp.
            -- Mẫu chưa có bố cục thì giữ bản chụp cũ (rỗng với phiên bản mới).
            layout_snapshot = CASE
              WHEN $2::varchar = 'SENT' THEN COALESCE(
                (SELECT t.layout FROM crm_schema.quote_templates t WHERE t.id = quote_versions.template_id),
                layout_snapshot)
              ELSE layout_snapshot END,
            -- Gửi khách: chụp logo tổ chức báo giá lúc gửi (D3-27); không có tổ chức hoặc tổ chức không có logo thì chuỗi
            -- rỗng, để đọc lại không lấy logo hiện tại của tổ chức.
            seller_logo_snapshot = CASE
              WHEN $2::varchar = 'SENT' THEN COALESCE(
                (SELECT so.logo FROM crm_schema.sales_organizations so WHERE so.id = quote_versions.organization_id), '')
              ELSE seller_logo_snapshot END,
            responded_at = CASE WHEN $2::varchar IN ('ACCEPTED', 'DECLINED') THEN now() ELSE responded_at END,
            revision = revision + 1, updated_at = now(), updated_by = $3::uuid
      WHERE id = $1`,
    [locked.versionId, to, actorId, transition.reason],
  );
  await client.query(
    `UPDATE crm_schema.quotes
        SET status = $2::varchar,
            accepted_version = CASE WHEN $2::varchar = 'ACCEPTED' THEN $4::int ELSE accepted_version END,
            updated_at = now(), updated_by = $3::uuid
      WHERE id = $1`,
    [locked.quoteId, to, actorId, locked.versionNo],
  );
  await writeAuditLog(client, {
    entityType: QUOTE_AUDIT_ENTITY,
    entityId: locked.quoteId,
    fromStatus: transition.from,
    toStatus: to,
    action: transition.action,
    actorId,
    reason: transition.reason,
    metadata: { versionNo: locked.versionNo, ...metadata },
  });
  // PAKD đi cùng hồ sơ duyệt được duyệt hoặc từ chối cùng báo giá (cả duyệt trực tiếp và kết quả Quy trình).
  if (to === 'APPROVED' || to === 'REJECTED') {
    await syncPlanWithQuoteDecision(client, locked.versionId, to, transition.reason, actorId);
  }
  if ((to === 'APPROVED' || to === 'REJECTED') && locked.submittedBy) {
    const approved = to === 'APPROVED';
    const payload: CrmQuoteApprovalDecidedPayload = {
      quoteId: locked.quoteId,
      quoteCode: locked.code,
      versionNo: locked.versionNo,
      status: to,
      reason: transition.reason,
      actorUserId: actorId,
      recipientUserIds: [locked.submittedBy],
      summary: approved
        ? `Báo giá ${locked.code} (phiên bản ${locked.versionNo}) đã được duyệt.`
        : `Báo giá ${locked.code} (phiên bản ${locked.versionNo}) bị từ chối duyệt${transition.reason ? `: ${transition.reason}` : '.'}`.slice(0, 500),
      deepLink: quoteDeepLink(locked.quoteId),
    };
    await writeCrmOutbox(client, tenantId, {
      type: CRM_QUOTE_APPROVAL_DECIDED,
      aggregateType: 'crm-quote',
      aggregateId: locked.quoteId,
      payload,
    });
  }
  await writeStatusChanged(client, tenantId, {
    quoteId: locked.quoteId,
    versionNo: locked.versionNo,
    from: transition.from,
    to,
    actorId,
    // Người gửi đã nhận thông báo kết quả duyệt.
    excludeUserIds: (to === 'APPROVED' || to === 'REJECTED') && locked.submittedBy ? [locked.submittedBy] : [],
  });
}

/**
 * Báo người theo dõi báo giá khi gửi duyệt hoặc đổi trạng thái (P2I-07): một sự kiện `crm.quote.status-changed` trong
 * cùng transaction, người nhận là người theo dõi trừ người thao tác và người đã nhận thông báo khác của cùng bước.
 * Không có người theo dõi thì không ghi sự kiện.
 */
export async function writeStatusChanged(
  client: CrmSqlClient,
  tenantId: string,
  input: {
    readonly quoteId: string;
    readonly versionNo: number;
    readonly from: QuoteStatus;
    readonly to: QuoteStatus;
    readonly actorId: string | null;
    readonly excludeUserIds?: readonly string[];
  },
): Promise<void> {
  const followers = await client.query<{ user_id: string }>(
    `SELECT f.user_id FROM crm_schema.quote_followers f
      WHERE f.quote_id = $1 AND f.user_id <> ALL($2::uuid[])
      ORDER BY f.user_id`,
    [input.quoteId, [...(input.excludeUserIds ?? []), ...(input.actorId ? [input.actorId] : [])]],
  );
  if (!followers.rows.length) return;
  const quote = (await client.query<{ code: string }>(`SELECT code FROM crm_schema.quotes WHERE id = $1`, [input.quoteId])).rows[0];
  if (!quote) return;
  const payload: CrmQuoteStatusChangedPayload = {
    quoteId: input.quoteId,
    quoteCode: quote.code,
    versionNo: input.versionNo,
    fromStatus: input.from,
    toStatus: input.to,
    actorUserId: input.actorId,
    recipientUserIds: followers.rows.map((row) => row.user_id),
    summary: `Báo giá ${quote.code} (phiên bản ${input.versionNo}) chuyển sang "${QUOTE_STATUS_LABELS[input.to]}".`,
    deepLink: quoteDeepLink(input.quoteId),
  };
  await writeCrmOutbox(client, tenantId, {
    type: CRM_QUOTE_STATUS_CHANGED,
    aggregateType: 'crm-quote',
    aggregateId: input.quoteId,
    payload,
  });
}

/** Khoá phiên bản theo id (kết quả Quy trình), không so `revision`. */
export async function lockVersionById(client: CrmSqlClient, versionId: string): Promise<LockedVersion | undefined> {
  const result = await client.query<{
    quote_id: string;
    code: string;
    owner_user_id: string;
    current_version: number;
    version_no: number;
    status: QuoteStatus;
    submitted_by: string | null;
  }>(
    `SELECT q.id AS quote_id, q.code, q.owner_user_id, q.current_version, v.version_no, v.status, v.submitted_by
       FROM crm_schema.quote_versions v
       JOIN crm_schema.quotes q ON q.id = v.quote_id
      WHERE v.id = $1
      FOR UPDATE OF q, v`,
    [versionId],
  );
  const row = result.rows[0];
  if (!row || row.current_version !== row.version_no) return undefined;
  return {
    quoteId: row.quote_id,
    code: row.code,
    ownerUserId: row.owner_user_id,
    versionId,
    versionNo: row.version_no,
    status: row.status,
    submittedBy: row.submitted_by,
  };
}

/**
 * Cơ hội chuyển Thua (T3-21), trong transaction chuyển giai đoạn: mọi báo giá
 * của cơ hội còn chưa kết thúc (phiên bản hiện tại Nháp, Chờ duyệt, Đã duyệt,
 * Đã gửi khách, Từ chối duyệt) sang Khách từ chối với lý do "Cơ hội đã thua",
 * ghi nhật ký. Liên kết Quy trình còn mở của phiên bản đóng lại (Quy trình chưa
 * có API huỷ phiên cho phân hệ khác) nên kết quả đến sau bị bỏ qua. Trả số báo
 * giá đã chuyển.
 */
export async function declineQuotesForLostOpportunity(
  client: CrmSqlClient,
  tenantId: string,
  opportunityId: string,
  actorId: string | null,
): Promise<number> {
  const rows = (
    await client.query<{
      quote_id: string;
      code: string;
      owner_user_id: string;
      version_id: string;
      version_no: number;
      status: QuoteStatus;
      submitted_by: string | null;
    }>(
      `SELECT q.id AS quote_id, q.code, q.owner_user_id, v.id AS version_id, v.version_no, v.status, v.submitted_by
         FROM crm_schema.quotes q
         JOIN crm_schema.quote_versions v ON v.quote_id = q.id AND v.version_no = q.current_version
        WHERE q.opportunity_id = $1
        ORDER BY q.id
        FOR UPDATE OF q, v`,
      [opportunityId],
    )
  ).rows;
  let declined = 0;
  for (const row of rows) {
    if (!canQuoteSystemTransition('OPPORTUNITY_LOST', row.status, 'DECLINED')) continue;
    await applyDecision(
      client,
      tenantId,
      {
        quoteId: row.quote_id,
        code: row.code,
        ownerUserId: row.owner_user_id,
        versionId: row.version_id,
        versionNo: row.version_no,
        status: row.status,
        submittedBy: row.submitted_by,
      },
      { from: row.status, to: 'DECLINED', action: 'decline', reason: QUOTE_OPPORTUNITY_LOST_REASON },
      actorId,
      { opportunityId, system: 'opportunity-lost' },
    );
    await client.query(
      `UPDATE crm_schema.procedure_links
          SET status = 'CLOSED', result_reason = $3, lease_until = NULL, lease_token = NULL, updated_at = now()
        WHERE source_type = $1 AND source_id = $2 AND status NOT IN ('APPLIED', 'CLOSED')`,
      [CRM_QUOTE_SOURCE_TYPE, row.version_id, QUOTE_OPPORTUNITY_LOST_REASON],
    );
    declined += 1;
  }
  return declined;
}

/** Tạo nháp báo giá cho cơ hội nếu cơ hội chưa có báo giá còn hiệu lực (OPP-05). Trả id khi tạo mới. */
export async function ensureDraftQuoteForOpportunity(
  client: CrmSqlClient,
  opportunityId: string,
  validUntil: string,
  actorId: string,
): Promise<string | null> {
  const existing = await client.query(
    `SELECT 1 FROM crm_schema.quotes WHERE opportunity_id = $1 AND status NOT IN ('DECLINED', 'EXPIRED') LIMIT 1`,
    [opportunityId],
  );
  if (existing.rows.length) return null;
  const opportunity = await client.query<{ customer_id: string; owner_user_id: string }>(
    `SELECT customer_id, owner_user_id FROM crm_schema.opportunities WHERE id = $1`,
    [opportunityId],
  );
  const row = opportunity.rows[0];
  if (!row) return null;
  return insertQuote(
    client,
    { opportunityId, customerId: row.customer_id, ownerUserId: row.owner_user_id, validUntil, note: null },
    actorId,
  );
}

const VERSION_WRITE_SET = `
  valid_until = $2, price_date = $3, priced_on = $4, note = $5, shipping_amount = $6, shipping_vat_rate = $7,
  shipping_cost = $8, gross_amount = $9, discount_amount = $10, net_amount = $11, vat_amount = $12, total_amount = $13,
  est_cost = $14, profit = $15, margin_percent = $16, discount_percent = $17, requires_approval = $18,
  approval_reasons = $19::jsonb, quote_name = $20, quote_date = $21, template_id = $22, quote_type_id = $23,
  discount_mode = $24, tax_mode = $25, order_discount_percent = $26, order_discount_amount = $27,
  order_tax_percent = $28, order_tax_amount = $29, order_discount_total = $30, order_tax_total = $31, fees_amount = $32,
  custom_fields = $33::jsonb, organization_id = $34, seller = $35::jsonb, price_list_id = $36`;

function versionWriteValues(write: QuoteVersionWrite): unknown[] {
  const totals = write.totals;
  const form = write.form;
  return [
    write.validUntil,
    write.priceDate,
    write.pricedOn,
    write.note,
    write.shipping.amount,
    write.shipping.vatRate,
    write.shipping.cost,
    totals.grossAmount,
    totals.discountAmount,
    totals.netAmount,
    totals.vatAmount,
    totals.totalAmount,
    totals.estCost,
    totals.profit,
    totals.marginPercent,
    totals.discountPercent,
    false,
    '[]',
    form.quoteName,
    form.quoteDate,
    form.templateId,
    form.quoteTypeId,
    form.discountMode,
    form.taxMode,
    form.orderDiscount.percent ?? null,
    form.orderDiscount.amount ?? null,
    form.orderTax.percent ?? null,
    form.orderTax.amount ?? null,
    form.orderDiscountTotal,
    form.orderTaxTotal,
    form.feesAmount,
    JSON.stringify(
      encodeStoredCustomFields(form.customFields, form.extraFields, encodeStoredLineExtras(form.lineColumns, form.lineValues, form.lineHidden, form.lineOrder)),
    ),
    form.organizationId,
    sellerJson(form.seller),
    write.priceListId,
  ];
}

/** Đổi mã báo giá nếu có (trùng mã: 409), cập nhật hạn hiệu lực; trả mã mới khi mã đổi. */
async function updateQuoteHead(
  client: CrmSqlClient,
  quoteId: string,
  write: QuoteVersionWrite,
  actorId: string,
): Promise<string | null> {
  try {
    const result = await client.query<{ renamed: boolean }>(
      `UPDATE crm_schema.quotes q
          SET code = COALESCE($4, q.code), valid_until = $2, updated_at = now(), updated_by = $3
        WHERE q.id = $1
        RETURNING ($4::varchar IS NOT NULL AND $4::varchar <> (SELECT code FROM crm_schema.quotes WHERE id = $1)) AS renamed`,
      [quoteId, write.validUntil, actorId, write.code ?? null],
    );
    return result.rows[0]?.renamed ? (write.code ?? null) : null;
  } catch (error) {
    if (constraintViolation(error, '23505', 'uq_crm_quotes_code')) throw quoteCodeExists();
    throw error;
  }
}

async function insertFees(client: CrmSqlClient, versionId: string, form: QuoteFormWrite, actorId: string) {
  for (const [index, fee] of form.fees.entries()) {
    await client.query(
      `INSERT INTO crm_schema.quote_fees (version_id, line_no, fee_type, amount, created_by) VALUES ($1, $2, $3, $4, $5)`,
      [versionId, index + 1, fee.feeType, fee.amount, actorId],
    );
  }
}

async function insertLines(client: CrmSqlClient, versionId: string, lines: readonly QuoteLineRecord[], actorId: string) {
  for (const line of lines) {
    await client.query(
      `INSERT INTO crm_schema.quote_lines
         (id, version_id, line_no, material_id, material_code, material_name, unit, material_kind, category, quantity,
          list_price, price_source, price_reference_id, price_reference_code, policy_percent, discount_percent, capped_at,
          overridden, override_unit_price, override_discount_percent, unit_price, gross_amount, discount_amount, vat_rate,
          line_amount, vat_amount, line_total, est_unit_cost, est_cost, margin, created_by, override_vat_rate,
          plant_name, voltage_kv, device_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23,
               $24, $25, $26, $27, $28, $29, $30, $31, $32, $33, $34, $35)`,
      [
        line.id,
        versionId,
        line.lineNo,
        line.materialId,
        line.materialCode.slice(0, 100),
        line.materialName.slice(0, 300),
        line.unit,
        line.materialKind.slice(0, 16),
        line.category?.slice(0, 300) ?? null,
        line.quantity,
        line.listPrice,
        line.priceSource,
        line.priceReferenceId,
        line.priceReferenceCode,
        line.policyPercent,
        line.discountPercent,
        line.cappedAt,
        line.overridden,
        line.overrideUnitPrice,
        line.overrideDiscountPercent,
        line.unitPrice,
        line.grossAmount,
        line.discountAmount,
        line.vatRate,
        line.lineAmount,
        line.vatAmount,
        line.lineTotal,
        line.estUnitCost,
        line.estCost,
        line.margin,
        actorId,
        line.overrideVatRate,
        line.plantName?.slice(0, 500) ?? null,
        line.voltageKv ?? null,
        line.deviceName?.slice(0, 500) ?? null,
      ],
    );
    for (const policy of line.appliedPolicies) {
      await client.query(
        `INSERT INTO crm_schema.quote_line_policies (line_id, policy_id, code, name, stacking, exclusive, percent)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [line.id, policy.policyId, policy.code, policy.name, policy.stacking, policy.exclusive, policy.percent],
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Đọc
// ---------------------------------------------------------------------------

async function readHead(
  client: CrmSqlClient,
  scope: CrmDataScope,
  id: string,
  readOnly = false,
): Promise<HeadRow | undefined> {
  const where = new SqlConditions();
  where.add(`q.id = ${where.param(id)}::uuid`);
  // Đọc: người được gán giai đoạn của dự án thấy báo giá của dự án (ASG-02), người theo dõi thấy báo giá mình theo
  // dõi (P2I-07); ghi vẫn theo người phụ trách.
  if (readOnly) where.opportunityScope(scope, 'q.owner_user_id', 'q.opportunity_id', 'q.id');
  else where.scope(scope, 'q.owner_user_id');
  const result = await client.query<HeadRow>(`SELECT ${HEAD_COLUMNS} ${HEAD_FROM} ${where.where()}`, where.params);
  return result.rows[0];
}

/** Đọc một phiên bản; `withSellerLogo` chỉ bật ở đường xem chi tiết (logo tới 300 KB, đường sửa không cần). */
async function readVersion(
  client: CrmSqlClient,
  quoteId: string,
  versionNo: number,
  withSellerLogo = false,
): Promise<QuoteVersion | undefined> {
  const result = await client.query<VersionRow>(
    `SELECT ${VERSION_COLUMNS}, ${withSellerLogo ? SELLER_LOGO_COLUMN : 'NULL::text AS seller_logo'}
       FROM crm_schema.quote_versions v
       LEFT JOIN crm_schema.quote_templates t ON t.id = v.template_id
       LEFT JOIN crm_schema.quote_types qt ON qt.id = v.quote_type_id
       LEFT JOIN crm_schema.sales_organizations so ON so.id = v.organization_id
       LEFT JOIN crm_schema.price_lists pl ON pl.id = v.price_list_id
      WHERE v.quote_id = $1 AND v.version_no = $2`,
    [quoteId, versionNo],
  );
  const row = result.rows[0];
  if (!row) return undefined;
  const fees = await client.query<{ fee_type: string; amount: string }>(
    `SELECT fee_type, amount FROM crm_schema.quote_fees WHERE version_id = $1 ORDER BY line_no`,
    [row.id],
  );
  const lines = await client.query<LineRow>(
    `SELECT * FROM crm_schema.quote_lines WHERE version_id = $1 ORDER BY line_no`,
    [row.id],
  );
  const policies = await client.query<PolicyRow>(
    `SELECT p.line_id, p.policy_id, p.code, p.name, p.stacking, p.exclusive, p.percent
       FROM crm_schema.quote_line_policies p
       JOIN crm_schema.quote_lines l ON l.id = p.line_id
      WHERE l.version_id = $1
      ORDER BY p.code`,
    [row.id],
  );
  const byLine = new Map<string, AppliedDiscountPolicy[]>();
  for (const policy of policies.rows) {
    byLine.set(policy.line_id, [
      ...(byLine.get(policy.line_id) ?? []),
      {
        policyId: policy.policy_id,
        code: policy.code,
        name: policy.name,
        stacking: policy.stacking,
        exclusive: policy.exclusive,
        percent: num(policy.percent),
      },
    ]);
  }
  return toVersion(
    row,
    lines.rows.map((line) => toLine(line, byLine.get(line.id) ?? [])),
    fees.rows.map((fee) => ({ feeType: fee.fee_type, amount: num(fee.amount) })),
  );
}

function toSummary(row: HeadRow): QuoteSummary {
  return {
    ...(row.tracking ? { tracking: row.tracking } : {}),
    id: row.id,
    code: row.code,
    opportunityId: row.opportunity_id,
    opportunityName: row.opportunity_name,
    customerId: row.customer_id,
    customerCode: row.customer_code,
    customerName: row.customer_name,
    ownerUserId: row.owner_user_id,
    status: row.status,
    currentVersion: row.current_version,
    quoteName: row.quote_name,
    validUntil: toDateOnly(row.valid_until),
    totalAmount: num(row.total_amount),
    updatedAt: toIso(row.updated_at) ?? '',
  };
}

function orderAmountOf(percent: string | null, amount: string | null, total: string, base: number): QuoteOrderAmount {
  const totalValue = num(total);
  const inputKind = percent !== null ? 'PERCENT' : amount !== null ? 'AMOUNT' : null;
  if (inputKind === 'PERCENT') return { percent: num(percent), amount: totalValue, inputKind };
  // Nhập số tiền: phần trăm tính ngược trên cơ sở tính (4 chữ số thập phân).
  const derived = base > 0 && totalValue > 0 ? Math.round((totalValue / base) * 100 * 10_000) / 10_000 : 0;
  return { percent: derived, amount: totalValue, inputKind };
}

function toForm(row: VersionRow, fees: readonly { feeType: string; amount: number }[]): QuoteFormData {
  const discountTotal = num(row.order_discount_total);
  const stored = decodeStoredCustomFields(row.custom_fields);
  return {
    quoteName: row.quote_name,
    quoteDate: toDateOnly(row.quote_date),
    templateId: row.template_id,
    templateName: row.template_name,
    quoteTypeId: row.quote_type_id,
    quoteTypeName: row.quote_type_name,
    discountMode: row.discount_mode,
    taxMode: row.tax_mode,
    // Cơ sở chiết khấu tổng đơn = tiền hàng trước chiết khấu này; cơ sở thuế = tiền hàng sau chiết khấu.
    orderDiscount: orderAmountOf(row.order_discount_percent, row.order_discount_amount, row.order_discount_total, num(row.net_amount) + discountTotal),
    orderTax: orderAmountOf(row.order_tax_percent, row.order_tax_amount, row.order_tax_total, num(row.net_amount)),
    fees,
    feesAmount: num(row.fees_amount),
    customFields: stored.customFields,
    extraFields: stored.extraFields,
    lineColumns: decodeStoredLineExtras(row.custom_fields).columns,
    hiddenLineColumns: decodeStoredLineExtras(row.custom_fields).hidden,
    lineColumnOrder: resolveLineColumnOrder(decodeStoredLineExtras(row.custom_fields).order, decodeStoredLineExtras(row.custom_fields).columns.map((column) => column.id)),
    organizationId: row.organization_id,
    organizationName: row.organization_name,
    seller: parseStoredSeller(row.seller),
  };
}

function toVersion(row: VersionRow, lines: QuoteLine[], fees: readonly { feeType: string; amount: number }[]): QuoteVersion {
  // Giá trị ô của cột thêm nhanh nằm trong `custom_fields` của phiên bản, theo id dòng (không có cột JSONB ở `quote_lines`).
  const cells = decodeStoredLineExtras(row.custom_fields).values;
  return {
    id: row.id,
    versionNo: row.version_no,
    status: row.status,
    ...(row.price_parts ? { priceParts: row.price_parts } : {}),
    revision: row.revision,
    validUntil: toDateOnly(row.valid_until),
    priceDate: toDateOnly(row.price_date),
    pricedOn: toDateOnly(row.priced_on),
    priceListId: row.price_list_id,
    priceListCode: row.price_list_code,
    priceListName: row.price_list_name,
    priceListStatus: row.price_list_status,
    note: row.note,
    shipping: { amount: num(row.shipping_amount), vatRate: num(row.shipping_vat_rate), cost: num(row.shipping_cost) },
    totals: {
      grossAmount: num(row.gross_amount),
      discountAmount: num(row.discount_amount),
      netAmount: num(row.net_amount),
      shippingAmount: num(row.shipping_amount),
      vatAmount: num(row.vat_amount),
      totalAmount: num(row.total_amount),
      estCost: num(row.est_cost),
      profit: num(row.profit),
      marginPercent: toNumber(row.margin_percent),
      discountPercent: num(row.discount_percent),
    },
    form: toForm(row, fees),
    promotions: row.promotions ?? [],
    requiresApproval: row.requires_approval,
    approvalReasons: row.approval_reasons ?? [],
    submittedAt: toIso(row.submitted_at),
    submittedBy: row.submitted_by,
    approvedAt: toIso(row.approved_at),
    approvedBy: row.approved_by,
    rejectedAt: toIso(row.rejected_at),
    rejectedBy: row.rejected_by,
    decisionReason: row.decision_reason,
    sentAt: toIso(row.sent_at),
    respondedAt: toIso(row.responded_at),
    supersededAt: toIso(row.superseded_at),
    createdAt: toIso(row.created_at) ?? '',
    layoutSnapshot: parseStoredQuoteLayout(row.layout_snapshot, `quote_versions ${row.id}`),
    sellerLogo: row.seller_logo || null,
    lines: lines.map((line) => (cells[line.id] ? { ...line, extraValues: cells[line.id] } : line)),
  };
}

/** Liên kết của báo giá với phiếu Testinghub (migration 0043); chưa liên kết và chưa có lỗi gửi thì rỗng. */
async function readExternalLink(pool: CrmSqlClient, quoteId: string): Promise<QuoteExternalLink | null> {
  const result = await pool.query<{
    external_system: string | null;
    external_id: string | null;
    external_origin: 'ERP' | 'EXTERNAL' | null;
    external_status: string | null;
    external_synced_at: Date | null;
    external_error: string | null;
    external_error_at: Date | null;
  }>(
    `SELECT external_system, external_id, external_origin, external_status, external_synced_at, external_error, external_error_at
       FROM crm_schema.quotes WHERE id = $1`,
    [quoteId],
  );
  const row = result.rows[0];
  if (!row || (!row.external_id && !row.external_error)) return null;
  return {
    system: 'testinghub',
    externalId: row.external_id,
    origin: row.external_origin,
    externalStatus: row.external_status,
    syncedAt: toIso(row.external_synced_at),
    error: row.external_error,
    errorAt: toIso(row.external_error_at),
  };
}

function toLine(row: LineRow, policies: AppliedDiscountPolicy[]): QuoteLine {
  return {
    id: row.id,
    lineNo: row.line_no,
    materialId: row.material_id,
    materialCode: row.material_code,
    materialName: row.material_name,
    unit: row.unit,
    materialKind: row.material_kind,
    category: row.category,
    quantity: num(row.quantity),
    listPrice: num(row.list_price),
    priceSource: row.price_source,
    priceReferenceCode: row.price_reference_code,
    appliedPolicies: policies,
    policyPercent: num(row.policy_percent),
    discountPercent: num(row.discount_percent),
    cappedAt: toNumber(row.capped_at),
    overridden: row.overridden,
    overrideUnitPrice: toNumber(row.override_unit_price),
    overrideDiscountPercent: toNumber(row.override_discount_percent),
    overrideVatRate: toNumber(row.override_vat_rate),
    unitPrice: num(row.unit_price),
    grossAmount: num(row.gross_amount),
    discountAmount: num(row.discount_amount),
    vatRate: num(row.vat_rate),
    lineAmount: num(row.line_amount),
    vatAmount: num(row.vat_amount),
    lineTotal: num(row.line_total),
    estUnitCost: toNumber(row.est_unit_cost),
    estCost: num(row.est_cost),
    margin: toNumber(row.margin),
    availableStock: null,
    plantName: row.plant_name ?? null,
    voltageKv: toNumber(row.voltage_kv ?? null),
    deviceName: row.device_name ?? null,
  };
}
