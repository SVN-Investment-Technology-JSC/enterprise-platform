import type { HrmRequestKind } from '@enterprise-platform/contracts-hrm';
import { HRM_REQUEST_DATE_SQL } from './hrm-chief-fallback.js';
import { HRM_REQUEST_TABLES } from './hrm-procedure-links.js';
import { escapeLike } from './hrm-workflow-filter.js';
import type { DirectScopeShared, HrmApprovalPolicyService, Queryable } from './hrm-approval-policy.js';

/**
 * Số đơn ở bốn tab của màn "Đơn từ cần xử lý", tính MỘT lần ở máy chủ cho mọi loại đơn người dùng xem được:
 *  - `all`: mọi đơn trong phạm vi xem (đơn nhiều khoản tính một lần theo khoản chính, như danh sách; đơn rút/hủy khi đang chờ
 *    bị ẩn, đơn đã duyệt rồi bị hủy phê duyệt vẫn tính);
 *  - `mine` (Chờ tôi duyệt): đơn đang chờ mà người dùng duyệt được ngay (cùng định nghĩa Bàn làm việc: `decidableOnly`),
 *    KHÔNG gồm đơn "tất cả phải duyệt" mà người này đã duyệt phần của mình;
 *  - `processing` (Đang xử lý): đơn đang chờ nhưng chưa tới lượt hoặc không thuộc việc của người dùng (gồm đơn tôi đã duyệt
 *    phần mình, đang chờ người còn lại);
 *  - `done` (Đã xử lý): đơn không còn chờ (đã duyệt, từ chối, hủy phê duyệt...).
 * Mỗi loại đơn là MỘT truy vấn tổng hợp (count FILTER) trên chỉ mục (tenant_id, status).
 */
export interface ApprovalTabCounts {
  all: number;
  mine: number;
  processing: number;
  done: number;
}

export interface ApprovalCountsFilter {
  search?: string;
  department?: string;
  /** Khoảng NGÀY ÁP DỤNG của đơn (YYYY-MM-DD), như bộ lọc "Ngày công". */
  from?: string;
  to?: string;
  /** Bước quy trình hiện tại. */
  currentStep?: string;
}

export interface ApprovalCountsResult extends ApprovalTabCounts {
  byKind: Partial<Record<HrmRequestKind, ApprovalTabCounts>>;
}

/** Loại đơn có màn Duyệt đơn (các loại đã ẩn khỏi giao diện không đếm). */
export const APPROVAL_COUNT_KINDS: readonly HrmRequestKind[] = ['leave', 'ot', 'business_trip', 'correction', 'absence', 'custom'];

const GROUPED_KINDS: readonly HrmRequestKind[] = ['leave', 'ot', 'absence'];

const VI_FROM = 'àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ';
const VI_TO = 'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd';

/** Bỏ dấu tiếng Việt và hạ chữ thường (cùng cách `fold` ở màn hình). */
export function foldVietnamese(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'd').toLowerCase();
}

const foldSql = (expr: string) => `translate(lower(${expr}), '${VI_FROM}', '${VI_TO}')`;

export const emptyTabCounts = (): ApprovalTabCounts => ({ all: 0, mine: 0, processing: 0, done: 0 });

/**
 * Đếm một loại đơn. `ctx` là người gọi; hai bộ lọc phạm vi: phạm vi XEM (như danh sách `forApproval=1`) và phạm vi DUYỆT
 * ĐƯỢC (`decidableOnly`). Trả đủ bốn số; bộ lọc chỉ gồm những gì màn hình áp lên số ở tab (tìm kiếm, phòng ban, ngày công,
 * bước duyệt), không gồm tab / loại đơn / trạng thái đang chọn.
 */
export async function countApprovalTabs(
  approvals: Pick<HrmApprovalPolicyService, 'listFilter'>,
  ctx: { pool: Queryable; tenantId: string; principal: { userId: string; permissions?: readonly string[] } },
  kind: HrmRequestKind,
  filter: ApprovalCountsFilter,
  shared: DirectScopeShared = {},
): Promise<ApprovalTabCounts> {
  const table = HRM_REQUEST_TABLES[kind];
  const params: unknown[] = [ctx.tenantId];
  const next = () => params.length + 1;
  const view = await approvals.listFilter(ctx, kind, 'r', next());
  params.push(...view.params);
  const decidable = await approvals.listFilter(ctx, kind, 'r', next(), { decidableOnly: true, shared });
  params.push(...decidable.params);
  const where: string[] = ['r.tenant_id = $1', `(${view.sql})`];
  if (GROUPED_KINDS.includes(kind)) where.push('(r.group_id IS NULL OR r.group_id = r.id)');
  where.push(
    `(r.status <> 'CANCELLED' OR EXISTS (SELECT 1 FROM hrm_schema.request_reversals rv WHERE rv.tenant_id = r.tenant_id AND rv.request_id = r.id))`,
  );
  const needsDirectory = Boolean(filter.search?.trim() || filter.department?.trim());
  if (filter.department?.trim()) {
    params.push(filter.department.trim().slice(0, 200));
    where.push(`ed.department_name = $${params.length}`);
  }
  if (filter.from) {
    params.push(filter.from);
    where.push(`GREATEST(${HRM_REQUEST_DATE_SQL}, COALESCE(left(to_jsonb(r)->>'to_date', 10), ${HRM_REQUEST_DATE_SQL})) >= $${params.length}`);
  }
  if (filter.to) {
    params.push(filter.to);
    where.push(`${HRM_REQUEST_DATE_SQL} <= $${params.length}`);
  }
  if (filter.currentStep?.trim()) {
    params.push(filter.currentStep.trim().slice(0, 200));
    where.push(`lower(COALESCE(r.current_step_name, '')) = lower($${params.length})`);
  }
  const needle = foldVietnamese(filter.search?.trim().slice(0, 200) ?? '');
  if (needle) {
    params.push(`%${escapeLike(needle)}%`);
    const haystack = [
      'ed.full_name',
      'ed.employee_code',
      'ed.department_name',
      'r.id::text',
      `to_jsonb(r)->>'reason'`,
      `to_jsonb(r)->>'description'`,
    ]
      .map((expr) => `COALESCE(${expr}, '')`)
      .join(` || ' ' || `);
    where.push(`${foldSql(`(${haystack})`)} LIKE $${params.length}`);
  }
  const pending = `r.status IN ('PENDING','PEER_CONFIRMED')`;
  const row = (
    await ctx.pool.query(
      `SELECT count(*)::int AS all_count,
              (count(*) FILTER (WHERE ${pending} AND (${decidable.sql})))::int AS mine,
              (count(*) FILTER (WHERE ${pending} AND NOT (${decidable.sql})))::int AS processing,
              (count(*) FILTER (WHERE NOT (${pending})))::int AS done
         FROM hrm_schema.${table} r
         ${needsDirectory ? 'LEFT JOIN hrm_schema.employee_directory ed ON ed.employee_id = r.employee_id' : ''}
        WHERE ${where.join(' AND ')}`,
      params,
    )
  ).rows[0] as { all_count: number; mine: number; processing: number; done: number } | undefined;
  return {
    all: Number(row?.all_count ?? 0),
    mine: Number(row?.mine ?? 0),
    processing: Number(row?.processing ?? 0),
    done: Number(row?.done ?? 0),
  };
}

/** Đếm mọi loại `kinds` song song và cộng gộp; loại nào lỗi thì tính 0 (không làm hỏng các tab còn lại). */
export async function countApprovalTabsFor(
  approvals: Pick<HrmApprovalPolicyService, 'listFilter'>,
  ctx: { pool: Queryable; tenantId: string; principal: { userId: string; permissions?: readonly string[] } },
  kinds: readonly HrmRequestKind[],
  filter: ApprovalCountsFilter,
): Promise<ApprovalCountsResult> {
  const shared: DirectScopeShared = {};
  const entries = await Promise.all(
    kinds.map(async (kind) => {
      try {
        return [kind, await countApprovalTabs(approvals, ctx, kind, filter, shared)] as const;
      } catch (error) {
        console.warn(`[HrmApprovalCounts] Không đếm được loại ${kind}:`, (error as Error)?.message ?? error);
        return [kind, emptyTabCounts()] as const;
      }
    }),
  );
  const total = emptyTabCounts();
  const byKind: ApprovalCountsResult['byKind'] = {};
  for (const [kind, counts] of entries) {
    byKind[kind] = counts;
    total.all += counts.all;
    total.mine += counts.mine;
    total.processing += counts.processing;
    total.done += counts.done;
  }
  return { ...total, byKind };
}
