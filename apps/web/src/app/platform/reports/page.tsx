import { ReportsOverview } from './reports-overview';

export default function PlatformReportsPage() {
  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Sử dụng & cảnh báo</h1>
        <p className="text-sm text-slate-500">
          Tenant nào sắp hết dùng thử, đang vượt hoặc sắp vượt hạn mức, và tenant dùng nhiều dung lượng, người dùng nhất.
        </p>
      </div>
      <ReportsOverview />
    </div>
  );
}
