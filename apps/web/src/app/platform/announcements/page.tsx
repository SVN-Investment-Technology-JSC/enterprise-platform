import { AnnouncementsConsole } from './announcements-console';

export default function PlatformAnnouncementsPage() {
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold tracking-tight text-slate-900">Thông báo hệ thống</h1>
      <AnnouncementsConsole />
    </div>
  );
}
