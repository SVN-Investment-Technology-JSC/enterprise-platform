import { randomUUID } from 'node:crypto';
import { createIntegrationEvent } from '@enterprise-platform/contracts-integration';
import {
  FINANCE_KIND_PERMISSIONS,
  FINANCE_SOURCE_MODULE_PROCEDURE,
  FINANCE_VOUCHER_KIND_LABELS,
  formatFinanceMoney,
  type FinanceVoucherKind,
} from '@enterprise-platform/contracts-finance';
import { withoutBalances } from '../domain/finance.access.js';
import { FINANCE_SYSTEM_ACTOR_ID } from '../domain/procedure-attributes.js';
import { num, optStr, type Db } from './finance.database.js';

/**
 * Sự kiện thông báo của Tài chính, ghi vào outbox CÙNG giao dịch với thay đổi của phiếu: phiếu và thông báo cùng có hoặc cùng không.
 * Worker đẩy outbox lên RabbitMQ, notification-worker giải người nhận theo chính sách trong `notification-catalog` rồi realtime-api
 * đẩy qua socket tới đúng người dùng. Người nhận KHÔNG được liệt kê ở đây (trừ người lập): người đang giữ quyền duyệt có thể đổi
 * giữa lúc tạo phiếu và lúc gửi thông báo, nên quyền đi cùng sự kiện và được giải lúc gửi.
 */

export interface VoucherNotificationFacts {
  readonly tenantId: string;
  readonly voucherId: string;
  readonly kind: FinanceVoucherKind;
  readonly code: string;
  readonly content: string;
  readonly totalAmount: number;
  /** Người lập; null khi phiếu do hệ thống lập (phiếu thu tự động từ CRM): không ai nhận thông báo "người lập". */
  readonly requesterUserId: string | null;
  readonly requesterName: string | null;
}

/**
 * Dữ kiện của phiếu cần cho nội dung thông báo, lấy từ một dòng phiếu đã đọc (cột thô, đặt ở đây — không phải
 * `vouchers.store.ts`/`voucher-workflow.ts` — để cả hai module đó dùng lại được mà không tạo vòng import).
 */
export function notificationFacts(tenantId: string, row: Record<string, unknown>): VoucherNotificationFacts {
  return {
    tenantId,
    voucherId: String(row.id),
    kind: row.kind as FinanceVoucherKind,
    code: String(row.code),
    content: String(row.content),
    totalAmount: num(row.total_amount),
    requesterUserId: String(row.created_by) === FINANCE_SYSTEM_ACTOR_ID ? null : String(row.created_by),
    requesterName: optStr(row.created_by_name),
  };
}

/** Quyền duyệt đúng loại phiếu; `finance.manage` luôn được tính vì Tài chính coi nó thoả mọi quyền Tài chính. */
export function approverPermissionsFor(kind: FinanceVoucherKind): string[] {
  return [FINANCE_KIND_PERMISSIONS[kind].approve, 'finance.manage'];
}

const KIND_PATH = { RECEIPT: 'receipts', PAYMENT: 'payments', TRANSFER: 'transfers' } as const;

/** Đường mở thẳng phiếu trong Tài chính (khớp `notificationDeepLink`). */
export const voucherDeepLink = (kind: FinanceVoucherKind, voucherId: string): string => `/modules/finance/${KIND_PATH[kind]}/${voucherId}`;

const subjectOf = (facts: VoucherNotificationFacts) =>
  `${FINANCE_VOUCHER_KIND_LABELS[facts.kind]} ${facts.code} (${formatFinanceMoney(facts.totalAmount)} đ)`;

function emitter(db: Db, facts: VoucherNotificationFacts, type: string, payload: Record<string, unknown>) {
  const event = createIntegrationEvent({
    id: randomUUID(),
    type,
    version: 1,
    tenantId: facts.tenantId,
    source: 'finance',
    correlationId: facts.voucherId,
    payload: { voucherId: facts.voucherId, voucherKind: facts.kind, voucherCode: facts.code, deepLink: voucherDeepLink(facts.kind, facts.voucherId), ...payload },
  });
  return db.query(
    `INSERT INTO integration_schema.outbox_events (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
     VALUES ($1, 'finance-voucher', $2, $3, $4, $5::jsonb, $6)`,
    [event.id, event.correlationId, event.type, event.version, JSON.stringify(event), event.occurredAt],
  );
}

/** Phiếu duyệt trực tiếp vừa vào hàng chờ: báo người có quyền duyệt loại phiếu này. */
export async function notifyApprovalRequested(db: Db, facts: VoucherNotificationFacts): Promise<void> {
  await emitter(db, facts, 'finance.approval.requested', {
    approvalPermissions: approverPermissionsFor(facts.kind),
    summary: `${subjectOf(facts)}${facts.requesterName ? ` do ${facts.requesterName} lập` : ''} đang chờ bạn phê duyệt: ${facts.content}`.slice(0, 500),
    actorUserId: facts.requesterUserId,
  });
}

/**
 * Phiếu có nguồn từ phân hệ khác (phiếu thu từ lần thu của CRM) vừa vào hàng chờ ghi sổ, hoặc được gửi lại sau khi bị trả lại:
 * báo người có quyền duyệt phiếu thu. Người đề nghị (người thu bên CRM) là người thao tác nên không tự nhận; mỗi lần gửi là một
 * sự kiện riêng (khoá nguồn của thông báo gồm id sự kiện) để lần gửi lại không bị gộp mất.
 */
export async function notifyExternalSourceRequested(
  db: Db,
  facts: VoucherNotificationFacts,
  source: { readonly requesterUserId: string; readonly requesterName: string | null; readonly sourceCode: string; readonly sourceLabel: string; readonly resent: boolean },
): Promise<void> {
  const who = source.requesterName?.trim() ? ` do ${source.requesterName.trim()} đề nghị` : '';
  await emitter(db, facts, 'finance.approval.requested', {
    approvalPermissions: approverPermissionsFor(facts.kind),
    title: source.resent ? `Phiếu thu từ ${source.sourceLabel} được gửi lại, chờ ghi sổ` : `Phiếu thu từ ${source.sourceLabel} chờ ghi sổ`,
    summary: `${subjectOf(facts)} từ lần thu ${source.sourceCode} của ${source.sourceLabel}${who} ${
      source.resent ? 'đã được sửa và gửi lại, đang chờ ghi sổ' : 'đang chờ ghi sổ'
    }: ${facts.content}`.slice(0, 500),
    actorUserId: source.requesterUserId,
    sourceCode: source.sourceCode,
  });
}

/** Sự kiện của phiếu có nguồn ngoài Quy trình (CRM): người đề nghị theo dõi ở phân hệ nguồn, Tài chính không báo họ. */
export const isExternalSourceExtra = (extra: Readonly<Record<string, unknown>>): boolean =>
  typeof extra['sourceModule'] === 'string' && extra['sourceModule'] !== FINANCE_SOURCE_MODULE_PROCEDURE;

export type VoucherOutcome = 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'REVERSED';

/** `verb`: câu bị động khi không rõ người thao tác; `act`: câu chủ động "<người> <act> <phiếu>" (gọn và tự nhiên hơn). */
const OUTCOME_TEXT: Readonly<Record<VoucherOutcome, { title: string; verb: string; act: string }>> = {
  APPROVED: { title: 'Phiếu đã được duyệt', verb: 'đã được duyệt và ghi sổ', act: 'đã duyệt và ghi sổ' },
  REJECTED: { title: 'Phiếu bị từ chối', verb: 'bị từ chối', act: 'đã từ chối' },
  CANCELLED: { title: 'Phiếu đã bị huỷ', verb: 'đã bị huỷ', act: 'đã huỷ' },
  REVERSED: { title: 'Phiếu đã ghi sổ bị huỷ', verb: 'đã được huỷ và đảo bút toán', act: 'đã huỷ và đảo bút toán' },
};

/** "Phiếu chi …" → "phiếu chi …" để đứng giữa câu. */
const lowerFirst = (value: string): string => value.charAt(0).toLocaleLowerCase('vi') + value.slice(1);

/**
 * Kết quả xử lý phiếu báo cho người lập. `deciderUserId` là người thao tác: chính sách loại họ ra, nên người lập tự huỷ phiếu
 * của mình không tự nhận thông báo. Lý do/ghi chú xử lý được đưa vào nội dung để người lập biết cần sửa gì.
 *
 * Phiếu có nguồn ngoài Quy trình (`extra.sourceModule`, ví dụ `crm`): sự kiện vẫn phát (bên nguồn nghe REVERSED, nhật ký xoá phiếu
 * nằm ở đây) nhưng không có người nhận: người đề nghị bên CRM được CRM báo bằng thông báo riêng, có đường mở lần thu.
 */
export async function notifyOutcome(
  db: Db,
  facts: VoucherNotificationFacts,
  outcome: VoucherOutcome,
  deciderUserId: string,
  deciderName: string | null,
  note: string | null,
  /** Trường thêm vào payload (ví dụ `sourceModule`, `sourceRef` của phiếu nguồn Bán hàng để Bán hàng lọc sự kiện của mình). */
  extra: Readonly<Record<string, unknown>> = {},
): Promise<void> {
  const text = OUTCOME_TEXT[outcome];
  const reason = note?.trim() ? ` Ghi chú: ${note.trim()}` : '';
  const decider = deciderName?.trim();
  const sentence = decider
    ? `${decider} ${text.act} ${lowerFirst(subjectOf(facts))}.`
    : `${subjectOf(facts)} ${text.verb}.`;
  await emitter(db, facts, 'finance.voucher.status-changed', {
    status: outcome,
    requesterUserId: isExternalSourceExtra(extra) ? null : facts.requesterUserId,
    title: text.title,
    summary: `${sentence}${reason}`.slice(0, 500),
    actorUserId: deciderUserId,
    ...extra,
  });
}

/**
 * Quy trình đã duyệt mà chưa ghi sổ được: báo người lập (kèm lý do) và những người có quyền duyệt để xử lý rồi "Áp lại".
 * Người lập có thể không được xem số dư nên lý do gửi họ không có con số.
 */
export async function notifyNeedsAttention(db: Db, facts: VoucherNotificationFacts, reason: string): Promise<void> {
  const summary = (text: string) => `${subjectOf(facts)} đã được quy trình duyệt nhưng chưa ghi sổ được: ${text}`.slice(0, 500);
  await emitter(db, facts, 'finance.voucher.needs-attention', {
    recipientUserIds: facts.requesterUserId ? [facts.requesterUserId] : [],
    summary: summary(withoutBalances(reason)),
  });
  await emitter(db, facts, 'finance.voucher.needs-attention-approvers', { approvalPermissions: approverPermissionsFor(facts.kind), summary: summary(reason) });
}
