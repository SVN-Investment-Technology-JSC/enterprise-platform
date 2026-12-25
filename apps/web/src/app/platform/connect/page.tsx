import { ConnectAccessLog } from './connect-access-log';
import { ConnectSettings } from './connect-settings';
import { ConnectPersonalSpace } from './connect-personal-space';
import { ConnectTerms } from './connect-terms';

export default function PlatformConnectPage() {
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold tracking-tight text-slate-900">ERP Connect: Zalo OA và xác minh</h1>
      <ConnectSettings />
      <ConnectTerms />
      <ConnectAccessLog />
      <ConnectPersonalSpace />
    </div>
  );
}
