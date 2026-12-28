import type { PoolClient } from 'pg';

export type AssistantIdentityDb = Pick<PoolClient, 'query'>;

export interface StoredAssistantIdentity {
  readonly name: string | null;
  readonly avatarKey: string | null;
  readonly avatarContentType: string | null;
  /** null khi chưa có ảnh. */
  readonly avatarVersion: number | null;
  readonly updatedAt: string | null;
}

interface Row {
  name: string | null;
  avatar_key: string | null;
  avatar_content_type: string | null;
  avatar_version: number;
  updated_at: Date;
}

const COLUMNS = 'name, avatar_key, avatar_content_type, avatar_version, updated_at';

function toStored(row: Row | undefined): StoredAssistantIdentity | null {
  if (!row) return null;
  return {
    name: row.name,
    avatarKey: row.avatar_key,
    avatarContentType: row.avatar_content_type,
    avatarVersion: row.avatar_key ? Number(row.avatar_version) : null,
    updatedAt: row.updated_at.toISOString(),
  };
}

/** DB tenant chưa chạy migration core 0084 (bảng chưa có): đọc như chưa cấu hình gì. */
function isMissingTable(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === '42P01';
}

export async function loadAssistantIdentity(db: AssistantIdentityDb): Promise<StoredAssistantIdentity | null> {
  try {
    const result = await db.query<Row>(`SELECT ${COLUMNS} FROM core_schema.assistant_identity WHERE id`);
    return toStored(result.rows[0]);
  } catch (error) {
    if (isMissingTable(error)) return null;
    throw error;
  }
}

/** Đổi tên (null = về mặc định), giữ nguyên ảnh. */
export async function saveAssistantName(db: AssistantIdentityDb, name: string | null, actorId: string | null): Promise<StoredAssistantIdentity> {
  const result = await db.query<Row>(
    `INSERT INTO core_schema.assistant_identity (id, name, updated_by, updated_at)
          VALUES (TRUE, $1, $2, now())
     ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, updated_by = EXCLUDED.updated_by, updated_at = now()
       RETURNING ${COLUMNS}`,
    [name, actorId],
  );
  return toStored(result.rows[0]) as StoredAssistantIdentity;
}

/** Thay ảnh (null = gỡ ảnh); trả khoá ảnh cũ để xoá khỏi kho sau khi giao dịch thành công. */
export async function replaceAssistantAvatar(
  db: AssistantIdentityDb,
  next: { readonly key: string; readonly contentType: string; readonly sizeBytes: number } | null,
  actorId: string | null,
): Promise<{ readonly previousKey: string | null }> {
  const current = await db.query<{ avatar_key: string | null }>(
    `SELECT avatar_key FROM core_schema.assistant_identity WHERE id FOR UPDATE`,
  );
  const previousKey = current.rows[0]?.avatar_key ?? null;
  if (!next && !previousKey) return { previousKey: null };
  await db.query(
    `INSERT INTO core_schema.assistant_identity (id, avatar_key, avatar_content_type, avatar_size_bytes, avatar_version, updated_by, updated_at)
          VALUES (TRUE, $1, $2, $3, 1, $4, now())
     ON CONFLICT (id) DO UPDATE SET avatar_key = EXCLUDED.avatar_key, avatar_content_type = EXCLUDED.avatar_content_type,
                                    avatar_size_bytes = EXCLUDED.avatar_size_bytes,
                                    avatar_version = core_schema.assistant_identity.avatar_version + 1,
                                    updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [next?.key ?? null, next?.contentType ?? null, next?.sizeBytes ?? null, actorId],
  );
  return { previousKey };
}
