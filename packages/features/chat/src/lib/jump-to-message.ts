import styles from './chat.module.scss';

const FLASH_MS = 1600;

const quoted = (value: string) => value.replace(/"/g, '\\"');

/**
 * Cuộn tới một tin đã có trên màn hình và làm nháy nền một lúc để mắt tìm thấy. Có `attachmentId` (bấm trích dẫn của tin trả lời một ảnh
 * trong album) thì cuộn tới và nháy viền ĐÚNG ảnh/tệp đó (ô mang `data-attachment-id`). Trả `false` nếu tin chưa được tải (nơi gọi tải thêm
 * tin rồi thử lại).
 */
export function flashMessage(scroller: ParentNode | null, messageId: string, attachmentId?: string | null): boolean {
  const target = scroller?.querySelector<HTMLElement>(`[data-message-id="${quoted(messageId)}"]`);
  if (!target) return false;
  const file = attachmentId ? target.querySelector<HTMLElement>(`[data-attachment-id="${quoted(attachmentId)}"]`) : null;
  (file ?? target).scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  target.classList.add(styles.rowFlash);
  setTimeout(() => target.classList.remove(styles.rowFlash), FLASH_MS);
  if (file) {
    file.classList.add(styles.attachmentFlash);
    setTimeout(() => file.classList.remove(styles.attachmentFlash), FLASH_MS);
  }
  return true;
}
