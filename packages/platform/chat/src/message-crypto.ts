/**
 * Điểm vào nhẹ của lớp mã hoá tin nhắn khi lưu (chat nội bộ + ERP Connect + worker), không kéo module NestJS.
 * Lõi mã hoá nằm ở `@enterprise-platform/contracts-integration/message-crypto` (dùng chung với Workspace, outbox, thông báo); ở đây thêm
 * các đích job của chat nội bộ và Connect. Xem docs/ma-hoa-tin-nhan.md.
 */
export * from '@enterprise-platform/contracts-integration/message-crypto';
export * from './lib/message-crypto/chat-targets.js';
export * from './lib/message-crypto/location-crypto.js';
