import { MESSAGE_FIELDS, messageCipher, type MessageCipher } from '@enterprise-platform/contracts-integration/message-crypto';
import type { Pool, QueryResultRow } from 'pg';
import { WorkspaceSchemaNotReadyError } from '../domain/workspace.error.js';
import type {
  ChatReminderPatch,
  NewChatReminder,
  ReminderEntityType,
  StoredChatReminder,
  WorkspaceChatReminderStore,
} from '../application/workspace-chat-reminder.port.js';

type Row = QueryResultRow & Record<string, unknown>;

const COLUMNS = `id, entity_type, entity_id, project_id, message_id, title, anchor_at, remind_at, repeat, audience, created_by,
       created_by_name, fired_at, done_at`;

const date = (value: unknown): Date => (value instanceof Date ? value : new Date(String(value)));
const dateOrNull = (value: unknown): Date | null => (value == null ? null : date(value));

/** Cột (AAD) nội dung nhắc hẹn; mã hoá khi lưu (docs/ma-hoa-tin-nhan.md). */
const TITLE = MESSAGE_FIELDS.workspaceReminderTitle;

function map(row: Row, cipher: MessageCipher): StoredChatReminder {
  return {
    id: String(row['id']),
    entityType: String(row['entity_type']) as ReminderEntityType,
    entityId: String(row['entity_id']),
    projectId: String(row['project_id']),
    messageId: row['message_id'] == null ? null : String(row['message_id']),
    title: cipher.open(TITLE, String(row['title'])),
    anchorAt: date(row['anchor_at']),
    remindAt: date(row['remind_at']),
    repeat: String(row['repeat']) as StoredChatReminder['repeat'],
    audience: String(row['audience']) as StoredChatReminder['audience'],
    createdBy: String(row['created_by']),
    createdByName: String(row['created_by_name'] ?? ''),
    firedAt: dateOrNull(row['fired_at']),
    doneAt: dateOrNull(row['done_at']),
  };
}

/** Bảng chưa có (migration 0047 chưa chạy ở tenant này): báo "đang khởi tạo" thay vì lỗi 500. */
async function guard<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if ((error as { code?: string } | null)?.code === '42P01') throw new WorkspaceSchemaNotReadyError();
    throw error;
  }
}

/** Kho `workspace_schema.chat_reminders`; tách khỏi `PostgresWorkspaceStore` để không đụng code cũ. */
export class PostgresWorkspaceChatReminderStore implements WorkspaceChatReminderStore {
  constructor(private readonly poolFor: (tenantId: string) => Promise<Pool>) {}

  async list(
    tenantId: string,
    entityType: ReminderEntityType,
    entityId: string,
    viewerId: string,
  ): Promise<readonly StoredChatReminder[]> {
    const pool = await this.poolFor(tenantId);
    return guard(async () => {
      const result = await pool.query<Row>(
        `SELECT ${COLUMNS} FROM workspace_schema.chat_reminders
          WHERE entity_type = $1 AND entity_id = $2 AND (audience = 'ALL' OR created_by = $3)
          ORDER BY (done_at IS NOT NULL), remind_at, id
          LIMIT 300`,
        [entityType, entityId, viewerId],
      );
      const cipher = await messageCipher(pool);
      return result.rows.map((row) => map(row, cipher));
    });
  }

  async find(tenantId: string, id: string): Promise<StoredChatReminder | undefined> {
    const pool = await this.poolFor(tenantId);
    return guard(async () => {
      const result = await pool.query<Row>(`SELECT ${COLUMNS} FROM workspace_schema.chat_reminders WHERE id = $1`, [id]);
      return result.rows[0] ? map(result.rows[0], await messageCipher(pool)) : undefined;
    });
  }

  async insert(tenantId: string, input: NewChatReminder, maxOpen: number): Promise<boolean> {
    const pool = await this.poolFor(tenantId);
    const cipher = await messageCipher(pool);
    return guard(async () => {
      // Một câu lệnh: đếm và thêm cùng lúc nên hai người tạo song song không cùng vượt giới hạn.
      const result = await pool.query(
        `INSERT INTO workspace_schema.chat_reminders
           (id, entity_type, entity_id, project_id, message_id, title, anchor_at, remind_at, repeat, audience, created_by, created_by_name)
         SELECT $1::uuid, $2::varchar, $3::uuid, $4::uuid, $5::uuid, $6::text, $7::timestamptz, $8::timestamptz, $9::varchar,
                $10::varchar, $11::uuid, $12::text
          WHERE (SELECT count(*) FROM workspace_schema.chat_reminders
                  WHERE entity_type = $2::varchar AND entity_id = $3::uuid AND done_at IS NULL) < $13::int`,
        [
          input.id,
          input.entityType,
          input.entityId,
          input.projectId,
          input.messageId,
          cipher.seal(TITLE, input.title),
          input.anchorAt,
          input.remindAt,
          input.repeat,
          input.audience,
          input.createdBy,
          input.createdByName,
          maxOpen,
        ],
      );
      return (result.rowCount ?? 0) > 0;
    });
  }

  async update(tenantId: string, id: string, patch: ChatReminderPatch): Promise<void> {
    const pool = await this.poolFor(tenantId);
    const sets: string[] = [];
    const params: unknown[] = [id];
    const add = (column: string, value: unknown) => {
      params.push(value);
      sets.push(`${column} = $${params.length}`);
    };
    if (patch.title !== undefined) add('title', (await messageCipher(pool)).seal(TITLE, patch.title));
    if (patch.audience !== undefined) add('audience', patch.audience);
    if (patch.timing) {
      add('anchor_at', patch.timing.anchorAt);
      add('remind_at', patch.timing.remindAt);
      add('repeat', patch.timing.repeat);
      // Đổi giờ hoặc kiểu lặp: nhắc được đặt lại (chưa đến giờ, chưa hoàn thành).
      sets.push('fired_at = NULL', 'done_at = NULL');
    }
    if (patch.done !== undefined) sets.push(patch.done ? 'done_at = now()' : 'done_at = NULL');
    if (sets.length === 0) return;
    await guard(() =>
      pool.query(`UPDATE workspace_schema.chat_reminders SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, params),
    );
  }

  async remove(tenantId: string, id: string): Promise<void> {
    const pool = await this.poolFor(tenantId);
    await guard(() => pool.query('DELETE FROM workspace_schema.chat_reminders WHERE id = $1', [id]));
  }
}
