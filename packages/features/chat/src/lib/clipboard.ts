import { toast } from '@enterprise-platform/shared-ui';

/** Chép chữ vào bộ nhớ tạm; trình duyệt chặn Clipboard API thì thử cách cũ (vùng chọn tạm). Trả `true` nếu chép được. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Không có quyền ghi bộ nhớ tạm: thử cách cũ bên dưới.
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const done = document.execCommand?.('copy') ?? false;
    area.remove();
    return done;
  } catch {
    return false;
  }
}

/** "Sao chép nội dung" của một tin: chép rồi báo kết quả bằng thông báo nhỏ. */
export async function copyMessageBody(body: string): Promise<void> {
  const text = body.trim();
  if (!text) return;
  if (await copyText(text)) toast.success('Đã sao chép nội dung tin nhắn.');
  else toast.error('Không sao chép được. Hãy bôi đen chữ rồi bấm Ctrl+C.');
}
