import { useEffect, useState } from 'react';
import { chatApi } from '../chat-api';

export type MapProvider = 'google' | 'osm';

const API = '/api/platform/v1/chat';
let cached: MapProvider | undefined;
let pending: Promise<MapProvider> | undefined;

/** Nhà cung cấp bản đồ của máy chủ (hỏi một lần cho cả trang); lỗi / máy chủ cũ thì dùng OpenStreetMap. */
export function getMapProvider(): Promise<MapProvider> {
  if (cached) return Promise.resolve(cached);
  pending ??= (async () => {
    try {
      const result = await chatApi.mapConfig();
      cached = result.provider === 'google' ? 'google' : 'osm';
    } catch {
      cached = 'osm';
    }
    return cached;
  })();
  return pending;
}

/** Dùng trong test: xoá nhớ tạm. */
export function resetMapProviderForTest(value?: MapProvider): void {
  cached = value;
  pending = undefined;
}

/** `undefined` trong lúc chờ máy chủ trả lời. */
export function useMapProvider(): MapProvider | undefined {
  const [provider, setProvider] = useState<MapProvider | undefined>(cached);
  useEffect(() => {
    let live = true;
    void getMapProvider().then((value) => live && setProvider(value));
    return () => {
      live = false;
    };
  }, []);
  return provider;
}

/** Điểm ảnh trên điểm màn hình: màn hình nét cao (retina) lấy ảnh gấp đôi cho sắc. */
export function mapScale(): 1 | 2 {
  return typeof window !== 'undefined' && window.devicePixelRatio > 1 ? 2 : 1;
}

/** Ảnh bản đồ của một tin vị trí (ghim vị trí mới nhất, kèm đường đã đi khi chia sẻ trực tiếp). `version` đổi theo mỗi lần cập nhật để trình duyệt tải lại. */
export function messageMapUrl(conversationId: string, messageId: string, width: number, height: number, version: string): string {
  const query = new URLSearchParams({ w: String(Math.round(width)), h: String(Math.round(height)), scale: String(mapScale()), v: version });
  return `${API}/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/map?${query}`;
}

/** Ảnh bản đồ quanh một toạ độ (xem trước ở hộp chia sẻ vị trí trước khi gửi). */
export function pointMapUrl(lat: number, lng: number, zoom: number, width: number, height: number): string {
  const query = new URLSearchParams({ lat: String(lat), lng: String(lng), zoom: String(zoom), w: String(Math.round(width)), h: String(Math.round(height)), scale: String(mapScale()) });
  return `${API}/static-map?${query}`;
}
