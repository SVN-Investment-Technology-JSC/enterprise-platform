import { FINANCE_SOURCE_MODULE_PROCEDURE, type FinanceSourceModule, type FinanceVoucherKind } from '@enterprise-platform/contracts-finance';
import { balanceFigures, balanceMessageFor, canApprove, canCreate, canDeleteVoucher, canReverse, type FinanceActor } from '../domain/finance.access.js';
import { FinanceError, conflict, forbidden, invalid, invalidMany, notFound } from '../domain/finance.error.js';
import { assertPostingDateAllowed, validateForSubmit, type NormalizedVoucher } from '../domain/voucher.rules.js';
import { loadSettings } from './catalogs.store.js';
import { notificationFacts, notifyApprovalRequested, notifyOutcome } from './finance-notification-events.js';
import { dateOnly, num, optStr, todayVn, type Db } from './finance.database.js';
import { buildSubmitReferences } from './voucher-submit-check.js';
import {
  addEvent,
  assignOfficialCode,
  canViewVoucher,
  loadVoucherRecord,
  mapAllocation,
  sourceManaged,
  type Row,
  type VoucherRecord,
} from './vouchers.store.js';

// Nơi khác (vd. procedure-links.store.ts) vẫn import `notificationFacts` từ module này; tái xuất để không phải sửa chúng.
export { notificationFacts };

function normalizedAllocationOf(row: Row): NormalizedVoucher['allocation'] {
  const allocation = mapAllocation(row);
  return allocation ? { type: allocation.type, projectId: allocation.projectId, workItemId: allocation.workItemId } : null;
}

/** Khoá dòng phiếu không kiểm quyền xem: dành cho tiến trình hệ thống (áp kết quả quy trình). */
export async function lockVoucherRow(db: Db, tenantId: string, id: string): Promise<Row | undefined> {
  return (await db.query(`SELECT * FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [tenantId, id])).rows[0] as Row | undefined;
}

/** Khoá dòng phiếu cho cả giao dịch; người không được xem phiếu nhận 404 như phiếu không tồn tại. */
async function lockVoucher(db: Db, tenantId: string, actor: FinanceActor, id: string): Promise<Row> {
  const row = (await db.query(`SELECT * FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [tenantId, id])).rows[0] as
    | Row
    | undefined;
  if (!row || !canViewVoucher(actor, row)) throw notFound('phiếu');
  return row;
}

/** Dựng lại dữ liệu chuẩn hoá từ phiếu đã lưu để kiểm điều kiện gửi duyệt đúng như lúc lưu. */
function recordToNormalized(record: VoucherRecord): NormalizedVoucher {
  const row = record.row;
  return {
    kind: row.kind as FinanceVoucherKind,
    voucherDate: dateOnly(row.voucher_date),
    postingDate: dateOnly(row.posting_date),
    content: String(row.content),
    reasonId: optStr(row.reason_id),
    accountId: optStr(row.account_id),
    destAccountId: optStr(row.dest_account_id),
    counterpartyGroupId: optStr(row.counterparty_group_id),
    counterpartyName: optStr(row.counterparty_name),
    counterpartyAccountNo: optStr(row.counterparty_account_no),
    counterpartyBank: optStr(row.counterparty_bank),
    allocation: normalizedAllocationOf(row),
    taxIncluded: Boolean(row.tax_included),
    taxRate: num(row.tax_rate),
    note: optStr(row.note),
    totalAmount: num(row.total_amount),
    lines: record.lines.map((line) => ({
      lineNo: num(line.line_no),
      description: String(line.description),
      quantity: num(line.quantity),
      unitAmount: num(line.unit_amount),
      total: num(line.total),
    })),
    invoices: [],
    relatedProjectIds: [],
  };
}

/** Lý do phiếu chưa đủ điều kiện gửi duyệt / ghi sổ (rỗng = đủ), dựng lại từ phiếu đã lưu. */
export async function submitErrors(db: Db, tenantId: string, record: VoucherRecord): Promise<string[]> {
  const voucher = recordToNormalized(record);
  return validateForSubmit(voucher, await buildSubmitReferences(db, tenantId, voucher));
}

/**
 * Gửi duyệt: kiểm đủ điều kiện rồi chuyển PENDING. `mode` là cách duyệt đang áp cho loại phiếu: với PROCEDURE, nơi gọi
 * tạo liên kết quy trình trong cùng giao dịch (từ phiếu trả về) để phiếu và liên kết cùng thành công hoặc cùng huỷ.
 */
export async function submitVoucher(
  db: Db,
  tenantId: string,
  actor: FinanceActor,
  id: string,
  mode: 'DIRECT' | 'PROCEDURE' = 'DIRECT',
): Promise<Row> {
  const row = await lockVoucher(db, tenantId, actor, id);
  const kind = row.kind as FinanceVoucherKind;
  if (row.approval_mode === 'INHERITED') throw sourceManaged();
  if (row.created_by !== actor.userId || !canCreate(actor, kind)) throw forbidden('Chỉ người lập phiếu mới được gửi duyệt.');
  if (row.status !== 'DRAFT' && row.status !== 'REJECTED') throw conflict('FINANCE_VOUCHER_LOCKED', 'Phiếu đã gửi duyệt hoặc đã xử lý.');
  const record = await loadVoucherRecord(db, tenantId, id);
  const errors = await submitErrors(db, tenantId, record);
  if (errors.length) throw invalidMany('FINANCE_SUBMIT_INVALID', errors);

  await db.query(
    `UPDATE finance_schema.vouchers SET status='PENDING', approval_mode=$4, submitted_by=$3, submitted_at=now(),
            decided_by=NULL, decided_by_name=NULL, decided_at=NULL, decision_note=NULL, updated_at=now()
      WHERE tenant_id=$1 AND id=$2`,
    [tenantId, id, actor.userId, mode],
  );
  await addEvent(db, tenantId, id, 'SUBMITTED', actor, mode === 'PROCEDURE' ? 'Gửi duyệt qua quy trình' : null);
  // Duyệt trực tiếp: báo người có quyền duyệt. Qua quy trình thì Procedure tự báo người được giao bước (procedure.assignment.created).
  if (mode === 'DIRECT') await notifyApprovalRequested(db, notificationFacts(tenantId, record.row));
  return record.row;
}

interface AccountState {
  id: string;
  name: string;
  isActive: boolean;
  allowNegative: boolean;
  openingDate: string;
  balance: number;
}

/** Khoá các tài khoản (theo thứ tự id để tránh khoá chéo) rồi đọc số dư thực: chặn hai phiếu cùng rút một số dư. */
async function lockAccounts(db: Db, tenantId: string, ids: string[]): Promise<Map<string, AccountState>> {
  const rows = (
    await db.query(
      `SELECT a.id, a.name, a.is_active, a.allow_negative, a.opening_date,
              a.opening_balance + COALESCE((SELECT SUM(l.amount) FROM finance_schema.ledger_entries l WHERE l.account_id = a.id), 0) AS balance
         FROM finance_schema.accounts a
        WHERE a.tenant_id = $1 AND a.id = ANY($2::uuid[])
        ORDER BY a.id FOR UPDATE OF a`,
      [tenantId, ids],
    )
  ).rows as Row[];
  return new Map(
    rows.map((row) => [
      String(row.id),
      {
        id: String(row.id),
        name: String(row.name),
        isActive: Boolean(row.is_active),
        allowNegative: Boolean(row.allow_negative),
        openingDate: dateOnly(row.opening_date),
        balance: num(row.balance),
      },
    ]),
  );
}

interface LedgerPlan {
  accountId: string;
  /** Dương: tiền vào; âm: tiền ra. */
  amount: number;
}

/** Bút toán của một phiếu khi ghi sổ. Phiếu đảo dùng dấu ngược lại. */
export function ledgerPlan(
  voucher: { kind: FinanceVoucherKind; accountId: string; destAccountId: string | null; totalAmount: number },
  reversal: boolean,
): LedgerPlan[] {
  const sign = reversal ? -1 : 1;
  const total = voucher.totalAmount;
  if (voucher.kind === 'RECEIPT') return [{ accountId: voucher.accountId, amount: sign * total }];
  if (voucher.kind === 'PAYMENT') return [{ accountId: voucher.accountId, amount: -sign * total }];
  return [
    { accountId: voucher.accountId, amount: -sign * total },
    { accountId: voucher.destAccountId as string, amount: sign * total },
  ];
}

/** Người thực hiện thao tác ghi sổ/duyệt: người dùng thật hoặc tài khoản hệ thống khi quy trình áp kết quả. */
export interface Decider {
  userId: string;
  displayName: string;
}

async function postEntries(
  db: Db,
  tenantId: string,
  actor: Pick<Decider, 'userId'>,
  voucher: { id: string; code: string; kind: FinanceVoucherKind; accountId: string; destAccountId: string | null; totalAmount: number },
  options: { reversal: boolean; postedDate: string; checkOpeningDate: boolean },
): Promise<void> {
  const plan = ledgerPlan(voucher, options.reversal);
  const accounts = await lockAccounts(db, tenantId, plan.map((entry) => entry.accountId));
  for (const entry of plan) {
    const account = accounts.get(entry.accountId);
    if (!account) throw invalid('Tài khoản của phiếu không còn tồn tại.');
    if (!options.reversal && !account.isActive) throw invalid(`Tài khoản ${account.name} đã ngừng sử dụng.`);
    if (options.checkOpeningDate && options.postedDate < account.openingDate)
      throw invalid(`Ngày hạch toán trước ngày bắt đầu sử dụng của ${account.name} (${account.openingDate}).`);
    if (entry.amount < 0 && !account.allowNegative && account.balance + entry.amount < 0)
      throw conflict(
        'FINANCE_INSUFFICIENT_BALANCE',
        `Số dư ${account.name} không đủ${balanceFigures(account.balance, -entry.amount)}.`,
      );
  }
  const description = `${voucher.code}${options.reversal ? ' (đảo)' : ''}`;
  const cycle = await ledgerCycle(db, voucher.id);
  for (const entry of plan)
    await db.query(
      cycle === 1
        ? `INSERT INTO finance_schema.ledger_entries (tenant_id, account_id, voucher_id, posted_date, amount, description, is_reversal, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`
        : `INSERT INTO finance_schema.ledger_entries (tenant_id, account_id, voucher_id, posted_date, amount, description, is_reversal, created_by, cycle)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [tenantId, entry.accountId, voucher.id, options.postedDate, entry.amount, description, options.reversal, actor.userId, ...(cycle === 1 ? [] : [cycle])],
    );
}

/**
 * Lượt ghi sổ của phiếu: = số lần phiếu đã bị đảo + 1, cho cả bút toán ghi sổ lẫn bút toán đảo (lượt 1 là ghi sổ đầu và đảo đầu;
 * huỷ ghi sổ rồi ghi sổ lại là lượt 2...). Phiếu chưa từng bị đảo là lượt 1 và KHÔNG đụng tới cột `cycle` (migration 0013 chưa áp thì
 * mọi đường ghi sổ thường vẫn chạy); chỉ khi phiếu đã có bút toán đảo mới đọc cột (lúc đó cột phải tồn tại).
 */
async function ledgerCycle(db: Db, voucherId: string): Promise<number> {
  const reversed = Number(
    (await db.query(`SELECT count(*)::int AS n FROM finance_schema.ledger_entries WHERE voucher_id=$1 AND is_reversal`, [voucherId])).rows[0]?.n ?? 0,
  );
  if (reversed === 0) return 1;
  return (
    Number(
      (await db.query(`SELECT COALESCE(MAX(cycle), 0)::int AS c FROM finance_schema.ledger_entries WHERE voucher_id=$1 AND is_reversal`, [voucherId])).rows[0]?.c ?? 0,
    ) + 1
  );
}

function toPostable(row: Row) {
  return {
    id: String(row.id),
    code: String(row.code),
    kind: row.kind as FinanceVoucherKind,
    accountId: optStr(row.account_id) as string,
    destAccountId: optStr(row.dest_account_id),
    totalAmount: num(row.total_amount),
  };
}

/** Lý do loại phiếu không duyệt thẳng từ nháp được: đang gán quy trình duyệt. */
export const PROCEDURE_BOUND_REASON = 'Loại phiếu này duyệt qua quy trình: mở phiếu và gửi duyệt để chạy quy trình.';

/**
 * Duyệt trực tiếp (không qua Procedure): kiểm quyền, khoá sổ, số dư rồi ghi sổ trong cùng giao dịch.
 *
 * Người dùng chỉ thấy hai trạng thái (Nháp / Đã duyệt), nên ngoài phiếu đang chờ duyệt trực tiếp, phiếu NHÁP hoặc BỊ TỪ CHỐI cũng
 * duyệt ghi sổ thẳng được khi loại phiếu duyệt trực tiếp (`directBinding`): phải đủ điều kiện như lúc gửi duyệt.
 */
export async function approveVoucher(
  db: Db,
  tenantId: string,
  actor: FinanceActor,
  id: string,
  note?: string,
  options: { directBinding?: boolean } = {},
): Promise<void> {
  const row = await lockVoucher(db, tenantId, actor, id);
  const kind = row.kind as FinanceVoucherKind;
  if (!canApprove(actor, kind)) throw forbidden('Bạn không có quyền duyệt loại phiếu này.');
  const draftLike = row.approval_mode !== 'INHERITED' && (row.status === 'DRAFT' || row.status === 'REJECTED');
  if (row.status !== 'PENDING' && !draftLike) throw conflict('FINANCE_VOUCHER_STATE', 'Phiếu không ở trạng thái chờ duyệt.');
  if (row.status === 'PENDING' && row.approval_mode !== 'DIRECT')
    throw conflict('FINANCE_PROCEDURE_MANAGED', 'Phiếu đang duyệt qua quy trình; xử lý trong quy trình.');
  if (draftLike && !options.directBinding) throw conflict('FINANCE_PROCEDURE_MANAGED', PROCEDURE_BOUND_REASON);
  const settings = await loadSettings(db, tenantId);
  if (row.created_by === actor.userId && !settings.allowSelfApproval)
    throw forbidden('Không được tự duyệt phiếu do mình lập.');
  // Đủ thông tin bắt buộc mới ghi sổ, kể cả phiếu đã gửi duyệt từ trước khi luật trường bắt buộc chặt hơn.
  const errors = await submitErrors(db, tenantId, await loadVoucherRecord(db, tenantId, id));
  if (errors.length) throw invalidMany('FINANCE_SUBMIT_INVALID', errors);
  // Phiếu từng bị quy trình từ chối, nay loại phiếu duyệt trực tiếp: ghi nhận là duyệt trực tiếp.
  if (draftLike && row.approval_mode !== 'DIRECT')
    await db.query(`UPDATE finance_schema.vouchers SET approval_mode='DIRECT', updated_at=now() WHERE tenant_id=$1 AND id=$2`, [tenantId, id]);

  await postApproval(db, tenantId, row, actor, note);
}

/**
 * Ghi sổ và chuyển phiếu sang ĐÃ DUYỆT: dùng chung cho duyệt trực tiếp và cho kết quả "đã duyệt" của quy trình.
 * Chặn theo khoá sổ, ngày hạch toán, trạng thái tài khoản và số dư; lỗi nào cũng xảy ra TRƯỚC khi ghi dòng sổ cái nào.
 */
export async function postApproval(
  db: Db,
  tenantId: string,
  row: Row,
  decider: Decider,
  note?: string,
  /** Trường thêm vào sự kiện `finance.voucher.status-changed` (nguồn của phiếu có nguồn ngoài Quy trình). */
  eventExtra?: Readonly<Record<string, unknown>>,
): Promise<void> {
  const settings = await loadSettings(db, tenantId);
  const postingDate = dateOnly(row.posting_date);
  assertPostingDateAllowed(postingDate, settings.booksLockedUntil, todayVn());
  // Mã chính thức cấp ngay trong giao dịch ghi sổ: lỗi ghi sổ phía sau làm lùi cả bộ đếm, dãy số không bị thủng.
  const code = await assignOfficialCode(db, tenantId, row);
  const posted: Row = { ...row, code, official_code: code };
  await postEntries(db, tenantId, decider, toPostable(posted), { reversal: false, postedDate: postingDate, checkOpeningDate: true });
  await db.query(
    `UPDATE finance_schema.vouchers SET status='APPROVED', decided_by=$3, decided_by_name=$4, decided_at=now(), decision_note=$5, posted_at=now(), updated_at=now()
      WHERE tenant_id=$1 AND id=$2`,
    [tenantId, String(row.id), decider.userId, decider.displayName, note?.trim() || null],
  );
  await addEvent(db, tenantId, String(row.id), 'APPROVED', decider, note);
  await notifyOutcome(db, notificationFacts(tenantId, posted), 'APPROVED', decider.userId, decider.displayName, note ?? null, eventExtra);
}

/** Đưa phiếu về trạng thái đã xử lý không ghi sổ (từ chối hoặc huỷ), dùng chung cho thao tác thủ công và kết quả quy trình. */
export async function closeWithoutPosting(
  db: Db,
  tenantId: string,
  voucherId: string,
  status: 'REJECTED' | 'CANCELLED',
  decider: Decider,
  note: string | null,
  /** Trường nguồn thêm vào sự kiện (phiếu có nguồn ngoài Quy trình: không báo người đề nghị qua Tài chính). */
  eventExtra?: Readonly<Record<string, unknown>>,
): Promise<void> {
  const row = (
    await db.query(
      `UPDATE finance_schema.vouchers SET status=$3, decided_by=$4, decided_by_name=$5, decided_at=now(), decision_note=$6, updated_at=now()
        WHERE tenant_id=$1 AND id=$2 RETURNING *`,
      [tenantId, voucherId, status, decider.userId, decider.displayName, note?.trim() || null],
    )
  ).rows[0] as Row | undefined;
  await addEvent(db, tenantId, voucherId, status === 'REJECTED' ? 'REJECTED' : 'CANCELLED', decider, note);
  if (row) await notifyOutcome(db, notificationFacts(tenantId, row), status, decider.userId, decider.displayName, note, eventExtra);
}

/** Từ chối: người lập có thể sửa và gửi lại. Bắt buộc có lý do. */
export async function rejectVoucher(db: Db, tenantId: string, actor: FinanceActor, id: string, note: string | undefined): Promise<void> {
  const row = await lockVoucher(db, tenantId, actor, id);
  const kind = row.kind as FinanceVoucherKind;
  if (!canApprove(actor, kind)) throw forbidden('Bạn không có quyền từ chối loại phiếu này.');
  if (row.status !== 'PENDING') throw conflict('FINANCE_VOUCHER_STATE', 'Phiếu không ở trạng thái chờ duyệt.');
  if (row.approval_mode !== 'DIRECT') throw conflict('FINANCE_PROCEDURE_MANAGED', 'Phiếu đang duyệt qua quy trình; xử lý trong quy trình.');
  const reason = note?.trim();
  if (!reason) throw invalid('Nhập lý do từ chối.');
  if (row.created_by === actor.userId) throw forbidden('Người lập muốn rút phiếu thì dùng Huỷ phiếu.');
  await db.query(
    `UPDATE finance_schema.vouchers SET status='REJECTED', decided_by=$3, decided_by_name=$4, decided_at=now(), decision_note=$5, updated_at=now()
      WHERE tenant_id=$1 AND id=$2`,
    [tenantId, id, actor.userId, actor.displayName, reason],
  );
  await addEvent(db, tenantId, id, 'REJECTED', actor, reason);
  await notifyOutcome(db, notificationFacts(tenantId, row), 'REJECTED', actor.userId, actor.displayName, reason);
}

/** Ghi chú mặc định khi Huỷ không kèm lý do (Huỷ không còn hỏi xác nhận hay lý do). */
export const DEFAULT_CANCEL_NOTE = 'Huỷ phiếu';

/**
 * Xoá hẳn một phiếu CHƯA TỪNG GHI SỔ. Bảng con (dòng chi tiết, hoá đơn, đính kèm, nhật ký phiếu, nguồn, lần gửi quy trình) xoá theo
 * khoá ngoại. Nhật ký phiếu (`voucher_events`) đi theo phiếu nên dấu vết của lần xoá nằm ở sự kiện `finance.voucher.status-changed`
 * (CANCELLED, người thao tác, lý do) ghi vào outbox trong cùng giao dịch — chính sự kiện "Phiếu đã bị huỷ" vẫn báo cho người lập.
 * Sổ cái chỉ được thêm: phiếu còn bút toán thì không xoá được (người gọi đảo bút toán thay vì xoá).
 */
export async function deleteVoucherRow(
  db: Db,
  tenantId: string,
  row: Row,
  decider: Decider,
  note: string | null,
  /** Trường nguồn thêm vào sự kiện (phiếu có nguồn ngoài Quy trình: không báo người đề nghị qua Tài chính). */
  eventExtra?: Readonly<Record<string, unknown>>,
): Promise<void> {
  const id = String(row.id);
  const ledger = await db.query(`SELECT 1 FROM finance_schema.ledger_entries WHERE voucher_id=$1 LIMIT 1`, [id]);
  if (ledger.rows.length) throw conflict('FINANCE_VOUCHER_POSTED', 'Phiếu đã có bút toán trên sổ cái; không xoá được, chỉ đảo bút toán được.');
  await notifyOutcome(
    db,
    notificationFacts(tenantId, row),
    'CANCELLED',
    decider.userId,
    decider.displayName,
    `${note?.trim() || DEFAULT_CANCEL_NOTE} (đã xoá phiếu)`,
    eventExtra,
  );
  await db.query(`DELETE FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2`, [tenantId, id]);
}

/**
 * Huỷ phiếu thường (không có nguồn), không hỏi xác nhận:
 * - phiếu chưa ghi sổ (nháp, chờ duyệt, bị từ chối): XOÁ hẳn. Người lập huỷ phiếu của mình; người duyệt huỷ phiếu đã gửi duyệt;
 * - phiếu đã ghi sổ: đảo bút toán vào hôm nay rồi chuyển ĐÃ HUỶ — ẩn khỏi mọi danh sách; dòng phiếu còn giữ vì bút toán gốc và
 *   bút toán đảo trên sổ cái (chỉ thêm, không xoá) vẫn trỏ về nó. Chỉ người có quyền duyệt.
 * Phiếu đang chạy quy trình duyệt thì nơi gọi huỷ hồ sơ bên Procedure trước.
 */
export function assertCanCancelUnposted(actor: FinanceActor, row: { kind: FinanceVoucherKind; created_by: unknown; status: unknown }): void {
  const owner = row.created_by === actor.userId && canCreate(actor, row.kind);
  const approver = row.status !== 'DRAFT' && canApprove(actor, row.kind);
  if (!canDeleteVoucher(actor, row.kind) || (!owner && !approver)) {
    throw forbidden('Bạn không có quyền huỷ và xoá phiếu chưa ghi sổ.');
  }
}

export async function cancelVoucher(
  db: Db,
  tenantId: string,
  actor: FinanceActor,
  id: string,
  note: string | undefined,
): Promise<{ id: string; code: string; deleted: boolean }> {
  const row = await lockVoucher(db, tenantId, actor, id);
  const kind = row.kind as FinanceVoucherKind;
  const reason = note?.trim() || DEFAULT_CANCEL_NOTE;
  if (row.approval_mode === 'INHERITED') throw sourceManaged();
  if (row.status === 'CANCELLED') throw conflict('FINANCE_VOUCHER_STATE', 'Phiếu đã huỷ.');
  if (row.status === 'APPROVED') {
    if (!canReverse(actor, kind)) throw forbidden('Bạn không có quyền đảo phiếu đã ghi sổ.');
    await postReversalBy(db, tenantId, row, actor, reason);
    return { id, code: String(row.code), deleted: false };
  }
  assertCanCancelUnposted(actor, { kind, created_by: row.created_by, status: row.status });
  await deleteVoucherRow(db, tenantId, row, actor, reason);
  return { id, code: String(row.code), deleted: true };
}

/**
 * Huỷ phiếu đã ghi sổ bằng bút toán đảo ghi vào ngày hôm nay (kỳ đang mở), không sửa số của kỳ đã qua.
 * Kỳ đã khoá sổ vẫn đảo được vì bút toán đảo nằm ở kỳ hiện tại.
 */
export async function reverseVoucher(db: Db, tenantId: string, actor: FinanceActor, id: string, note: string | undefined): Promise<void> {
  const row = await lockVoucher(db, tenantId, actor, id);
  const kind = row.kind as FinanceVoucherKind;
  // Phiếu tạo từ hồ sơ quy trình chỉ đảo theo hồ sơ: huỷ hiệu lực hồ sơ thì phiếu tự đảo. Phiếu nguồn phân hệ khác (Bán hàng)
  // thì người có quyền đảo phiếu xử lý như phiếu thường; sự kiện REVERSED mang nguồn để phân hệ đó đảo phần của mình.
  let external: Row | undefined;
  if (row.approval_mode === 'INHERITED') {
    const source = (
      await db.query(`SELECT * FROM finance_schema.voucher_sources WHERE tenant_id=$1 AND voucher_id=$2 FOR UPDATE`, [tenantId, id])
    ).rows[0] as Row | undefined;
    if (!source || isProcedureSource(source))
      throw conflict(
        'FINANCE_SOURCE_MANAGED',
        `Phiếu thuộc hồ sơ ${source ? String(source.instance_code) : 'quy trình'}; huỷ hiệu lực hồ sơ để đảo phiếu.`,
      );
    external = source;
  }
  if (!canReverse(actor, kind)) throw forbidden('Bạn không có quyền đảo phiếu đã ghi sổ.');
  if (row.status !== 'APPROVED') throw conflict('FINANCE_VOUCHER_STATE', 'Chỉ đảo được phiếu đã duyệt và ghi sổ.');
  const reason = note?.trim();
  if (!reason) throw invalid('Nhập lý do huỷ phiếu đã ghi sổ.');
  await postReversalBy(db, tenantId, row, actor, reason, external ? sourceEventFields(external) : undefined);
  if (external)
    await db.query(
      `UPDATE finance_schema.voucher_sources SET status='REVERSED', handling_by=NULL, handling_by_name=NULL, handling_since=NULL, updated_at=now()
        WHERE tenant_id=$1 AND voucher_id=$2`,
      [tenantId, id],
    );
}

/** Nguồn Quy trình (mặc định cho dòng tạo trước khi có cột `source_module`). */
export function isProcedureSource(source: Row): boolean {
  return (optStr(source.source_module) ?? FINANCE_SOURCE_MODULE_PROCEDURE) === FINANCE_SOURCE_MODULE_PROCEDURE;
}

/**
 * Người đề nghị của phiếu có nguồn ngoài Quy trình (người thu bên CRM). Phiếu mới do hệ thống lập (`created_by` là tài khoản hệ thống
 * của Tài chính), người đề nghị nằm ở `snapshot.requestedBy`; phiếu tạo trước thay đổi này không có trường đó, khi ấy người lập
 * (`created_by`) chính là người đề nghị. Nguồn Quy trình trả null (người khởi tạo hồ sơ vẫn là người lập như trước).
 */
export function sourceRequester(source: Row, voucher: Row): { userId: string; name: string | null } | null {
  if (isProcedureSource(source)) return null;
  const snapshot = (source.snapshot ?? {}) as { requestedBy?: unknown; requestedByName?: unknown };
  if (typeof snapshot.requestedBy === 'string' && snapshot.requestedBy)
    return { userId: snapshot.requestedBy, name: typeof snapshot.requestedByName === 'string' ? snapshot.requestedByName : null };
  return { userId: String(voucher.created_by), name: optStr(voucher.created_by_name) };
}

/** Trường nguồn đưa vào sự kiện của phiếu có nguồn. */
export function sourceEventFields(source: Row): { sourceModule: FinanceSourceModule; sourceRef: string | null } {
  return {
    sourceModule: (optStr(source.source_module) ?? FINANCE_SOURCE_MODULE_PROCEDURE) as FinanceSourceModule,
    sourceRef: optStr(source.source_ref),
  };
}

/**
 * Ghi bút toán đảo (ngày hôm nay) và chuyển phiếu đã ghi sổ sang ĐÃ HUỶ. Dùng chung cho thao tác thủ công và cho phiếu có nguồn
 * khi hồ sơ bị huỷ hiệu lực; người gọi kiểm quyền và trạng thái. Khoá sổ hoặc số dư không đủ thì ném lỗi trước khi ghi gì.
 */
export async function postReversal(
  db: Db,
  tenantId: string,
  row: Row,
  decider: Decider,
  reason: string,
  eventExtra?: Readonly<Record<string, unknown>>,
): Promise<void> {
  const settings = await loadSettings(db, tenantId);
  const today = todayVn();
  assertPostingDateAllowed(today, settings.booksLockedUntil, today);
  await postEntries(db, tenantId, decider, toPostable(row), { reversal: true, postedDate: today, checkOpeningDate: false });
  await db.query(
    `UPDATE finance_schema.vouchers SET status='CANCELLED', decided_by=$3, decided_by_name=$4, decided_at=now(), decision_note=$5, updated_at=now()
      WHERE tenant_id=$1 AND id=$2`,
    [tenantId, String(row.id), decider.userId, decider.displayName, reason],
  );
  await addEvent(db, tenantId, String(row.id), 'REVERSED', decider, reason);
  await notifyOutcome(db, notificationFacts(tenantId, row), 'REVERSED', decider.userId, decider.displayName, reason, eventExtra);
}

/** Đảo phiếu theo thao tác của người dùng: quyền đảo không kèm quyền xem số dư nên lỗi trả về theo quyền của người đó. */
async function postReversalBy(
  db: Db,
  tenantId: string,
  row: Row,
  actor: FinanceActor,
  reason: string,
  eventExtra?: Readonly<Record<string, unknown>>,
): Promise<void> {
  try {
    await postReversal(db, tenantId, row, actor, reason, eventExtra);
  } catch (error) {
    if (!(error instanceof FinanceError)) throw error;
    throw new FinanceError(error.code, balanceMessageFor(actor, error.message), error.status, error.details);
  }
}

/**
 * Huỷ ghi sổ: ghi bút toán đảo (ngày hôm nay, kỳ đang mở) cho phiếu đã ghi sổ MÀ KHÔNG chuyển phiếu sang Đã huỷ — phiếu được trả
 * về nháp và ghi sổ lại sau (sổ cái chỉ thêm: dòng gốc, dòng đảo rồi dòng ghi sổ mới). Khoá sổ hoặc số dư không đủ thì ném lỗi
 * TRƯỚC khi ghi gì. Người gọi đổi trạng thái phiếu/nguồn và phát sự kiện.
 */
export async function reverseLedgerForUnpost(db: Db, tenantId: string, row: Row, decider: Decider): Promise<void> {
  const settings = await loadSettings(db, tenantId);
  const today = todayVn();
  assertPostingDateAllowed(today, settings.booksLockedUntil, today);
  await postEntries(db, tenantId, decider, toPostable(row), { reversal: true, postedDate: today, checkOpeningDate: false });
}

/** Lỗi nếu đảo phiếu này vào hôm nay: kỳ hiện tại đã khoá sổ, hoặc tài khoản không đủ số dư cho bút toán đảo. Chỉ đọc. */
export async function reversalBlocker(db: Db, tenantId: string, row: Row): Promise<string | null> {
  const settings = await loadSettings(db, tenantId);
  const today = todayVn();
  if (settings.booksLockedUntil && today <= settings.booksLockedUntil)
    return `Sổ đã khoá đến ngày ${settings.booksLockedUntil}; không ghi được bút toán đảo phiếu ${String(row.code)} vào hôm nay.`;
  const plan = ledgerPlan(toPostable(row), true).filter((entry) => entry.amount < 0);
  if (!plan.length) return null;
  const rows = (
    await db.query(
      `SELECT a.id, a.name, a.allow_negative,
              a.opening_balance + COALESCE((SELECT SUM(l.amount) FROM finance_schema.ledger_entries l WHERE l.account_id = a.id), 0) AS balance
         FROM finance_schema.accounts a WHERE a.tenant_id = $1 AND a.id = ANY($2::uuid[])`,
      [tenantId, plan.map((entry) => entry.accountId)],
    )
  ).rows as Row[];
  for (const entry of plan) {
    const account = rows.find((candidate) => String(candidate.id) === entry.accountId);
    if (account && !account.allow_negative && num(account.balance) + entry.amount < 0)
      return `Số dư ${String(account.name)} không đủ để đảo phiếu ${String(row.code)}${balanceFigures(num(account.balance), -entry.amount)}.`;
  }
  return null;
}
