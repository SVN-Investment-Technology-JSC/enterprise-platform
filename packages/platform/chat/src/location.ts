/**
 * Phần THUẦN của chia sẻ vị trí / hành trình (kiểm toạ độ, dựng dữ liệu lưu, cập nhật trực tiếp, cờ còn hạn): dùng chung với chat khách (Connect), không kéo
 * kho dữ liệu hay module Nest của chat nội bộ.
 */
export {
  applyLocationUpdate,
  buildStoredLocation,
  cleanAccuracy,
  cleanCoordinates,
  cleanLabel,
  cleanLiveMinutes,
  haversineMeters,
  isLiveNow,
  locationFallbackBody,
  locationView,
  shouldRecordPoint,
  type LocationUpdateOutcome,
  type StoredLocation,
} from './lib/chat-location.js';
