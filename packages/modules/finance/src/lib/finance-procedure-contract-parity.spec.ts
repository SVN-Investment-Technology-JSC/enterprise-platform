import {
  FINANCE_STEP_VOUCHER_REQUESTED,
  FINANCE_VOUCHER_CANCELLED,
  FINANCE_VOUCHER_LINKED,
  FINANCE_VOUCHER_POSTED,
  FINANCE_VOUCHER_RETURNED,
  FINANCE_VOUCHER_UNPOSTED,
  type FinanceIntegrationCapabilities,
  type FinanceStepVoucherAllocation,
  type FinanceStepVoucherRequestedPayload,
  type FinanceVoucherAllocationRef,
  type FinanceVoucherCancelledPayload,
} from '@enterprise-platform/contracts-finance';
import {
  FINANCE_VOUCHER_CANCELLED as PROCEDURE_FINANCE_VOUCHER_CANCELLED,
  FINANCE_VOUCHER_LINKED as PROCEDURE_FINANCE_VOUCHER_LINKED,
  FINANCE_VOUCHER_POSTED as PROCEDURE_FINANCE_VOUCHER_POSTED,
  FINANCE_VOUCHER_RETURNED as PROCEDURE_FINANCE_VOUCHER_RETURNED,
  FINANCE_VOUCHER_UNPOSTED as PROCEDURE_FINANCE_VOUCHER_UNPOSTED,
  PROCEDURE_STEP_FINANCE_VOUCHER_REQUESTED,
  type FinanceVoucherAllocationRef as ProcedureFinanceVoucherAllocationRef,
  type FinanceVoucherCancelledPayload as ProcedureFinanceVoucherCancelledPayload,
  type ProcedureFinanceCapabilities,
  type ProcedureFinanceVoucherAllocation,
  type ProcedureFinanceVoucherRequestedPayload,
} from '@enterprise-platform/contracts-procedure-engine';

/**
 * Hợp đồng bước Tài chính được khai HAI LẦN (Quy trình và Tài chính không import hợp đồng của nhau). Test này giữ hai bản khớp
 * nhau ở phần hồ sơ nhiều dự án: tên sự kiện giống hệt, và các kiểu gán qua lại được (lệch một trường là lỗi typecheck).
 */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

const sameAllocation: Same<FinanceStepVoucherAllocation, ProcedureFinanceVoucherAllocation> = true;
const sameAllocationRef: Same<FinanceVoucherAllocationRef, ProcedureFinanceVoucherAllocationRef> = true;
const sameCancelled: Same<FinanceVoucherCancelledPayload, ProcedureFinanceVoucherCancelledPayload> = true;
const sameRequestedAllocations: Same<FinanceStepVoucherRequestedPayload['allocations'], ProcedureFinanceVoucherRequestedPayload['allocations']> = true;
const sameSplitCapability: Same<FinanceIntegrationCapabilities['splitByProject'], ProcedureFinanceCapabilities['splitByProject']> = true;

describe('hợp đồng bước Tài chính: hai bản khai khớp nhau', () => {
  it('kiểu của phần nhiều dự án gán qua lại được', () => {
    expect([sameAllocation, sameAllocationRef, sameCancelled, sameRequestedAllocations, sameSplitCapability]).toEqual([true, true, true, true, true]);
  });

  it('tên sự kiện giống hệt', () => {
    expect([FINANCE_STEP_VOUCHER_REQUESTED, FINANCE_VOUCHER_LINKED, FINANCE_VOUCHER_POSTED, FINANCE_VOUCHER_RETURNED, FINANCE_VOUCHER_UNPOSTED, FINANCE_VOUCHER_CANCELLED]).toEqual([
      PROCEDURE_STEP_FINANCE_VOUCHER_REQUESTED,
      PROCEDURE_FINANCE_VOUCHER_LINKED,
      PROCEDURE_FINANCE_VOUCHER_POSTED,
      PROCEDURE_FINANCE_VOUCHER_RETURNED,
      PROCEDURE_FINANCE_VOUCHER_UNPOSTED,
      PROCEDURE_FINANCE_VOUCHER_CANCELLED,
    ]);
  });
});
