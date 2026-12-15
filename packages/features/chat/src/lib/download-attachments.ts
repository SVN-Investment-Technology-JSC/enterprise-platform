import type { ChatAttachmentView } from '@enterprise-platform/contracts-chat';
import { logToHost, toast } from '@enterprise-platform/shared-ui';

/** Giãn cách giữa hai lượt tải của "Tải xuống tất cả": từng tệp một, trình duyệt/hộp Lưu của Windows không bị dồn N lượt cùng lúc. */
export const DOWNLOAD_GAP_MS = 450;

/** Một toast duy nhất cho thao tác tải: "Đang tải…" được thay bằng lỗi nếu có, không chồng nhiều thông báo. */
const TOAST_ID = 'chat-download';

const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/** Lý do tải lỗi, nói bằng tiếng Việt dễ hiểu (hết quyền/đã xoá, mất mạng, liên kết hết hạn). */
export function downloadFailureReason(error: unknown): string {
  const status = typeof error === 'object' && error !== null ? (error as { status?: unknown }).status : undefined;
  if (status === 401) return 'phiên đăng nhập đã hết hạn, hãy đăng nhập lại rồi tải lại.';
  if (status === 403 || status === 404 || status === 410) return 'tệp đã bị xoá hoặc bạn không còn quyền xem.';
  if (error instanceof TypeError || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
    return 'mất kết nối mạng, hãy kiểm tra mạng rồi thử lại.';
  }
  return 'liên kết có thể đã hết hạn, hãy thử lại.';
}

/**
 * Tải các tệp của một tin về máy theo thứ tự, mỗi lượt đi đúng đường của nút "Tải về" trong khung xem (`downloadOne`; trong trợ lý máy
 * tính là hộp "Lưu thành" của Windows). Tệp lỗi không chặn các tệp sau; có phản hồi "Đang tải…" và lỗi rõ nghĩa.
 */
export async function downloadAttachments(
  attachments: readonly ChatAttachmentView[],
  downloadOne: (attachment: ChatAttachmentView) => Promise<void>,
  gapMs = DOWNLOAD_GAP_MS,
): Promise<void> {
  if (attachments.length === 0) return;
  const total = attachments.length;
  logToHost('info', `Tải xuống từ menu tin nhắn: ${total} tệp`);
  toast.info(total === 1 ? 'Đang tải xuống…' : `Đang tải xuống ${total} tệp…`, { id: TOAST_ID, duration: 3000 });
  const failed: { attachment: ChatAttachmentView; error: unknown }[] = [];
  for (let index = 0; index < total; index += 1) {
    if (index > 0) await wait(gapMs);
    try {
      await downloadOne(attachments[index]);
    } catch (error) {
      failed.push({ attachment: attachments[index], error });
    }
  }
  if (failed.length === 0) return;
  if (total === 1) {
    toast.error(`Không tải được "${failed[0].attachment.fileName}": ${downloadFailureReason(failed[0].error)}`, { id: TOAST_ID, duration: 6000 });
    return;
  }
  toast.error(`Không tải được ${failed.length}/${total} tệp: ${downloadFailureReason(failed[0].error)}`, { id: TOAST_ID, duration: 8000 });
}
