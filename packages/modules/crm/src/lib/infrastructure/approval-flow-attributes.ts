import type { ApprovalFlow, ApprovalFlowKind } from '@enterprise-platform/contracts-crm';
import type { OrganizationDirectory } from '../application/organization-scope.port.js';
import type { StartProcedureInstance } from '../application/quote-store.port.js';
import type { CrmDatabase } from './crm.database.js';
import { APPROVAL_FLOW_KEY_PREFIX } from './postgres-approval-flow.store.js';
import { CRM_QUOTE_SOURCE_TYPE } from './postgres-quote.store.js';
import { toNumber } from './sql-helpers.js';

type AttributeValues = NonNullable<StartProcedureInstance['attributeValues']>;

const FREE_LINE_LIKE = '00000000-0000-4000-8000-%';

const money = (value: number): { type: 'money'; value: number } => ({ type: 'money', value: Math.max(0, Math.round(value)) });
const number = (value: number): { type: 'number'; value: number } => ({ type: 'number', value: Math.round(value * 10000) / 10000 });
const flag = (value: boolean): { type: 'boolean'; value: boolean } => ({ type: 'boolean', value });
const choice = (value: string | null | undefined): { type: 'select'; value: string } | undefined =>
  value ? { type: 'select', value: String(value) } : undefined;

/** Đặt giá trị vào khoá `process:<mã>`; bỏ qua giá trị rỗng để Quy trình coi là "chưa có" (rơi vào nhánh còn lại). */
function put(target: Record<string, { type: string; value: unknown }>, code: string, value: { type: string; value: unknown } | undefined): void {
  if (value !== undefined) target[`process:${code}`] = value;
}

/** Kiểu luồng của một nguồn phiên Quy trình; nguồn khác không dùng luồng duyệt. */
export function approvalFlowKindOfSource(sourceType: string): ApprovalFlowKind | undefined {
  if (sourceType === CRM_QUOTE_SOURCE_TYPE) return 'QUOTE';
  if (sourceType === 'crm_order_credit') return 'ORDER_CREDIT';
  return undefined;
}

/**
 * Giá trị các trường điều kiện của luồng duyệt, đọc từ dữ liệu đang lưu lúc tạo hồ sơ (báo giá hoặc yêu cầu duyệt hạn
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
  let ownerUserId: string | null = null;
  if (kind === 'QUOTE') {
    const row = (
      await pool.query<{
        owner_user_id: string;
        group_id: string | null;
        quote_type_id: string | null;
        total_amount: string;
        margin_percent: string | null;
        discount_percent: string;
        has_reasons: boolean;
        max_line_discount: string | null;
        any_overridden: boolean | null;
        any_free: boolean | null;
        any_cost_unknown: boolean | null;
      }>(
        `SELECT q.owner_user_id, c.group_id, v.quote_type_id, v.total_amount, v.margin_percent, v.discount_percent,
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
    put(values, 'tong_gia_tri', money(Number(row.total_amount)));
    const margin = toNumber(row.margin_percent);
    put(values, 'bien_loi_nhuan', margin === null ? undefined : number(margin));
    put(values, 'chiet_khau_binh_quan', number(Number(row.discount_percent)));
    const maxLine = toNumber(row.max_line_discount);
    put(values, 'chiet_khau_dong_cao_nhat', maxLine === null ? undefined : number(maxLine));
    put(values, 'loai_bao_gia', choice(row.quote_type_id));
    put(values, 'nhom_khach_hang', choice(row.group_id));
    put(values, 'co_dong_tu_do', flag(row.any_free === true));
    put(values, 'co_ghi_de_gia', flag(row.any_overridden === true));
    put(values, 'thieu_gia_von', flag(row.any_cost_unknown === true));
    put(values, 'vuot_nguong_chinh_sach', flag(row.has_reasons === true));
  } else {
    const row = (
      await pool.query<{
        owner_user_id: string;
        group_id: string | null;
        order_amount: string;
        balance: string;
        credit_limit: string;
      }>(
        `SELECT o.owner_user_id, c.group_id, r.order_amount, r.balance, r.credit_limit
           FROM crm_schema.order_credit_requests r
           JOIN crm_schema.sales_orders o ON o.id = r.order_id
           JOIN crm_schema.customers c ON c.id = r.customer_id
          WHERE r.id = $1`,
        [sourceId],
      )
    ).rows[0];
    if (!row) return {};
    ownerUserId = row.owner_user_id;
    const orderAmount = Number(row.order_amount);
    const balance = Number(row.balance);
    const limit = Number(row.credit_limit);
    put(values, 'gia_tri_don', money(orderAmount));
    put(values, 'cong_no_hien_tai', money(balance));
    put(values, 'han_muc_cong_no', money(limit));
    put(values, 'so_tien_vuot_han_muc', money(balance + orderAmount - limit));
    put(values, 'nhom_khach_hang', choice(row.group_id));
  }
  put(values, 'nguoi_phu_trach', choice(ownerUserId));
  if (ownerUserId && organization) {
    try {
      put(values, 'don_vi_nguoi_phu_trach', choice((await organization.structure(tenantId)).memberUnits.get(ownerUserId)));
    } catch {
      // Không đọc được sơ đồ tổ chức: bỏ trường này, điều kiện theo đơn vị rơi vào nhánh còn lại.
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
