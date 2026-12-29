import type { Pool } from 'pg';
import type { QuoteVolumeDocument, QuoteVolumeReadingRecord, QuoteVolumeStore } from '../application/quote-volume-store.port.js';
import { EMPTY_VOLUME, type VolumeFileContent, type VolumePlant } from '../domain/quote-volume.js';
import type { CrmDatabase } from './crm.database.js';

const TESTINGHUB = 'testinghub';

interface ReadingRow {
  version_no: number;
  parts: number | null;
  next_part: number;
  skipped: string | null;
  ignored: boolean;
  project_name: string | null;
  current_plant: string | null;
  plants: VolumePlant[];
}

const toRecord = (row: ReadingRow): QuoteVolumeReadingRecord => ({
  versionNo: row.version_no,
  parts: row.parts,
  nextPart: row.next_part,
  skipped: row.skipped,
  ignored: row.ignored,
  projectName: row.project_name,
  currentPlant: row.current_plant,
  plants: row.plants,
});

export class PostgresQuoteVolumeStore implements QuoteVolumeStore {
  constructor(private readonly database: CrmDatabase) {}

  async deviceTypes(tenantId: string, quoteId: string): Promise<readonly string[] | null> {
    const pool = await this.database.pool(tenantId);
    // Cùng điều kiện gửi của `TestinghubSync.sendQuotes`.
    const result = await pool.query<{ device_types: string[] }>(
      `SELECT s.device_types
         FROM crm_schema.external_sync_state s
         JOIN crm_schema.quotes q ON q.id = $2
        WHERE s.system = $1 AND jsonb_typeof(s.device_types) = 'array'
          AND q.external_origin IS DISTINCT FROM 'EXTERNAL' AND q.external_status IS DISTINCT FROM 'confirmed'
          AND (q.external_id IS NOT NULL OR q.created_at >= s.enabled_at)`,
      [TESTINGHUB, quoteId],
    );
    return result.rows[0]?.device_types ?? null;
  }

  async documents(tenantId: string, quoteId: string): Promise<QuoteVolumeDocument[]> {
    const pool = await this.database.pool(tenantId);
    const result = await pool.query<ReadingRow & { document_id: string; file_name: string; current_version: number; audience: 'internal' | 'customer'; read_version: number | null }>(
      `SELECT d.id AS document_id, v.file_name, v.version_no AS current_version, d.audience, r.version_no AS read_version, r.version_no,
              r.parts, r.next_part, r.skipped, r.ignored, r.project_name, r.current_plant, r.plants
         FROM crm_schema.documents d
         JOIN crm_schema.document_versions v ON v.document_id = d.id AND v.version_no = d.current_version_no AND v.uploaded_at IS NOT NULL
         LEFT JOIN crm_schema.quote_volume_readings r ON r.document_id = d.id AND r.version_no = v.version_no
        WHERE d.entity_type = 'quote' AND d.entity_id = $1
        ORDER BY d.created_at, d.id`,
      [quoteId],
    );
    return result.rows.map((row) => ({
      documentId: row.document_id,
      fileName: row.file_name,
      versionNo: row.current_version,
      audience: row.audience,
      reading: row.read_version === null ? null : toRecord(row),
    }));
  }

  update(
    tenantId: string,
    target: { readonly quoteId: string; readonly documentId: string; readonly versionNo: number; readonly actorId: string },
    change: (current: QuoteVolumeReadingRecord) => QuoteVolumeReadingRecord | null,
  ): Promise<boolean> {
    return this.database.transaction(tenantId, async (client) => {
      // Khoá tài liệu: hai phần gửi cùng lúc thì ghi lần lượt.
      const document = await client.query(
        `SELECT 1 FROM crm_schema.documents WHERE id = $1 AND entity_type = 'quote' AND entity_id = $2 AND current_version_no = $3 FOR UPDATE`,
        [target.documentId, target.quoteId, target.versionNo],
      );
      if (!document.rows.length) return false;
      const stored = await client.query<ReadingRow>(
        `SELECT version_no, parts, next_part, skipped, ignored, project_name, current_plant, plants
           FROM crm_schema.quote_volume_readings WHERE document_id = $1 AND version_no = $2`,
        [target.documentId, target.versionNo],
      );
      const next = change(
        stored.rows[0]
          ? toRecord(stored.rows[0])
          : { ...EMPTY_VOLUME, versionNo: target.versionNo, parts: null, nextPart: 1, skipped: null, ignored: false },
      );
      if (!next) return true;
      await client.query(
        `INSERT INTO crm_schema.quote_volume_readings
           (document_id, quote_id, version_no, parts, next_part, skipped, ignored, project_name, current_plant, plants, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11)
         ON CONFLICT (document_id) DO UPDATE
           SET version_no = EXCLUDED.version_no, parts = EXCLUDED.parts, next_part = EXCLUDED.next_part, skipped = EXCLUDED.skipped,
               ignored = EXCLUDED.ignored, project_name = EXCLUDED.project_name, current_plant = EXCLUDED.current_plant,
               plants = EXCLUDED.plants, updated_at = now(), updated_by = EXCLUDED.updated_by`,
        [
          target.documentId,
          target.quoteId,
          target.versionNo,
          next.parts,
          next.nextPart,
          next.skipped,
          next.ignored,
          next.projectName,
          next.currentPlant,
          JSON.stringify(next.plants),
          target.actorId,
        ],
      );
      return true;
    });
  }
}

/** Các tệp của báo giá đã đọc xong, còn đúng phiên bản hiện hành và không bị bỏ qua: phần gửi sang Testinghub. */
export async function readQuoteVolumes(pool: Pool, quoteId: string): Promise<VolumeFileContent[]> {
  const result = await pool.query<{ file_name: string; project_name: string | null; plants: VolumePlant[] }>(
    `SELECT v.file_name, r.project_name, r.plants
       FROM crm_schema.quote_volume_readings r
       JOIN crm_schema.documents d ON d.id = r.document_id AND d.current_version_no = r.version_no
       JOIN crm_schema.document_versions v ON v.document_id = d.id AND v.version_no = d.current_version_no
      WHERE r.quote_id = $1 AND NOT r.ignored AND r.skipped IS NULL AND r.next_part > r.parts AND jsonb_array_length(r.plants) > 0
      ORDER BY d.created_at, d.id`,
    [quoteId],
  );
  return result.rows.map((row) => ({ fileName: row.file_name, projectName: row.project_name, plants: row.plants }));
}
