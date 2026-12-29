import { randomUUID } from 'node:crypto';
import type { CallEndedPayload } from '@enterprise-platform/contracts-realtime';
import type { Pool } from 'pg';
import { callFallbackBody, callMetaOf } from './call-message.js';
import { writeChatSignal } from './chat-events.js';
import * as store from './chat.store.js';
import { MESSAGE_FIELDS, messageCipher } from '../message-crypto.js';

/** Phần của `pg.Pool` mà bộ ghi cần (một giao dịch ngắn cho mỗi cuộc gọi). */
export type CallMessagePool = Pick<Pool, 'connect'>;

/** `created`: vừa tạo tin; `duplicate`: cuộc này đã có tin (sự kiện giao lại); `no_conversation`: hội thoại đã mất hoặc là cuộc chung (không có thẻ). */
export type RecordCallMessageResult = 'created' | 'duplicate' | 'no_conversation';

/**
 * Tạo ĐÚNG MỘT tin loại `call` trong hội thoại của cuộc gọi vừa kết thúc, idempotent theo `callId` (chỉ mục duy nhất `uq_chat_messages_call`):
 * sự kiện giao lại hay hai lần phát cùng cuộc chỉ ra một tin. Người gửi là người gọi (coi như đã đọc), `body` là chữ dự phòng cho bản cũ,
 * `call_meta` là dữ liệu có cấu trúc. Báo realtime `message.created` cho các thành viên còn lại cùng giao dịch (outbox). KHÔNG ghi `core.chat.message`
 * (không đẩy thông báo chat: thông báo "Cuộc gọi nhỡ" đi riêng, tránh trùng). Tin mới nằm ở thời điểm GHI (không phải lúc kết thúc) để không rơi
 * trước mốc đã đọc của ai đó rồi bị lọt khỏi số chưa đọc.
 */
export async function recordCallMessage(
  pool: CallMessagePool,
  tenantId: string,
  payload: CallEndedPayload,
  newId: () => string = randomUUID,
): Promise<RecordCallMessageResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const conversation = await client.query<{ kind: string }>(`SELECT kind FROM chat_schema.conversations WHERE id = $1`, [payload.conversationId]);
    const kind = conversation.rows[0]?.kind;
    if (!kind || kind === 'company') {
      await client.query('ROLLBACK');
      return 'no_conversation';
    }
    const meta = callMetaOf(payload);
    const inserted = await client.query<{ id: string; created_at: Date }>(
      `INSERT INTO chat_schema.messages (conversation_id, sender_id, kind, body, call_meta)
       VALUES ($1, $2, 'call', $3, $4::jsonb)
       ON CONFLICT ((call_meta ->> 'callId')) WHERE kind = 'call' DO NOTHING
       RETURNING id, created_at`,
      [payload.conversationId, payload.initiatorId, (await messageCipher(client)).seal(MESSAGE_FIELDS.chatMessageBody, callFallbackBody(meta)), JSON.stringify(meta)],
    );
    const row = inserted.rows[0];
    if (!row) {
      await client.query('ROLLBACK');
      return 'duplicate';
    }
    await client.query(
      `UPDATE chat_schema.conversations SET last_message_at = GREATEST(COALESCE(last_message_at, $2), $2), updated_at = now() WHERE id = $1`,
      [payload.conversationId, row.created_at],
    );
    await store.markOwnMessage(client, payload.conversationId, payload.initiatorId, row.created_at.toISOString());
    const members = await store.activeMembers(client, payload.conversationId);
    await writeChatSignal(
      client,
      {
        tenantId,
        conversationId: payload.conversationId,
        messageId: row.id,
        change: 'message.created',
        actorUserId: payload.initiatorId,
        audience: 'members',
        recipientUserIds: members.map((m) => m.userId),
      },
      newId,
    );
    await client.query('COMMIT');
    return 'created';
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
