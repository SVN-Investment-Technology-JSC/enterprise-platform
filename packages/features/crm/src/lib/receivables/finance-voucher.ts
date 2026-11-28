import { authFetch } from '@enterprise-platform/shared-ui';

/**
 * Xem nhanh phiếu Tài chính của một lần thu, gọi thẳng API Tài chính bằng phiên của người dùng (`authFetch`) để Tài chính
 * tự kiểm quyền. Phân hệ Bán hàng không phụ thuộc gói của Tài chính: kiểu dưới đây chỉ là phần nhỏ của `FinanceVoucher`
 * (`@enterprise-platform/contracts-finance`) mà hộp xem nhanh dùng, Tài chính chỉ được thêm trường nên kiểu này không vỡ.
 */
export const FINANCE_VOUCHER_API_ROOT = '/api/finance/v1';

export type FinanceVoucherKindLite = 'RECEIPT' | 'PAYMENT' | 'TRANSFER';
export type FinanceVoucherStatusLite = 'DRAFT' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
export type FinanceSourceStatusLite = 'OPEN' | 'RETURNED' | 'POSTED' | 'CLOSED' | 'REVERSAL_PENDING' | 'REVERSED';

export interface FinanceVoucherLineLite {
  readonly id?: string;
  readonly lineNo?: number;
  readonly description: string;
  readonly quantity: number;
  readonly unitAmount: number;
  readonly total: number;
}

export interface FinanceVoucherEventLite {
  readonly id: string;
  readonly action: string;
  readonly actorId: string | null;
  readonly actorName: string | null;
  readonly note: string | null;
  readonly createdAt: string;
}

/** `GET /api/finance/v1/vouchers/:id` (phần dùng ở hộp xem nhanh). */
export interface FinanceVoucherLite {
  readonly id: string;
  readonly kind: FinanceVoucherKindLite;
  readonly code: string;
  readonly voucherDate: string;
  readonly postingDate: string;
  readonly content: string;
  readonly accountName: string | null;
  readonly counterpartyGroupName: string | null;
  readonly counterpartyName: string | null;
  readonly totalAmount: number;
  readonly status: FinanceVoucherStatusLite;
  readonly createdByName: string | null;
  readonly requestedByName?: string | null;
  readonly decidedByName: string | null;
  readonly decidedAt: string | null;
  readonly decisionNote: string | null;
  readonly officialCode: string | null;
  readonly posted: boolean;
  readonly lines: readonly FinanceVoucherLineLite[];
  readonly events: readonly FinanceVoucherEventLite[];
  readonly source: {
    readonly status: FinanceSourceStatusLite;
    readonly requestedByName?: string | null;
  } | null;
}

export type FinanceVoucherLoad =
  | { readonly ok: true; readonly voucher: FinanceVoucherLite }
  | { readonly ok: false; readonly reason: 'forbidden' | 'missing' | 'error'; readonly message: string };

export const FINANCE_VOUCHER_FORBIDDEN = 'Bạn không có quyền xem phiếu này.';
export const FINANCE_VOUCHER_MISSING = 'Phiếu đã bị xoá.';

/** Đọc phiếu; 403/404 trả lý do để hộp hiện câu dễ hiểu thay vì lỗi chung. */
export async function loadFinanceVoucher(voucherId: string): Promise<FinanceVoucherLoad> {
  let response: Response;
  try {
    response = await authFetch(`${FINANCE_VOUCHER_API_ROOT}/vouchers/${encodeURIComponent(voucherId)}`);
  } catch {
    return { ok: false, reason: 'error', message: 'Không kết nối được Tài chính. Vui lòng thử lại.' };
  }
  if (response.status === 401) {
    window.location.assign('/');
    return { ok: false, reason: 'error', message: 'Phiên đăng nhập đã hết.' };
  }
  if (response.status === 403) return { ok: false, reason: 'forbidden', message: FINANCE_VOUCHER_FORBIDDEN };
  if (response.status === 404) return { ok: false, reason: 'missing', message: FINANCE_VOUCHER_MISSING };
  const body = (await response.json().catch(() => null)) as unknown;
  if (!response.ok || !body || typeof body !== 'object') {
    const message = body && typeof body === 'object' ? (body as { message?: unknown }).message : undefined;
    return {
      ok: false,
      reason: 'error',
      message: typeof message === 'string' && message ? message : 'Không tải được phiếu Tài chính.',
    };
  }
  return { ok: true, voucher: body as FinanceVoucherLite };
}

const KIND_PATH: Readonly<Record<FinanceVoucherKindLite, string>> = { RECEIPT: 'receipts', PAYMENT: 'payments', TRANSFER: 'transfers' };

/** Trang phiếu đầy đủ trong Tài chính (cùng dạng `voucherDeepLink` của thông báo Tài chính). */
export function financeVoucherDeepLink(voucherId: string, kind: FinanceVoucherKindLite = 'RECEIPT'): string {
  return `/modules/finance/${KIND_PATH[kind] ?? KIND_PATH.RECEIPT}/${encodeURIComponent(voucherId)}`;
}

/** Trạng thái phiếu theo cách người thu tiền hiểu (khác hai trạng thái Nháp/Đã duyệt của màn Tài chính). */
export type FinanceVoucherState = 'PENDING' | 'POSTED' | 'RETURNED' | 'REVERSED' | 'CANCELLED';

export const FINANCE_VOUCHER_STATE_LABELS: Readonly<Record<FinanceVoucherState, string>> = {
  PENDING: 'Chờ ghi sổ',
  POSTED: 'Đã ghi sổ',
  RETURNED: 'Bị trả lại',
  REVERSED: 'Đã đảo',
  CANCELLED: 'Đã huỷ',
};

export const FINANCE_VOUCHER_STATE_TONE: Readonly<Record<FinanceVoucherState, 'neutral' | 'info' | 'success' | 'warning' | 'danger'>> = {
  PENDING: 'warning',
  POSTED: 'success',
  RETURNED: 'danger',
  REVERSED: 'neutral',
  CANCELLED: 'neutral',
};

const hasEvent = (voucher: FinanceVoucherLite, action: string) => voucher.events.some((event) => event.action === action);

export function financeVoucherState(voucher: FinanceVoucherLite): FinanceVoucherState {
  const source = voucher.source?.status;
  if (source === 'REVERSED') return 'REVERSED';
  if (voucher.status === 'CANCELLED') return voucher.officialCode || hasEvent(voucher, 'REVERSED') ? 'REVERSED' : 'CANCELLED';
  if (voucher.status === 'APPROVED' || voucher.posted) return 'POSTED';
  if (source === 'RETURNED') return 'RETURNED';
  if (source === 'CLOSED') return 'CANCELLED';
  return 'PENDING';
}

function latestEvent(voucher: FinanceVoucherLite, actions: readonly string[]): FinanceVoucherEventLite | undefined {
  return voucher.events
    .filter((event) => actions.includes(event.action))
    .reduce<FinanceVoucherEventLite | undefined>((latest, event) => (!latest || event.createdAt > latest.createdAt ? event : latest), undefined);
}

/** Một lần kế toán xử lý phiếu: ghi sổ, trả lại, đảo hoặc huỷ. */
export interface FinanceVoucherDecision {
  readonly label: string;
  readonly actorName: string | null;
  readonly at: string | null;
  readonly note: string | null;
}

/** Ai ghi sổ (duyệt), trả lại, đảo phiếu và lúc nào, theo trạng thái hiện tại. */
export function financeVoucherDecisions(voucher: FinanceVoucherLite, state = financeVoucherState(voucher)): FinanceVoucherDecision[] {
  const decisions: FinanceVoucherDecision[] = [];
  if (state === 'POSTED' || state === 'REVERSED') {
    const posted = latestEvent(voucher, ['APPROVED']);
    if (posted) decisions.push({ label: 'Người ghi sổ', actorName: posted.actorName, at: posted.createdAt, note: null });
    else if (state === 'POSTED' && (voucher.decidedByName || voucher.decidedAt))
      decisions.push({ label: 'Người ghi sổ', actorName: voucher.decidedByName, at: voucher.decidedAt, note: null });
  }
  if (state === 'RETURNED') {
    const returned = latestEvent(voucher, ['RETURNED', 'REJECTED']);
    decisions.push({
      label: 'Người trả lại',
      actorName: returned?.actorName ?? voucher.decidedByName,
      at: returned?.createdAt ?? voucher.decidedAt,
      note: returned?.note ?? voucher.decisionNote,
    });
  }
  if (state === 'REVERSED' || state === 'CANCELLED') {
    const closed = latestEvent(voucher, state === 'REVERSED' ? ['REVERSED', 'CANCELLED'] : ['CANCELLED']);
    if (closed) decisions.push({ label: state === 'REVERSED' ? 'Người đảo' : 'Người huỷ', actorName: closed.actorName, at: closed.createdAt, note: closed.note });
  }
  return decisions;
}

/** Người đề nghị bên CRM (người thu tiền); phiếu cũ không có thì để trống. */
export function financeVoucherRequester(voucher: FinanceVoucherLite): string | null {
  return voucher.requestedByName ?? voucher.source?.requestedByName ?? null;
}
