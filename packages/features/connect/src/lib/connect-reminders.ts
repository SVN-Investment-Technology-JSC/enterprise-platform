import type { ReminderAdapter } from '@enterprise-platform/feature-chat';
import type { ConnectBackend } from './connect-api';

/**
 * Bộ điều hợp nhắc hẹn (`ChatReminders` của chat nội bộ) cho khung chat với khách: cùng giao diện, API `chat/reminders/...` của từng phía (nhân viên, khách,
 * cầu nối tài khoản ERP đi theo `backend`). Chỉ NHÂN VIÊN có lựa chọn "Cả cuộc" (khách cũng nhận qua thông báo Connect); khách chỉ có "Nhắc tôi".
 */
export function connectReminderAdapter(backend: ConnectBackend, conversationId: string): ReminderAdapter | null {
  const api = backend.reminders;
  if (!api) return null;
  return {
    id: `connect:${backend.kind}:${backend.location?.key ?? ''}:${conversationId}`,
    allowAll: backend.kind === 'staff',
    allLabel: 'Cả cuộc',
    list: async () => (await api.list(conversationId)).reminders,
    create: (input) => api.create(conversationId, input),
    update: (id, patch) => api.update(id, patch),
    remove: (id) => api.remove(id),
  };
}
