'use client';

import { PageHeader } from '../ui';
import { BusinessPlanProcessCard } from './business-plan-process-settings';
import { ContractProcessCard } from './contract-process-settings';

/**
 * Quy trình bán hàng của công ty (`crm.manage`): có dùng phương án kinh doanh không và khi nào bắt buộc, loại chi phí, các bước
 * chuẩn bị hợp đồng, người ký. Ai duyệt và theo điều kiện nào thì cấu hình ở Quy trình duyệt. Chưa cấu hình thì chạy như trước.
 */
export function SalesProcessSettingsPage() {
  return (
    <>
      <PageHeader
        title="Quy trình bán hàng"
        description="Công ty dùng bước nào thì bật bước đó. Người duyệt và điều kiện duyệt cấu hình ở Quy trình duyệt."
      />
      <BusinessPlanProcessCard />
      <ContractProcessCard />
    </>
  );
}
