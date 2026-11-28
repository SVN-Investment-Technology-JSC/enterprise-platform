import {
  CRM_RECEIPT_POSTED,
  CRM_RECEIPT_RETURNED,
  CRM_RECEIPT_REVERSED,
  CRM_RECEIPT_VOUCHER_FAILED,
  receiptDeepLink,
  type CrmReceiptEventPayload,
} from '@enterprise-platform/contracts-crm';
import { formatVnd } from '../domain/receivables.js';
import type { CrmSqlClient } from './audit-log.js';
import { writeCrmOutbox } from './crm-outbox.js';

export type ReceiptEventType =
  | typeof CRM_RECEIPT_POSTED
  | typeof CRM_RECEIPT_RETURNED
  | typeof CRM_RECEIPT_REVERSED
  | typeof CRM_RECEIPT_VOUCHER_FAILED;

/** Dữ kiện của lần thu đã đọc trong transaction (dòng vừa khoá). */
export interface ReceiptEventFacts {
  readonly id: string;
  readonly code: string;
  readonly customerId: string;
  readonly amount: number;
  /** Người thu (người ghi nhận lần thu). */
  readonly createdBy: string;
}

export interface ReceiptEventDetail {
  readonly voucherId: string | null;
  readonly voucherCode: string | null;
  readonly reason: string | null;
  readonly actorUserId: string | null;
  readonly actorName: string | null;
}

const clean = (value: string | null | undefined): string | null => (value?.trim() ? value.trim() : null);

/** Nội dung thông báo theo loại sự kiện; `subject` là "lần thu <mã> (<số tiền> đ) của khách <mã> - <tên>". */
function summaryOf(type: ReceiptEventType, subject: string, detail: ReceiptEventDetail): string {
  const actor = clean(detail.actorName);
  const reason = clean(detail.reason);
  const voucher = clean(detail.voucherCode);
  switch (type) {
    case CRM_RECEIPT_POSTED:
      return `${actor ?? 'Kế toán'} đã ghi sổ ${subject}${voucher ? `, phiếu thu ${voucher}` : ''}. Công nợ của khách đã giảm tương ứng.`;
    case CRM_RECEIPT_RETURNED:
      return `${actor ?? 'Kế toán'} đã trả lại ${subject}${reason ? `. Lý do: ${reason}` : ''}. Sửa và gửi lại, hoặc huỷ lần thu.`;
    case CRM_RECEIPT_REVERSED:
      return `Phiếu thu${voucher ? ` ${voucher}` : ''} của ${subject} đã bị đảo bên Tài chính; khoản nợ đã mở lại.${reason ? ` ${reason}` : ''}`;
    case CRM_RECEIPT_VOUCHER_FAILED:
      return `Tài chính không tạo được phiếu thu cho ${subject}${reason ? `: ${reason}` : ''}. Sửa và gửi lại, hoặc huỷ lần thu.`;
  }
}

/**
 * Ghi sự kiện của lần thu vào outbox bằng client của transaction đang mở (cùng commit với thay đổi trạng thái). Người nhận:
 * người thu và người phụ trách khách, trừ người thao tác (chính sách thông báo cũng loại `actorUserId`). Chỉ gọi khi trạng thái
 * thật sự đổi: nhận trùng sự kiện của Tài chính dừng ở bước kiểm trạng thái đích nên không ghi lặp.
 */
export async function writeReceiptEvent(
  client: CrmSqlClient,
  tenantId: string,
  type: ReceiptEventType,
  receipt: ReceiptEventFacts,
  detail: ReceiptEventDetail,
): Promise<void> {
  const customer = (
    await client.query<{ code: string; name: string; owner_user_id: string | null }>(
      `SELECT code, name, owner_user_id FROM crm_schema.customers WHERE id = $1`,
      [receipt.customerId],
    )
  ).rows[0];
  const recipients = [...new Set([receipt.createdBy, customer?.owner_user_id].filter((id): id is string => !!id))].filter(
    (id) => id !== detail.actorUserId,
  );
  const subject =
    `lần thu ${receipt.code} (${formatVnd(receipt.amount)} đ)` +
    (customer ? ` của khách ${customer.code} - ${customer.name}` : '');
  const payload: CrmReceiptEventPayload = {
    receiptId: receipt.id,
    receiptCode: receipt.code,
    customerId: receipt.customerId,
    customerCode: customer?.code ?? '',
    amount: receipt.amount,
    voucherId: detail.voucherId,
    voucherCode: clean(detail.voucherCode),
    reason: clean(detail.reason),
    actorUserId: detail.actorUserId,
    actorName: clean(detail.actorName),
    recipientUserIds: recipients,
    summary: summaryOf(type, subject, detail).slice(0, 500),
    deepLink: receiptDeepLink(receipt.customerId, receipt.id),
  };
  await writeCrmOutbox(client, tenantId, { type, aggregateType: 'crm-receipt', aggregateId: receipt.id, payload });
}
