import { MailHostPolicy } from './mail-host-policy.js';
import { MailSecrets } from './mail-secrets.js';
import { sweepMail, type WatcherPool } from './mail-watcher.js';
import { buildMessage, createSmtpTransport, sendRaw } from './mail-smtp.js';

/** Quét thư mới với GreenMail (docker): chỉ chạy khi đặt MAIL_TEST_HOST, như mail.integration.spec.ts. */
const host = process.env.MAIL_TEST_HOST;
const imapPort = Number(process.env.MAIL_TEST_IMAP_PORT ?? 0);
const smtpPort = Number(process.env.MAIL_TEST_SMTP_PORT ?? 0);
const describeIf = host && imapPort && smtpPort ? describe : describe.skip;

describeIf('sweepMail với máy chủ thư giả', () => {
  const secrets = MailSecrets.fromSecret('khoa-thu-nghiem-khong-dung-that-0123456789');
  const events: { type: string; payload: Record<string, unknown> }[] = [];
  const account = {
    id: 'acc-bob',
    user_id: 'user-bob',
    email: 'bob@erp.test',
    username: 'bob',
    password_cipher: secrets.encrypt('bob-pass', 'acc-bob'),
    server_override: null,
    notified_uid_validity: null as string | null,
    notified_uid_next: null as number | null,
    status: 'ok' as 'ok' | 'error' | 'auth_failed',
    notify: true,
    display_name: 'Bob',
  };

  const prefs: { category: string; feed_enabled: boolean }[] = [];
  let notifyMode = 'all';
  const run = async (text: string, values: unknown[] = []) => {
    if (/information_schema\.columns/.test(text)) return { rows: [{ ready: true }] };
    if (/FROM notification_schema\.preferences/.test(text)) return { rows: prefs.map((row) => ({ ...row })) };
    if (/SELECT notify_mode FROM core_schema\.mail_accounts/.test(text)) return { rows: [{ notify_mode: notifyMode }] };
    if (/FROM core_schema\.mail_server_settings/.test(text))
      return { rows: [{ enabled: true, imap_host: host, imap_port: imapPort, imap_security: 'ssl', tls_servername: '', allow_invalid_certificate: true, allow_server_override: false }] };
    if (/FROM core_schema\.mail_accounts/.test(text)) return { rows: account.status === 'auth_failed' ? [] : [{ ...account }] };
    if (/SET notified_uid_validity/.test(text)) {
      if (values[3] !== account.notified_uid_next) return { rows: [], rowCount: 0 };
      account.notified_uid_validity = String(values[1]);
      account.notified_uid_next = values[2] as number;
      return { rows: [], rowCount: 1 };
    }
    if (/INSERT INTO integration_schema\.outbox_events/.test(text)) {
      const event = JSON.parse(values[3] as string) as { type: string; payload: Record<string, unknown> };
      events.push(event);
      return { rows: [], rowCount: 1 };
    }
    if (/SET status = /.test(text)) {
      account.status = values[1] as typeof account.status;
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  };
  const pool: WatcherPool = { query: run as WatcherPool['query'], connect: async () => ({ query: run as WatcherPool['query'], release: () => undefined }) };
  const options = { secrets, policy: new MailHostPolicy(host), idleSeconds: 0 };

  it('lần đầu chỉ ghi mốc; có thư mới thì phát đúng một sự kiện, quét lại không báo trùng', async () => {
    expect(await sweepMail(pool, 't1', options)).toEqual({ checked: 1, notified: 0 });
    expect(account.notified_uid_next).not.toBeNull();
    expect(events).toHaveLength(0);

    const transport = createSmtpTransport({ host: host!, port: smtpPort, security: 'ssl', servername: undefined, allowInvalidCertificate: true, username: 'alice', password: 'alice-pass', clientName: 'erp.test' });
    const built = await buildMessage({ from: { name: 'Alice', address: 'alice@erp.test' }, to: ['bob@erp.test'], cc: [], bcc: [], subject: 'Họp giao ban', html: '<p>Mời họp</p>', attachments: [] });
    await sendRaw(transport, 'alice@erp.test', built);
    transport.close();
    await new Promise((resolve) => setTimeout(resolve, 600));

    expect(await sweepMail(pool, 't1', options)).toEqual({ checked: 1, notified: 1 });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'core.mail.received',
      payload: { recipientUserIds: ['user-bob'], accountId: 'acc-bob', accountEmail: 'bob@erp.test', count: 1, subject: 'Họp giao ban', fromName: 'Alice' },
    });
    expect(await sweepMail(pool, 't1', options)).toEqual({ checked: 1, notified: 0 });
    expect(events).toHaveLength(1);
  });

  const send = async (subject: string, headers: Record<string, string> = {}) => {
    const transport = createSmtpTransport({ host: host!, port: smtpPort, security: 'ssl', servername: undefined, allowInvalidCertificate: true, username: 'alice', password: 'alice-pass', clientName: 'erp.test' });
    const built = await buildMessage({ from: { name: 'Alice', address: 'alice@erp.test' }, to: ['bob@erp.test'], cc: [], bcc: [], subject, html: '<p>x</p>', attachments: [], headers });
    await sendRaw(transport, 'alice@erp.test', built);
    transport.close();
    await new Promise((resolve) => setTimeout(resolve, 600));
  };

  it('người dùng TẮT thông báo Mail (cài đặt thông báo chung): không phát sự kiện nhưng vẫn dời mốc, bật lại không dồn thư cũ', async () => {
    const before = events.length;
    prefs.push({ category: '*', feed_enabled: false });
    await send('Thư lúc đang tắt');
    expect(await sweepMail(pool, 't1', options)).toEqual({ checked: 1, notified: 0 });
    expect(events).toHaveLength(before);
    prefs.length = 0;
    expect(await sweepMail(pool, 't1', options)).toEqual({ checked: 1, notified: 0 });
    await send('Thư sau khi bật lại');
    expect(await sweepMail(pool, 't1', options)).toEqual({ checked: 1, notified: 1 });
    expect(events.at(-1)).toMatchObject({ payload: { subject: 'Thư sau khi bật lại', count: 1 } });
    // Dòng riêng của loại (module mail, loại mail) thắng dòng cả phân hệ.
    prefs.push({ category: 'mail', feed_enabled: true }, { category: '*', feed_enabled: false });
    await send('Dòng riêng bật');
    expect(await sweepMail(pool, 't1', options)).toEqual({ checked: 1, notified: 1 });
    prefs.length = 0;
  });

  it('chế độ chỉ thư quan trọng: thư thường im, thư gắn độ quan trọng cao thì báo', async () => {
    notifyMode = 'important';
    const before = events.length;
    await send('Thư thường');
    expect(await sweepMail(pool, 't1', options)).toEqual({ checked: 1, notified: 0 });
    await send('Thư gấp', { Importance: 'high', 'X-Priority': '1' });
    expect(await sweepMail(pool, 't1', options)).toEqual({ checked: 1, notified: 1 });
    expect(events.length).toBe(before + 1);
    expect(events.at(-1)).toMatchObject({ payload: { subject: 'Thư gấp', count: 1 } });
    notifyMode = 'all';
  });

  it('sai mật khẩu thì đánh dấu và không phát sự kiện', async () => {
    account.password_cipher = secrets.encrypt('mat-khau-sai', 'acc-bob');
    await sweepMail(pool, 't1', options);
    expect(account.status).toBe('auth_failed');
  });
});
