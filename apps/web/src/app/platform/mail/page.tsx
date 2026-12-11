import { MailSettings } from './mail-settings';

export default function PlatformMailPage() {
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold tracking-tight text-slate-900">Thư điện tử</h1>
      <MailSettings />
    </div>
  );
}
