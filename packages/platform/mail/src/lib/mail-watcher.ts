import { randomUUID } from 'node:crypto';
import { createIntegrationEvent } from '@enterprise-platform/contracts-integration';
import { CORE_MAIL_RECEIVED_EVENT, type CoreMailReceivedPayload, type MailAccountServerOverride, type MailRule } from '@enterprise-platform/contracts-mail';
import { MailHostPolicy } from './mail-host-policy.js';
import { applyRules } from './mail-rules-apply.js';
import { buildMessage, createSmtpTransport, sendRaw, type OutgoingAttachment } from './mail-smtp.js';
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
  notify: boolean;
  display_name: string;
  vacation_enabled: boolean;
  vacation_subject: string;
  vacation_body: string;
  vacation_from: Date | null;
  vacation_until: Date | null;
  vacation_since_uid: number | null;
}

interface SettingsRow {
  enabled: boolean;
  imap_host: string;
  imap_port: number;
  imap_security: 'ssl' | 'starttls';
  tls_servername: string;
  allow_invalid_certificate: boolean;
  allow_server_override: boolean;
  smtp_host: string;
  smtp_port: number;
  smtp_security: 'ssl' | 'starttls';
  save_sent_copy: boolean;
}


/** Có bảng và có máy chủ đã cấu hình thì mới quét (tenant chưa chạy migration core 0057 bị bỏ qua). */
export async function mailWatchReady(pool: Db): Promise<boolean> {
  const { rows } = await pool.query<{ ready: boolean }>(
    `SELECT to_regclass('core_schema.mail_accounts') IS NOT NULL AND to_regclass('core_schema.mail_server_settings') IS NOT NULL AS ready`,
  );
  return rows[0]?.ready === true;
}

/** Đã có migration 0058 (bảng luật, cột trả lời tự động...) chưa. */
export async function mailExtrasReady(pool: Db): Promise<boolean> {
  const { rows } = await pool.query<{ ready: boolean }>(`SELECT to_regclass('core_schema.mail_rules') IS NOT NULL AND to_regclass('core_schema.mail_auto_replied') IS NOT NULL AS ready`);
  return rows[0]?.ready === true;
}

/** Đã có migration 0059 (cột `notify_mode`: báo mọi thư hay chỉ thư quan trọng) chưa. */
export async function mailNotifyModeReady(pool: Db): Promise<boolean> {
  const { rows } = await pool.query<{ ready: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'core_schema' AND table_name = 'mail_accounts' AND column_name = 'notify_mode') AS ready`,
  );
  return rows[0]?.ready === true;
}

/**
 * Người dùng đã TẮT thông báo Mail trong cài đặt thông báo chung (phân hệ `mail`, dòng riêng của loại hoặc dòng "cả phân hệ" `*`)?
 * Tắt thì không phát sự kiện nữa (máy chủ không gửi thừa ra chuông, điện thoại, trợ lý). Bảng tuỳ chọn chưa có hoặc lỗi đọc: coi như đang bật.
 */
export async function mailNotificationsMuted(pool: Db, userId: string): Promise<boolean> {
  try {
    const { rows } = await pool.query<{ category: string; feed_enabled: boolean }>(
      `SELECT category, feed_enabled FROM notification_schema.preferences WHERE user_id = $1 AND module = 'mail' AND category IN ('mail', '*')`,
      [userId],
    );
    const own = rows.find((row) => row.category === 'mail') ?? rows.find((row) => row.category === '*');
    return own ? own.feed_enabled === false : false;
  } catch {
    return false;
  }
}

/** Thư "quan trọng" cho chế độ báo `important`: gắn cờ, hoặc đánh dấu độ quan trọng cao (Importance: high, X-Priority 1-2, Priority: urgent). */
export function isImportantMessage(flags: ReadonlySet<string> | undefined, headers: string): boolean {
  if (flags?.has('\\Flagged')) return true;
  if (/^importance:\s*high\b/im.test(headers)) return true;
  if (/^x-priority:\s*[12]\b/im.test(headers)) return true;
  if (/^priority:\s*urgent\b/im.test(headers)) return true;
  return false;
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
    `SELECT enabled, imap_host, imap_port, imap_security, tls_servername, allow_invalid_certificate, allow_server_override, smtp_host, smtp_port, smtp_security, save_sent_copy
       FROM core_schema.mail_server_settings WHERE id`,
  );
  const settings = settingsRows[0];
  if (!settings || !settings.enabled || !settings.imap_host) return { checked: 0, notified: 0 };

  // Tenant mới chạy tới migration 0057 (chưa có 0058: luật, trả lời tự động...) vẫn được báo thư mới như cũ.
  const extras = await mailExtrasReady(pool);
  const modeReady = await mailNotifyModeReady(pool);
  const { rows } = await pool.query<Candidate>(
    `SELECT a.id, a.user_id, a.email, a.username, a.password_cipher, a.server_override, a.notified_uid_validity, a.notified_uid_next, a.status, a.notify, a.display_name,
            ${extras ? 'a.vacation_enabled, a.vacation_subject, a.vacation_body, a.vacation_from, a.vacation_until, a.vacation_since_uid' : "false AS vacation_enabled, '' AS vacation_subject, '' AS vacation_body, NULL::timestamptz AS vacation_from, NULL::timestamptz AS vacation_until, NULL::integer AS vacation_since_uid"}
       FROM core_schema.mail_accounts a
      WHERE a.status IN ('ok', 'error')
        AND (a.notify${extras ? ' OR a.vacation_enabled OR EXISTS (SELECT 1 FROM core_schema.mail_rules r WHERE r.account_id = a.id AND r.enabled)' : ''})
        AND (a.last_active_at > now() - interval '3 days'${extras ? ' OR (a.vacation_enabled AND (a.vacation_until IS NULL OR a.vacation_until > now()))' : ''})
        AND (a.last_active_at IS NULL OR a.last_active_at < now() - make_interval(secs => $2))
        AND (a.status = 'ok' OR a.last_checked_at < now() - interval '5 minutes')
      ORDER BY a.last_checked_at NULLS FIRST
      LIMIT $1`,
    [Math.min(options.limit ?? 20, 100), options.idleSeconds ?? 90],
  );

  let notified = 0;
  for (const account of rows) {
    try {
      notified += await checkOne(pool, tenantId, account, settings, secrets, policy, connectClient, extras, modeReady);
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

interface RuleRow {
  id: string;
  account_id: string;
  name: string;
  enabled: boolean;
  conditions: MailRule['conditions'];
  actions: MailRule['actions'];
  stop_processing: boolean;
  sort_order: number;
}

function vacationActive(account: Candidate, now: Date): boolean {
  if (account.vacation_from && now < new Date(account.vacation_from)) return false;
  if (account.vacation_until && now > new Date(account.vacation_until)) return false;
  return true;
}

const NO_REPLY_ADDRESS = /(^|[^a-z])(no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer-daemon|postmaster|bounce|notification)s?([^a-z]|$)/i;

/** Thư tự động, thư hàng loạt hoặc danh sách thư thì KHÔNG trả lời tự động (chống vòng lặp và gửi rác). */
export function isAutomatedMail(headers: string, address: string): boolean {
  if (NO_REPLY_ADDRESS.test(address.split('@')[0] ?? '')) return true;
  if (/^auto-submitted:\s*(?!no\b)/im.test(headers)) return true;
  if (/^precedence:\s*(bulk|list|junk|auto_reply)/im.test(headers)) return true;
  if (/^(list-id|list-unsubscribe|x-auto-response-suppress|x-autoreply|x-autorespond):/im.test(headers)) return true;
  return false;
}

/** Trả lời tự động cho thư mới tới (mỗi người gửi một lần trong 7 ngày, ghi bằng một câu SQL nguyên tử nên nhiều worker không gửi trùng). */
async function autoReply(pool: WatcherPool, client: ReturnType<typeof createImapClient>, account: Candidate, settings: SettingsRow, policy: MailHostPolicy, connection: ImapConnection, minUid: number): Promise<void> {
  const lock = await client.getMailboxLock('INBOX', { readOnly: true });
  let messages: Awaited<ReturnType<typeof client.fetchAll>> = [];
  try {
    messages = await client.fetchAll(`${minUid}:*`, { uid: true, envelope: true, flags: true, headers: ['auto-submitted', 'precedence', 'list-id', 'list-unsubscribe', 'x-auto-response-suppress', 'x-autoreply', 'x-autorespond'] }, { uid: true });
  } finally {
    lock.release();
  }
  const override = settings.allow_server_override ? account.server_override : null;
  const smtp = override?.smtp ?? { host: settings.smtp_host, port: settings.smtp_port, security: settings.smtp_security };
  const transport = createSmtpTransport({
    host: await policy.resolve(smtp.host),
    port: smtp.port,
    security: smtp.security,
    servername: (override ? override.tlsServername : settings.tls_servername) || smtp.host,
    allowInvalidCertificate: override ? override.allowInvalidCertificate : settings.allow_invalid_certificate,
    username: connection.username,
    password: connection.password,
    clientName: account.email.slice(account.email.lastIndexOf('@') + 1) || 'erp-mail',
  });
  try {
    for (const message of messages.filter((item) => item.uid >= minUid).slice(0, 30)) {
      const from = message.envelope?.from?.[0]?.address?.trim().toLowerCase();
      if (!from || from === account.email.toLowerCase()) continue;
      if (isAutomatedMail(message.headers?.toString('utf8') ?? '', from)) continue;
      const claimed = await pool.query(
        `INSERT INTO core_schema.mail_auto_replied (account_id, address, replied_at) VALUES ($1, $2, now())
         ON CONFLICT (account_id, address) DO UPDATE SET replied_at = now() WHERE core_schema.mail_auto_replied.replied_at < now() - interval '7 days'
         RETURNING address`,
        [account.id, from],
      );
      if ((claimed.rowCount ?? 0) === 0) continue;
      const body = account.vacation_body.trim() || 'Tôi đang vắng mặt và sẽ trả lời sau.';
      const html = body
        .split(/\r?\n/)
        .map((line) => `<p>${line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') || '<br>'}</p>`)
        .join('');
      const built = await buildMessage({
        from: { name: account.display_name, address: account.email },
        to: [from],
        cc: [],
        bcc: [],
        subject: account.vacation_subject.trim() || `Tự động trả lời: ${message.envelope?.subject ?? ''}`.trim(),
        html,
        ...(message.envelope?.messageId ? { inReplyTo: message.envelope.messageId, references: [message.envelope.messageId] } : {}),
        attachments: [],
        headers: { 'Auto-Submitted': 'auto-replied', Precedence: 'bulk', 'X-Auto-Response-Suppress': 'All' },
      });
      await sendRaw(transport, account.email, built);
    }
  } finally {
    transport.close();
  }
}

async function checkOne(pool: WatcherPool, tenantId: string, account: Candidate, settings: SettingsRow, secrets: MailSecrets, policy: MailHostPolicy, connectClient: typeof createImapClient, extras: boolean, modeReady = false): Promise<number> {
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
    const hasNew = sameBox && account.notified_uid_next !== null && uidNext > account.notified_uid_next;
    if (hasNew && account.notified_uid_next !== null) {
      // 1) Luật tự động chạy trước: thư bị chuyển đi hay đánh dấu đã đọc thì không báo và không trả lời tự động.
      const { rows: ruleRows } = !extras ? { rows: [] as RuleRow[] } : await pool.query<RuleRow>(
        `SELECT id, account_id, name, enabled, conditions, actions, stop_processing, sort_order FROM core_schema.mail_rules WHERE account_id = $1 AND enabled ORDER BY sort_order, created_at`,
        [account.id],
      );
      if (ruleRows.length) {
        const rules: MailRule[] = ruleRows.map((row) => ({ id: row.id, accountId: row.account_id, name: row.name, enabled: row.enabled, conditions: row.conditions, actions: row.actions, stopProcessing: row.stop_processing, sortOrder: row.sort_order }));
        await applyRules(client, rules, { folder: 'INBOX', minUid: account.notified_uid_next, limit: 100 }).catch(() => undefined);
      }
      // 2) Trả lời tự động vắng mặt (chỉ gửi khi ERP quét tới).
      if (account.vacation_enabled && vacationActive(account, new Date())) {
        await autoReply(pool, client, account, settings, policy, connection, Math.max(account.notified_uid_next, (account.vacation_since_uid ?? 0))).catch(() => undefined);
      }
      // 3) Thư mới còn chưa đọc sau luật: báo cho người dùng.
      // Tắt ở cài đặt thông báo chung hoặc ở Cài đặt Mail của người dùng thì không phát sự kiện (vẫn dời mốc để bật lại không dồn thư cũ).
      const muted = account.notify ? await mailNotificationsMuted(pool, account.user_id) : true;
      if (!muted) {
        const lock = await client.getMailboxLock('INBOX', { readOnly: true });
        try {
          const found = (await client.search({ uid: `${account.notified_uid_next}:*`, seen: false }, { uid: true })) || [];
          let fresh = found.filter((uid) => uid >= (account.notified_uid_next ?? 0)).sort((a, b) => b - a);
          if (fresh.length && modeReady) {
            const { rows: modeRows } = await pool.query<{ notify_mode: string }>(`SELECT notify_mode FROM core_schema.mail_accounts WHERE id = $1`, [account.id]);
            if (modeRows[0]?.notify_mode === 'important') {
              const checked = await client.fetchAll(fresh.slice(0, 100).join(','), { uid: true, flags: true, headers: ['importance', 'x-priority', 'priority'] }, { uid: true });
              const keep = new Set(checked.filter((message) => isImportantMessage(message.flags, message.headers?.toString('utf8') ?? '')).map((message) => message.uid));
              fresh = fresh.filter((uid) => keep.has(uid));
            }
          }
          count = fresh.length;
          if (fresh[0] !== undefined) {
            const head = await client.fetchOne(String(fresh[0]), { uid: true, envelope: true }, { uid: true });
            if (head) latest = { uid: head.uid, from: head.envelope?.from?.[0]?.name || head.envelope?.from?.[0]?.address || 'Người gửi', subject: head.envelope?.subject ?? '' };
          }
        } finally {
          lock.release();
        }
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


interface DueRow {
  id: string;
  account_id: string;
  user_id: string;
  payload: { to?: string[]; cc?: string[]; bcc?: string[]; subject?: string; html?: string; priority?: 'high' | 'low'; readReceipt?: boolean; replyTo?: { folder: string; uid: number } };
  attempts: number;
  email: string;
  username: string;
  display_name: string;
  password_cipher: string;
  server_override: MailAccountServerOverride | null;
}

export interface ScheduledSweepResult {
  readonly sent: number;
  readonly failed: number;
}

/**
 * Gửi thư hẹn giờ đã đến hạn: khoá hàng bằng `FOR UPDATE SKIP LOCKED` (nhiều worker không gửi trùng), gửi bằng SMTP của CHÍNH hộp thư,
 * lưu bản vào Đã gửi (nếu cấu hình), xoá bản hẹn giờ cùng tệp. Lỗi thì thử lại sau 5 phút, tối đa 3 lần rồi đánh dấu thất bại để người dùng thấy.
 */
export async function sweepScheduled(pool: WatcherPool, options: SweepOptions = {}): Promise<ScheduledSweepResult> {
  const secrets = options.secrets ?? MailSecrets.fromEnv();
  if (!secrets) return { sent: 0, failed: 0 };
  const policy = options.policy ?? new MailHostPolicy();
  const connectClient = options.connect ?? createImapClient;
  const { rows: settingsRows } = await pool.query<SettingsRow>(
    `SELECT enabled, imap_host, imap_port, imap_security, tls_servername, allow_invalid_certificate, allow_server_override, smtp_host, smtp_port, smtp_security, save_sent_copy FROM core_schema.mail_server_settings WHERE id`,
  );
  const settings = settingsRows[0];
  if (!settings || !settings.enabled || !settings.smtp_host) return { sent: 0, failed: 0 };
  const { rows } = await pool.query<DueRow>(
    `UPDATE core_schema.mail_scheduled s SET status = 'sending', attempts = s.attempts + 1
      WHERE s.id IN (SELECT id FROM core_schema.mail_scheduled WHERE status = 'pending' AND send_at <= now() ORDER BY send_at LIMIT $1 FOR UPDATE SKIP LOCKED)
      RETURNING s.id, s.account_id, s.user_id, s.payload, s.attempts,
        (SELECT email FROM core_schema.mail_accounts WHERE id = s.account_id) AS email,
        (SELECT username FROM core_schema.mail_accounts WHERE id = s.account_id) AS username,
        (SELECT display_name FROM core_schema.mail_accounts WHERE id = s.account_id) AS display_name,
        (SELECT password_cipher FROM core_schema.mail_accounts WHERE id = s.account_id) AS password_cipher,
        (SELECT server_override FROM core_schema.mail_accounts WHERE id = s.account_id) AS server_override`,
    [Math.min(options.limit ?? 10, 50)],
  );
  let sent = 0;
  let failed = 0;
  for (const row of rows) {
    try {
      const password = secrets.decrypt(row.password_cipher, row.account_id);
      const override = settings.allow_server_override ? row.server_override : null;
      const smtp = override?.smtp ?? { host: settings.smtp_host, port: settings.smtp_port, security: settings.smtp_security };
      const servername = (override ? override.tlsServername : settings.tls_servername) || smtp.host;
      const allowInvalid = override ? override.allowInvalidCertificate : settings.allow_invalid_certificate;
      const { rows: fileRows } = await pool.query<{ filename: string; content_type: string; content: Buffer }>(`SELECT filename, content_type, content FROM core_schema.mail_scheduled_files WHERE scheduled_id = $1`, [row.id]);
      const attachments: OutgoingAttachment[] = fileRows.map((file) => ({ filename: file.filename, contentType: file.content_type, content: file.content }));
      const payload = row.payload;
      const built = await buildMessage({
        from: { name: row.display_name, address: row.email },
        to: payload.to ?? [],
        cc: payload.cc ?? [],
        bcc: payload.bcc ?? [],
        subject: payload.subject ?? '',
        html: payload.html ?? '',
        ...(payload.priority ? { priority: payload.priority } : {}),
        ...(payload.readReceipt ? { readReceipt: true } : {}),
        attachments,
      });
      const transport = createSmtpTransport({
        host: await policy.resolve(smtp.host),
        port: smtp.port,
        security: smtp.security,
        servername,
        allowInvalidCertificate: allowInvalid,
        username: row.username,
        password,
        clientName: row.email.slice(row.email.lastIndexOf('@') + 1) || 'erp-mail',
      });
      try {
        await sendRaw(transport, row.email, built);
      } finally {
        transport.close();
      }
      if (settings.save_sent_copy) {
        const imapHost = override?.imap.host ?? settings.imap_host;
        const client = connectClient({
          host: await policy.resolve(imapHost),
          port: override?.imap.port ?? settings.imap_port,
          security: override?.imap.security ?? settings.imap_security,
          servername: (override ? override.tlsServername : settings.tls_servername) || imapHost,
          allowInvalidCertificate: allowInvalid,
          username: row.username,
          password,
        });
        client.on('error', () => undefined);
        try {
          await client.connect();
          const folders = await client.list();
          const sentFolder = folders.find((folder) => (folder.specialUse ?? '').toLowerCase() === '\\sent')?.path ?? folders.find((folder) => /^sent( items| mail)?$/i.test(folder.path))?.path;
          if (sentFolder) await client.append(sentFolder, built.stored, ['\\Seen']);
        } catch {
          /* thư đã đi; không lưu được bản Đã gửi thì bỏ qua */
        } finally {
          await client.logout().catch(() => client.close());
        }
      }
      await pool.query(`DELETE FROM core_schema.mail_scheduled WHERE id = $1`, [row.id]);
      sent += 1;
    } catch (error) {
      failed += 1;
      const message = error instanceof Error ? error.message.slice(0, 300) : 'Lỗi gửi thư';
      const retry = row.attempts < 3;
      await pool.query(
        `UPDATE core_schema.mail_scheduled SET status = $2, send_at = CASE WHEN $2 = 'pending' THEN now() + interval '5 minutes' ELSE send_at END, last_error = $3 WHERE id = $1`,
        [row.id, retry ? 'pending' : 'failed', message],
      );
    }
  }
  return { sent, failed };
}

/** Có bảng thư hẹn giờ chưa (tenant chưa chạy migration thì bỏ qua). */
export async function mailScheduledReady(pool: Db): Promise<boolean> {
  const { rows } = await pool.query<{ ready: boolean }>(`SELECT to_regclass('core_schema.mail_scheduled') IS NOT NULL AS ready`);
  return rows[0]?.ready === true;
}
