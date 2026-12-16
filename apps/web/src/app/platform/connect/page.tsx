import { ConnectSettings } from './connect-settings';

export default function PlatformConnectPage() {
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold tracking-tight text-slate-900">SVN Connect: Zalo OA và xác minh</h1>
      <ConnectSettings />
    </div>
  );
}
