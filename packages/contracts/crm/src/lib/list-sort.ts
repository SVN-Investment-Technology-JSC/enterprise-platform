import type { CustomerSummary } from './customers.js';
import type { ContractSummary } from './contracts.js';
import type { Activity, Lead, OpportunitySummary } from './opportunities.js';
import type { SalesOrderSummary } from './orders.js';
import type { QuoteSummary } from './quotes.js';
import type { ReceiptSummary, ReceivableAdjustment } from './receivables.js';
import type { WarrantyCaseSummary } from './warranty.js';

/**
 * Sắp xếp danh sách phân trang theo số trang (có `page`) phía server.
 *
 * Tham số query `sort=<key>` sắp tăng dần, `sort=-<key>` giảm dần; `key` là tên trường của dòng danh sách (dùng
 * thẳng `dataIndex` của cột). Chỉ nhận các khoá trong bộ `*_SORT_KEYS` của từng danh sách; khoá lạ hoặc rỗng thì
 * giữ thứ tự mặc định (không báo lỗi). Chữ so sánh không phân biệt hoa thường; giá trị rỗng luôn nằm cuối. Phân
 * trang keyset (`cursor`) luôn theo thứ tự mặc định và bỏ qua `sort`.
 *
 * Mỗi bộ khoá phủ mọi trường của dòng danh sách (kiểm ở `list-sort.spec.ts`). Trường id người dùng (`ownerUserId`,
 * `createdBy`...) sắp theo id vì tên người nằm ở phân hệ khác; trường đối tượng sắp theo tên: `pipeline` theo tên luồng,
 * `stageInfo` theo tên giai đoạn (còn `stage` theo thứ tự giai đoạn trong luồng); `serials` theo serial đầu tiên.
 */
export type CrmSortDirection = 'asc' | 'desc';

export const CUSTOMER_SORT_KEYS = [
  'id',
  'code',
  'name',
  'taxCode',
  'province',
  'region',
  'kind',
  'kindName',
  'groupId',
  'groupName',
  'ownerUserId',
  'primaryContactName',
  'updatedAt',
] as const satisfies readonly (keyof CustomerSummary)[];
export type CustomerSortKey = (typeof CUSTOMER_SORT_KEYS)[number];

export const OPPORTUNITY_SORT_KEYS = [
  'id',
  'name',
  'customerId',
  'customerCode',
  'customerName',
  'stage',
  'pipeline',
  'stageInfo',
  'probability',
  'expectedValue',
  'expectedCloseDate',
  'ownerUserId',
  'version',
  'updatedAt',
] as const satisfies readonly (keyof OpportunitySummary)[];
export type OpportunitySortKey = (typeof OPPORTUNITY_SORT_KEYS)[number];

export const LEAD_SORT_KEYS = [
  'id',
  'name',
  'contactName',
  'taxCode',
  'phone',
  'email',
  'source',
  'need',
  'note',
  'ownerUserId',
  'status',
  'convertedCustomerId',
  'convertedOpportunityId',
  'convertedAt',
  'version',
  'createdAt',
  'updatedAt',
] as const satisfies readonly (keyof Lead)[];
export type LeadSortKey = (typeof LEAD_SORT_KEYS)[number];

export const ACTIVITY_SORT_KEYS = [
  'id',
  'type',
  'subject',
  'description',
  'customerId',
  'customerName',
  'opportunityId',
  'opportunityName',
  'assigneeUserId',
  'dueAt',
  'status',
  'result',
  'completedAt',
  'completedBy',
  'version',
  'createdAt',
  'createdBy',
] as const satisfies readonly (keyof Activity)[];
export type ActivitySortKey = (typeof ACTIVITY_SORT_KEYS)[number];

export const QUOTE_SORT_KEYS = [
  'id',
  'code',
  'opportunityId',
  'opportunityName',
  'customerId',
  'customerCode',
  'customerName',
  'ownerUserId',
  'status',
  'currentVersion',
  'quoteName',
  'validUntil',
  'totalAmount',
  'updatedAt',
  'tracking',
] as const satisfies readonly (keyof QuoteSummary)[];
export type QuoteSortKey = (typeof QUOTE_SORT_KEYS)[number];

export const CONTRACT_SORT_KEYS = [
  'id',
  'code',
  'type',
  'title',
  'customerId',
  'customerCode',
  'customerName',
  'status',
  'validFrom',
  'validTo',
  'value',
  'ownerUserId',
  'quoteId',
  'quoteCode',
  'quoteName',
  'updatedAt',
] as const satisfies readonly (keyof ContractSummary)[];
export type ContractSortKey = (typeof CONTRACT_SORT_KEYS)[number];

export const SALES_ORDER_SORT_KEYS = [
  'id',
  'code',
  'source',
  'customerId',
  'customerCode',
  'customerName',
  'contractId',
  'contractCode',
  'quoteId',
  'quoteCode',
  'status',
  'orderDate',
  'expectedDeliveryDate',
  'totalAmount',
  'ownerUserId',
  'late',
  'outstanding',
  'anyDelivered',
  'updatedAt',
] as const satisfies readonly (keyof SalesOrderSummary)[];
export type SalesOrderSortKey = (typeof SALES_ORDER_SORT_KEYS)[number];

export const WARRANTY_CASE_SORT_KEYS = [
  'id',
  'code',
  'customerId',
  'customerCode',
  'customerName',
  'orderId',
  'orderCode',
  'cause',
  'status',
  'chargeable',
  'lineCount',
  'serials',
  'ownerUserId',
  'assigneeUserId',
  'createdAt',
  'updatedAt',
] as const satisfies readonly (keyof WarrantyCaseSummary)[];
export type WarrantyCaseSortKey = (typeof WARRANTY_CASE_SORT_KEYS)[number];

export const RECEIPT_SORT_KEYS = [
  'id',
  'code',
  'customerId',
  'customerCode',
  'customerName',
  'amount',
  'allocatedAmount',
  'method',
  'receiptDate',
  'status',
  'financeVoucherId',
  'financeVoucherCode',
  'createdBy',
  'createdAt',
  'updatedAt',
] as const satisfies readonly (keyof ReceiptSummary)[];
export type ReceiptSortKey = (typeof RECEIPT_SORT_KEYS)[number];

export const RECEIVABLE_ADJUSTMENT_SORT_KEYS = [
  'id',
  'code',
  'customerId',
  'customerCode',
  'customerName',
  'orderId',
  'orderCode',
  'entryId',
  'direction',
  'amount',
  'reason',
  'status',
  'sourceType',
  'sourceId',
  'approvedBy',
  'approvedAt',
  'cancelReason',
  'revision',
  'createdBy',
  'createdAt',
] as const satisfies readonly (keyof ReceivableAdjustment)[];
export type ReceivableAdjustmentSortKey = (typeof RECEIVABLE_ADJUSTMENT_SORT_KEYS)[number];
