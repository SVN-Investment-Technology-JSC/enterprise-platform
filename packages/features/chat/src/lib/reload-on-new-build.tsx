'use client';

import { useCall } from './call/call-context';
import { useWebBuildReload } from './use-web-build-reload';

/** Gắn trong `CallProvider`: không tự tải lại khi đang trong cuộc gọi, có cuộc gọi đang đổ chuông hay cửa sổ cuộc gọi đang mở. */
export function ReloadOnNewBuild() {
  const call = useCall();
  useWebBuildReload(() => {
    if (!call) return false;
    const { phase, incoming } = call.snapshot;
    return phase !== 'idle' || Boolean(incoming) || Boolean(call.launcher?.ringingHere) || Boolean(call.launcher?.activeWindow);
  });
  return null;
}
