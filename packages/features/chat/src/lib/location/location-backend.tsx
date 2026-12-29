'use client';

import type { ChatLocationTrailResponse, ChatMessageView, SendChatLocation, UpdateChatLocationRequest } from '@enterprise-platform/contracts-chat';
import { toast } from '@enterprise-platform/shared-ui';
import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react';
import { chatApi } from '../chat-api';
import { describeStop, liveLocation, liveLocationFor } from './live-location';
import type { LiveLocationManager } from './live-location-manager';
import { messageMapUrl } from './map-provider';

/**
 * Đường API của thẻ vị trí / hành trình trong một kênh chat. Chat nội bộ là mặc định; chat khách (Connect, hai phía và cầu nối tài khoản ERP) bọc khung chat
 * bằng {@link LocationBackendProvider} với đường của mình, nên cùng một thẻ vị trí, hộp hành trình, bộ theo dõi vị trí dùng được cho mọi kênh.
 */
export interface LocationBackend {
  /** Bộ theo dõi vị trí của kênh (gửi vị trí mới lên đúng API, nhớ lần chia sẻ khi tải lại trang). */
  readonly manager: LiveLocationManager;
  readonly stop: (conversationId: string, messageId: string) => Promise<unknown>;
  readonly trail: (conversationId: string, messageId: string) => Promise<ChatLocationTrailResponse>;
  /** Ảnh bản đồ qua máy chủ (Google); vắng = vẽ bằng ô OpenStreetMap. */
  readonly mapUrl?: (conversationId: string, messageId: string, width: number, height: number, version: string) => string;
}

/** API của một kênh chat khách (đường `.../conversations/:id/messages/:messageId/location...` như chat nội bộ). */
export interface LocationApi {
  update(conversationId: string, messageId: string, body: UpdateChatLocationRequest): Promise<{ live: boolean }>;
  stop(conversationId: string, messageId: string): Promise<unknown>;
  trail(conversationId: string, messageId: string): Promise<ChatLocationTrailResponse>;
}

let internal: LocationBackend | null = null;
function internalBackend(): LocationBackend {
  internal ??= {
    manager: liveLocation(),
    stop: (conversationId, messageId) => chatApi.stopLocation(conversationId, messageId),
    trail: (conversationId, messageId) => chatApi.locationTrail(conversationId, messageId),
    mapUrl: messageMapUrl,
  };
  return internal;
}

const LocationBackendContext = createContext<LocationBackend | null>(null);

export function useLocationBackend(): LocationBackend {
  return useContext(LocationBackendContext) ?? internalBackend();
}

/**
 * Dựng kênh vị trí cho một khung chat khách. `key` phân biệt kênh (vd `connect-staff`, `connect:<mã-dn>`, `partner:<mã-dn>`): mỗi kênh một bộ theo dõi và một
 * khoá lưu trình duyệt. Lần đầu mở kênh thì nối lại các lần chia sẻ còn hạn (tải lại trang, cửa sổ trợ lý mở lại) và báo khi bị dừng không do người dùng bấm.
 */
export function useChannelLocationBackend(key: string, api: LocationApi): LocationBackend {
  // `api` của các khung chat là đối tượng dựng một lần; chỉ đổi kênh khi đổi `key`.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const backend = useMemo<LocationBackend>(() => ({ manager: liveLocationFor(key, api), stop: (c, m) => api.stop(c, m), trail: (c, m) => api.trail(c, m) }), [key]);
  useEffect(() => {
    resumeOnce(key, backend.manager);
    return backend.manager.subscribe((event) => {
      if (event.type === 'stopped') {
        const text = describeStop(event);
        if (text) toast.info(text);
      } else if (event.type === 'error') toast.error(event.message);
    });
  }, [key, backend]);
  return backend;
}

const resumed = new Set<string>();
function resumeOnce(key: string, manager: LiveLocationManager): void {
  if (resumed.has(key)) return;
  resumed.add(key);
  manager.resume();
}

export function LocationBackendProvider({ value, children }: { readonly value: LocationBackend; readonly children: ReactNode }) {
  return <LocationBackendContext.Provider value={value}>{children}</LocationBackendContext.Provider>;
}

/**
 * Sau khi gửi một tin vị trí: nếu là chia sẻ TRỰC TIẾP thì bắt đầu theo dõi vị trí ở thiết bị này. Trả lời báo khi thiết bị không theo dõi được (null = ổn).
 */
export function startLiveIfNeeded(backend: LocationBackend, message: Pick<ChatMessageView, 'id' | 'conversationId' | 'location'>): string | null {
  const live = message.location;
  if (!live?.live || !live.liveUntil) return null;
  const started = backend.manager.start({ conversationId: message.conversationId, messageId: message.id, liveUntil: live.liveUntil });
  return started ? null : 'Thiết bị này không theo dõi được vị trí nên không cập nhật vị trí trực tiếp.';
}

/** Đổi vị trí của hộp chia sẻ sang thân gửi kèm tin (giữ thời lượng trực tiếp). */
export function locationRequest(location: SendChatLocation): SendChatLocation {
  return {
    lat: location.lat,
    lng: location.lng,
    accuracy: location.accuracy ?? null,
    label: location.label ?? null,
    ...(location.liveMinutes ? { liveMinutes: location.liveMinutes } : {}),
  };
}
