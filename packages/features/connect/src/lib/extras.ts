import { CHAT_STICKERS } from '@enterprise-platform/contracts-chat';

/** Nhãn dán `noto-<mã điểm hex>[-<mã>...]` là một emoji: hiện bằng ký tự (cổng khách không tải bộ ảnh động của chat nội bộ). */
export function stickerGlyph(id: string): string {
  try {
    return String.fromCodePoint(...id.replace(/^noto-/, '').split('-').map((hex) => parseInt(hex, 16)));
  } catch {
    return '';
  }
}

/** Một số nhãn dán gợi ý cho cổng khách (cùng danh sách hợp lệ với máy chủ). */
export const QUICK_STICKERS: readonly string[] = Object.keys(CHAT_STICKERS).slice(0, 24);

/** Toạ độ của thiết bị (cần khách đồng ý quyền vị trí của trình duyệt). */
export function currentPosition(): Promise<{ lat: number; lng: number; accuracy: number | null }> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return reject(new Error('Thiết bị không hỗ trợ vị trí.'));
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null }),
      () => reject(new Error('Chưa có quyền dùng vị trí.')),
      { enableHighAccuracy: false, timeout: 10_000 },
    );
  });
}

export const mapLink = (lat: number, lng: number): string => `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=17/${lat}/${lng}`;
