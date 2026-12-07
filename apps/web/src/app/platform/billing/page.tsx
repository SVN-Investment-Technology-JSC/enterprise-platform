import { BillingOverview } from './billing-overview';

export default function PlatformBillingPage() {
  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Phí dịch vụ</h1>
        <p className="text-sm text-slate-500">
          Phí mua thêm và phí vượt hạn mức của từng tenant theo tháng. Đây là số ước tính, chưa phải hoá đơn.
        </p>
      </div>
      <BillingOverview />
    </div>
  );
}
