import { startConnectCall } from '@enterprise-platform/feature-chat/connect-call';
import { registerConnectCallHandler } from '../call-slot';

/**
 * Nút gọi của hộp thư khách phía NHÂN VIÊN (chỗ cắm `call-slot`): gọi khách thật (chuông, cửa sổ cuộc gọi riêng; trợ lý gọi ngay trong khung chat) thay cho "Gọi"
 * bằng link họp. Đăng ký một lần khi nạp gói (trên máy chủ chỉ là biến tạm, vô hại).
 */
let installed = false;

export function installStaffConnectCalls(): void {
  if (installed) return;
  installed = true;
  registerConnectCallHandler('staff', (request) => startConnectCall(request.conversationId, request.mode === 'video' ? 'video' : 'audio', request.peerName || 'khách'));
}

installStaffConnectCalls();
