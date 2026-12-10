'use client';

import { useEffect, useState } from 'react';
import type {
  HrmBoardEmployee,
  HrmLeaveBalance,
  HrmPayslip,
  HrmTimesheetBoard,
} from '@enterprise-platform/contracts-hrm';
import { HrmApiError, hrmFetch } from '../../hrm-api';
import { todayVn } from '../../hrm-timesheet-format';

export interface AnnualBalance {
  readonly total: number;
  readonly used: number;
  readonly pending: number;
  readonly remaining: number;
}

export interface MyDashboardData {
  readonly loading: boolean;
  readonly today: string;
  /** Bảng công tháng hiện tại của chính mình. */
  readonly employee: HrmBoardEmployee | undefined;
  readonly calendar: HrmTimesheetBoard['calendar'];
  readonly monthKey: string;
  readonly annual: AnnualBalance | null;
  readonly payslips: readonly HrmPayslip[] | null;
  readonly error: string;
  /**
   * Tài khoản chưa có hồ sơ nhân viên (chưa liên kết hoặc HRM chưa khởi tạo hồ sơ): không phải lỗi hệ thống nên
   * hiện thông báo trung tính thay cho dòng lỗi đỏ.
   */
  readonly notice: string;
}

const EMPTY: Omit<MyDashboardData, 'today' | 'monthKey'> = {
  loading: true,
  employee: undefined,
  calendar: [],
  annual: null,
  payslips: null,
  error: '',
  notice: '',
};

/** Mã lỗi của máy chủ khi tài khoản chưa có hồ sơ nhân viên để tính bảng công. */
export const NO_EMPLOYEE_CODES: readonly string[] = ['HRM_EMPLOYEE_NOT_FOUND', 'HRM_PROFILE_NOT_INITIALIZED'];

const NO_EMPLOYEE_TEXT = 'Tài khoản chưa liên kết hồ sơ nhân viên nên chưa có bảng công. Vui lòng liên hệ bộ phận Nhân sự.';

export interface MyBoardResult {
  readonly board: HrmTimesheetBoard | null;
  /** Thông báo trung tính khi tài khoản chưa có hồ sơ nhân viên. */
  readonly notice: string;
}

/** Tải bảng công của chính mình; tách "chưa có hồ sơ nhân viên" (không phải lỗi) khỏi lỗi thật. */
export async function loadMyBoard(month: string): Promise<MyBoardResult> {
  try {
    const result = await hrmFetch<{ data: HrmTimesheetBoard }>(`/timesheet-board?${new URLSearchParams({ month, self: '1' })}`);
    return { board: result.data, notice: '' };
  } catch (e) {
    if (e instanceof HrmApiError && e.code && NO_EMPLOYEE_CODES.includes(e.code))
      return { board: null, notice: e.code === 'HRM_EMPLOYEE_NOT_FOUND' ? NO_EMPLOYEE_TEXT : e.message };
    return { board: null, notice: '' };
  }
}

export async function loadBoard(month: string): Promise<HrmTimesheetBoard | null> {
  return (await loadMyBoard(month)).board;
}

/**
 * Dữ liệu cá nhân cho Bàn làm việc, tải song song và độc lập: một phần lỗi hoặc không có quyền thì chỉ phần đó trống.
 * Bảng công tháng cho cả thống kê, lịch tháng và đơn từ nên chỉ một lần gọi.
 */
export function useMyDashboard(options: {
  enabled: boolean;
  canSeePayslip: boolean;
  /** Đổi giá trị để tải lại (ví dụ card Trợ lý vừa gửi đơn); dữ liệu cũ giữ nguyên tới khi có dữ liệu mới. */
  reloadKey?: number;
}): MyDashboardData {
  const today = todayVn();
  const monthKey = today.slice(0, 7);
  const [state, setState] = useState(EMPTY);

  useEffect(() => {
    if (!options.enabled) {
      setState((prev) => ({ ...prev, loading: false }));
      return;
    }
    let live = true;
    const boardJob = loadMyBoard(monthKey);

    const annualJob = (async (): Promise<AnnualBalance | null> => {
      try {
        const [profile, types] = await Promise.all([
          hrmFetch<{ data: { employeeId?: string } }>('/my-profile'),
          hrmFetch<{ data: { id: string; isAnnual?: boolean }[] }>('/leave-types?active=true'),
        ]);
        const employeeId = profile.data?.employeeId;
        const annualId = types.data.find((t) => t.isAnnual)?.id;
        if (!employeeId || !annualId) return null;
        const balances = await hrmFetch<{ data: HrmLeaveBalance[] }>(`/employees/${employeeId}/leave-balances`);
        const row = balances.data.find((b) => b.leaveTypeId === annualId);
        if (!row) return null;
        const total =
          row.projectedEntitlement != null
            ? Number(row.projectedEntitlement)
            : Number(row.openingBalance) + Number(row.accrued) + Number(row.adjusted);
        return { total, used: Number(row.used), pending: Number(row.pending), remaining: Number(row.available ?? row.remaining) };
      } catch {
        return null;
      }
    })();

    const slipJob = options.canSeePayslip
      ? hrmFetch<{ data: HrmPayslip[] }>('/my-payslips').then(
          (r) => r.data,
          () => null,
        )
      : Promise.resolve(null);

    void Promise.all([boardJob, annualJob, slipJob]).then(([{ board: current, notice }, annual, payslips]) => {
      if (!live) return;
      setState({
        loading: false,
        employee: current?.employees[0],
        calendar: current?.calendar ?? [],
        annual,
        payslips,
        error: current || notice ? '' : 'Không tải được bảng công của bạn.',
        notice,
      });
    });
    return () => {
      live = false;
    };
  }, [today, monthKey, options.enabled, options.canSeePayslip, options.reloadKey]);

  return { ...state, today, monthKey };
}
