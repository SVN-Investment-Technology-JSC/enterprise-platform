import styles from './chat.module.scss';

const FLASH_MS = 1600;

/**
 * Cuộn tới một tin đã có trên màn hình và làm nháy nền một lúc để mắt tìm thấy. Trả `false` nếu tin chưa được tải
 * (nơi gọi tải thêm tin rồi thử lại).
 */
export function flashMessage(scroller: ParentNode | null, messageId: string): boolean {
  const target = scroller?.querySelector<HTMLElement>(`[data-message-id="${messageId.replace(/"/g, '\\"')}"]`);
  if (!target) return false;
  target.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  target.classList.add(styles.rowFlash);
  setTimeout(() => target.classList.remove(styles.rowFlash), FLASH_MS);
  return true;
}
