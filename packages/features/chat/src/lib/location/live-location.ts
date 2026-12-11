import { useEffect, useState } from 'react';
import { chatApi } from '../chat-api';
import { LiveLocationManager, type LiveEvent } from './live-location-manager';

let instance: LiveLocationManager | null = null;

function safeStorage(): { getItem(key: string): string | null; setItem(key: string, value: string): void } | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

/** Bộ quản lý chia sẻ vị trí trực tiếp DUY NHẤT của trang (dựng lần đầu dùng tới). */
export function liveLocation(): LiveLocationManager {
  if (!instance) {
    instance = new LiveLocationManager({
      geo: typeof navigator === 'undefined' ? undefined : navigator.geolocation,
      api: {
        update: (conversationId, messageId, body) => chatApi.updateLocation(conversationId, messageId, body),
        stop: (conversationId, messageId) => chatApi.stopLocation(conversationId, messageId),
      },
      storage: safeStorage(),
    });
  }
  return instance;
}

/** Thiết bị này đang chia sẻ trực tiếp tin này không (cập nhật khi bắt đầu / dừng). */
export function useIsSharing(messageId: string): boolean {
  const [sharing, setSharing] = useState(() => liveLocation().isSharing(messageId));
  useEffect(() => {
    const manager = liveLocation();
    setSharing(manager.isSharing(messageId));
    return manager.subscribe((event: LiveEvent) => {
      if (event.share.messageId === messageId && (event.type === 'started' || event.type === 'stopped')) setSharing(event.type === 'started');
    });
  }, [messageId]);
  return sharing;
}

/** Hiện lời báo khi một lần chia sẻ bị dừng không phải do người dùng bấm (hết hạn, bị từ chối quyền...). */
export function describeStop(event: Extract<LiveEvent, { type: 'stopped' }>): string | null {
  switch (event.reason) {
    case 'permission-denied':
      return 'Đã dừng chia sẻ vị trí vì thiết bị không cho truy cập vị trí. Hãy cấp quyền vị trí rồi chia sẻ lại.';
    case 'expired':
      return 'Đã hết thời gian chia sẻ vị trí trực tiếp.';
    default:
      return null;
  }
}
