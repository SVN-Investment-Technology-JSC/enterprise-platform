import type { OccurrenceEvent, OccurrenceEventType } from '@enterprise-platform/contracts-maintenance';
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { isUuid } from '../domain/uuid.js';

type Row = QueryResultRow & Record<string, unknown>;
/** Pool hoặc client trong transaction: ghi lịch sử phải đi cùng transaction của thao tác. */
export type Queryable = Pick<PoolClient | Pool, 'query'>;

export interface OccurrenceEventInput {
  readonly occurrenceId: string;
  readonly type: OccurrenceEventType;
  /** Người thực hiện; id không phải uuid (ví dụ 'system') được ghi rỗng. */
  readonly actorId?: string | null;
  readonly actorName?: string | null;
  readonly summary: string;
  readonly detail?: Readonly<Record<string, unknown>>;
  /** Cùng khoá của một phiếu chỉ ghi một lần (sự kiện từ Quy trình có thể được giao lại). */
  readonly dedupeKey?: string;
  /** Thời điểm thao tác; bỏ trống là lúc ghi. */
  readonly at?: Date;
}

const SUMMARY_MAX = 2000;
const ACTOR_NAME_MAX = 180;

/**
 * Thêm một dòng vào lịch sử phiếu (chỉ thêm, không sửa, không xoá). Trả `false` khi trùng `dedupeKey`: dòng đó đã có.
 * Gọi bằng client của transaction thao tác để thao tác và dòng lịch sử cùng thành công hoặc cùng huỷ.
 */
export async function writeOccurrenceEvent(client: Queryable, input: OccurrenceEventInput): Promise<boolean> {
  const result = await client.query(
    `INSERT INTO maintenance_schema.occurrence_events
       (id, occurrence_id, at, type, actor_id, actor_name, summary, detail, dedupe_key)
     VALUES ($1, $2, COALESCE($3::timestamptz, now()), $4, $5, $6, $7, $8::jsonb, $9)
     ON CONFLICT DO NOTHING`,
    [
      randomUUID(),
      input.occurrenceId,
      input.at && !Number.isNaN(input.at.getTime()) ? input.at : null,
      input.type,
      isUuid(input.actorId) ? input.actorId : null,
      input.actorName?.trim().slice(0, ACTOR_NAME_MAX) || null,
      input.summary.slice(0, SUMMARY_MAX),
      input.detail ? JSON.stringify(input.detail) : null,
      input.dedupeKey ?? null,
    ],
  );
  return (result.rowCount ?? 0) > 0;
}

const iso = (value: unknown): string => (value instanceof Date ? value : new Date(String(value))).toISOString();

export function mapOccurrenceEvent(row: Row): OccurrenceEvent {
  const detail = row.detail;
  return {
    id: String(row.id),
    occurrenceId: String(row.occurrence_id),
    at: iso(row.at),
    type: row.type as OccurrenceEventType,
    actorId: row.actor_id == null ? undefined : String(row.actor_id),
    actorName: row.actor_name == null ? undefined : String(row.actor_name),
    summary: String(row.summary),
    detail: detail && typeof detail === 'object' ? (detail as Record<string, unknown>) : undefined,
  };
}

/** Tên người thực hiện cho câu tóm tắt: người dùng thật có tên, còn lại là "Hệ thống". */
export function actorLabel(actor?: { displayName?: string | null } | null): string {
  return actor?.displayName?.trim() || 'Hệ thống';
}

/** Ngày theo giờ Việt Nam, dạng dd/mm/yyyy, cho câu tóm tắt. */
export function formatVietnamDate(value: Date): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', year: 'numeric',
  }).format(value);
}
