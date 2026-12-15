import { randomUUID } from 'node:crypto';
import { createIntegrationEvent } from '@enterprise-platform/contracts-integration';
import { CORE_MAIL_RECEIVED_EVENT, type CoreMailReceivedPayload, type MailAccountServerOverride } from '@enterprise-platform/contracts-mail';
import { MailHostPolicy } from './mail-host-policy.js';
import { createImapClient, type ImapConnection } from './mail-imap-sessions.js';
import { MailSecrets } from './mail-secrets.js';

interface Db {
  query<R = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: R[]; rowCount?: number | null }>;
}
export interface WatcherPool extends Db {
  connect(): Promise<Db & { release(): void }>;
}

interface Candidate {
  id: string;
  user_id: string;
  email: string;
  username: string;
  password_cipher: string;
  server_override: MailAccountServerOverride | null;
  notified_uid_validity: string | number | null;
  notified_uid_next: number | null;
  status: 'ok' | 'error';
}

interface SettingsRow {
  enabled: boolean;
  imap_host: string;
  imap_port: number;
  imap_security: 'ssl' | 'starttls';
  tls_servername: string;
  allow_invalid_certificate: boolean;
  allow_server_override: boolean;
}


/** Có bảng và có máy chủ đã cấu hình thì mới quét (tenant chưa chạy migration core 0057 bị bỏ qua). */
export async function mailWatchReady(pool: Db): Promise<boolean> {
  const { rows } = await pool.query<{ ready: boolean }>(
    `SELECT to_regclass('core_schema.mail_accounts') IS NOT NULL AND to_regclass('core_schema.mail_server_settings') IS NOT NULL AS ready`,
  );
  return rows[0]?.ready === true;
}

export interface SweepOptions {
  readonly secrets?: MailSecrets | undefined;
  readonly policy?: MailHostPolicy;
  /** Số hộp thư tối đa kiểm mỗi lượt quét mỗi tenant. */
  readonly limit?: number;
  /** Chỉ quét hộp thư không có người đang mở Mail trong ngần này giây (người đang mở tự thăm dò). */
  readonly idleSeconds?: number;
  readonly connect?: typeof createImapClient;
}

export interface SweepResult {
  readonly checked: number;
  readonly notified: number;
}

/**
 * Báo thư mới cho người đang dùng Mail gần đây (3 ngày) nhưng không đang mở: mỗi hộp thư nối IMAP ngắn, xem UIDNEXT/chưa đọc của
 * Hộp thư đến, ghi `core.mail.received` vào outbox (cùng giao dịch với việc nhớ mốc đã báo, nên nhiều worker chạy song song không
 * báo trùng). Lần đầu chỉ ghi mốc. Sai mật khẩu thì đánh dấu và dừng; lỗi mạng nghỉ 5 phút. Không đọc nội dung thư: chỉ người gửi và chủ đề.
 */
export async function sweepMail(pool: WatcherPool, tenantId: string, options: SweepOptions = {}): Promise<SweepResult> {
  const secrets = options.secrets ?? MailSecrets.fromEnv();
  if (!secrets) return { checked: 0, notified: 0 };
  const policy = options.policy ?? new MailHostPolicy();
  const connectClient = options.connect ?? createImapClient;
  const { rows: settingsRows } = await pool.query<SettingsRow>(
    `SELECT enabled, imap_host, imap_port, imap_security, tls_servername, allow_invalid_certificate, allow_server_override
       FROM core_schema.mail_server_settings WHERE id`,
  );
  const settings = settingsRows[0];
  if (!settings || !settings.enabled || !settings.imap_host) return { checked: 0, notified: 0 };

  const { rows } = await pool.query<Candidate>(
    `SELECT id, user_id, email, username, password_cipher, server_override, notified_uid_validity, notified_uid_next, status
       FROM core_schema.mail_accounts
      WHERE notify AND status IN ('ok', 'error')
        AND last_active_at > now() - interval '3 days'
        AND last_active_at < now() - make_interval(secs => $2)
        AND (status = 'ok' OR last_checked_at < now() - interval '5 minutes')
      ORDER BY last_checked_at NULLS FIRST
      LIMIT $1`,
    [Math.min(options.limit ?? 20, 100), options.idleSeconds ?? 90],
  );

  let notified = 0;
  for (const account of rows) {
    try {
      notified += await checkOne(pool, tenantId, account, settings, secrets, policy, connectClient);
    } catch (error) {
      const authFailed = (error as { authenticationFailed?: unknown } | null)?.authenticationFailed === true;
      await pool.query(
        `UPDATE core_schema.mail_accounts SET status = $2, last_error = $3, last_checked_at = now(), updated_at = now() WHERE id = $1`,
        [account.id, authFailed ? 'auth_failed' : 'error', authFailed ? 'Mật khẩu hộp thư không còn đúng.' : 'Không kết nối được máy chủ mail.'],
      );
    }
  }
  return { checked: rows.length, notified };
}

async function checkOne(pool: WatcherPool, tenantId: string, account: Candidate, settings: SettingsRow, secrets: MailSecrets, policy: MailHostPolicy, connectClient: typeof createImapClient): Promise<number> {
  const override = settings.allow_server_override ? account.server_override : null;
  const host = override?.imap.host ?? settings.imap_host;
  const connection: ImapConnection = {
    host: await policy.resolve(host),
    port: override?.imap.port ?? settings.imap_port,
    security: override?.imap.security ?? settings.imap_security,
    servername: (override ? override.tlsServername : settings.tls_servername) || host,
    allowInvalidCertificate: override ? override.allowInvalidCertificate : settings.allow_invalid_certificate,
    username: account.username,
    password: secrets.decrypt(account.password_cipher, account.id),
  };
  const client = connectClient(connection);
  client.on('error', () => undefined);
  await client.connect();
  try {
    const status = await client.status('INBOX', { uidNext: true, uidValidity: true, unseen: true });
    if (!status) throw new Error('INBOX');
    const validity = status.uidValidity === undefined ? null : String(status.uidValidity);
    const uidNext = status.uidNext ?? 0;
    const sameBox = validity !== null && String(account.notified_uid_validity ?? '') === validity;
    let count = 0;
    let latest: { uid: number; from: string; subject: string } | undefined;
    if (sameBox && account.notified_uid_next !== null && uidNext > account.notified_uid_next && (status.unseen ?? 0) > 0) {
      const lock = await client.getMailboxLock('INBOX', { readOnly: true });
      try {
        const found = (await client.search({ uid: `${account.notified_uid_next}:*`, seen: false }, { uid: true })) || [];
        const fresh = found.filter((uid) => uid >= (account.notified_uid_next ?? 0)).sort((a, b) => b - a);
        count = fresh.length;
        if (fresh[0] !== undefined) {
          const head = await client.fetchOne(String(fresh[0]), { uid: true, envelope: true }, { uid: true });
          if (head) latest = { uid: head.uid, from: head.envelope?.from?.[0]?.name || head.envelope?.from?.[0]?.address || 'Người gửi', subject: head.envelope?.subject ?? '' };
        }
      } finally {
        lock.release();
      }
    }
    const tx = await pool.connect();
    try {
      await tx.query('BEGIN');
      // Chỉ một worker thắng: mốc cũ phải còn nguyên thì mới ghi mốc mới và phát sự kiện.
      const moved = await tx.query(
        `UPDATE core_schema.mail_accounts
            SET notified_uid_validity = $2, notified_uid_next = $3, status = 'ok', last_error = '', last_checked_at = now()
          WHERE id = $1 AND notified_uid_next IS NOT DISTINCT FROM $4`,
        [account.id, validity, uidNext, account.notified_uid_next],
      );
      let sent = 0;
      if ((moved.rowCount ?? 0) > 0 && latest && count > 0) {
        const payload: CoreMailReceivedPayload = {
          recipientUserIds: [account.user_id],
          actorUserId: null,
          count,
          accountId: account.id,
          accountEmail: account.email,
          latestUid: latest.uid,
          fromName: latest.from.slice(0, 120),
          subject: latest.subject.slice(0, 200),
          deepLink: `/mail?account=${account.id}&uid=${latest.uid}`,
        };
        const event = createIntegrationEvent({ id: randomUUID(), type: CORE_MAIL_RECEIVED_EVENT, tenantId, source: 'platform-mail', correlationId: account.id, payload });
        await tx.query(
          `INSERT INTO integration_schema.outbox_events (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
           VALUES ($1, 'core-mail-account', $2, $3, 1, $4::jsonb, $5)`,
          [event.id, account.id, event.type, JSON.stringify(event), event.occurredAt],
        );
        sent = 1;
      }
      await tx.query('COMMIT');
      return sent;
    } catch (error) {
      await tx.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      tx.release();
    }
  } finally {
    await client.logout().catch(() => client.close());
  }
}

