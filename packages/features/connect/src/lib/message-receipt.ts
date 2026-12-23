import type { ChatMemberView } from '@enterprise-platform/contracts-chat';
import { connectReceiptOf, type ConnectReceiptOptions } from '@enterprise-platform/contracts-connect';

/** Giờ:phút theo giờ máy ("10:42"). */
export function clockOf(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
}

let options: ConnectReceiptOptions = {};

/**
 * ĐIỂM MÓC cho quyền riêng tư "Hiện “Đã xem”" (phần W1): đặt cách biết một người có cho người khác thấy "Đã xem" không. Mọi dòng "10:42 ✔✔ Đã xem" của
 * hai phía đều đi qua `connectBubbleReceipt` nên chỉ cần đặt ở đây (hoặc máy chủ để `lastReadAt` rỗng với người đã tắt).
 */
export function setConnectReceiptOptions(next: ConnectReceiptOptions): void {
  options = next;
}

/** Dòng trạng thái trong bong bóng tin CỦA MÌNH (mẫu màn 12): "10:42 ✔" đã gửi, "10:42 ✔✔" đã nhận, "10:42 ✔✔ Đã xem". */
export function connectBubbleReceipt(
  message: { readonly createdAt: string },
  members: readonly ChatMemberView[],
  meId: string,
  nameOf?: (id: string) => string,
): { readonly text: string; readonly title?: string; readonly state: 'sent' | 'delivered' | 'seen' } {
  const receipt = connectReceiptOf(message, members, meId, options);
  const time = clockOf(message.createdAt);
  if (receipt.state === 'seen') {
    const names = nameOf ? receipt.readers.map(nameOf).filter(Boolean) : [];
    return { text: `${time} ✔✔ Đã xem`, state: 'seen', ...(names.length > 0 ? { title: `Đã xem: ${names.join(', ')}` } : {}) };
  }
  if (receipt.state === 'delivered') return { text: `${time} ✔✔`, state: 'delivered', title: 'Đã nhận' };
  return { text: `${time} ✔`, state: 'sent', title: 'Đã gửi' };
}
