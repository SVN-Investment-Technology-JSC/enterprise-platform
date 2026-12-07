import { SupportContactReminder } from '../limits/support-contact-form';
import { PlansManagement } from './plans-management';

export default function PlatformPlansPage() {
  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Gói dịch vụ</h1>
        <p className="text-sm text-slate-500">
          Mỗi gói quy định hạn mức và tính năng mặc định cho tenant đang dùng gói đó. Super admin vẫn ghi đè riêng được ở trang từng tenant.
        </p>
      </div>
      <SupportContactReminder />
      <PlansManagement />
    </div>
  );
}
