import type { HrmMyCompOff, HrmMyLeaveBalances } from '@enterprise-platform/contracts-hrm';
import { hrmFetch } from './hrm-api';

/**
 * Phép của tôi: phép năm và quỹ nghỉ bù của chính mình (quyền `hrm.self.leave`). Không gửi mã nhân viên:
 * server lấy nhân viên từ phiên đăng nhập.
 */
export const myLeaveApi = {
  balances: async (year: number): Promise<HrmMyLeaveBalances> =>
    (await hrmFetch<{ data: HrmMyLeaveBalances }>(`/me/leave-balances?${new URLSearchParams({ year: String(year) })}`)).data,
  compOff: async (page: number, pageSize: number): Promise<HrmMyCompOff> =>
    (
      await hrmFetch<{ data: HrmMyCompOff }>(
        `/me/comp-off?${new URLSearchParams({ page: String(page), pageSize: String(pageSize) })}`,
      )
    ).data,
};
