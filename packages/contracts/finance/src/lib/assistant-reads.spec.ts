import { assistantReadProblems } from '@enterprise-platform/contracts-assistant';
import { FINANCE_ASSISTANT_READS } from './assistant-reads.js';
import type {
  FinanceAccount,
  FinanceAllocation,
  FinanceBreakdownRow,
  FinanceCashflowPoint,
  FinanceReport,
  FinanceReportQuery,
  FinanceVoucherList,
  FinanceVoucherListQuery,
  FinanceVoucherSummary,
} from './contracts-finance.js';

const { cashflow, projectPayments, payments, receipts, accounts } = FINANCE_ASSISTANT_READS;

describe('FINANCE_ASSISTANT_READS', () => {
  it('khai báo hợp lệ theo chuẩn của Trợ lý', () => {
    expect(assistantReadProblems(FINANCE_ASSISTANT_READS)).toEqual([]);
  });

  it('cột là trường có thật của phản hồi', () => {
    const period: readonly (keyof FinanceCashflowPoint)[] = ['period', 'receipts', 'payments', 'net'];
    const project: readonly (keyof FinanceBreakdownRow)[] = ['name', 'amount', 'count'];
    const voucher: readonly (keyof FinanceVoucherSummary | `allocation.${keyof FinanceAllocation}`)[] = [
      'code', 'voucherDate', 'content', 'reasonName', 'counterpartyName', 'allocation.projectName', 'totalAmount', 'status', 'createdByName',
      'sourceCode',
    ];
    const account: readonly (keyof FinanceAccount)[] = ['name', 'accountType', 'balance', 'pendingOut'];
    expect(Object.keys(cashflow.columns)).toEqual(period);
    expect(Object.keys(projectPayments.columns)).toEqual(project);
    expect(Object.keys(payments.columns)).toEqual(voucher);
    expect(Object.keys(receipts.columns)).toEqual(voucher);
    expect(Object.keys(accounts.columns)).toEqual(account);
  });

  it('đường tới dòng và tham số là của API', () => {
    const report: readonly (keyof FinanceReport)[] = ['cashflow', 'paymentsByProject'];
    const list: readonly (keyof FinanceVoucherList)[] = ['items', 'total'];
    const reportParams: readonly (keyof FinanceReportQuery)[] = ['from', 'to'];
    const listParams: readonly (keyof FinanceVoucherListQuery)[] = ['from', 'to', 'search', 'status', 'scope'];
    const scopes: readonly FinanceVoucherListQuery['scope'][] = ['mine', 'to-approve', 'to-post'];
    expect([cashflow.rows, projectPayments.rows]).toEqual(report);
    expect([payments.rows, payments.total]).toEqual(list);
    expect(Object.keys(cashflow.params)).toEqual(reportParams);
    expect(Object.keys(payments.params)).toEqual(listParams);
    expect(Object.keys(payments.params.scope.values)).toEqual(scopes);
  });

  it('không đọc phiếu lương', () => {
    const exclude: keyof FinanceVoucherListQuery = 'excludePayroll';
    for (const { path } of [payments, receipts]) expect(path).toContain(`&${exclude}=true`);
  });

  it('chỉ người xem được toàn bộ phiếu và số dư thấy các nguồn này', () => {
    expect(new Set(Object.values(FINANCE_ASSISTANT_READS).map((read) => read.permission))).toEqual(new Set(['finance.read']));
  });
});
