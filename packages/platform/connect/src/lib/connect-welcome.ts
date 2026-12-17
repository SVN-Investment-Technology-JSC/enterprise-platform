import { cleanMessageText } from '@enterprise-platform/contracts-connect';
import type { ConnectDatabases } from './connect-deps.js';
import { writeChanged } from './connect-events.js';
import { settingsRow } from './connect-scope.js';
import * as store from './connect-store.js';

/**
 * Tin chào tự động (Cài đặt Khách hàng): gửi MỘT lần khi khách vào lần đầu, vào hội thoại riêng của khách. Người gửi là người phụ trách (khách thấy tên và ảnh
 * của người đó); khách vào bằng QR công ty (chưa ai phụ trách) thì người gửi là tên công ty. Bỏ qua khi công ty tắt, nội dung trống, hoặc nhân viên đã nhắn trước
 * (khách tạo sẵn có tin viết sẵn). Luôn "cố gắng": lỗi (kể cả DB chưa chạy migration 0066) không làm hỏng luồng khách vào.
 */
export async function sendWelcome(databases: ConnectDatabases, tenant: { readonly id: string; readonly name: string }, accountId: string, conversationId: string): Promise<boolean> {
  try {
    return await databases.transaction(tenant.id, async (db) => {
      const settings = await settingsRow(db);
      const text = cleanMessageText(settings?.welcome_message ?? '', 1000);
      if (!settings?.welcome_enabled || !text) return false;
      const conversation = await store.conversationById(db, conversationId);
      if (!conversation || conversation.kind !== 'direct' || conversation.customer_id !== accountId) return false;
      const staffSpoke = await db.query(`SELECT 1 FROM connect_schema.messages WHERE conversation_id = $1 AND sender_type = 'staff' AND deleted_at IS NULL LIMIT 1`, [conversationId]);
      if (staffSpoke.rowCount) return false;
      const claimed = await db.query(`UPDATE connect_schema.customer_accounts SET welcomed_at = now() WHERE id = $1 AND welcomed_at IS NULL`, [accountId]);
      if (!claimed.rowCount) return false;
      const owner = conversation.assigned_user_id;
      const name = owner ? ((await store.staffNames(db, [owner])).get(owner) ?? tenant.name) : tenant.name;
      const { row } = await store.insertMessage(db, { conversationId, senderType: 'staff', senderId: owner, senderName: name.slice(0, 80), body: text, clientMsgId: null });
      await store.touchConversationLast(db, conversationId, text.replace(/\s+/g, ' '), row.created_at);
      // Tín hiệu cho màn nhân viên tải lại (chỉ id); khách đang mở trang nên không đẩy thông báo.
      await writeChanged(db, tenant.id, { conversationId, change: 'message', actorType: 'staff', actorId: owner, customerRecipientIds: [] });
      return true;
    });
  } catch {
    return false;
  }
}
