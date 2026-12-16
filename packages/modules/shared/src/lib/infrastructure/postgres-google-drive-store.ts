import { PostgresPoolRegistry, TenantDatabaseRegistry } from '@enterprise-platform/adapter-database';
import type { GoogleDriveTransfer } from '@enterprise-platform/contracts-shared';
import type { Pool } from 'pg';
import type {
  GoogleConnectionRow,
  GoogleDriveStore,
  GoogleOAuthStateRow,
  GoogleShortcutInsert,
  GoogleShortcutMetaPatch,
  GoogleShortcutQuery,
  GoogleShortcutRecord,
  GoogleTransferInsert,
  GoogleTransferJob,
  GoogleTransferResult,
} from '../application/google-drive-store.port.js';
import type { SharedActor } from '../application/shared-actor.js';
import { SharedError, SharedNotProvisionedError } from '../domain/shared.error.js';

const iso = (value: Date | string | null | undefined): string | null =>
  value ? (value instanceof Date ? value.toISOString() : new Date(value).toISOString()) : null;

interface ShortcutDb {
  id: string;
  owner_user_id: string;
  owner_name: string;
  drive_file_id: string;
  name: string;
  mime_type: string;
  is_folder: boolean;
  size_bytes: string | null;
  web_view_link: string | null;
  icon_link: string | null;
  thumbnail_link: string | null;
  drive_owner: string | null;
  drive_modified_at: Date | null;
  folder_id: string | null;
  status: GoogleShortcutRecord['status'];
  checked_at: Date | null;
  created_at: Date;
}

const SHORTCUT_COLUMNS = `id, owner_user_id, owner_name, drive_file_id, name, mime_type, is_folder, size_bytes, web_view_link, icon_link,
  thumbnail_link, drive_owner, drive_modified_at, folder_id, status, checked_at, created_at`;

const toShortcut = (row: ShortcutDb): GoogleShortcutRecord => ({
  id: row.id,
  driveFileId: row.drive_file_id,
  name: row.name,
  mimeType: row.mime_type,
  isFolder: row.is_folder,
  sizeBytes: row.size_bytes === null ? null : Number(row.size_bytes),
  webViewLink: row.web_view_link,
  iconLink: row.icon_link,
  thumbnailLink: row.thumbnail_link,
  driveOwner: row.drive_owner,
  driveModifiedAt: iso(row.drive_modified_at),
  status: row.status,
  checkedAt: iso(row.checked_at),
  folderId: row.folder_id,
  ownerUserId: row.owner_user_id,
  ownerName: row.owner_name,
  createdAt: iso(row.created_at) ?? new Date().toISOString(),
});

interface TransferDb {
  id: string;
  batch_id: string;
  user_id: string;
  actor: SharedActor;
  direction: GoogleDriveTransfer['direction'];
  status: GoogleDriveTransfer['status'];
  name: string;
  drive_file_id: string | null;
  drive_mime_type: string | null;
  export_format: string | null;
  erp_folder_id: string | null;
  document_id: string | null;
  drive_folder_id: string | null;
  web_view_link: string | null;
  size_bytes: string | null;
  error: string | null;
  attempts: number;
  created_at: Date;
  updated_at: Date;
}

const TRANSFER_COLUMNS = `id, batch_id, user_id, actor, direction, status, name, drive_file_id, drive_mime_type, export_format, erp_folder_id,
  document_id, drive_folder_id, web_view_link, size_bytes, error, attempts, created_at, updated_at`;

const toTransfer = (row: TransferDb): GoogleDriveTransfer => ({
  id: row.id,
  batchId: row.batch_id,
  direction: row.direction,
  status: row.status,
  name: row.name,
  sizeBytes: row.size_bytes === null ? null : Number(row.size_bytes),
  error: row.error,
  documentId: row.document_id,
  driveFileId: row.drive_file_id,
  webViewLink: row.web_view_link,
  attempts: row.attempts,
  createdAt: iso(row.created_at) ?? '',
  updatedAt: iso(row.updated_at) ?? '',
});

const toJob = (row: TransferDb): GoogleTransferJob => ({
  ...toTransfer(row),
  userId: row.user_id,
  actor: row.actor,
  driveMimeType: row.drive_mime_type,
  exportFormat: row.export_format,
  erpFolderId: row.erp_folder_id,
  driveFolderId: row.drive_folder_id,
});

/** Lưu trữ Google Drive cá nhân trong DB tenant (`shared_schema.google_drive_*`, migration 0010). */
export class PostgresGoogleDriveStore implements GoogleDriveStore {
  constructor(
    private readonly references: TenantDatabaseRegistry,
    private readonly pools: PostgresPoolRegistry,
  ) {}

  private async run<T>(tenantId: string, operation: (pool: Pool) => Promise<T>): Promise<T> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    try {
      return await operation(pool);
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (code === '42P01' || code === '3F000') throw new SharedNotProvisionedError();
      throw error;
    }
  }

  readonly connections = {
    find: (tenantId: string, userId: string) =>
      this.run(tenantId, async (pool) => {
        const result = await pool.query(
          `SELECT user_id, google_sub, email, display_name, scope_level, scope, refresh_token_enc, state, last_error, connected_at, updated_at
             FROM shared_schema.google_drive_connections WHERE user_id = $1`,
          [userId],
        );
        const row = result.rows[0];
        if (!row) return undefined;
        return {
          userId: row.user_id,
          googleSub: row.google_sub,
          email: row.email,
          displayName: row.display_name,
          scopeLevel: row.scope_level,
          scope: row.scope,
          refreshTokenEnc: row.refresh_token_enc,
          state: row.state,
          lastError: row.last_error,
          connectedAt: iso(row.connected_at) ?? '',
          updatedAt: iso(row.updated_at) ?? '',
        } satisfies GoogleConnectionRow;
      }),
    upsert: (tenantId: string, row: Omit<GoogleConnectionRow, 'connectedAt' | 'updatedAt' | 'state' | 'lastError'>) =>
      this.run(tenantId, async (pool) => {
        await pool.query(
          `INSERT INTO shared_schema.google_drive_connections
             (user_id, google_sub, email, display_name, scope_level, scope, refresh_token_enc, state, last_error, connected_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', NULL, now(), now())
           ON CONFLICT (user_id) DO UPDATE SET
             google_sub = EXCLUDED.google_sub, email = EXCLUDED.email, display_name = EXCLUDED.display_name,
             scope_level = EXCLUDED.scope_level, scope = EXCLUDED.scope, refresh_token_enc = EXCLUDED.refresh_token_enc,
             state = 'active', last_error = NULL, connected_at = now(), updated_at = now()`,
          [row.userId, row.googleSub, row.email.slice(0, 320), row.displayName?.slice(0, 255) ?? null, row.scopeLevel, row.scope, row.refreshTokenEnc],
        );
      }),
    setState: (tenantId: string, userId: string, state: string, lastError?: string) =>
      this.run(tenantId, async (pool) => {
        await pool.query(
          `UPDATE shared_schema.google_drive_connections SET state = $2, last_error = $3, updated_at = now() WHERE user_id = $1`,
          [userId, state, lastError?.slice(0, 500) ?? null],
        );
      }),
    remove: (tenantId: string, userId: string) =>
      this.run(tenantId, async (pool) => {
        await pool.query(`DELETE FROM shared_schema.google_drive_connections WHERE user_id = $1`, [userId]);
      }),
  } as GoogleDriveStore['connections'];

  readonly oauthStates = {
    create: (tenantId: string, row: GoogleOAuthStateRow & { stateHash: string; ttlSeconds: number }) =>
      this.run(tenantId, async (pool) => {
        await pool.query(`DELETE FROM shared_schema.google_drive_oauth_states WHERE expires_at < now()`);
        await pool.query(
          `INSERT INTO shared_schema.google_drive_oauth_states (state_hash, user_id, verifier_enc, scope_level, return_to, expires_at)
           VALUES ($1, $2, $3, $4, $5, now() + ($6 || ' seconds')::interval)`,
          [row.stateHash, row.userId, row.verifierEnc, row.scopeLevel, row.returnTo, String(row.ttlSeconds)],
        );
      }),
    consume: (tenantId: string, stateHash: string) =>
      this.run(tenantId, async (pool) => {
        const result = await pool.query(
          `DELETE FROM shared_schema.google_drive_oauth_states WHERE state_hash = $1 AND expires_at >= now()
           RETURNING user_id, verifier_enc, scope_level, return_to`,
          [stateHash],
        );
        const row = result.rows[0];
        return row
          ? ({ userId: row.user_id, verifierEnc: row.verifier_enc, scopeLevel: row.scope_level, returnTo: row.return_to } satisfies GoogleOAuthStateRow)
          : undefined;
      }),
  };

  readonly shortcuts = {
    insert: (tenantId: string, input: GoogleShortcutInsert) =>
      this.run(tenantId, async (pool) => {
        // Cùng người, cùng tệp, cùng thư mục: giữ dòng cũ, làm mới thông tin.
        const result = await pool.query<ShortcutDb>(
          `INSERT INTO shared_schema.google_drive_shortcuts
             (owner_user_id, owner_name, drive_file_id, name, mime_type, is_folder, size_bytes, web_view_link, icon_link, thumbnail_link,
              drive_owner, drive_modified_at, folder_id, status, checked_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'ok',now())
           ON CONFLICT (owner_user_id, drive_file_id, COALESCE(folder_id, '00000000-0000-0000-0000-000000000000'::uuid))
           DO UPDATE SET name = EXCLUDED.name, mime_type = EXCLUDED.mime_type, is_folder = EXCLUDED.is_folder, size_bytes = EXCLUDED.size_bytes,
             web_view_link = EXCLUDED.web_view_link, icon_link = EXCLUDED.icon_link, thumbnail_link = EXCLUDED.thumbnail_link,
             drive_owner = EXCLUDED.drive_owner, drive_modified_at = EXCLUDED.drive_modified_at, status = 'ok', checked_at = now(), updated_at = now()
           RETURNING ${SHORTCUT_COLUMNS}`,
          [
            input.ownerUserId, input.ownerName.slice(0, 255), input.driveFileId, input.name.slice(0, 500), input.mimeType.slice(0, 150),
            input.isFolder, input.sizeBytes, input.webViewLink, input.iconLink, input.thumbnailLink, input.driveOwner?.slice(0, 255) ?? null,
            input.driveModifiedAt, input.folderId,
          ],
        );
        return toShortcut(result.rows[0]);
      }),
    find: (tenantId: string, id: string) =>
      this.run(tenantId, async (pool) => {
        const result = await pool.query<ShortcutDb>(`SELECT ${SHORTCUT_COLUMNS} FROM shared_schema.google_drive_shortcuts WHERE id = $1`, [id]);
        return result.rows[0] ? toShortcut(result.rows[0]) : undefined;
      }),
    list: (tenantId: string, query: GoogleShortcutQuery) =>
      this.run(tenantId, async (pool) => {
        const where: string[] = [];
        const values: unknown[] = [];
        const push = (value: unknown) => (values.push(value), `$${values.length}`);
        if (query.ownerUserId) where.push(`owner_user_id = ${push(query.ownerUserId)}`);
        if (query.folderId) where.push(`folder_id = ${push(query.folderId)}`);
        if (query.folderIds) where.push(`folder_id = ANY(${push(query.folderIds)}::uuid[])`);
        if (query.search?.trim()) {
          where.push(`lower(name) LIKE ${push(`%${query.search.trim().toLowerCase().replace(/[\\%_]/g, '\\$&')}%`)}`);
        }
        const result = await pool.query<ShortcutDb>(
          `SELECT ${SHORTCUT_COLUMNS} FROM shared_schema.google_drive_shortcuts
            ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
            ORDER BY is_folder DESC, lower(name), id LIMIT ${push(query.limit)}`,
          values,
        );
        return result.rows.map(toShortcut);
      }),
    move: (tenantId: string, id: string, folderId: string | null) =>
      this.run(tenantId, async (pool) => {
        try {
          const result = await pool.query<ShortcutDb>(
            `UPDATE shared_schema.google_drive_shortcuts SET folder_id = $2, updated_at = now() WHERE id = $1 RETURNING ${SHORTCUT_COLUMNS}`,
            [id, folderId],
          );
          return result.rows[0] ? toShortcut(result.rows[0]) : undefined;
        } catch (error) {
          if ((error as { code?: string } | null)?.code === '23505') {
            throw new SharedError('SHORTCUT_EXISTS', 'Bạn đã có lối tắt tới tệp này ở nơi đó.', 409);
          }
          throw error;
        }
      }),
    remove: (tenantId: string, id: string) =>
      this.run(tenantId, async (pool) => {
        await pool.query(`DELETE FROM shared_schema.google_drive_shortcuts WHERE id = $1`, [id]);
      }),
    updateMeta: (tenantId: string, id: string, patch: GoogleShortcutMetaPatch) =>
      this.run(tenantId, async (pool) => {
        await pool.query(
          `UPDATE shared_schema.google_drive_shortcuts SET
             name = COALESCE($2, name), mime_type = COALESCE($3, mime_type), is_folder = COALESCE($4, is_folder),
             size_bytes = CASE WHEN $5::boolean THEN $6 ELSE size_bytes END,
             web_view_link = COALESCE($7, web_view_link), icon_link = COALESCE($8, icon_link), thumbnail_link = $9,
             drive_owner = COALESCE($10, drive_owner), drive_modified_at = COALESCE($11, drive_modified_at),
             status = $12, checked_at = now(), updated_at = now()
           WHERE id = $1`,
          [
            id, patch.name?.slice(0, 500) ?? null, patch.mimeType?.slice(0, 150) ?? null, patch.isFolder ?? null,
            patch.sizeBytes !== undefined, patch.sizeBytes ?? null, patch.webViewLink ?? null, patch.iconLink ?? null,
            patch.thumbnailLink ?? null, patch.driveOwner?.slice(0, 255) ?? null, patch.driveModifiedAt ?? null, patch.status,
          ],
        );
      }),
    removeAllOf: (tenantId: string, userId: string) =>
      this.run(tenantId, async (pool) => {
        await pool.query(`DELETE FROM shared_schema.google_drive_shortcuts WHERE owner_user_id = $1`, [userId]);
      }),
  };

  readonly transfers = {
    enqueue: (tenantId: string, rows: readonly GoogleTransferInsert[]) =>
      this.run(tenantId, async (pool) => {
        const created: GoogleDriveTransfer[] = [];
        for (const row of rows) {
          const result = await pool.query<TransferDb>(
            `INSERT INTO shared_schema.google_drive_transfers
               (batch_id, user_id, actor, direction, name, drive_file_id, drive_mime_type, export_format, erp_folder_id, document_id,
                drive_folder_id, size_bytes, status, error)
             VALUES ($1,$2,$3::jsonb,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING ${TRANSFER_COLUMNS}`,
            [
              row.batchId, row.userId, JSON.stringify(row.actor), row.direction, row.name.slice(0, 500), row.driveFileId ?? null,
              row.driveMimeType ?? null, row.exportFormat ?? null, row.erpFolderId ?? null, row.documentId ?? null,
              row.driveFolderId ?? null, row.sizeBytes ?? null, row.status ?? 'queued', row.error?.slice(0, 500) ?? null,
            ],
          );
          created.push(toTransfer(result.rows[0]));
        }
        return created;
      }),
    claim: (tenantId: string, limit: number, leaseSeconds: number) =>
      this.run(tenantId, async (pool) => {
        const result = await pool.query<TransferDb>(
          `UPDATE shared_schema.google_drive_transfers t
              SET status = 'running', attempts = t.attempts + 1, locked_until = now() + ($2 || ' seconds')::interval, updated_at = now()
            WHERE t.id IN (
              SELECT id FROM shared_schema.google_drive_transfers
               WHERE status = 'queued' OR (status = 'running' AND locked_until < now())
               ORDER BY created_at, id
               LIMIT $1 FOR UPDATE SKIP LOCKED)
            RETURNING ${TRANSFER_COLUMNS}`,
          [limit, String(leaseSeconds)],
        );
        return result.rows.map(toJob);
      }),
    extendLease: (tenantId: string, id: string, leaseSeconds: number) =>
      this.run(tenantId, async (pool) => {
        await pool.query(
          `UPDATE shared_schema.google_drive_transfers SET locked_until = now() + ($2 || ' seconds')::interval WHERE id = $1 AND status = 'running'`,
          [id, String(leaseSeconds)],
        );
      }),
    finish: (tenantId: string, id: string, result: GoogleTransferResult) =>
      this.run(tenantId, async (pool) => {
        await pool.query(
          `UPDATE shared_schema.google_drive_transfers SET status = $2, error = $3,
             document_id = COALESCE($4, document_id), version_id = COALESCE($5, version_id), drive_file_id = COALESCE($6, drive_file_id),
             web_view_link = COALESCE($7, web_view_link), size_bytes = COALESCE($8, size_bytes), locked_until = NULL, updated_at = now()
           WHERE id = $1`,
          [id, result.status, result.error?.slice(0, 500) ?? null, result.documentId ?? null, result.versionId ?? null, result.driveFileId ?? null, result.webViewLink ?? null, result.sizeBytes ?? null],
        );
      }),
    listForUser: (tenantId: string, userId: string, batchId?: string) =>
      this.run(tenantId, async (pool) => {
        const result = await pool.query<TransferDb>(
          `SELECT ${TRANSFER_COLUMNS} FROM shared_schema.google_drive_transfers
            WHERE user_id = $1 ${batchId ? 'AND batch_id = $2' : ''}
            ORDER BY created_at DESC, id LIMIT 200`,
          batchId ? [userId, batchId] : [userId],
        );
        return result.rows.map(toTransfer);
      }),
    find: (tenantId: string, id: string) =>
      this.run(tenantId, async (pool) => {
        const result = await pool.query<TransferDb>(`SELECT ${TRANSFER_COLUMNS} FROM shared_schema.google_drive_transfers WHERE id = $1`, [id]);
        const row = result.rows[0];
        return row ? { ...toTransfer(row), userId: row.user_id } : undefined;
      }),
    requeue: (tenantId: string, id: string) =>
      this.run(tenantId, async (pool) => {
        await pool.query(
          `UPDATE shared_schema.google_drive_transfers SET status = 'queued', error = NULL, attempts = 0, locked_until = NULL, updated_at = now()
            WHERE id = $1 AND status = 'failed'`,
          [id],
        );
      }),
    remove: (tenantId: string, id: string) =>
      this.run(tenantId, async (pool) => {
        await pool.query(`DELETE FROM shared_schema.google_drive_transfers WHERE id = $1 AND status IN ('done','failed')`, [id]);
      }),
    hasPending: (tenantId: string, userId: string) =>
      this.run(tenantId, async (pool) => {
        const result = await pool.query(
          `SELECT 1 FROM shared_schema.google_drive_transfers
            WHERE user_id = $1 AND (status = 'queued' OR (status = 'running' AND locked_until < now())) LIMIT 1`,
          [userId],
        );
        return (result.rowCount ?? 0) > 0;
      }),
  };
}
