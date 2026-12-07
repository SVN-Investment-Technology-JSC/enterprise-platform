import { SupportContactForm } from '../limits/support-contact-form';

export default function PlatformSupportContactPage() {
  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Thông tin liên hệ</h1>
        <p className="text-sm text-slate-500">
          Một bộ thông tin chung cho mọi tenant. Tenant thấy bảng &quot;Liên hệ quản trị&quot; này khi hết hạn mức, tính năng bị tắt hoặc hết hạn dùng thử.
        </p>
      </div>
      <SupportContactForm />
    </div>
  );
}
