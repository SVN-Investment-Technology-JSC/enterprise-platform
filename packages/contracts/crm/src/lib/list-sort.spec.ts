import type { ContractSummary } from './contracts.js';
import type { CustomerSummary } from './customers.js';
import {
  ACTIVITY_SORT_KEYS,
  CONTRACT_SORT_KEYS,
  CUSTOMER_SORT_KEYS,
  LEAD_SORT_KEYS,
  OPPORTUNITY_SORT_KEYS,
  QUOTE_SORT_KEYS,
  RECEIPT_SORT_KEYS,
  RECEIVABLE_ADJUSTMENT_SORT_KEYS,
  SALES_ORDER_SORT_KEYS,
  WARRANTY_CASE_SORT_KEYS,
  type ActivitySortKey,
  type ContractSortKey,
  type CustomerSortKey,
  type LeadSortKey,
  type OpportunitySortKey,
  type QuoteSortKey,
  type ReceiptSortKey,
  type ReceivableAdjustmentSortKey,
  type SalesOrderSortKey,
  type WarrantyCaseSortKey,
} from './list-sort.js';
import type { Activity, Lead, OpportunitySummary } from './opportunities.js';
import type { SalesOrderSummary } from './orders.js';
import type { QuoteSummary } from './quotes.js';
import type { ReceiptSummary, ReceivableAdjustment } from './receivables.js';
import type { WarrantyCaseSummary } from './warranty.js';

/**
 * `true` chỉ khi bộ khoá phủ hết trường của dòng; thiếu trường nào thì lỗi biên dịch ở phép gán bên dưới.
 * `readOnly` là cờ hiển thị do máy chủ gắn khi bản ghi chỉ thấy nhờ phạm vi nhánh, không phải cột để sắp xếp.
 */
type Covers<TRow, TKey> = [Exclude<keyof TRow, TKey | 'readOnly'>] extends [never] ? true : false;

describe('khoá sắp xếp danh sách CRM', () => {
  it('mỗi danh sách sắp được theo mọi trường của dòng', () => {
    const covered: readonly true[] = [
      true satisfies Covers<CustomerSummary, CustomerSortKey>,
      true satisfies Covers<OpportunitySummary, OpportunitySortKey>,
      true satisfies Covers<Lead, LeadSortKey>,
      true satisfies Covers<Activity, ActivitySortKey>,
      true satisfies Covers<QuoteSummary, QuoteSortKey>,
      true satisfies Covers<ContractSummary, ContractSortKey>,
      true satisfies Covers<SalesOrderSummary, SalesOrderSortKey>,
      true satisfies Covers<WarrantyCaseSummary, WarrantyCaseSortKey>,
      true satisfies Covers<ReceiptSummary, ReceiptSortKey>,
      true satisfies Covers<ReceivableAdjustment, ReceivableAdjustmentSortKey>,
    ];
    expect(covered).toHaveLength(10);
  });

  it('khoá không trùng và chỉ gồm chữ, số', () => {
    const lists: readonly (readonly string[])[] = [
      CUSTOMER_SORT_KEYS,
      OPPORTUNITY_SORT_KEYS,
      LEAD_SORT_KEYS,
      ACTIVITY_SORT_KEYS,
      QUOTE_SORT_KEYS,
      CONTRACT_SORT_KEYS,
      SALES_ORDER_SORT_KEYS,
      WARRANTY_CASE_SORT_KEYS,
      RECEIPT_SORT_KEYS,
      RECEIVABLE_ADJUSTMENT_SORT_KEYS,
    ];
    for (const keys of lists) {
      expect(new Set(keys).size).toBe(keys.length);
      for (const key of keys) expect(key).toMatch(/^[a-zA-Z][a-zA-Z0-9]*$/);
    }
  });
});
