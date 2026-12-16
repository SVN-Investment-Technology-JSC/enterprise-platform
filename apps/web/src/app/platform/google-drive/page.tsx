import { GoogleDriveSettings } from './google-drive-settings';

export default function PlatformGoogleDrivePage() {
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold tracking-tight text-slate-900">Google Drive</h1>
      <GoogleDriveSettings />
    </div>
  );
}
