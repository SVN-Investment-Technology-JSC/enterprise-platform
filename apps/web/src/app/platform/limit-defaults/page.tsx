import { LimitDefaults } from './limit-defaults';

export default function PlatformLimitDefaultsPage() {
  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Mặc định hệ thống</h1>
        <p className="text-sm text-slate-500">
          Giá trị dùng khi tenant không có gói hoặc gói không khai báo mục đó. Gói và ghi đè riêng của tenant luôn được ưu tiên hơn.
        </p>
      </div>
      <LimitDefaults />
    </div>
  );
}
