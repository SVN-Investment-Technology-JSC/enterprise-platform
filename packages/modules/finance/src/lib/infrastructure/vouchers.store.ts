import {
  FINANCE_KIND_ROUTES,
  FINANCE_VOUCHER_DRAFT_LIKE_STATUSES,
  FINANCE_VOUCHER_KINDS,
  FINANCE_VOUCHER_SORT_KEYS,
  FINANCE_VOUCHER_STATUSES,
  financeDisplayStatusTotals,
  financeIncludedTax,
  financeMissingFields,
  financePeriodOf,
  formatFinanceDraftCode,
  formatFinanceOfficialCode,
  type FinanceAccountType,
  type FinanceAllocation,
  type FinanceMyTaskGroup,
  type FinanceMyTaskItem,
  type FinanceMyTasks,
  type FinanceRequiredField,
  type FinanceVoucherSortKey,
  type FinanceProjectVoucher,
  type FinanceProjectTotals,
  type FinanceProjectVoucherList,
  type FinanceProjectWorkItemTotals,
  type FinanceRelatedProject,
  type FinanceVoucherAttachment,
  type FinanceVoucherDuplicate,
  type FinanceVoucherEvent,
  type FinanceVoucherEventAction,
  type FinanceVoucherInvoice,
  type FinanceVoucherKind,
  type FinanceVoucherList,
  type FinanceVoucherListQuery,
  type FinanceVoucherStatus,
  type FinanceVoucherSummary,
} from '@enterprise-platform/contracts-finance';
import type { QueryResultRow } from 'pg';
import { approvableKinds, canCreate, canDeleteVoucher, canReadAll, canReverse, type FinanceActor } from '../domain/finance.access.js';
import { conflict, forbidden, invalid, notFound } from '../domain/finance.error.js';
import { FINANCE_SYSTEM_ACTOR_ID, externalSourceCreatorName } from '../domain/procedure-attributes.js';
import { isValidDate, type NormalizedVoucher } from '../domain/voucher.rules.js';
import { notificationFacts, notifyApprovalRequested } from './finance-notification-events.js';
import { dateOnly, iso, num, optStr, type Db } from './finance.database.js';
import { assertSubmittable } from './voucher-submit-check.js';

export type Row = QueryResultRow & Record<string, unknown>;

export const VOUCHER_SELECT = `
  SELECT v.*, r.name AS reason_name, a.name AS account_name, d.name AS dest_account_name,
         g.name AS group_name, src.instance_code AS source_instance_code,
         src.source_module AS source_module_ref, src.snapshot->>'requestedByName' AS source_requested_by_name,
         a.account_type AS account_type_ref, r.require_project AS reason_require_project
    FROM finance_schema.vouchers v
    LEFT JOIN finance_schema.reasons r ON r.id = v.reason_id
    LEFT JOIN finance_schema.accounts a ON a.id = v.account_id
    LEFT JOIN finance_schema.accounts d ON d.id = v.dest_account_id
    LEFT JOIN finance_schema.counterparty_groups g ON g.id = v.counterparty_group_id
    LEFT JOIN finance_schema.voucher_sources src ON src.voucher_id = v.id`;

/** Mã phân hệ nguồn ngoài Quy trình của dòng đọc bằng `VOUCHER_SELECT` (hoặc có cột `source_module_ref`); null nếu không có. */
export function externalSourceModuleOf(row: Row): string | null {
  const sourceModule = optStr(row.source_module_ref);
  return sourceModule && sourceModule !== 'procedure-engine' ? sourceModule : null;
}

/**
 * Điều kiện SQL "người xem là người lập" (`?` là id người xem) cho bộ lọc phạm vi xem và "Phiếu của tôi". Phiếu có nguồn ngoài Quy
 * trình (CRM) không tính theo người lập: phiếu mới do hệ thống lập; phiếu cũ ghi người thu bên CRM là người lập, người đó theo dõi
 * ở CRM chứ không được thấy phiếu trong Tài chính nhờ quy tắc này.
 */
export const OWNER_SQL = `(v.created_by = ? AND NOT EXISTS (SELECT 1 FROM finance_schema.voucher_sources xs WHERE xs.voucher_id = v.id AND xs.source_module <> 'procedure-engine'))`;

/** "Người lập" hiển thị ở danh sách, sổ, dự án: phiếu nguồn CRM (kể cả phiếu cũ) là "Tự động từ CRM". */
export const CREATED_BY_NAME_SQL = `COALESCE((SELECT '${externalSourceCreatorName('crm')}'::text FROM finance_schema.voucher_sources xs
  WHERE xs.voucher_id = v.id AND xs.source_module = 'crm'), v.created_by_name)`;

/** Hạch toán lưu trên dòng phiếu; null khi chưa hạch toán. */
export function mapAllocation(row: Row): FinanceAllocation | null {
  if (!row.alloc_type) return null;
  // Hạch toán chỉ ở cấp dự án. Phiếu cũ hạch toán cho công việc vẫn giữ cột công việc trong CSDL, nhưng đọc ra như hạch toán cho dự án
  // chứa công việc đó: màn hình và tổng của dự án không còn phân theo công việc.
  return {
    type: 'PROJECT',
    projectId: String(row.alloc_project_id),
    projectCode: String(row.alloc_project_code ?? ''),
    projectName: String(row.alloc_project_name ?? ''),
    workItemId: null,
    workItemCode: null,
    workItemTitle: null,
  };
}

export function mapSummary(row: Row): FinanceVoucherSummary {
  // Phiếu nguồn ngoài Quy trình: "Người lập" là hệ thống, người thu bên nguồn là người đề nghị (phiếu cũ: người lập cũ).
  const external = externalSourceModuleOf(row);
  return {
    id: String(row.id),
    kind: row.kind as FinanceVoucherKind,
    code: String(row.code),
    voucherDate: dateOnly(row.voucher_date),
    postingDate: dateOnly(row.posting_date),
    content: String(row.content),
    reasonId: optStr(row.reason_id),
    reasonName: optStr(row.reason_name),
    accountId: optStr(row.account_id),
    accountName: optStr(row.account_name),
    destAccountId: optStr(row.dest_account_id),
    destAccountName: optStr(row.dest_account_name),
    counterpartyGroupName: optStr(row.group_name),
    counterpartyName: optStr(row.counterparty_name),
    totalAmount: num(row.total_amount),
    status: row.status as FinanceVoucherStatus,
    createdBy: external ? FINANCE_SYSTEM_ACTOR_ID : String(row.created_by),
    createdByName: external ? externalSourceCreatorName(external) : optStr(row.created_by_name),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    submittedAt: row.submitted_at ? iso(row.submitted_at) : null,
    decidedAt: row.decided_at ? iso(row.decided_at) : null,
    approvalMode: row.approval_mode as FinanceVoucherSummary['approvalMode'],
    allocation: mapAllocation(row),
    draftCode: optStr(row.draft_code),
    officialCode: optStr(row.official_code),
    sourceCode: optStr(row.source_instance_code),
    ...(external
      ? { requestedByName: optStr(row.source_requested_by_name) ?? (String(row.created_by) === FINANCE_SYSTEM_ACTOR_ID ? null : optStr(row.created_by_name)) }
      : {}),
  };
}

/**
 * Trường bắt buộc còn thiếu của phiếu đã lưu (dòng đọc bằng `VOUCHER_SELECT`), theo đúng luật chung `financeMissingFields`. Chỉ tính
 * cho phiếu chưa ghi sổ; phiếu đã duyệt/huỷ trả rỗng (phiếu cũ thiếu người nhận không bị cảnh báo lại).
 */
export function voucherMissingFields(row: Row, requireAllocation: boolean): FinanceRequiredField[] {
  if (!FINANCE_VOUCHER_DRAFT_LIKE_STATUSES.includes(row.status as FinanceVoucherStatus)) return [];
  return financeMissingFields({
    kind: row.kind as FinanceVoucherKind,
    voucherDate: row.voucher_date ? dateOnly(row.voucher_date) : null,
    postingDate: row.posting_date ? dateOnly(row.posting_date) : null,
    content: optStr(row.content),
    totalAmount: num(row.total_amount),
    reasonId: optStr(row.reason_id),
    accountId: optStr(row.account_id),
    accountType: optStr(row.account_type_ref) as FinanceAccountType | null,
    counterpartyGroupId: optStr(row.counterparty_group_id),
    counterpartyName: optStr(row.counterparty_name),
    counterpartyAccountNo: optStr(row.counterparty_account_no),
    counterpartyBank: optStr(row.counterparty_bank),
    hasAllocation: Boolean(row.alloc_type),
    allocationRequired: requireAllocation || Boolean(row.reason_require_project),
  });
}

/** Biểu thức sắp xếp theo từng cột được phép; mã lạ bị từ chối nên không chuỗi nào của người dùng lọt vào SQL. */
const SORT_SQL: Readonly<Record<FinanceVoucherSortKey, string>> = {
  code: 'v.code',
  'voucher-date': 'v.voucher_date',
  content: 'v.content',
  reason: 'r.name',
  account: 'a.name',
  counterparty: 'g.name',
  person: 'v.counterparty_name',
  allocation: 'v.alloc_project_code',
  amount: 'v.total_amount',
  // Hai trạng thái hiển thị: Nháp (chưa ghi sổ) đứng trước Đã duyệt khi tăng dần.
  status: `(v.status = 'APPROVED')`,
  'created-by': 'v.created_by_name',
};
const DEFAULT_ORDER = 'v.voucher_date DESC, v.created_at DESC, v.id DESC';

/**
 * Mệnh đề ORDER BY của danh sách phiếu: cột theo danh sách trắng `FINANCE_VOUCHER_SORT_KEYS`, ô trống luôn xuống cuối, các dòng bằng
 * nhau giữ thứ tự mặc định (mới nhất trước) để phân trang ổn định. Không có `sort` thì giữ thứ tự mặc định như trước.
 */
export function voucherListOrderBy(sort: unknown, direction: unknown): string {
  if (sort === undefined || sort === null || sort === '') return DEFAULT_ORDER;
  if (typeof sort !== 'string' || !FINANCE_VOUCHER_SORT_KEYS.includes(sort as FinanceVoucherSortKey)) throw invalid('Cột sắp xếp không hợp lệ.');
  if (direction !== undefined && direction !== null && direction !== '' && direction !== 'asc' && direction !== 'desc')
    throw invalid('Chiều sắp xếp không hợp lệ.');
  const dir = direction === 'desc' ? 'DESC' : 'ASC';
  return `${SORT_SQL[sort as FinanceVoucherSortKey]} ${dir} NULLS LAST, ${DEFAULT_ORDER}`;
}

/** Dự án/công việc đã được Workspace xác nhận (mã, tên) cùng một phiếu; được ghi nguyên văn vào phiếu. */
export interface ResolvedWorkspaceLinks {
  allocation: FinanceAllocation | null;
  relatedProjects: FinanceRelatedProject[];
}

type CodeSeries = 'DRAFT' | 'OFFICIAL';

/**
 * Tăng bộ đếm của một dãy mã trong giao dịch hiện tại. Bộ đếm là dòng bảng (không phải sequence): giao dịch lùi thì số
 * cũng lùi, nên dãy số liền mạch; dòng bộ đếm bị khoá tới hết giao dịch nên hai phiếu cùng kỳ không lấy trùng số.
 */
async function nextSequence(db: Db, tenantId: string, kind: FinanceVoucherKind, series: CodeSeries, period: string): Promise<number> {
  const row = (
    await db.query(
      `INSERT INTO finance_schema.code_counters (tenant_id, kind, series, period, last_value) VALUES ($1, $2, $3, $4, 1)
       ON CONFLICT (tenant_id, kind, series, period) DO UPDATE SET last_value = finance_schema.code_counters.last_value + 1
       RETURNING last_value`,
      [tenantId, kind, series, period],
    )
  ).rows[0] as Row;
  return num(row.last_value);
}

/** Cấp mã nháp `NHAP_PC_2610_0045` lúc lập phiếu, theo kỳ của ngày hạch toán. */
async function allocateDraftCode(db: Db, tenantId: string, kind: FinanceVoucherKind, postingDate: string): Promise<string> {
  const period = financePeriodOf(postingDate);
  return formatFinanceDraftCode(kind, period, await nextSequence(db, tenantId, kind, 'DRAFT', period));
}

/**
 * Cấp mã chính thức `PC-2610-0045` cho phiếu đang ghi sổ, theo kỳ của ngày hạch toán, và đặt nó làm mã hiển thị.
 * Gọi trong CÙNG giao dịch ghi sổ (sau khi đã khoá dòng phiếu) để số chỉ được tiêu khi ghi sổ thật sự thành công.
 * Phiếu đã có mã chính thức (phiếu cũ) thì giữ nguyên. Trả về mã chính thức; `row.code` không bị sửa tại chỗ.
 */
export async function assignOfficialCode(db: Db, tenantId: string, row: Row): Promise<string> {
  const existing = optStr(row.official_code);
  if (existing) return existing;
  const kind = row.kind as FinanceVoucherKind;
  const period = financePeriodOf(dateOnly(row.posting_date));
  const code = formatFinanceOfficialCode(kind, period, await nextSequence(db, tenantId, kind, 'OFFICIAL', period));
  await db.query(`UPDATE finance_schema.vouchers SET official_code=$3, code=$3, updated_at=now() WHERE tenant_id=$1 AND id=$2`, [
    tenantId,
    String(row.id),
    code,
  ]);
  return code;
}

/** Mã nháp kế tiếp dự kiến, để form hiện trước khi lưu (không giữ chỗ). */
export async function peekNextCode(db: Db, tenantId: string, kind: FinanceVoucherKind, postingDate: string): Promise<string> {
  const period = financePeriodOf(postingDate);
  const row = (
    await db.query(`SELECT last_value FROM finance_schema.code_counters WHERE tenant_id=$1 AND kind=$2 AND series='DRAFT' AND period=$3`, [
      tenantId,
      kind,
      period,
    ])
  ).rows[0] as Row | undefined;
  return formatFinanceDraftCode(kind, period, num(row?.last_value) + 1);
}

/** Mọi id tham chiếu phải thuộc tenant: khoá ngoại không kiểm tenant_id. */
async function assertReferences(db: Db, tenantId: string, v: NormalizedVoucher): Promise<void> {
  const checks: [string, string | null, string][] = [
    ['accounts', v.accountId, 'Tài khoản'],
    ['accounts', v.destAccountId, 'Tài khoản đích'],
    ['reasons', v.reasonId, 'Lý do'],
    ['counterparty_groups', v.counterpartyGroupId, 'Đối tượng'],
  ];
  for (const [table, id, label] of checks) {
    if (!id) continue;
    const found = await db.query(`SELECT 1 FROM finance_schema.${table} WHERE tenant_id=$1 AND id=$2`, [tenantId, id]);
    if (!found.rows.length) throw invalid(`${label} không tồn tại.`);
  }
}

/** Hạch toán và dự án liên quan đang lưu của một phiếu, để lưu lại mà không phải hỏi Workspace khi chúng không đổi. */
export async function loadStoredLinks(db: Db, tenantId: string, voucherId: string): Promise<ResolvedWorkspaceLinks | null> {
  const row = (await db.query(`SELECT * FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2`, [tenantId, voucherId])).rows[0] as Row | undefined;
  if (!row) return null;
  const related = (
    await db.query(`SELECT * FROM finance_schema.voucher_related WHERE voucher_id=$1 AND kind='PROJECT' ORDER BY project_code`, [voucherId])
  ).rows as Row[];
  return { allocation: mapAllocation(row), relatedProjects: related.map(mapRelatedProject) };
}

export async function replaceChildren(db: Db, tenantId: string, voucherId: string, v: NormalizedVoucher, links: ResolvedWorkspaceLinks): Promise<void> {
  await db.query(`DELETE FROM finance_schema.voucher_lines WHERE voucher_id=$1`, [voucherId]);
  await db.query(`DELETE FROM finance_schema.voucher_invoices WHERE voucher_id=$1`, [voucherId]);
  await db.query(`DELETE FROM finance_schema.voucher_related WHERE voucher_id=$1`, [voucherId]);
  for (const line of v.lines)
    await db.query(
      `INSERT INTO finance_schema.voucher_lines (tenant_id, voucher_id, line_no, description, quantity, unit_amount, total) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [tenantId, voucherId, line.lineNo, line.description, line.quantity, line.unitAmount, line.total],
    );
  for (const invoice of v.invoices)
    await db.query(
      `INSERT INTO finance_schema.voucher_invoices (tenant_id, voucher_id, invoice_no, invoice_date, tax_code, amount) VALUES ($1,$2,$3,$4,$5,$6)`,
      [tenantId, voucherId, invoice.invoiceNo, invoice.invoiceDate, invoice.taxCode, invoice.amount],
    );
  for (const project of links.relatedProjects)
    await db.query(
      `INSERT INTO finance_schema.voucher_related (tenant_id, voucher_id, kind, project_id, project_code, project_name, label) VALUES ($1,$2,'PROJECT',$3,$4,$5,$6)`,
      [tenantId, voucherId, project.projectId, project.projectCode, project.projectName, `${project.projectCode} - ${project.projectName}`],
    );
}

/** Cột hạch toán theo thứ tự cố định: type, project id/code/name, work item id/code/title. */
export function allocationColumns(links: ResolvedWorkspaceLinks): (string | null)[] {
  const a = links.allocation;
  return a ? [a.type, a.projectId, a.projectCode, a.projectName, a.workItemId, a.workItemCode, a.workItemTitle] : [null, null, null, null, null, null, null];
}

export async function addEvent(
  db: Db,
  tenantId: string,
  voucherId: string,
  action: FinanceVoucherEventAction,
  actor: Pick<FinanceActor, 'userId' | 'displayName'> | null,
  note?: string | null,
): Promise<void> {
  await db.query(
    // clock_timestamp(), không phải now(): nhiều sự kiện trong cùng giao dịch (sửa rồi gửi duyệt lại) vẫn giữ đúng thứ tự.
    `INSERT INTO finance_schema.voucher_events (tenant_id, voucher_id, action, actor_id, actor_name, note, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp())`,
    [tenantId, voucherId, action, actor?.userId ?? null, actor?.displayName ?? null, note?.trim() || null],
  );
}

export async function createVoucher(db: Db, tenantId: string, actor: FinanceActor, v: NormalizedVoucher, links: ResolvedWorkspaceLinks): Promise<string> {
  await assertReferences(db, tenantId, v);
  const code = await allocateDraftCode(db, tenantId, v.kind, v.postingDate);
  const row = (
    await db.query(
      `INSERT INTO finance_schema.vouchers
         (tenant_id, kind, code, draft_code, voucher_date, posting_date, content, reason_id, account_id, dest_account_id, counterparty_group_id,
          counterparty_name, counterparty_account_no, counterparty_bank,
          tax_included, tax_rate, total_amount, note,
          created_by, created_by_name,
          alloc_type, alloc_project_id, alloc_project_code, alloc_project_name, alloc_work_item_id, alloc_work_item_code, alloc_work_item_title)
       VALUES ($1,$2,$3,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26) RETURNING id`,
      [
        tenantId, v.kind, code, v.voucherDate, v.postingDate, v.content, v.reasonId, v.accountId, v.destAccountId, v.counterpartyGroupId,
        v.counterpartyName ?? null, v.counterpartyAccountNo ?? null, v.counterpartyBank ?? null,
        v.taxIncluded, v.taxRate, v.totalAmount, v.note,
        actor.userId, actor.displayName,
        ...allocationColumns(links),
      ],
    )
  ).rows[0] as Row;
  const id = String(row.id);
  await replaceChildren(db, tenantId, id, v, links);
  await addEvent(db, tenantId, id, 'CREATED', actor);
  return id;
}

/**
 * Sửa phiếu: chủ phiếu sửa được khi phiếu còn là NHÁP (lưu lỏng, giữ nháp), hoặc khi BỊ TỪ CHỐI hay đang CHỜ DUYỆT
 * THEO CÁCH TRỰC TIẾP (coi như gửi duyệt lại ngay — không còn bước "lưu nháp" riêng, phải đủ điều kiện gửi duyệt và
 * chuyển thẳng về PENDING). Phiếu đang chờ duyệt THEO QUY TRÌNH thì không tự sửa được ở đây: Procedure Engine đã
 * nhận snapshot số liệu lúc gửi, sửa ngầm sẽ làm lệch dữ liệu bên đó — phải dùng Huỷ rồi lập lại.
 *
 * `resubmitMode` (DIRECT|PROCEDURE) do nơi gọi (`finance.application.ts`) tính sẵn NGOÀI giao dịch này giống hệt lúc
 * gửi duyệt (`submit()`), vì việc đó có thể cần hỏi Procedure Engine qua mạng; bắt buộc có khi đang gửi duyệt lại.
 */
export async function updateVoucher(
  db: Db,
  tenantId: string,
  actor: FinanceActor,
  id: string,
  v: NormalizedVoucher,
  revision: number | undefined,
  links: ResolvedWorkspaceLinks,
  resubmitMode: 'DIRECT' | 'PROCEDURE' | null,
): Promise<Row> {
  const current = (await db.query(`SELECT * FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [tenantId, id])).rows[0] as
    | Row
    | undefined;
  if (!current || current.created_by !== actor.userId) throw notFound('phiếu');
  if (current.approval_mode === 'INHERITED') throw sourceManaged();
  if (current.kind !== v.kind) throw invalid('Không đổi được loại phiếu.');
  const status = String(current.status);
  const resubmitting = status === 'REJECTED' || (status === 'PENDING' && current.approval_mode === 'DIRECT');
  if (status !== 'DRAFT' && !resubmitting)
    throw conflict(
      'FINANCE_VOUCHER_LOCKED',
      status === 'PENDING' ? 'Phiếu đang duyệt theo quy trình; không tự sửa được ở đây, dùng Huỷ rồi lập lại.' : 'Chỉ sửa được phiếu ở trạng thái nháp, chờ duyệt trực tiếp hoặc bị từ chối.',
    );
  if (revision !== undefined && revision !== num(current.revision))
    throw conflict('FINANCE_REVISION_CONFLICT', 'Phiếu đã được thay đổi bởi lần lưu khác; tải lại trước khi sửa.');
  await assertReferences(db, tenantId, v);
  if (resubmitting) {
    if (!resubmitMode) throw invalid('Thiếu chế độ duyệt khi gửi lại.');
    await assertSubmittable(db, tenantId, v);
  }

  const row = (
    await db.query(
      `UPDATE finance_schema.vouchers SET voucher_date=$3, posting_date=$4, content=$5, reason_id=$6, account_id=$7, dest_account_id=$8,
              counterparty_group_id=$9,
              tax_included=$10, tax_rate=$11, total_amount=$12, note=$13,
              alloc_type=$14, alloc_project_id=$15, alloc_project_code=$16, alloc_project_name=$17,
              alloc_work_item_id=$18, alloc_work_item_code=$19, alloc_work_item_title=$20,
              status=$21::text, approval_mode=COALESCE($22, approval_mode), revision=revision+1,
              submitted_at=CASE WHEN $21::text='PENDING' THEN now() ELSE submitted_at END,
              submitted_by=CASE WHEN $21::text='PENDING' THEN $23 ELSE submitted_by END,
              counterparty_name=$24, counterparty_account_no=$25, counterparty_bank=$26,
              decided_at=NULL, decided_by=NULL, decided_by_name=NULL, decision_note=NULL, updated_at=now()
        WHERE tenant_id=$1 AND id=$2 RETURNING *`,
      [
        tenantId, id, v.voucherDate, v.postingDate, v.content, v.reasonId, v.accountId, v.destAccountId, v.counterpartyGroupId,
        v.taxIncluded, v.taxRate, v.totalAmount, v.note,
        ...allocationColumns(links),
        resubmitting ? 'PENDING' : 'DRAFT',
        resubmitMode,
        actor.userId,
        v.counterpartyName ?? null, v.counterpartyAccountNo ?? null, v.counterpartyBank ?? null,
      ],
    )
  ).rows[0] as Row;
  await replaceChildren(db, tenantId, id, v, links);
  await addEvent(db, tenantId, id, 'UPDATED', actor, status === 'REJECTED' ? 'Sửa phiếu bị từ chối' : status === 'PENDING' ? 'Sửa phiếu đang chờ duyệt' : null);
  if (resubmitting) {
    await addEvent(db, tenantId, id, 'SUBMITTED', actor, resubmitMode === 'PROCEDURE' ? 'Gửi duyệt qua quy trình' : null);
    if (resubmitMode === 'DIRECT') await notifyApprovalRequested(db, notificationFacts(tenantId, row));
  }
  return row;
}

/** Phiếu tạo từ hồ sơ quy trình chỉ thay đổi qua thao tác của kế toán (ghi sổ / trả hồ sơ) hoặc qua chính hồ sơ. */
export const sourceManaged = () =>
  conflict('FINANCE_SOURCE_MANAGED', 'Phiếu tạo từ hồ sơ quy trình: kế toán ghi sổ hoặc trả hồ sơ; người lập sửa tại hồ sơ.');

/** Xoá: nháp, hoặc phiếu đang chờ duyệt THEO CÁCH TRỰC TIẾP (chưa ghi sổ, chưa có hồ sơ quy trình). Phiếu bị từ chối, đang
 * chờ duyệt theo quy trình, hoặc tạo từ hồ sơ quy trình (INHERITED) thì dùng Huỷ hoặc thao tác ở hồ sơ — xoá thẳng ở đây
 * sẽ bỏ sót việc đóng hồ sơ bên Procedure. */
export async function deleteDraft(db: Db, tenantId: string, actor: FinanceActor, id: string): Promise<void> {
  const current = (
    await db.query(`SELECT kind, created_by, status, approval_mode FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [tenantId, id])
  ).rows[0] as Row | undefined;
  if (!current || current.created_by !== actor.userId) throw notFound('phiếu');
  if (current.approval_mode === 'INHERITED') throw sourceManaged();
  const kind = current.kind as FinanceVoucherKind;
  if (!canCreate(actor, kind) || !canDeleteVoucher(actor, kind)) throw forbidden('Bạn không có quyền xoá loại phiếu này.');
  const deletable = current.status === 'DRAFT' || (current.status === 'PENDING' && current.approval_mode === 'DIRECT');
  if (!deletable) throw conflict('FINANCE_VOUCHER_LOCKED', 'Chỉ xoá được phiếu nháp hoặc đang chờ duyệt trực tiếp; phiếu khác thì huỷ.');
  await db.query(`DELETE FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2`, [tenantId, id]);
}

export interface VoucherRecord {
  row: Row;
  lines: Row[];
  invoices: Row[];
  related: Row[];
  attachments: Row[];
  events: Row[];
}

export async function loadVoucherRecord(db: Db, tenantId: string, id: string): Promise<VoucherRecord> {
  const row = (await db.query(`${VOUCHER_SELECT} WHERE v.tenant_id = $1 AND v.id = $2`, [tenantId, id])).rows[0] as Row | undefined;
  if (!row) throw notFound('phiếu');
  const [lines, invoices, related, attachments, events] = await Promise.all([
    db.query(`SELECT * FROM finance_schema.voucher_lines WHERE voucher_id=$1 ORDER BY line_no`, [id]),
    db.query(`SELECT * FROM finance_schema.voucher_invoices WHERE voucher_id=$1 ORDER BY invoice_no`, [id]),
    db.query(`SELECT * FROM finance_schema.voucher_related WHERE voucher_id=$1 AND kind='PROJECT' ORDER BY project_code`, [id]),
    db.query(`SELECT * FROM finance_schema.voucher_attachments WHERE voucher_id=$1 AND purpose='ATTACHMENT' AND deleted_at IS NULL AND status='READY' ORDER BY uploaded_at`, [id]),
    db.query(`SELECT * FROM finance_schema.voucher_events WHERE voucher_id=$1 ORDER BY created_at, id`, [id]),
  ]);
  return {
    row,
    lines: lines.rows as Row[],
    invoices: invoices.rows as Row[],
    related: related.rows as Row[],
    attachments: attachments.rows as Row[],
    events: events.rows as Row[],
  };
}

export const mapLine = (row: Row) => ({
  id: String(row.id),
  lineNo: num(row.line_no),
  description: String(row.description),
  quantity: num(row.quantity),
  unitAmount: num(row.unit_amount),
  total: num(row.total),
});
export const mapInvoice = (row: Row): FinanceVoucherInvoice => ({
  id: String(row.id),
  invoiceNo: String(row.invoice_no),
  invoiceDate: row.invoice_date ? dateOnly(row.invoice_date) : null,
  taxCode: optStr(row.tax_code),
  amount: num(row.amount),
});
export const mapRelatedProject = (row: Row): FinanceRelatedProject => ({
  projectId: String(row.project_id),
  projectCode: String(row.project_code ?? ''),
  projectName: String(row.project_name ?? ''),
});
export const mapAttachment = (row: Row): FinanceVoucherAttachment => ({
  id: String(row.id),
  fileName: String(row.file_name),
  contentType: String(row.content_type),
  sizeBytes: num(row.size_bytes),
  uploadedBy: optStr(row.uploaded_by),
  uploadedByName: optStr(row.uploaded_by_name),
  uploadedAt: iso(row.uploaded_at),
  purpose: (row.purpose as FinanceVoucherAttachment['purpose'] | undefined) ?? 'ATTACHMENT',
});
export const mapEvent = (row: Row): FinanceVoucherEvent => ({
  id: String(row.id),
  action: row.action as FinanceVoucherEventAction,
  actorId: optStr(row.actor_id),
  actorName: optStr(row.actor_name),
  note: optStr(row.note),
  createdAt: iso(row.created_at),
});

export function taxAmountOf(row: Row): number {
  return row.tax_included ? financeIncludedTax(num(row.total_amount), num(row.tax_rate)) : 0;
}

/**
 * Người xem có được thấy phiếu này không: chủ phiếu, người đọc toàn bộ, hoặc người duyệt loại phiếu đó. Phiếu có nguồn ngoài Quy
 * trình (CRM, dòng có `source_module_ref`) không tính chủ phiếu: người đề nghị theo dõi ở CRM (xem `OWNER_SQL`).
 */
export function canViewVoucher(actor: FinanceActor, row: Row): boolean {
  return (
    canReadAll(actor) ||
    (row.created_by === actor.userId && !externalSourceModuleOf(row)) ||
    approvableKinds(actor).includes(row.kind as FinanceVoucherKind) ||
    (row.posted_at != null && canReverse(actor, row.kind as FinanceVoucherKind))
  );
}

/** Phạm vi xem một loại phiếu khi không thấy hết: điều kiện SQL, `?` là id người xem. */
function voucherVisibility(actor: FinanceActor, kind: FinanceVoucherKind): string | null {
  if (canReadAll(actor) || approvableKinds(actor).includes(kind)) return null;
  return canReverse(actor, kind) ? `(${OWNER_SQL} OR v.posted_at IS NOT NULL)` : OWNER_SQL;
}

/**
 * Phiếu chi có thể trùng với từng phiếu chi chưa ghi sổ trong `rows`: cùng số hoá đơn của một bên bán, hoặc cùng người nhận và số tiền
 * cách nhau tối đa 7 ngày. Chỉ trả phiếu người xem thấy được.
 */
export async function possibleDuplicates(db: Db, tenantId: string, actor: FinanceActor, rows: readonly Row[]): Promise<Map<string, FinanceVoucherDuplicate[]>> {
  const duplicates = new Map<string, FinanceVoucherDuplicate[]>();
  const ids = rows
    .filter((row) => row.kind === 'PAYMENT' && FINANCE_VOUCHER_DRAFT_LIKE_STATUSES.includes(row.status as FinanceVoucherStatus))
    .map((row) => String(row.id));
  if (!ids.length) return duplicates;
  const visibility = voucherVisibility(actor, 'PAYMENT');
  const found = (
    await db.query(
      `SELECT DISTINCT ON (x.of_id, v.id) x.of_id, v.id, v.code, v.voucher_date, x.invoice_no
         FROM (
           SELECT a.voucher_id AS of_id, b.voucher_id AS id, b.invoice_no
             FROM finance_schema.voucher_invoices a
             JOIN finance_schema.voucher_invoices b ON b.tenant_id = a.tenant_id AND b.voucher_id <> a.voucher_id
              AND ltrim(upper(btrim(b.invoice_no)), '0') = ltrim(upper(btrim(a.invoice_no)), '0')
              AND (b.tax_code = a.tax_code OR ((a.tax_code IS NULL OR b.tax_code IS NULL) AND b.amount = a.amount))
              -- Số hoá đơn đánh lại từ đầu mỗi năm.
              AND COALESCE(abs(b.invoice_date - a.invoice_date), 0) < 60
            WHERE a.tenant_id = $1 AND a.voucher_id = ANY($2::uuid[])
           UNION ALL
           SELECT a.id, b.id, NULL
             FROM finance_schema.vouchers a
             JOIN finance_schema.vouchers b ON b.tenant_id = a.tenant_id AND b.kind = a.kind AND b.id <> a.id AND b.total_amount = a.total_amount
              AND b.voucher_date BETWEEN a.voucher_date - 7 AND a.voucher_date + 7
              AND lower(btrim(b.counterparty_name)) = lower(btrim(a.counterparty_name))
            WHERE a.tenant_id = $1 AND a.id = ANY($2::uuid[]) AND a.total_amount > 0 AND btrim(a.counterparty_name) <> ''
         ) x
         JOIN finance_schema.vouchers v ON v.tenant_id = $1 AND v.id = x.id
        WHERE v.kind = 'PAYMENT' AND v.status NOT IN ('CANCELLED', 'REJECTED')${visibility ? ` AND ${visibility.replace('?', '$3')}` : ''}
        ORDER BY x.of_id, v.id, x.invoice_no NULLS LAST`,
      visibility ? [tenantId, ids, actor.userId] : [tenantId, ids],
    )
  ).rows as Row[];
  for (const row of found) {
    const of = String(row.of_id);
    duplicates.set(of, [
      ...(duplicates.get(of) ?? []),
      { id: String(row.id), code: String(row.code), voucherDate: dateOnly(row.voucher_date), invoiceNo: optStr(row.invoice_no) },
    ]);
  }
  return duplicates;
}

/** 500: Trợ lý đọc danh sách để cộng và gộp. */
const PAGE_SIZES = [10, 20, 50, 100, 500];

/**
 * Phiếu lương, theo chữ ở nội dung và lý do. "Lương" viết hoa có thể là tên người, dự án, địa danh: chỉ tính khi đứng đầu, sau động từ
 * chi trả, hoặc trước kỳ lương / người nhận. Dùng chung cho Postgres và JavaScript.
 */
export const PAYROLL_PATTERN =
  'lương|LƯƠNG|(^|[-:]\\s*|(Ứng|ứng|Chi|chi|Trả|trả|toán|Chuyển|chuyển)\\s+)Lương|Lương\\s+(T?[0-9]|tháng|CBNV|nhân viên|đợt|kỳ|cho)';

export async function listVouchers(
  db: Db,
  tenantId: string,
  actor: FinanceActor,
  query: FinanceVoucherListQuery,
  allowSelfApproval: boolean,
  /** Bộ lọc "Chờ tôi ghi sổ": chỉ các phiếu này (đã lọc theo phân công ở tầng ứng dụng). */
  restrictIds?: readonly string[],
  /** Cài đặt "Bắt buộc hạch toán dự án", để báo trường còn thiếu của từng phiếu. */
  requireAllocation = false,
): Promise<FinanceVoucherList> {
  const orderBy = voucherListOrderBy(query.sort, query.direction);
  const params: unknown[] = [tenantId, query.kind];
  // Phiếu đã huỷ không hiện ở danh sách: Huỷ là xoá phiếu; phiếu đã ghi sổ bị huỷ chỉ còn giữ dòng vì sổ cái (chỉ thêm) trỏ về nó.
  const where: string[] = ['v.tenant_id = $1', 'v.kind = $2', `v.status <> 'CANCELLED'`];
  const add = (sql: string, value: unknown) => {
    params.push(value);
    where.push(sql.replace('?', `$${params.length}`));
  };

  // Phạm vi xem: người đọc toàn bộ hoặc duyệt loại này thấy hết; còn lại chỉ phiếu của mình.
  const visibility = voucherVisibility(actor, query.kind);
  if (visibility) add(visibility, actor.userId);
  if (query.scope === 'mine') add(OWNER_SQL, actor.userId);
  if (query.scope === 'to-approve') {
    where.push(`v.status = 'PENDING'`);
    if (!approvableKinds(actor).includes(query.kind)) where.push('FALSE');
    else if (!allowSelfApproval) add('v.created_by <> ?', actor.userId);
  }
  if (query.scope === 'to-post' || query.scope === 'awaiting-post') {
    // Phiếu từ quy trình đang chờ kế toán ghi sổ; chỉ người duyệt loại phiếu mới có việc ở đây.
    where.push(
      `v.approval_mode = 'INHERITED' AND v.status = 'DRAFT' AND EXISTS (SELECT 1 FROM finance_schema.voucher_sources s WHERE s.voucher_id = v.id AND s.status = 'OPEN')`,
    );
    if (!approvableKinds(actor).includes(query.kind)) where.push('FALSE');
    if (query.scope === 'to-post') add('v.id = ANY(?::uuid[])', [...(restrictIds ?? [])]);
  }
  if (query.source === 'procedure') where.push(`v.approval_mode = 'INHERITED'`);
  if (query.excludePayroll) add(`concat_ws(' ', v.content, r.name) !~ ?`, PAYROLL_PATTERN);
  if (query.accountId) {
    params.push(query.accountId);
    where.push(`(v.account_id = $${params.length} OR v.dest_account_id = $${params.length})`);
  }
  if (query.reasonId) add('v.reason_id = ?', query.reasonId);
  if (query.projectId) add('v.alloc_project_id = ?', query.projectId);
  if (query.from) {
    if (!isValidDate(query.from)) throw invalid('Từ ngày không hợp lệ.');
    add('v.voucher_date >= ?::date', query.from);
  }
  if (query.to) {
    if (!isValidDate(query.to)) throw invalid('Đến ngày không hợp lệ.');
    add('v.voucher_date <= ?::date', query.to);
  }
  const search = query.search?.trim();
  if (search) {
    params.push(`%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    const p = `$${params.length}`;
    // Ô tìm chỉ gồm chữ số, dấu chấm, phẩy ("1.500.000" hay "1500000"): khớp thêm phần nguyên của số tiền phiếu.
    let amountMatch = '';
    if (/^[0-9.,\s]+$/.test(search)) {
      params.push(`%${search.replace(/[^0-9]/g, '')}%`);
      amountMatch = `OR trunc(v.total_amount)::numeric::text LIKE $${params.length}`;
    }
    where.push(
      `(v.code ILIKE ${p} ${amountMatch} OR v.draft_code ILIKE ${p} OR v.official_code ILIKE ${p} OR v.content ILIKE ${p} OR v.counterparty_name ILIKE ${p} OR v.created_by_name ILIKE ${p} OR r.name ILIKE ${p}
        OR v.alloc_project_code ILIKE ${p} OR v.alloc_project_name ILIKE ${p}
        OR EXISTS (SELECT 1 FROM finance_schema.voucher_sources s WHERE s.voucher_id = v.id
                    AND (s.instance_code ILIKE ${p} OR s.snapshot->>'requestedByName' ILIKE ${p})))`,
    );
  }
  const base = where.join(' AND ');
  const joined = `FROM finance_schema.vouchers v LEFT JOIN finance_schema.reasons r ON r.id = v.reason_id`;

  const statusCounts = Object.fromEntries(FINANCE_VOUCHER_STATUSES.map((s) => [s, 0])) as Record<FinanceVoucherStatus, number>;
  const statusAmounts = Object.fromEntries(FINANCE_VOUCHER_STATUSES.map((s) => [s, 0])) as Record<FinanceVoucherStatus, number>;
  const counts = (await db.query(`SELECT v.status, count(*)::int AS n, COALESCE(SUM(v.total_amount),0) AS amount ${joined} WHERE ${base} GROUP BY v.status`, params)).rows as Row[];
  for (const row of counts) {
    statusCounts[row.status as FinanceVoucherStatus] = num(row.n);
    statusAmounts[row.status as FinanceVoucherStatus] = num(row.amount);
  }
  const approvedTotal = statusAmounts.APPROVED;

  if (query.status) {
    if (!FINANCE_VOUCHER_STATUSES.includes(query.status)) throw invalid('Trạng thái không hợp lệ.');
    // "Nháp" là trạng thái hiển thị gồm mọi phiếu chưa ghi sổ (nháp, chờ duyệt, bị từ chối).
    if (query.status === 'DRAFT') add('v.status = ANY(?::text[])', [...FINANCE_VOUCHER_DRAFT_LIKE_STATUSES]);
    else add('v.status = ?', query.status);
  }
  const filtered = where.join(' AND ');
  const total =
    query.status === 'DRAFT'
      ? financeDisplayStatusTotals(statusCounts).DRAFT
      : query.status
        ? statusCounts[query.status]
        : Object.values(statusCounts).reduce((a, b) => a + b, 0);
  const pageSize = PAGE_SIZES.includes(Math.trunc(query.pageSize ?? 20)) ? Math.trunc(query.pageSize ?? 20) : 20;
  const page = Math.max(Math.trunc(query.page ?? 1), 1);
  params.push(pageSize, (page - 1) * pageSize);
  // Sắp xếp theo tài khoản / đối tượng cần tên của chúng: chỉ nối thêm ở truy vấn lấy trang, không ở truy vấn đếm.
  const sortJoined = `${joined} LEFT JOIN finance_schema.accounts a ON a.id = v.account_id LEFT JOIN finance_schema.counterparty_groups g ON g.id = v.counterparty_group_id`;
  const rows = (
    await db.query(
      `${VOUCHER_SELECT} WHERE v.id IN (
         SELECT v.id ${sortJoined} WHERE ${filtered}
          ORDER BY ${orderBy} LIMIT $${params.length - 1} OFFSET $${params.length}
       ) ORDER BY ${orderBy}`,
      params,
    )
  ).rows as Row[];
  const duplicates = await possibleDuplicates(db, tenantId, actor, rows);
  return {
    items: rows.map((row) => ({
      ...mapSummary(row),
      missingFields: voucherMissingFields(row, requireAllocation),
      duplicates: duplicates.get(String(row.id)),
    })),
    total,
    page,
    pageSize,
    statusCounts,
    approvedTotal,
    statusAmounts,
  };
}

/** Phạm vi việc của người dùng, do tầng ứng dụng tính từ quyền và phân công. */
export interface VoucherTaskScope {
  /** Loại phiếu người dùng duyệt được. */
  approveKinds: readonly FinanceVoucherKind[];
  allowSelfApproval: boolean;
  /** Phiếu từ quy trình chờ ghi sổ mà người dùng được giao, theo loại phiếu (đã lọc theo quyền và phân công). */
  toPostIds: Partial<Record<FinanceVoucherKind, readonly string[]>>;
  /** Số phiếu tối đa trả về. */
  limit: number;
}

/**
 * Phiếu cần người dùng xử lý, cùng khuôn với hai bộ lọc của danh sách: "Chờ tôi duyệt" (phiếu chờ duyệt thường, không phải phiếu
 * lập bởi chính mình khi cài đặt không cho tự duyệt; phiếu duyệt qua quy trình thì xử lý trong Quy trình nên không tính) và
 * "Chờ tôi ghi sổ" (phiếu từ quy trình đang mở mà người dùng được giao bước Tài chính). Chờ lâu nhất lên đầu.
 */
export async function listVoucherTasks(db: Db, tenantId: string, actor: FinanceActor, scope: VoucherTaskScope): Promise<FinanceMyTasks> {
  const limit = Math.min(Math.max(Math.trunc(scope.limit) || 5, 1), 20);
  const approveKinds = FINANCE_VOUCHER_KINDS.filter((kind) => scope.approveKinds.includes(kind));
  const toPostIds = FINANCE_VOUCHER_KINDS.flatMap((kind) => (approveKinds.includes(kind) ? [...(scope.toPostIds[kind] ?? [])] : []));
  if (!approveKinds.length) return { canProcess: false, total: 0, items: [], groups: [] };

  // Phiếu chờ duyệt thường: giống `scope = to-approve` của danh sách. $3 là người dùng, $4 là cho phép tự duyệt.
  const approveWhere = `v.status = 'PENDING' AND v.approval_mode = 'DIRECT' AND v.kind = ANY($2::text[]) AND ($4::boolean OR v.created_by <> $3)`;
  const approveParams = [tenantId, approveKinds, actor.userId, scope.allowSelfApproval];
  const counts = (await db.query(`SELECT v.kind, count(*)::int AS n FROM finance_schema.vouchers v WHERE v.tenant_id = $1 AND ${approveWhere} GROUP BY v.kind`, approveParams)).rows as Row[];

  const groups: FinanceMyTaskGroup[] = [];
  for (const kind of FINANCE_VOUCHER_KINDS) {
    const approving = num(counts.find((row) => row.kind === kind)?.n);
    if (approving > 0) groups.push({ kind, task: 'to-approve', total: approving, path: `${FINANCE_KIND_ROUTES[kind]}?scope=to-approve` });
    const posting = scope.toPostIds[kind]?.length ?? 0;
    if (approveKinds.includes(kind) && posting > 0) groups.push({ kind, task: 'to-post', total: posting, path: `${FINANCE_KIND_ROUTES[kind]}?scope=to-post` });
  }
  groups.sort((left, right) => right.total - left.total);
  const total = groups.reduce((sum, group) => sum + group.total, 0);
  if (!total) return { canProcess: true, total: 0, items: [], groups: [] };

  const rows = (
    await db.query(
      `${VOUCHER_SELECT}
        WHERE v.tenant_id = $1 AND v.status <> 'CANCELLED'
          AND ((${approveWhere}) OR (v.id = ANY($5::uuid[]) AND v.status = 'DRAFT' AND v.approval_mode = 'INHERITED'))
        ORDER BY COALESCE(v.submitted_at, v.created_at) ASC, v.id ASC LIMIT $6`,
      [...approveParams, toPostIds, limit],
    )
  ).rows as Row[];
  const items: FinanceMyTaskItem[] = rows.map((row) => {
    const summary = mapSummary(row);
    return {
      id: summary.id,
      kind: summary.kind,
      task: row.approval_mode === 'INHERITED' ? 'to-post' : 'to-approve',
      code: summary.code,
      title: summary.content.trim() || summary.counterpartyName || summary.code,
      createdByName: summary.createdByName ?? null,
      // Người duyệt loại phiếu này xem được phiếu; vẫn kiểm theo đúng quy tắc xem phiếu để không lộ tiền khi quy tắc đổi.
      amount: canViewVoucher(actor, row) ? summary.totalAmount : null,
      voucherDate: summary.voucherDate,
      createdAt: summary.createdAt,
      status: summary.status,
      path: `${FINANCE_KIND_ROUTES[summary.kind]}/${summary.id}`,
    };
  });
  return { canProcess: true, total, items, groups };
}

const PROJECT_LIST_LIMIT = 200;
/** Phiếu đang có hiệu lực tiền: chờ duyệt và đã ghi sổ. Bị từ chối, đã huỷ (kể cả đã đảo) không phải tiền của dự án. */
const PROJECT_STATUSES = ['PENDING', 'APPROVED'];
/**
 * Phiếu dựng từ hồ sơ Quy trình đã được duyệt ở quy trình nhưng nằm nháp tới khi kế toán ghi sổ (`approval_mode = INHERITED`).
 * Với người xem dự án đó là khoản chi/thu đã được duyệt đang chờ ghi sổ, nên phải hiện ở mục chờ thay vì biến mất tới lúc ghi sổ.
 * Phiếu nháp tự lập (DIRECT) thì chưa phải tiền của ai: vẫn không tính.
 */
const PROJECT_SCOPE_SQL = `v.tenant_id = $1 AND v.kind IN ('RECEIPT','PAYMENT')
  AND (v.status = ANY($3::text[]) OR (v.status = 'DRAFT' AND v.approval_mode = 'INHERITED'))`;

/**
 * Phiếu thu/chi gắn với một dự án, cho trang dự án bên Workspace.
 *
 * Người gọi đã được Workspace xác nhận xem được tài chính dự án và có quyền `finance.read` (kiểm ở tầng application), nên
 * số liệu tính trên mọi phiếu của dự án. Tổng tiền chỉ tính phiếu HẠCH TOÁN cho dự án (kể cả công việc thuộc dự án);
 * phiếu "liên quan" chỉ để tra cứu. Chi đã duyệt hạch toán cho công việc là chi phí thực tế của công việc đó.
 */
export async function listProjectVouchers(db: Db, tenantId: string, projectId: string): Promise<FinanceProjectVoucherList> {
  const params: unknown[] = [tenantId, projectId, PROJECT_STATUSES];
  const scope = PROJECT_SCOPE_SQL;

  const totalsRows = (
    await db.query(
      `SELECT v.alloc_work_item_id, max(v.alloc_work_item_code) AS work_item_code, max(v.alloc_work_item_title) AS work_item_title,
              v.kind, v.status, count(*)::int AS n, COALESCE(SUM(v.total_amount),0) AS amount
         FROM finance_schema.vouchers v WHERE ${scope} AND v.alloc_project_id = $2::uuid
        GROUP BY v.alloc_work_item_id, v.kind, v.status`,
      params,
    )
  ).rows as Row[];
  const emptyTotals = (): FinanceProjectTotals => ({ received: 0, paid: 0, pendingReceived: 0, pendingPaid: 0, receiptCount: 0, paymentCount: 0 });
  const add = (target: FinanceProjectTotals, row: Row) => {
    const amount = num(row.amount);
    const approved = row.status === 'APPROVED';
    if (row.kind === 'RECEIPT') {
      target.receiptCount += num(row.n);
      if (approved) target.received += amount;
      else target.pendingReceived += amount;
    } else {
      target.paymentCount += num(row.n);
      if (approved) target.paid += amount;
      else target.pendingPaid += amount;
    }
  };
  const totals = emptyTotals();
  const projectLevel = emptyTotals();
  const byWorkItem = new Map<string, FinanceProjectWorkItemTotals>();
  for (const row of totalsRows) {
    add(totals, row);
    if (!row.alloc_work_item_id) {
      add(projectLevel, row);
      continue;
    }
    const id = String(row.alloc_work_item_id);
    let entry = byWorkItem.get(id);
    if (!entry) {
      entry = { workItemId: id, code: String(row.work_item_code ?? ''), title: String(row.work_item_title ?? ''), ...emptyTotals() };
      byWorkItem.set(id, entry);
    }
    add(entry, row);
  }
  const workItems = [...byWorkItem.values()].sort((a, b) => a.code.localeCompare(b.code, 'vi', { numeric: true }));

  const rows = (
    await db.query(
      `SELECT * FROM (
         SELECT v.id, v.kind, v.code, v.voucher_date, v.posting_date, v.created_at, v.content, v.status, v.total_amount,
                ${CREATED_BY_NAME_SQL} AS created_by_name, v.alloc_work_item_id, v.alloc_work_item_code, v.alloc_work_item_title, r.name AS reason_name,
                (v.alloc_project_id = $2::uuid) AS is_allocation,
                -- Dòng tiền luỹ kế: chỉ phiếu ĐÃ GHI SỔ hạch toán cho dự án; cộng dồn theo thứ tự ghi sổ trên TOÀN BỘ phiếu của dự án
                -- (cửa sổ tính trước LIMIT) nên không lệch khi danh sách bị cắt. Phiếu chờ/chỉ liên quan không có số.
                CASE WHEN v.status = 'APPROVED' AND v.alloc_project_id = $2::uuid
                     THEN SUM(CASE WHEN v.status = 'APPROVED' AND v.alloc_project_id = $2::uuid
                                   THEN CASE WHEN v.kind = 'RECEIPT' THEN v.total_amount ELSE -v.total_amount END ELSE 0 END)
                          OVER (ORDER BY v.posting_date, v.created_at, v.id) END AS balance
           FROM finance_schema.vouchers v LEFT JOIN finance_schema.reasons r ON r.id = v.reason_id
          WHERE ${scope}
            AND (v.alloc_project_id = $2::uuid
                 OR EXISTS (SELECT 1 FROM finance_schema.voucher_related rel WHERE rel.voucher_id = v.id AND rel.kind = 'PROJECT' AND rel.project_id = $2::uuid))
       ) ledger
       ORDER BY posting_date DESC, created_at DESC, id DESC LIMIT ${PROJECT_LIST_LIMIT + 1}`,
      params,
    )
  ).rows as Row[];
  const items: FinanceProjectVoucher[] = rows.slice(0, PROJECT_LIST_LIMIT).map((row) => ({
    id: String(row.id),
    kind: row.kind as FinanceVoucherKind,
    code: String(row.code),
    voucherDate: dateOnly(row.voucher_date),
    content: String(row.content),
    reasonName: optStr(row.reason_name),
    status: row.status as FinanceVoucherStatus,
    totalAmount: num(row.total_amount),
    link: row.is_allocation ? 'ALLOCATION' : 'RELATED',
    workItem:
      row.is_allocation && row.alloc_work_item_id
        ? { id: String(row.alloc_work_item_id), code: String(row.alloc_work_item_code ?? ''), title: String(row.alloc_work_item_title ?? '') }
        : null,
    createdByName: optStr(row.created_by_name),
    postingDate: dateOnly(row.posting_date),
    createdAt: iso(row.created_at),
    balance: row.balance === null || row.balance === undefined ? null : num(row.balance),
  }));
  return { items, totals, projectLevel, workItems, truncated: rows.length > PROJECT_LIST_LIMIT };
}
