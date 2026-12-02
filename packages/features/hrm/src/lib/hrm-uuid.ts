/**
 * UUID v4 cho khoá idempotency và mã thao tác.
 *
 * `crypto.randomUUID` chỉ có trong secure context (HTTPS hoặc localhost). Mở app qua IP LAN bằng HTTP thuần thì nó
 * undefined và thao tác vỡ với "crypto.randomUUID is not a function"; `crypto.getRandomValues` thì luôn có.
 */
export function newUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  // Đánh dấu phiên bản 4 và biến thể RFC 4122.
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
