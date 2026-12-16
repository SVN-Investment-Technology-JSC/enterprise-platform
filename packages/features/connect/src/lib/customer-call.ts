import type { ConnectBackend } from './connect-api';
import { staffApi } from './connect-api';

/**
 * "Gọi" khách: tạo một cuộc họp bằng link cho khách (LiveKit của họp bằng link, khách vào bằng trình duyệt không cần tài khoản), gửi link vào hội thoại và mở phòng cho nhân viên.
 * Khách bấm link trong tin để vào; gọi thoại hay video do hai bên bật/tắt trong phòng họp (cả chia sẻ màn hình).
 */
export async function startCustomerCall(backend: ConnectBackend, conversationId: string, customerName: string, open: (path: string) => void = (path) => void window.open(path, '_blank', 'noopener')): Promise<void> {
  const meeting = await staffApi.createMeeting(`Trao đổi với ${customerName}`.slice(0, 120));
  const link = meeting.guestUrl;
  if (!link) throw new Error('Chưa bật họp bằng link cho khách.');
  await backend.send(conversationId, { body: `Mời bạn vào cuộc gọi:\n${link}`, clientId: crypto.randomUUID() });
  open(meeting.path);
}
