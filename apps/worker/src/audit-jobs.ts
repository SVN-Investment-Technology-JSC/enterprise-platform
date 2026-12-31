import { randomUUID, createHash } from 'node:crypto';
import { createGzip } from 'node:zlib';
import { Readable } from 'node:stream';
import {
  AUDIT_STORED_COLUMNS,
  auditRowFromStored,
  ensureAuditPartitions,
  verifyAuditChainIncremental,
  writeAuditEvents,
  type AuditRowInput,
} from '@enterprise-platform/adapter-database';
import {
  CORE_SECURITY_ALERT,
  SECURITY_ALERT_ADMIN_LINK,
  SECURITY_ALERT_SELF_LINK,
  createIntegrationEvent,
  type SecurityAlertKind,
  type SecurityAlertPayload,
} from '@enterprise-platform/contracts-integration';
import type { Pool } from 'pg';

/**
 * Việc nền của nhật ký hoạt động (docs/nhat-ky-hoat-dong.md), chạy trong worker cho từng doanh nghiệp:
 * - tạo trước phân vùng tháng (24 tháng tới);
 * - tháng cũ hơn "số tháng giữ trong DB" → nén gzip JSONL lên kho tệp của doanh nghiệp (`tenants/<id>/audit/YYYY-MM.jsonl.gz`) rồi gỡ khỏi DB;
 *   quá "thời hạn lưu" → xoá hẳn (bản lưu trữ cũng xoá);
 * - cảnh báo bất thường: đăng nhập sai nhiều lần, đăng nhập từ thiết bị/IP mới, xuất dữ liệu nhiều; nhật ký bị sửa ngoài hệ thống;
 * - kiểm chuỗi tăng dần hằng ngày.
 * Mỗi hàm nhận pool của DB tenant đã khoá vòng đời (withActiveTenant ở main.ts).
 */

/** Hằng số hành động (khớp AUDIT_AUTH_ACTIONS của contracts-identity). */
export const AUDIT_JOB_ACTIONS = {
  loginSuccess: 'auth.login.success',
  loginFailed: 'auth.login.failed',
  loginBlocked: 'auth.login.blocked',
  alertFailedLogins: 'security.alert.failed_logins',
  alertNewDevice: 'security.alert.new_device',
  alertMassExport: 'security.alert.mass_export',
  alertChainBroken: 'security.alert.chain_broken',
} as const;

export interface AuditJobSettings {
  readonly retentionMonths: number;
  readonly hotMonths: number;
  readonly failedLoginThreshold: number;
  readonly failedLoginWindowMinutes: number;
  readonly exportThresholdPerHour: number;
  readonly newDeviceAlert: boolean;
}

export const AUDIT_JOB_DEFAULTS: AuditJobSettings = {
  retentionMonths: 24,
  hotMonths: 24,
  failedLoginThreshold: 5,
  failedLoginWindowMinutes: 15,
  exportThresholdPerHour: 20,
  newDeviceAlert: true,
};

/** Cấu hình hiệu lực của một doanh nghiệp (mặc định + ghi đè của Super admin). Chưa có bảng (chưa migrate) thì dùng mặc định. */
export async function loadAuditSettings(platform: Pick<Pool, 'query'>, tenantId: string): Promise<AuditJobSettings> {
  try {
    const result = await platform.query<Record<string, number | boolean | null>>(
      `SELECT coalesce(t.retention_months, s.retention_months) AS retention_months,
              coalesce(t.hot_months, s.hot_months) AS hot_months,
              coalesce(t.failed_login_threshold, s.failed_login_threshold) AS failed_login_threshold,
              coalesce(t.failed_login_window_minutes, s.failed_login_window_minutes) AS failed_login_window_minutes,
              coalesce(t.export_threshold_per_hour, s.export_threshold_per_hour) AS export_threshold_per_hour,
              coalesce(t.new_device_alert, s.new_device_alert) AS new_device_alert
         FROM audit_schema.audit_settings s
         LEFT JOIN audit_schema.tenant_audit_settings t ON t.tenant_id = $1
        WHERE s.id = 1`,
      [tenantId],
    );
    const row = result.rows[0];
    if (!row) return AUDIT_JOB_DEFAULTS;
    const retention = Number(row['retention_months'] ?? 24);
    return {
      retentionMonths: retention,
      hotMonths: Math.min(Number(row['hot_months'] ?? retention), retention),
      failedLoginThreshold: Number(row['failed_login_threshold'] ?? 5),
      failedLoginWindowMinutes: Number(row['failed_login_window_minutes'] ?? 15),
      exportThresholdPerHour: Number(row['export_threshold_per_hour'] ?? 20),
      newDeviceAlert: row['new_device_alert'] !== false,
    };
  } catch {
    return AUDIT_JOB_DEFAULTS;
  }
}

export async function auditReady(pool: Pick<Pool, 'query'>): Promise<boolean> {
  const result = await pool.query<{ ok: boolean }>(`SELECT to_regclass('core_schema.audit_events') IS NOT NULL AS ok`);
  return result.rows[0]?.ok === true;
}

export async function tenantAdminIds(pool: Pick<Pool, 'query'>): Promise<string[]> {
  const result = await pool.query<{ id: string }>(
    `SELECT DISTINCT u.id FROM core_schema.users u
       JOIN core_schema.user_roles ur ON ur.user_id = u.id
       JOIN core_schema.roles r ON r.id = ur.role_id
      WHERE r.key = 'tenant-admin' AND u.status = 'active' AND u.is_active = true`,
  );
  return result.rows.map((row) => row.id);
}

/** Ghi cảnh báo vào nhật ký + sự kiện outbox để notification-worker báo người nhận. */
async function raiseAlert(
  pool: Pool,
  tenantId: string,
  alert: {
    readonly kind: SecurityAlertKind;
    readonly action: string;
    readonly label: string;
    readonly title: string;
    readonly body: string;
    readonly recipients: readonly string[];
    readonly subject: { readonly id: string | null; readonly name: string | null; readonly email: string | null };
    readonly deepLink: string;
    readonly detail: Record<string, unknown>;
  },
): Promise<void> {
  const alertId = randomUUID();
  await writeAuditEvents(pool, [
    {
      actorId: alert.subject.id,
      actorName: alert.subject.name,
      actorEmail: alert.subject.email,
      category: 'security',
      action: alert.action,
      label: alert.label,
      module: 'audit',
      service: 'worker',
      outcome: 'success',
      targetType: 'security-alert',
      targetId: alertId,
      detail: { ...alert.detail, recipients: alert.recipients.length },
    },
  ]);
  const recipients = [...new Set(alert.recipients)].filter(Boolean);
  if (recipients.length === 0) return;
  const payload: SecurityAlertPayload = {
    alertId,
    kind: alert.kind,
    title: alert.title,
    body: alert.body,
    userIds: recipients,
    subjectUserId: alert.subject.id,
    deepLink: alert.deepLink,
    actorUserId: null,
  };
  const event = createIntegrationEvent({ id: randomUUID(), type: CORE_SECURITY_ALERT, tenantId, source: 'worker-audit', correlationId: alertId, payload });
  await pool.query(
    `INSERT INTO integration_schema.outbox_events (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
     VALUES ($1, 'security-alert', $2, $3, 1, $4::jsonb, $5)`,
    [event.id, alertId, event.type, JSON.stringify(event), event.occurredAt],
  );
}

interface CountRow {
  actor_id: string;
  actor_name: string | null;
  actor_email: string | null;
  n: string;
}

/**
 * Cảnh báo bất thường trong `lookbackMinutes` gần nhất. Mỗi cảnh báo chỉ một lần cho cùng người trong cùng cửa sổ (đã có dòng
 * cảnh báo cùng loại trong cửa sổ thì bỏ). Trả số cảnh báo đã phát.
 */
export async function detectAuditAnomalies(pool: Pool, tenantId: string, settings: AuditJobSettings, now = new Date()): Promise<number> {
  let raised = 0;
  const admins = await tenantAdminIds(pool);

  // 1. Đăng nhập sai liên tiếp của một tài khoản.
  const failed = await pool.query<CountRow>(
    `SELECT actor_id, max(actor_name) AS actor_name, max(actor_email) AS actor_email, count(*) AS n
       FROM core_schema.audit_events
      WHERE action IN ($1, $2) AND actor_id IS NOT NULL
        AND occurred_at > $3::timestamptz - make_interval(mins => $4)
      GROUP BY actor_id HAVING count(*) >= $5`,
    [AUDIT_JOB_ACTIONS.loginFailed, AUDIT_JOB_ACTIONS.loginBlocked, now.toISOString(), settings.failedLoginWindowMinutes, settings.failedLoginThreshold],
  );
  for (const row of failed.rows) {
    if (await alertedRecently(pool, AUDIT_JOB_ACTIONS.alertFailedLogins, row.actor_id, settings.failedLoginWindowMinutes, now)) continue;
    const who = row.actor_name ?? row.actor_email ?? 'Một tài khoản';
    await raiseAlert(pool, tenantId, {
      kind: 'failed_logins',
      action: AUDIT_JOB_ACTIONS.alertFailedLogins,
      label: 'Cảnh báo: đăng nhập sai nhiều lần',
      title: 'Cảnh báo: đăng nhập sai nhiều lần',
      body: `${who}: ${row.n} lần đăng nhập sai trong ${settings.failedLoginWindowMinutes} phút. Nếu không phải bạn, hãy đổi mật khẩu.`,
      recipients: [row.actor_id, ...admins],
      subject: { id: row.actor_id, name: row.actor_name, email: row.actor_email },
      deepLink: SECURITY_ALERT_SELF_LINK,
      detail: { count: Number(row.n), windowMinutes: settings.failedLoginWindowMinutes },
    });
    raised += 1;
  }

  // 2. Đăng nhập thành công từ thiết bị VÀ IP chưa từng dùng trong 90 ngày (bỏ lần đăng nhập đầu tiên của tài khoản mới).
  if (settings.newDeviceAlert) {
    const fresh = await pool.query<{ seq: string; actor_id: string; actor_name: string | null; actor_email: string | null; ip: string | null; device: string | null }>(
      `SELECT e.seq, e.actor_id, e.actor_name, e.actor_email, e.ip, e.device
         FROM core_schema.audit_events e
        WHERE e.action = $1 AND e.actor_id IS NOT NULL AND e.outcome = 'success'
          AND e.occurred_at > $2::timestamptz - interval '15 minutes'
          AND EXISTS (
            SELECT 1 FROM core_schema.audit_events p
             WHERE p.action = $1 AND p.actor_id = e.actor_id AND p.outcome = 'success' AND p.seq < e.seq
               AND p.occurred_at > $2::timestamptz - interval '90 days')
          AND NOT EXISTS (
            SELECT 1 FROM core_schema.audit_events p
             WHERE p.action = $1 AND p.actor_id = e.actor_id AND p.outcome = 'success' AND p.seq < e.seq
               AND p.occurred_at > $2::timestamptz - interval '90 days'
               AND (p.ip IS NOT DISTINCT FROM e.ip OR p.device IS NOT DISTINCT FROM e.device))
          AND NOT EXISTS (
            SELECT 1 FROM core_schema.audit_events a
             WHERE a.action = $3 AND a.occurred_at > $2::timestamptz - interval '1 day' AND a.detail->>'sourceSeq' = e.seq::text)`,
      [AUDIT_JOB_ACTIONS.loginSuccess, now.toISOString(), AUDIT_JOB_ACTIONS.alertNewDevice],
    );
    for (const row of fresh.rows) {
      const where = [row.device, row.ip ? `IP ${row.ip}` : null].filter(Boolean).join(', ') || 'thiết bị chưa xác định';
      await raiseAlert(pool, tenantId, {
        kind: 'new_device',
        action: AUDIT_JOB_ACTIONS.alertNewDevice,
        label: 'Cảnh báo: đăng nhập từ thiết bị mới',
        title: 'Đăng nhập từ thiết bị mới',
        body: `Tài khoản của bạn vừa đăng nhập từ ${where}. Nếu không phải bạn, hãy đổi mật khẩu ngay.`,
        recipients: [row.actor_id],
        subject: { id: row.actor_id, name: row.actor_name, email: row.actor_email },
        deepLink: SECURITY_ALERT_SELF_LINK,
        detail: { sourceSeq: row.seq, ip: row.ip, device: row.device },
      });
      raised += 1;
    }
  }

  // 3. Xuất/tải dữ liệu nhiều bất thường trong 1 giờ.
  const exports = await pool.query<CountRow>(
    `SELECT actor_id, max(actor_name) AS actor_name, max(actor_email) AS actor_email, count(*) AS n
       FROM core_schema.audit_events
      WHERE category IN ('export', 'download') AND actor_id IS NOT NULL AND outcome = 'success'
        AND occurred_at > $1::timestamptz - interval '1 hour'
      GROUP BY actor_id HAVING count(*) >= $2`,
    [now.toISOString(), settings.exportThresholdPerHour],
  );
  for (const row of exports.rows) {
    if (await alertedRecently(pool, AUDIT_JOB_ACTIONS.alertMassExport, row.actor_id, 60, now)) continue;
    const who = row.actor_name ?? row.actor_email ?? 'Một người dùng';
    await raiseAlert(pool, tenantId, {
      kind: 'mass_export',
      action: AUDIT_JOB_ACTIONS.alertMassExport,
      label: 'Cảnh báo: xuất dữ liệu nhiều bất thường',
      title: 'Cảnh báo: xuất dữ liệu nhiều bất thường',
      body: `${who} đã xuất/tải ${row.n} lần dữ liệu trong 1 giờ.`,
      recipients: admins,
      subject: { id: row.actor_id, name: row.actor_name, email: row.actor_email },
      deepLink: `${SECURITY_ALERT_ADMIN_LINK}?actorId=${encodeURIComponent(row.actor_id)}`,
      detail: { count: Number(row.n), threshold: settings.exportThresholdPerHour },
    });
    raised += 1;
  }
  return raised;
}

async function alertedRecently(pool: Pick<Pool, 'query'>, action: string, actorId: string, minutes: number, now: Date): Promise<boolean> {
  const result = await pool.query(
    `SELECT 1 FROM core_schema.audit_events WHERE action = $1 AND actor_id = $2 AND occurred_at > $3::timestamptz - make_interval(mins => $4) LIMIT 1`,
    [action, actorId, now.toISOString(), minutes],
  );
  return (result.rowCount ?? 0) > 0;
}

/** Kiểm chuỗi tăng dần; đứt thì ghi cảnh báo và báo quản trị doanh nghiệp. */
export async function verifyAuditDaily(pool: Pool, tenantId: string): Promise<{ ok: boolean; checked: number }> {
  const result = await verifyAuditChainIncremental(pool);
  if (!result.ok) {
    const admins = await tenantAdminIds(pool);
    await raiseAlert(pool, tenantId, {
      kind: 'chain_broken',
      action: AUDIT_JOB_ACTIONS.alertChainBroken,
      label: 'Cảnh báo: nhật ký bị sửa/xoá ngoài hệ thống',
      title: 'Cảnh báo: nhật ký hoạt động có dấu hiệu bị sửa/xoá',
      body: `Kiểm tra toàn vẹn phát hiện sai lệch (${result.problem}) tại dòng số ${result.firstBrokenSeq}. Hãy liên hệ quản trị hệ thống.`,
      recipients: admins,
      subject: { id: null, name: null, email: null },
      deepLink: SECURITY_ALERT_ADMIN_LINK,
      detail: { problem: result.problem, firstBrokenSeq: result.firstBrokenSeq, fromSeq: result.fromSeq },
    });
  }
  return { ok: result.ok, checked: result.checked };
}

/** Mặt tối thiểu của kho tệp mà việc lưu trữ cần (S3ObjectStorage thật; giả trong test). */
export interface AuditArchiveStorage {
  uploadStream(key: string, body: AsyncIterable<Uint8Array | string>, contentType: string): Promise<{ readonly sizeBytes: number }>;
  deleteObjects(keys: readonly string[]): Promise<{ readonly failed: readonly string[] }>;
}

function monthStart(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

function addMonths(date: Date, months: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
}

/** Các phân vùng tháng hiện có (`audit_events_YYYYMM`). */
async function partitionMonths(pool: Pick<Pool, 'query'>): Promise<Array<{ name: string; month: Date }>> {
  const result = await pool.query<{ name: string }>(
    `SELECT c.relname AS name FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_class p ON p.oid = i.inhparent
       JOIN pg_namespace n ON n.oid = p.relnamespace
      WHERE n.nspname = 'core_schema' AND p.relname = 'audit_events'`,
  );
  return result.rows
    .map((row) => {
      const m = /^audit_events_(\d{4})(\d{2})$/.exec(row.name);
      return m ? { name: row.name, month: new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1)) } : null;
    })
    .filter((item): item is { name: string; month: Date } => item !== null)
    .sort((a, b) => a.month.getTime() - b.month.getTime());
}

/** Gỡ một phân vùng khỏi DB trong phiên bảo trì (trigger chặn sửa/xoá cho phép). */
async function dropPartition(pool: Pool, name: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL lock_timeout = '5s'`);
    await client.query(`SET LOCAL audit.maintenance = 'on'`);
    await client.query(`ALTER TABLE core_schema.audit_events DETACH PARTITION core_schema.${name}`);
    await client.query(`DROP TABLE core_schema.${name}`);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Lưu trữ và dọn theo thời hạn. Tháng cũ hơn `hotMonths` (không tính tháng hiện tại) → gzip JSONL lên kho, ghi `audit_archives`, gỡ phân
 * vùng. Tháng cũ hơn `retentionMonths` → gỡ thẳng (không lưu trữ) và xoá bản lưu trữ cũ trong kho. Trả mô tả việc đã làm.
 */
export async function archiveAndPurgeAudit(
  pool: Pool,
  tenantId: string,
  settings: AuditJobSettings,
  storage: AuditArchiveStorage | null,
  now = new Date(),
): Promise<{ archived: string[]; purged: string[]; archivesDeleted: string[] }> {
  const current = monthStart(now);
  const hotCutoff = addMonths(current, -settings.hotMonths);
  const retentionCutoff = addMonths(current, -settings.retentionMonths);
  const archived: string[] = [];
  const purged: string[] = [];
  const archivesDeleted: string[] = [];
  // Bản lưu trữ quá thời hạn: xoá khỏi kho, đánh dấu đã xoá.
  const old = await pool.query<{ month: string; object_key: string }>(
    `SELECT to_char(month, 'YYYY-MM') AS month, object_key FROM core_schema.audit_archives WHERE purged_at IS NULL AND month < $1::date`,
    [retentionCutoff.toISOString().slice(0, 10)],
  );
  for (const row of old.rows) {
    if (storage && row.object_key) {
      const { failed } = await storage.deleteObjects([row.object_key]);
      if (failed.length > 0) continue;
    }
    await pool.query(`UPDATE core_schema.audit_archives SET purged_at = now() WHERE month = $1::date`, [`${row.month}-01`]);
    archivesDeleted.push(row.month);
  }
  for (const part of await partitionMonths(pool)) {
    const label = part.month.toISOString().slice(0, 7);
    if (part.month < retentionCutoff) {
      const count = await pool.query<{ n: string; first: string | null; last: string | null }>(
        `SELECT count(*) AS n, min(seq) AS first, max(seq) AS last FROM core_schema.${part.name}`,
      );
      await pool.query(
        `INSERT INTO core_schema.audit_archives (month, object_key, row_count, first_seq, last_seq, sha256, bytes, purged_at)
         VALUES ($1::date, '', $2, $3, $4, repeat('0', 64), 0, now())
         ON CONFLICT (month) DO UPDATE SET purged_at = coalesce(core_schema.audit_archives.purged_at, now())`,
        [part.month.toISOString().slice(0, 10), Number(count.rows[0]?.n ?? 0), count.rows[0]?.first ?? null, count.rows[0]?.last ?? null],
      );
      await dropPartition(pool, part.name);
      purged.push(label);
      continue;
    }
    if (part.month < hotCutoff && storage) {
      await archivePartition(pool, tenantId, part, storage);
      archived.push(label);
    }
  }
  return { archived, purged, archivesDeleted };
}

async function archivePartition(pool: Pool, tenantId: string, part: { name: string; month: Date }, storage: AuditArchiveStorage): Promise<void> {
  const label = part.month.toISOString().slice(0, 7);
  const key = `tenants/${tenantId}/audit/${label}.jsonl.gz`;
  let rowCount = 0;
  let firstSeq: number | null = null;
  let lastSeq: number | null = null;
  let firstPrev: string | null = null;
  let lastHash: string | null = null;
  async function* lines(): AsyncGenerator<string> {
    let after = 0;
    for (;;) {
      const page = await pool.query(`SELECT ${AUDIT_STORED_COLUMNS} FROM core_schema.${part.name} WHERE seq > $1 ORDER BY seq LIMIT 5000`, [after]);
      if (page.rows.length === 0) return;
      for (const stored of page.rows) {
        const row = auditRowFromStored(stored);
        if (firstSeq === null) {
          firstSeq = row.seq;
          firstPrev = row.prevHash;
        }
        lastSeq = row.seq;
        lastHash = row.hash;
        rowCount += 1;
        after = row.seq;
        yield `${JSON.stringify(row)}\n`;
      }
    }
  }
  const sha = createHash('sha256');
  let bytes = 0;
  const gzip = Readable.from(lines()).pipe(createGzip());
  async function* compressed(): AsyncGenerator<Uint8Array> {
    for await (const chunk of gzip as AsyncIterable<Buffer>) {
      sha.update(chunk);
      bytes += chunk.length;
      yield chunk;
    }
  }
  await storage.uploadStream(key, compressed(), 'application/gzip');
  await pool.query(
    `INSERT INTO core_schema.audit_archives (month, object_key, row_count, first_seq, last_seq, first_prev_hash, last_hash, sha256, bytes)
     VALUES ($1::date, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (month) DO UPDATE SET object_key = EXCLUDED.object_key, row_count = EXCLUDED.row_count, first_seq = EXCLUDED.first_seq,
       last_seq = EXCLUDED.last_seq, first_prev_hash = EXCLUDED.first_prev_hash, last_hash = EXCLUDED.last_hash, sha256 = EXCLUDED.sha256,
       bytes = EXCLUDED.bytes, archived_at = now(), purged_at = NULL`,
    [part.month.toISOString().slice(0, 10), key, rowCount, firstSeq, lastSeq, firstPrev, lastHash, sha.digest('hex'), bytes],
  );
  await dropPartition(pool, part.name);
}

/** Tạo trước phân vùng tháng (gọi hằng ngày). */
export async function ensureAuditPartitionsAhead(pool: Pool): Promise<number> {
  return ensureAuditPartitions(pool, 24);
}

/** Nhật ký nền tảng (audit_schema.audit_logs) quá thời hạn lưu mặc định: xoá theo lô trong phiên bảo trì. */
export async function purgePlatformAuditLogs(platform: Pool, retentionMonths: number): Promise<number> {
  const client = await platform.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL audit.maintenance = 'on'`);
    const result = await client.query(
      `DELETE FROM audit_schema.audit_logs WHERE id IN (
         SELECT id FROM audit_schema.audit_logs WHERE created_at < now() - make_interval(months => $1) LIMIT 5000)`,
      [retentionMonths],
    );
    await client.query('COMMIT');
    return result.rowCount ?? 0;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export type { AuditRowInput };
