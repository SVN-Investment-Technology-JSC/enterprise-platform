/**
 * Điểm vào nhẹ của lớp mã hoá khi lưu (encryption at rest) cho nội dung trao đổi: chat nội bộ, ERP Connect, chat công việc Workspace,
 * bản sao nội dung trong outbox và thông báo. Chỉ dùng `node:crypto`, không kéo module NestJS; KHÔNG nạp từ điểm vào chính của gói
 * (gói này cũng được giao diện web dùng). Xem docs/ma-hoa-tin-nhan.md.
 */
export * from './lib/message-crypto/cipher.js';
export * from './lib/message-crypto/config.js';
export * from './lib/message-crypto/search-terms.js';
export * from './lib/message-crypto/search.js';
export * from './lib/message-crypto/tenant-cipher.js';
export * from './lib/message-crypto/backfill.js';
export * from './lib/message-crypto/json-fields.js';
export * from './lib/message-crypto/outbox.js';
export * from './lib/message-crypto/notifications.js';
