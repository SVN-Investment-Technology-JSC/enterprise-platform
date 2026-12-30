import { ORG_ATTRIBUTE_PREFIX, type ApprovalFlow, type ApprovalFlowKind } from '@enterprise-platform/contracts-crm';
import { NO_VALUE_CODE, orgAttributeCode } from '../domain/approval-flow-compile.js';
import { computeBusinessPlan, costTreatmentOf, meetsMinMargin } from '../domain/business-plan.js';
import type { OrganizationDirectory } from '../application/organization-scope.port.js';
import type { StartProcedureInstance } from '../application/quote-store.port.js';
import type { CrmDatabase } from './crm.database.js';
import { APPROVAL_FLOW_KEY_PREFIX } from './postgres-approval-flow.store.js';
import { CRM_BUSINESS_PLAN_SOURCE_TYPE, PostgresBusinessPlanStore } from './postgres-business-plan.store.js';
import { CRM_QUOTE_SOURCE_TYPE } from './postgres-quote.store.js';
import { toNumber } from './sql-helpers.js';

type AttributeValues = NonNullable<StartProcedureInstance['attributeValues']>;

const FREE_LINE_LIKE = '00000000-0000-4000-8000-%';

const money = (value: number): { type: 'money'; value: number } => ({ type: 'money', value: Math.max(0, Math.round(value)) });
const number = (value: number): { type: 'number'; value: number } => ({ type: 'number', value: Math.round(value * 10000) / 10000 });
const flag = (value: boolean): { type: 'boolean'; value: boolean } => ({ type: 'boolean', value });
const choice = (value: string | null | undefined): { type: 'select'; value: string } | undefined =>
  value ? { type: 'select', value: String(value) } : undefined;
/** Trường danh sách có thể chưa có giá trị: gửi "chưa có" để điều kiện "không thuộc" vẫn đúng. */
const choiceOrNone = (value: string | null | undefined): { type: 'select'; value: string } => ({ type: 'select', value: value ? String(value) : NO_VALUE_CODE });

/** Đặt giá trị vào khoá `process:<mã>`; bỏ qua giá trị rỗng để Quy trình coi là "chưa có" (rơi vào nhánh còn lại). */
function put(target: Record<string, { type: string; value: unknown }>, code: string, value: { type: string; value: unknown } | undefined): void {
  if (value !== undefined) target[`process:${code}`] = value;
}

/** Kiểu luồng của một nguồn phiên Quy trình; nguồn khác không dùng luồng duyệt. */
export const CRM_CONTRACT_APPROVAL_SOURCE_TYPE = 'crm_contract_approval';
export const CRM_ORDER_APPROVAL_SOURCE_TYPE = 'crm_order_approval';

export function approvalFlowKindOfSource(sourceType: string): ApprovalFlowKind | undefined {
  if (sourceType === CRM_QUOTE_SOURCE_TYPE) return 'QUOTE';
  if (sourceType === 'crm_order_credit') return 'ORDER_CREDIT';
  if (sourceType === CRM_BUSINESS_PLAN_SOURCE_TYPE) return 'BUSINESS_PLAN';
  if (sourceType === CRM_CONTRACT_APPROVAL_SOURCE_TYPE) return 'CONTRACT';
  if (sourceType === CRM_ORDER_APPROVAL_SOURCE_TYPE) return 'ORDER';
  return undefined;
}

/** Số nút tổ chức gửi sang mỗi lần (đủ cho sơ đồ cỡ lớn; Quy trình chỉ giữ nút mà điều kiện dùng tới). */
const ORG_NODES_MAX = 3000;

/** Mỗi nút tổ chức một thuộc tính 0/1: người thuộc nút (chức danh giữ, đơn vị và đơn vị cha) là 1, còn lại 0. */
function putMembership(
  target: Record<string, { type: string; value: unknown }>,
  fieldCode: string,
  userId: string | null,
  structure: { units: readonly { id: string }[]; positions: readonly { id: string }[]; memberNodes: ReadonlyMap<string, readonly string[]> },
): void {
  if (!userId || !(fieldCode in ORG_ATTRIBUTE_PREFIX)) return;
  const held = new Set(structure.memberNodes.get(userId) ?? []);
  const nodes = [...structure.units.map((unit) => unit.id), ...structure.positions.map((position) => position.id)].slice(0, ORG_NODES_MAX);
  for (const node of nodes) target[`process:${orgAttributeCode(fieldCode, node)}`] = { type: 'number', value: held.has(node) ? 1 : 0 };
}

/**
 * Giá trị các trường điều kiện của luồng duyệt, đọc từ dữ liệu đang lưu lúc tạo hồ sơ (báo giá, PAKD hoặc yêu cầu duyệt hạn
 * mức đã khoá sửa nên cho cùng kết quả khi thử lại). Mã trường khớp `APPROVAL_FLOW_FIELDS`; Quy trình chỉ giữ giá trị
 * mà điều kiện nào đó dùng tới.
 */
export async function loadApprovalFlowAttributes(
  database: CrmDatabase,
  tenantId: string,
  kind: ApprovalFlowKind,
  sourceId: string,
  organization?: Pick<OrganizationDirectory, 'structure'>,
): Promise<AttributeValues> {
  const pool = await database.pool(tenantId);
  const values: Record<string, { type: string; value: unknown }> = {};
  // Hợp đồng, đơn bán: `sourceId` của liên kết là id lần trình duyệt; đối tượng nằm ở `object_approvals`.
  if (kind === 'CONTRACT' || kind === 'ORDER') {
    const approval = (await pool.query<{ object_id: string }>(`SELECT object_id FROM crm_schema.object_approvals WHERE id = $1`, [sourceId])).rows[0];
    if (!approval) return {};
    sourceId = approval.object_id;
  }
  let ownerUserId: string | null = null;
  let creatorUserId: string | null = null;
  if (kind === 'QUOTE') {
    const row = (
      await pool.query<{
        quote_id: string;
        version_no: number;
        gross_amount: string;
        discount_amount: string;
        est_cost: string;
        owner_user_id: string;
        created_by: string | null;
        group_id: string | null;
        quote_type_id: string | null;
        total_amount: string;
        net_amount: string;
        shipping_amount: string;
        margin_percent: string | null;
        discount_percent: string;
        has_reasons: boolean;
        max_line_discount: string | null;
        any_overridden: boolean | null;
        any_free: boolean | null;
        any_cost_unknown: boolean | null;
      }>(
        `SELECT v.quote_id, v.version_no, v.gross_amount, v.discount_amount, v.est_cost,
                q.owner_user_id, q.created_by, c.group_id, v.quote_type_id, v.total_amount, v.net_amount, v.shipping_amount, v.margin_percent, v.discount_percent,
                (jsonb_array_length(COALESCE(v.approval_reasons, '[]'::jsonb)) > 0) AS has_reasons,
                (SELECT max(l.discount_percent) FROM crm_schema.quote_lines l WHERE l.version_id = v.id) AS max_line_discount,
                (SELECT bool_or(l.overridden) FROM crm_schema.quote_lines l WHERE l.version_id = v.id) AS any_overridden,
                (SELECT bool_or(l.material_id::text LIKE $2) FROM crm_schema.quote_lines l WHERE l.version_id = v.id) AS any_free,
                (SELECT bool_or(l.material_kind <> 'SERVICE' AND l.est_unit_cost IS NULL)
                   FROM crm_schema.quote_lines l WHERE l.version_id = v.id) AS any_cost_unknown
           FROM crm_schema.quote_versions v
           JOIN crm_schema.quotes q ON q.id = v.quote_id
           JOIN crm_schema.customers c ON c.id = q.customer_id
          WHERE v.id = $1`,
        [sourceId, FREE_LINE_LIKE],
      )
    ).rows[0];
    if (!row) return {};
    ownerUserId = row.owner_user_id;
    creatorUserId = row.created_by ?? row.owner_user_id;
    put(values, 'tong_gia_tri', money(Number(row.total_amount)));
    // Chưa VAT = tiền hàng sau chiết khấu + phí vận chuyển thu của khách: đúng phần doanh thu mà biên lợi nhuận tính trên.
    put(values, 'gia_tri_chua_vat', money(Number(row.net_amount) + Number(row.shipping_amount)));
    const margin = toNumber(row.margin_percent);
    put(values, 'bien_loi_nhuan', margin === null ? undefined : number(margin));
    put(values, 'chiet_khau_binh_quan', number(Number(row.discount_percent)));
    const maxLine = toNumber(row.max_line_discount);
    put(values, 'chiet_khau_dong_cao_nhat', maxLine === null ? undefined : number(maxLine));
    put(values, 'loai_bao_gia', choiceOrNone(row.quote_type_id));
    put(values, 'nhom_khach_hang', choiceOrNone(row.group_id));
    put(values, 'co_dong_tu_do', flag(row.any_free === true));
    put(values, 'co_ghi_de_gia', flag(row.any_overridden === true));
    put(values, 'thieu_gia_von', flag(row.any_cost_unknown === true));
    put(values, 'vuot_nguong_chinh_sach', flag(row.has_reasons === true));
    // PAKD: của phiên bản này; chưa lập thì giữ chi phí của PAKD đã duyệt gần nhất, tính như lúc gửi duyệt báo giá.
    const plans = new PostgresBusinessPlanStore(database);
    const process = await plans.processSettings(tenantId);
    const plan =
      process.mode === 'OFF'
        ? undefined
        : ((await plans.findByVersion(tenantId, row.quote_id, row.version_no)) ??
          (await plans.latestApproved(tenantId, row.quote_id, row.version_no)));
    put(values, 'co_pakd', flag(!!plan));
    if (plan) {
      const figures = computeBusinessPlan(
        {
          grossAmount: Number(row.gross_amount),
          quoteDiscountAmount: Number(row.discount_amount),
          revenue: Number(row.net_amount) + Number(row.shipping_amount),
          goodsCost: Number(row.est_cost),
          costMissing: row.any_cost_unknown === true,
        },
        plan.lines,
        process.costKinds,
      );
      const meets = meetsMinMargin(figures.marginPercent, process.minMarginPercent, figures.totalCost);
      put(values, 'ty_suat_pakd', figures.marginPercent === null ? undefined : number(figures.marginPercent));
      put(values, 'pakd_dat_toi_thieu', meets === null ? undefined : flag(meets));
    }
  } else if (kind === 'BUSINESS_PLAN') {
    // `sourceId` là id vòng duyệt: số liệu lấy từ bản chụp của vòng, dòng chi phí từ PAKD đang khoá.
    const row = (
      await pool.query<{
        plan_id: string;
        owner_user_id: string;
        created_by: string | null;
        group_id: string | null;
        quote_type_id: string | null;
        revenue: string;
        profit: string;
        margin_percent: string | null;
        discount_percent: string;
        extra_cost_total: string;
        any_cost_unknown: boolean | null;
      }>(
        `SELECT r.plan_id, q.owner_user_id, p.created_by, c.group_id, v.quote_type_id, r.revenue, r.profit, r.margin_percent,
                r.discount_percent, r.extra_cost_total,
                (SELECT bool_or(l.material_kind <> 'SERVICE' AND l.est_unit_cost IS NULL)
                   FROM crm_schema.quote_lines l WHERE l.version_id = v.id) AS any_cost_unknown
           FROM crm_schema.business_plan_rounds r
           JOIN crm_schema.business_plans p ON p.id = r.plan_id
           JOIN crm_schema.quote_versions v ON v.id = p.quote_version_id
           JOIN crm_schema.quotes q ON q.id = r.quote_id
           JOIN crm_schema.customers c ON c.id = q.customer_id
          WHERE r.id = $1`,
        [sourceId],
      )
    ).rows[0];
    if (!row) return {};
    ownerUserId = row.owner_user_id;
    creatorUserId = row.created_by ?? row.owner_user_id;
    const process = await new PostgresBusinessPlanStore(database).processSettings(tenantId);
    const lines = (
      await pool.query<{ kind: string; amount: string }>(`SELECT kind, amount FROM crm_schema.business_plan_lines WHERE plan_id = $1`, [
        row.plan_id,
      ])
    ).rows;
    const external = lines
      .filter((line) => costTreatmentOf(process.costKinds, line.kind) === 'EXTERNAL')
      .reduce((total, line) => total + Math.round(Number(line.amount)), 0);
    const revenue = Number(row.revenue);
    const costMissing = row.any_cost_unknown === true;
    const margin = costMissing ? null : toNumber(row.margin_percent);
    const meets = meetsMinMargin(margin, process.minMarginPercent, revenue - Number(row.profit));
    put(values, 'doanh_thu', money(revenue));
    // Kiểu `number` vì lợi nhuận có thể âm.
    put(values, 'loi_nhuan', number(Number(row.profit)));
    put(values, 'ty_suat_pakd', margin === null ? undefined : number(margin));
    put(values, 'pakd_dat_toi_thieu', meets === null ? undefined : flag(meets));
    put(values, 'tong_chi_phi_pakd', money(Number(row.extra_cost_total)));
    put(values, 'chi_phi_doi_ngoai', money(external));
    put(values, 'ty_le_doi_ngoai', revenue > 0 ? number((external / revenue) * 100) : undefined);
    put(values, 'ty_le_chiet_khau', number(Number(row.discount_percent)));
    put(values, 'thieu_gia_von', flag(costMissing));
    put(values, 'loai_bao_gia', choiceOrNone(row.quote_type_id));
    put(values, 'nhom_khach_hang', choiceOrNone(row.group_id));
  } else if (kind === 'CONTRACT') {
    const row = (
      await pool.query<{
        owner_user_id: string;
        created_by: string | null;
        group_id: string | null;
        type: string;
        value: string;
        quote_id: string | null;
        terms: string;
        days: number | null;
      }>(
        `SELECT k.owner_user_id, k.created_by, c.group_id, k.type, k.value, k.quote_id,
                (SELECT count(*) FROM crm_schema.contract_payment_terms t WHERE t.contract_id = k.id)::text AS terms,
                CASE WHEN k.valid_to IS NULL THEN NULL ELSE (k.valid_to - k.valid_from) END AS days
           FROM crm_schema.contracts k JOIN crm_schema.customers c ON c.id = k.customer_id
          WHERE k.id = $1`,
        [sourceId],
      )
    ).rows[0];
    if (!row) return {};
    ownerUserId = row.owner_user_id;
    creatorUserId = row.created_by ?? row.owner_user_id;
    put(values, 'gia_tri_hop_dong', money(Number(row.value)));
    put(values, 'loai_hop_dong', choiceOrNone(row.type));
    put(values, 'nhom_khach_hang', choiceOrNone(row.group_id));
    put(values, 'so_dot_thanh_toan', number(Number(row.terms)));
    put(values, 'thoi_han_ngay', row.days === null ? undefined : number(Number(row.days)));
    put(values, 'co_bao_gia_nguon', flag(row.quote_id !== null));
  } else if (kind === 'ORDER') {
    const row = (
      await pool.query<{
        owner_user_id: string;
        created_by: string | null;
        group_id: string | null;
        source: string;
        total_amount: string;
        net_amount: string;
        shipping_amount: string;
        credit_limit: string | null;
        balance: string;
      }>(
        `SELECT o.owner_user_id, o.created_by, c.group_id, o.source, o.total_amount, o.net_amount, o.shipping_amount, c.credit_limit,
                (SELECT COALESCE(sum(e.amount), 0) FROM crm_schema.receivable_entries e WHERE e.customer_id = c.id)::text AS balance
           FROM crm_schema.sales_orders o JOIN crm_schema.customers c ON c.id = o.customer_id
          WHERE o.id = $1`,
        [sourceId],
      )
    ).rows[0];
    if (!row) return {};
    ownerUserId = row.owner_user_id;
    creatorUserId = row.created_by ?? row.owner_user_id;
    const total = Number(row.total_amount);
    const balance = Number(row.balance);
    put(values, 'gia_tri_don', money(total));
    put(values, 'gia_tri_don_chua_vat', money(Number(row.net_amount) + Number(row.shipping_amount)));
    put(values, 'nguon_don', choiceOrNone(row.source));
    put(values, 'nhom_khach_hang', choiceOrNone(row.group_id));
    put(values, 'cong_no_hien_tai', money(balance));
    put(values, 'vuot_han_muc', flag(row.credit_limit !== null && balance + total > Number(row.credit_limit)));
  } else if (kind === 'ORDER_CREDIT') {
    const row = (
      await pool.query<{
        owner_user_id: string;
        created_by: string | null;
        group_id: string | null;
        order_amount: string;
        balance: string;
        credit_limit: string;
      }>(
        `SELECT o.owner_user_id, o.created_by, c.group_id, r.order_amount, r.balance, r.credit_limit
           FROM crm_schema.order_credit_requests r
           JOIN crm_schema.sales_orders o ON o.id = r.order_id
           JOIN crm_schema.customers c ON c.id = r.customer_id
          WHERE r.id = $1`,
        [sourceId],
      )
    ).rows[0];
    if (!row) return {};
    ownerUserId = row.owner_user_id;
    creatorUserId = row.created_by ?? row.owner_user_id;
    const orderAmount = Number(row.order_amount);
    const balance = Number(row.balance);
    const limit = Number(row.credit_limit);
    put(values, 'gia_tri_don', money(orderAmount));
    put(values, 'cong_no_hien_tai', money(balance));
    put(values, 'han_muc_cong_no', money(limit));
    put(values, 'so_tien_vuot_han_muc', money(balance + orderAmount - limit));
    put(values, 'nhom_khach_hang', choiceOrNone(row.group_id));
  }
  put(values, 'nguoi_phu_trach', choice(ownerUserId));
  put(values, 'nguoi_tao', choice(creatorUserId));
  if (organization) {
    try {
      const structure = await organization.structure(tenantId);
      putMembership(values, 'nguoi_tao_thuoc', creatorUserId, structure);
      putMembership(values, 'nguoi_phu_trach_thuoc', ownerUserId, structure);
    } catch {
      // Không đọc được sơ đồ tổ chức: bỏ các trường theo đơn vị, chức danh; điều kiện đó rơi vào nhánh còn lại.
    }
  }
  return values;
}

/** Luồng đã sinh ra định nghĩa `definitionId` (bản hiện hành hoặc bản trước); người theo dõi lấy ở đây. */
export async function findApprovalFlowByDefinition(
  database: CrmDatabase,
  tenantId: string,
  definitionId: string,
): Promise<Pick<ApprovalFlow, 'id' | 'followerUserIds'> | undefined> {
  const pool = await database.pool(tenantId);
  const row = (
    await pool.query<{ value: Partial<ApprovalFlow> }>(
      `SELECT value FROM crm_schema.settings
        WHERE key LIKE $1 AND (value->>'definitionId' = $2 OR (value->'previousDefinitionIds') ? $2)
        LIMIT 1`,
      [`${APPROVAL_FLOW_KEY_PREFIX}%`, definitionId],
    )
  ).rows[0]?.value;
  if (!row?.id) return undefined;
  return { id: row.id, followerUserIds: Array.isArray(row.followerUserIds) ? row.followerUserIds : [] };
}
