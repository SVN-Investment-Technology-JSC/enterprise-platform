import type { SendChatLocation } from '@enterprise-platform/contracts-chat';
import type { ConnectMessageView } from '@enterprise-platform/contracts-connect';
import { locationRequest, startLiveIfNeeded, useChannelLocationBackend, type LocationBackend } from '@enterprise-platform/feature-chat';
import type { ConnectBackend, ConnectLocationApi } from './connect-api';

const NO_LOCATION: ConnectLocationApi = {
  key: 'connect-none',
  update: async () => ({ live: false }),
  stop: async () => undefined,
  trail: () => Promise.reject(new Error('Không xem được hành trình.')),
};

export interface ConnectLocation {
  /** Bọc khung chat bằng `LocationBackendProvider value={…}`: thẻ vị trí, hộp hành trình, nút dừng đi đúng API của kênh này. */
  readonly backend: LocationBackend;
  /** Kênh có API vị trí trực tiếp (bản giả trong test thì không). */
  readonly allowLive: boolean;
  /**
   * Gửi tin vị trí (tĩnh hoặc trực tiếp 15/60/480 phút) rồi, nếu là trực tiếp, bắt đầu theo dõi vị trí ở thiết bị này cho tới khi hết hạn hoặc bấm dừng. Trả lời
   * báo khi thiết bị không theo dõi được (null = ổn); lỗi gửi được ném lại để hộp chia sẻ hiện ngay trong hộp.
   */
  send(conversationId: string, location: SendChatLocation): Promise<{ message: ConnectMessageView; warning: string | null }>;
}

/** Vị trí trực tiếp của một khung chat khách (nhân viên, cổng khách, cầu nối tài khoản ERP) — mirror chat nội bộ. */
export function useConnectLocation(chat: ConnectBackend): ConnectLocation {
  const api = chat.location ?? NO_LOCATION;
  const backend = useChannelLocationBackend(api.key, api);
  return {
    backend,
    allowLive: Boolean(chat.location),
    send: async (conversationId, location) => {
      const { message } = await chat.send(conversationId, { body: '', location: locationRequest(location), clientId: crypto.randomUUID() });
      return { message, warning: startLiveIfNeeded(backend, message) };
    },
  };
}
