'use client';

import { useHrmPermissions } from '../hrm-permissions';
import { MyAnnualLeavePanel } from '../ui/my-leave/my-annual-leave-panel';
import { MyCompOffPanel } from '../ui/my-leave/my-comp-off-panel';
import { PageTitle } from '../ui/page-title';

/**
 * Phép của tôi: phép năm theo năm và quỹ nghỉ bù (số dư, lô theo hạn dùng, lịch sử giao dịch) của CHÍNH MÌNH.
 * Quyền `hrm.self.leave`; không có quyền thì không gọi API. Người quản lý xem phép của nhân viên khác ở trang Phép năm
 * (quyền xem quỹ phép và quỹ nghỉ bù toàn tenant), không ở đây.
 */
export default function MyLeaveScreen() {
  const { can, loading } = useHrmPermissions();
  if (loading) return null;
  if (!can('hrm.self.leave'))
    return (
      <div role="alert" className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
        Bạn chưa được cấp quyền xem phép năm và quỹ nghỉ bù của chính mình.
      </div>
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-1">
      <PageTitle title="Phép của tôi" description="Phép năm và quỹ nghỉ bù của riêng bạn." />
      <MyAnnualLeavePanel />
      <MyCompOffPanel />
    </div>
  );
}
