export type ChatImageType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';

function ascii(bytes: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...bytes.subarray(start, end));
}

/**
 * Loại ảnh đọc từ chữ ký đầu tệp. Tệp chat do trình duyệt tự khai `Content-Type` lúc tải lên, nên trước khi trả byte
 * làm ảnh đại diện nhóm phải tự kiểm: tệp HTML/SVG đổi tên thành .png bị từ chối, không bao giờ được phục vụ như ảnh.
 */
export function detectChatImage(bytes: Uint8Array): ChatImageType | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'image/webp';
  if (bytes.length >= 6 && (ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a')) return 'image/gif';
  return null;
}
