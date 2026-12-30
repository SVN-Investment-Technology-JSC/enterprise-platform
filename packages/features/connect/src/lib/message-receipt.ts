import type { ChatMemberView } from '@enterprise-platform/contracts-chat';
import { connectReceiptOf, type ConnectReceiptOptions } from '@enterprise-platform/contracts-connect';
import type { DeliveryStatus } from '@enterprise-platform/feature-chat';

/** Giờ:phút theo giờ máy ("10:42"). */
export function clockOf(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
}

let options: ConnectReceiptOptions = {};

/**
 * ĐIỂM MÓC cho quyền riêng tư "Hiện “Đã xem”" (phần W1): đặt cách biết một người có cho người khác thấy "Đã xem" không. Mọi dòng trạng thái tin của hai phía
 * đều đi qua `connectDeliveryStatus` nên chỉ cần đặt ở đây (hoặc máy chủ để `lastReadAt` rỗng với người đã tắt).
 */
export function setConnectReceiptOptions(next: ConnectReceiptOptions): void {
  options = next;
}

/**
 * Trạng thái tin CUỐI của mình cho dòng dưới bong bóng (như chat nội bộ, chuẩn thao tác chat mục 3): "Đã gửi" / "Đã nhận" / "Đã xem" + ảnh người đã xem.
 */
export function connectDeliveryStatus(message: { readonly createdAt: string }, members: readonly ChatMemberView[], meId: string): DeliveryStatus {
  const receipt = connectReceiptOf(message, members, meId, options);
  if (receipt.state === 'seen') return { kind: 'seen', readers: receipt.readers };
  return { kind: receipt.state };
}
