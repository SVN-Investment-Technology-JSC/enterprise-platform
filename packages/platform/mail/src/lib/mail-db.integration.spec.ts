import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement';
import { MailExtrasService } from './mail-extras.service.js';
import { MailHostPolicy } from './mail-host-policy.js';
import { ImapSessions } from './mail-imap-sessions.js';
import { MailSecrets } from './mail-secrets.js';
import { MailStore } from './mail-store.js';
import { MailService } from './mail.service.js';
import { mailScheduledReady, sweepMail, sweepScheduled, type WatcherPool } from './mail-watcher.js';

jest.mock('@enterprise-platform/platform-identity', () => ({ TenantCoreAccess: class {}, PlatformIdentityModule: class {} }));

/** Postgres thật dùng một lần (MAIL_TEST_ADMIN_URL, chỉ localhost). Phần gửi hẹn giờ/luật/trả lời tự động cần thêm GreenMail (MAIL_TEST_HOST...). */
const integration = process.env.MAIL_TEST_ADMIN_URL ? describe : describe.skip;
const withServer = process.env.MAIL_TEST_HOST && process.env.MAIL_TEST_IMAP_PORT && process.env.MAIL_TEST_SMTP_PORT ? it : it.skip;

integration('Mail trên Postgres thật', () => {
  const databaseName = `mail_test_${randomUUID().replace(/-/g, '')}`;
  const tenantId = randomUUID();
  const secrets = MailSecrets.fromSecret('khoa-thu-nghiem-khong-dung-that-0123456789');
  let admin: Pool;
  let pool: Pool;
  let store: MailStore;
  const users = { alice: randomUUID(), bob: randomUUID(), carol: randomUUID() };
  const who = (userId: string): TenantUserPrincipal =>
    ({ kind: 'tenant-user', tenantId, userId, email: `${userId}@erp.test`, displayName: 'Người dùng', roles: [], permissions: ['mail.use'], sessionId: 's', tenantSlug: 't', membershipId: 'm' }) as unknown as TenantUserPrincipal;
  const databases = { pool: async () => pool };

  const account = (userId: string, email: string, extra: Partial<Parameters<MailStore['saveAccount']>[1]> = {}) =>
    store.saveAccount(tenantId, { id: randomUUID(), userId, email, username: email, passwordCipher: 'v1.x.y.z', displayName: email, color: '#2563eb', serverOverride: null, maxAccounts: 3, ...extra });

  beforeAll(async () => {
    const url = new URL(process.env.MAIL_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = new Pool({ connectionString: url.toString(), max: 1 });
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = `/${databaseName}`;
    pool = new Pool({ connectionString: url.toString(), max: 4 });
    const root = resolve(process.cwd(), '../../../migrations');
    await pool.query(await readFile(resolve(root, 'tenant/0001-integration.sql'), 'utf8'));
    for (const m of TENANT_CORE_MIGRATIONS) await pool.query(await readFile(resolve(root, m.path), 'utf8'));
    for (const [key, id] of Object.entries(users))
      await pool.query(`INSERT INTO core_schema.users (id, username, full_name, email, password_hash) VALUES ($1, $2, $3, $2, 'x')`, [id, `${key}@congty.vn`, `Người ${key}`]);
    store = new MailStore(databases);
  });

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.end();
  });

  it('migration 0057 chạy lại nhiều lần vẫn an toàn', async () => {
    const root = resolve(process.cwd(), '../../../migrations');
    for (const file of ['tenant/core/0057-mail-tich-hop.sql', 'tenant/core/0058-mail-mo-rong.sql']) {
      const sql = await readFile(resolve(root, file), 'utf8');
      await pool.query(sql);
      await pool.query(sql);
    }
  });

  it('cấu hình máy chủ: chưa có thì rỗng, lưu rồi đọc lại đúng', async () => {
    expect((await store.settings(tenantId)).configured).toBe(false);
    const saved = await store.saveSettings(tenantId, users.alice, {
      enabled: true,
      imap: { host: 'mail.congty.vn', port: 993, security: 'ssl' },
      smtp: { host: 'mail.congty.vn', port: 587, security: 'starttls' },
      emailDomain: 'congty.vn',
      tlsServername: 'hosting.vn',
      usernameMode: 'local',
      allowInvalidCertificate: false,
      maxAttachmentMb: 15,
      maxAccountsPerUser: 3,
      allowServerOverride: true,
      saveSentCopy: false,
    });
    expect(saved).toMatchObject({ configured: true, usernameMode: 'local', maxAccountsPerUser: 3, allowServerOverride: true, saveSentCopy: false, tlsServername: 'hosting.vn' });
    expect(await store.settings(tenantId)).toMatchObject({ smtp: { port: 587, security: 'starttls' } });
  });

  it('nhiều hộp thư mỗi người: hộp đầu mặc định, giới hạn, trùng email, cách ly người dùng, xoá hộp mặc định', async () => {
    const a1 = await account(users.alice, 'alice@congty.vn');
    const a2 = await account(users.alice, 'kd@congty.vn');
    const b1 = await account(users.bob, 'bob@congty.vn');
    expect([a1.isDefault, a2.isDefault, b1.isDefault]).toEqual([true, false, true]);
    expect(a2.sortOrder).toBeGreaterThan(a1.sortOrder);
    await expect(account(users.alice, 'KD@congty.vn')).rejects.toThrow('đã được thêm');
    await account(users.alice, 'ba@congty.vn');
    await expect(account(users.alice, 'bon@congty.vn')).rejects.toThrow('tối đa 3');
    expect((await store.accounts(tenantId, users.alice)).map((a) => a.email)).toEqual(['alice@congty.vn', 'kd@congty.vn', 'ba@congty.vn']);
    expect((await store.accounts(tenantId, users.bob)).map((a) => a.email)).toEqual(['bob@congty.vn']);
    // Người khác không sửa/xoá được hộp thư của alice.
    expect(await store.updateProfile(tenantId, users.bob, a1.id, { displayName: 'Hack' })).toBeNull();
    expect(await store.deleteAccount(tenantId, users.bob, a1.id)).toBe(false);
    await expect(store.saveAccount(tenantId, { id: a1.id, userId: users.bob, email: 'x@congty.vn', username: 'x', passwordCipher: 'c', displayName: 'x', color: '#000000', serverOverride: null, maxAccounts: 5 })).rejects.toBeDefined();
    // Đặt mặc định, xoá hộp mặc định thì hộp đầu còn lại thành mặc định.
    await store.updateProfile(tenantId, users.alice, a2.id, { isDefault: true, signature: '<p>KD</p>', notify: false });
    const after = await store.accounts(tenantId, users.alice);
    expect(after.find((a) => a.isDefault)?.id).toBe(a2.id);
    expect(after.find((a) => a.id === a2.id)).toMatchObject({ signature: '<p>KD</p>', notify: false });
    expect(await store.deleteAccount(tenantId, users.alice, a2.id)).toBe(true);
    const rest = await store.accounts(tenantId, users.alice);
    expect(rest).toHaveLength(2);
    expect(rest.filter((a) => a.isDefault)).toHaveLength(1);
    await store.markStatus(tenantId, a1.id, 'auth_failed', 'Sai mật khẩu');
    expect((await store.accounts(tenantId, users.alice)).find((a) => a.id === a1.id)).toMatchObject({ status: 'auth_failed', lastError: 'Sai mật khẩu' });
  });

  it('chữ ký (mặc định duy nhất), mẫu thư, luật, trả lời tự động, nhóm, danh bạ: đúng chủ và đúng giới hạn', async () => {
    const mail = new MailService(databases, { store, secrets });
    const extras = new MailExtrasService(databases, mail);
    const mine = (await store.accounts(tenantId, users.alice))[0]!;
    const theirs = (await store.accounts(tenantId, users.bob))[0]!;
    const alice = who(users.alice);
    const bob = who(users.bob);

    await extras.saveSignature(alice, mine.id, { name: 'Chính thức', html: '<p>A</p>', defaultNew: true });
    await extras.saveSignature(alice, mine.id, { name: 'Ngắn', html: '<p>a</p>', defaultNew: true, defaultReply: true });
    const sigs = await extras.signatures(alice, mine.id);
    expect(sigs.map((s) => [s.name, s.defaultNew, s.defaultReply])).toEqual([['Chính thức', false, false], ['Ngắn', true, true]]);
    await expect(extras.saveSignature(bob, mine.id, { name: 'x', html: '' })).rejects.toMatchObject({ code: 'MAIL_NOT_FOUND' });
    await expect(extras.deleteSignature(bob, sigs[0]!.id)).rejects.toMatchObject({ code: 'MAIL_NOT_FOUND' });
    expect(await extras.signatures(bob, theirs.id)).toEqual([]);

    await extras.saveTemplate(alice, { name: 'Cảm ơn', subject: 'Cảm ơn', html: '<p>Cảm ơn</p>' });
    expect((await extras.templates(alice)).map((t) => t.name)).toEqual(['Cảm ơn']);
    expect(await extras.templates(bob)).toEqual([]);

    await extras.saveRule(alice, mine.id, { name: 'Khách', conditions: { from: 'khach.vn' }, actions: { category: 2, markRead: true } });
    await expect(extras.saveRule(alice, mine.id, { name: 'Rỗng', conditions: {}, actions: { flag: true } })).rejects.toMatchObject({ code: 'MAIL_INVALID' });
    await expect(extras.saveRule(bob, mine.id, { name: 'x', conditions: { from: 'a' }, actions: { flag: true } })).rejects.toMatchObject({ code: 'MAIL_NOT_FOUND' });
    await extras.blockSender(alice, mine.id, 'spam@bad.vn');
    await extras.blockSender(alice, mine.id, 'spam@bad.vn');
    const rules = await extras.rules(alice, mine.id);
    expect(rules.map((r) => r.name)).toEqual(['Khách', 'Chặn spam@bad.vn']);
    expect(rules[1]!.actions).toEqual({ moveTo: 'junk', markRead: true });

    await expect(extras.saveVacation(alice, mine.id, { enabled: true, body: '' })).rejects.toMatchObject({ code: 'MAIL_INVALID' });
    await extras.saveVacation(alice, mine.id, { enabled: true, subject: 'Vắng mặt', body: 'Tôi nghỉ đến 20/12.', until: '2026-12-20T00:00:00.000Z' });
    expect(await extras.vacation(alice, mine.id)).toMatchObject({ enabled: true, subject: 'Vắng mặt', until: '2026-12-20T00:00:00.000Z' });
    await expect(extras.vacation(bob, mine.id)).rejects.toMatchObject({ code: 'MAIL_NOT_FOUND' });

    await extras.saveGroup(alice, { name: 'Phòng KD', addresses: ['a@x.vn', 'B@x.vn'] });
    expect((await extras.groups(alice))[0]).toMatchObject({ name: 'Phòng KD', addresses: ['a@x.vn', 'b@x.vn'] });
    expect(await extras.groups(bob)).toEqual([]);
    const suggested = await extras.suggest(alice, 'phòng');
    expect(suggested[0]).toMatchObject({ source: 'group', address: 'a@x.vn, b@x.vn' });
    expect((await extras.suggest(alice, 'người bob')).map((s) => s.address)).toEqual(['bob@congty.vn']);
  });

  it('liên kết thư với hồ sơ: chỉ chủ liên kết thấy; hẹn giờ: tạo, liệt kê, huỷ, chống người khác', async () => {
    const mail = new MailService(databases, { store, secrets });
    const extras = new MailExtrasService(databases, mail);
    const mine = (await store.accounts(tenantId, users.alice))[0]!;
    const customer = randomUUID();
    const base = { id: randomUUID(), accountId: mine.id, userId: users.alice, entityType: 'customer' as const, entityId: customer, messageId: '<m1@x>', folder: 'INBOX', uid: 7, subject: 'Báo giá', fromAddress: 'kh@x.vn', fromName: 'KH', date: '2026-12-15T03:00:00.000Z' };
    const { MailExtrasStore } = await import('./mail-extras-store.js');
    const extrasStore = new MailExtrasStore(databases);
    await extrasStore.createLink(tenantId, base);
    await extrasStore.createLink(tenantId, { ...base, id: randomUUID(), uid: 8 });
    const links = await extras.linksFor(who(users.alice), 'customer', customer);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ subject: 'Báo giá', uid: 8 });
    expect(await extras.linksFor(who(users.bob), 'customer', customer)).toEqual([]);
    await expect(extras.unlink(who(users.bob), links[0]!.id)).rejects.toMatchObject({ code: 'MAIL_NOT_FOUND' });
    await extras.unlink(who(users.alice), links[0]!.id);

    const at = new Date(Date.now() + 3_600_000).toISOString();
    const item = await extras.schedule(who(users.alice), { accountId: mine.id, to: ['kh@x.vn'], subject: 'Hẹn giờ', html: '<p>x</p>', scheduleAt: at }, [{ originalname: 'a.txt', mimetype: 'text/plain', buffer: Buffer.from('abc'), size: 3 }]);
    expect((await extras.scheduled(who(users.alice))).map((s) => s.subject)).toEqual(['Hẹn giờ']);
    expect(await extras.scheduled(who(users.bob))).toEqual([]);
    await expect(extras.schedule(who(users.alice), { accountId: mine.id, to: ['kh@x.vn'], subject: 'Quá sớm', html: '', scheduleAt: new Date(Date.now() + 1000).toISOString() }, [])).rejects.toMatchObject({ code: 'MAIL_INVALID' });
    await expect(extras.cancelScheduled(who(users.bob), item.id)).rejects.toMatchObject({ code: 'MAIL_NOT_FOUND' });
    await extras.cancelScheduled(who(users.alice), item.id);
    expect(await extras.scheduled(who(users.alice))).toEqual([]);
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM core_schema.mail_scheduled_files`);
    expect(rows[0].n).toBe(0);
  });

  withServer('worker: gửi thư hẹn giờ đúng giờ qua SMTP thật của hộp thư, luật tự gắn danh mục, trả lời tự động một lần', async () => {
    const host = process.env.MAIL_TEST_HOST as string;
    const imapPort = Number(process.env.MAIL_TEST_IMAP_PORT);
    const smtpPort = Number(process.env.MAIL_TEST_SMTP_PORT);
    const policy = new MailHostPolicy(host);
    await store.saveSettings(tenantId, users.alice, {
      enabled: true,
      imap: { host, port: imapPort, security: 'ssl' },
      smtp: { host, port: smtpPort, security: 'ssl' },
      emailDomain: 'erp.test',
      tlsServername: '',
      usernameMode: 'local',
      allowInvalidCertificate: true,
      maxAttachmentMb: 5,
      maxAccountsPerUser: 5,
      allowServerOverride: false,
      saveSentCopy: true,
    });
    const mail = new MailService(databases, { store, secrets, policy, sessions: new ImapSessions({ idleMs: 3000 }), sendPerHour: 100 });
    const extras = new MailExtrasService(databases, mail);
    const aliceMail = await store.saveAccount(tenantId, { id: randomUUID(), userId: users.carol, email: 'alice@erp.test', username: 'alice', passwordCipher: secrets.encrypt('alice-pass', 'FIXED'), displayName: 'Alice', color: '#2563eb', serverOverride: null, maxAccounts: 5 });
    // mã hoá phải gắn đúng mã hộp thư: lưu lại bằng cipher đúng.
    await pool.query(`UPDATE core_schema.mail_accounts SET password_cipher = $2 WHERE id = $1`, [aliceMail.id, secrets.encrypt('alice-pass', aliceMail.id)]);
    const bobMail = await store.saveAccount(tenantId, { id: randomUUID(), userId: users.bob, email: 'bob@erp.test', username: 'bob', passwordCipher: 'x', displayName: 'Bob', color: '#7c3aed', serverOverride: null, maxAccounts: 5 });
    await pool.query(`UPDATE core_schema.mail_accounts SET password_cipher = $2 WHERE id = $1`, [bobMail.id, secrets.encrypt('bob-pass', bobMail.id)]);
    const carol = who(users.carol);
    const bob = who(users.bob);

    // Hẹn giờ: đặt rồi kéo giờ gửi về quá khứ để worker gửi ngay.
    const item = await extras.schedule(carol, { accountId: aliceMail.id, to: ['bob@erp.test'], subject: 'Thư hẹn giờ', html: '<p>Nội dung hẹn giờ</p>', scheduleAt: new Date(Date.now() + 120_000).toISOString() }, [{ originalname: 'ghi-chu.txt', mimetype: 'text/plain', buffer: Buffer.from('tệp'), size: 4 }]);
    await pool.query(`UPDATE core_schema.mail_scheduled SET send_at = now() - interval '1 minute' WHERE id = $1`, [item.id]);
    const watcherPool = pool as unknown as WatcherPool;
    expect(await mailScheduledReady(watcherPool)).toBe(true);
    expect(await sweepScheduled(watcherPool, { secrets, policy })).toEqual({ sent: 1, failed: 0 });
    expect(await extras.scheduled(carol)).toEqual([]);
    let inbox = await mail.list(bob, { account: bobMail.id, folder: 'INBOX' });
    for (let i = 0; i < 20 && inbox.total === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      inbox = await mail.list(bob, { account: bobMail.id, folder: 'INBOX' });
    }
    expect(inbox.items[0]).toMatchObject({ subject: 'Thư hẹn giờ', hasAttachments: true });

    // Luật + trả lời tự động cho hộp của bob: baseline rồi có thư mới.
    await extras.saveRule(bob, bobMail.id, { name: 'Từ Alice', conditions: { from: 'alice@erp.test' }, actions: { category: 3, flag: true } });
    await extras.saveVacation(bob, bobMail.id, { enabled: true, subject: 'Bob vắng mặt', body: 'Bob nghỉ phép.' });
    const options = { secrets, policy, idleSeconds: 0 };
    await pool.query(`UPDATE core_schema.mail_accounts SET last_active_at = now() - interval '5 minutes', notified_uid_next = NULL, notified_uid_validity = NULL WHERE id = $1`, [bobMail.id]);
    await sweepMail(watcherPool, tenantId, options);
    const marks = (await store.accounts(tenantId, users.bob)).find((a) => a.id === bobMail.id)!;
    expect(marks.notifiedUidNext).not.toBeNull();
    await mail.send(carol, { accountId: aliceMail.id, to: ['bob@erp.test'], subject: 'Cần báo giá', html: '<p>Vui lòng báo giá</p>' }, []);
    await new Promise((resolve) => setTimeout(resolve, 700));
    await sweepMail(watcherPool, tenantId, options);
    const list = await mail.list(bob, { account: bobMail.id, folder: 'INBOX' });
    // (GreenMail trả phong bì rỗng cho thư vừa đổi cờ ở lượt liệt kê theo số thứ tự, nên xác nhận bằng cờ/danh mục của thư mới nhất và đọc chi tiết.)
    const received = list.items[0];
    expect((await mail.read(bob, { account: bobMail.id, folder: 'INBOX', uid: received!.uid, peek: true })).subject).toBe('Cần báo giá');
    expect(received).toMatchObject({ flagged: true, categories: [3] });
    // Trả lời tự động đã về hộp của alice, đúng một thư dù quét nhiều lần.
    await new Promise((resolve) => setTimeout(resolve, 700));
    await sweepMail(watcherPool, tenantId, options);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const replies = (await mail.list(carol, { account: aliceMail.id, folder: 'INBOX' })).items.filter((m) => m.subject === 'Bob vắng mặt');
    expect(replies).toHaveLength(1);
    await mail.imapSessions.closeAll();
  }, 40_000);
  withServer('tenant mới chạy tới 0057 (chưa có 0058): Mail cơ bản và báo thư mới vẫn chạy, tính năng mở rộng báo chưa sẵn sàng', async () => {
    const url = new URL(process.env.MAIL_TEST_ADMIN_URL as string);
    const oldName = `mail_test_old_${randomUUID().replace(/-/g, '')}`;
    await admin.query(`CREATE DATABASE "${oldName}"`);
    url.pathname = `/${oldName}`;
    const oldPool = new Pool({ connectionString: url.toString(), max: 3 });
    try {
      const root = resolve(process.cwd(), '../../../migrations');
      await oldPool.query(await readFile(resolve(root, 'tenant/0001-integration.sql'), 'utf8'));
      for (const m of TENANT_CORE_MIGRATIONS.filter((item) => item.version !== '0058-mail-mo-rong')) await oldPool.query(await readFile(resolve(root, m.path), 'utf8'));
      const user = randomUUID();
      await oldPool.query(`INSERT INTO core_schema.users (id, username, full_name, email, password_hash) VALUES ($1, 'u@old.test', 'U', 'u@old.test', 'x')`, [user]);
      const oldDatabases = { pool: async () => oldPool };
      const oldStore = new MailStore(oldDatabases);
      const host = process.env.MAIL_TEST_HOST as string;
      await oldStore.saveSettings(tenantId, user, {
        enabled: true,
        imap: { host, port: Number(process.env.MAIL_TEST_IMAP_PORT), security: 'ssl' },
        smtp: { host, port: Number(process.env.MAIL_TEST_SMTP_PORT), security: 'ssl' },
        emailDomain: 'erp.test',
        tlsServername: '',
        usernameMode: 'local',
        allowInvalidCertificate: true,
        maxAttachmentMb: 5,
        maxAccountsPerUser: 3,
        allowServerOverride: false,
        saveSentCopy: true,
      });
      const id = randomUUID();
      await oldStore.saveAccount(tenantId, { id, userId: user, email: 'admin@erp.test', username: 'admin', passwordCipher: secrets.encrypt('admin-pass', id), displayName: 'Admin', color: '#2563eb', serverOverride: null, maxAccounts: 3 });
      const oldMail = new MailService(oldDatabases, { store: oldStore, secrets, policy: new MailHostPolicy(host), sessions: new ImapSessions({ idleMs: 3000 }) });
      const principal = { kind: 'tenant-user', tenantId, userId: user, email: 'u@old.test', displayName: 'U', roles: [], permissions: ['mail.use'], sessionId: 's', tenantSlug: 't', membershipId: 'm' } as unknown as TenantUserPrincipal;
      expect((await oldMail.status(principal)).accounts).toHaveLength(1);
      expect((await oldMail.folders(principal)).length).toBeGreaterThan(0);
      const extras = new MailExtrasService(oldDatabases, oldMail);
      await expect(extras.signatures(principal)).rejects.toMatchObject({ code: 'MAIL_NOT_READY' });
      await expect(extras.templates(principal)).rejects.toMatchObject({ code: 'MAIL_NOT_READY' });
      await expect(extras.scheduled(principal)).rejects.toMatchObject({ code: 'MAIL_NOT_READY' });
      const oldWatcher = oldPool as unknown as WatcherPool;
      expect(await mailScheduledReady(oldWatcher)).toBe(false);
      await oldPool.query(`UPDATE core_schema.mail_accounts SET last_active_at = now() - interval '5 minutes'`);
      const first = await sweepMail(oldWatcher, tenantId, { secrets, policy: new MailHostPolicy(host), idleSeconds: 0 });
      expect(first.checked).toBe(1);
      expect((await oldStore.accounts(tenantId, user))[0]?.notifiedUidNext).not.toBeNull();
      await oldMail.imapSessions.closeAll();
    } finally {
      await oldPool.end();
      await admin.query(`DROP DATABASE IF EXISTS "${oldName}" WITH (FORCE)`);
    }
  }, 40_000);

  it('danh bạ cá nhân: cách ly theo người dùng, nhập trùng địa chỉ thì cập nhật, gợi ý có nguồn; màu/yêu thích thư mục và chế độ báo thư (0059)', async () => {
    const mail = new MailService(databases, { store, secrets });
    const extras = new MailExtrasService(databases, mail);
    const alice = who(users.alice);
    const bob = who(users.bob);
    const saved = await extras.saveContact(alice, { name: 'Trần Bình', emails: ['Binh@Khach.vn', 'binh2@khach.vn'], phones: ['0901 234 567'], company: 'Công ty Khách A', title: 'Giám đốc', note: 'Gặp 12/2026' });
    expect(saved.emails).toEqual(['binh@khach.vn', 'binh2@khach.vn']);
    await expect(extras.saveContact(alice, { name: 'X', emails: ['khong-hop-le'] })).rejects.toThrow('Địa chỉ không hợp lệ');
    await expect(extras.saveContact(alice, { name: '', emails: [] })).rejects.toThrow('Nhập tên hoặc email');
    // Cách ly: bob không thấy, không sửa, không xoá được liên hệ của alice.
    expect(await extras.contacts(bob, '')).toEqual([]);
    expect((await extras.contacts(alice, 'Khách A')).map((c) => c.name)).toEqual(['Trần Bình']);
    await expect(extras.saveContact(bob, { id: saved.id, name: 'Hack', emails: ['h@x.vn'] })).rejects.toThrow('Không tìm thấy');
    await expect(extras.deleteContact(bob, saved.id)).rejects.toThrow('Không tìm thấy');
    // Nhập: trùng địa chỉ chính thì gộp, dòng hỏng bị bỏ qua.
    const result = await extras.importContacts(alice, { contacts: [{ name: 'Bình (nhập lại)', emails: ['binh@khach.vn'], phones: ['0988 000 111'] }, { name: 'Lê Hà', emails: ['ha@congty.vn'] }, { name: 'Hỏng', emails: ['sai'] }] });
    expect(result).toEqual({ created: 1, updated: 1, skipped: 1 });
    const all = await extras.contacts(alice, '');
    expect(all.find((c) => c.id === saved.id)?.phones).toEqual(['0901 234 567', '0988 000 111']);
    expect(all).toHaveLength(2);
    // Gợi ý khi soạn thư gồm danh bạ cá nhân (có nguồn), không lộ của người khác.
    const hints = await extras.suggest(alice, 'khach');
    expect(hints.find((h) => h.address === 'binh@khach.vn')).toMatchObject({ source: 'contact', name: 'Trần Bình' });
    expect((await extras.suggest(bob, 'khach')).some((h) => h.source === 'contact')).toBe(false);
    await extras.deleteContact(alice, saved.id);
    expect(await extras.contacts(alice, 'binh2')).toEqual([]);

    const mine = (await store.accounts(tenantId, users.alice))[0]!;
    const theirs = (await store.accounts(tenantId, users.bob))[0]!;
    expect(await extras.saveFolderMeta(alice, mine.id, { path: 'INBOX.Khách hàng', color: '#16A34A', favorite: true })).toEqual({ path: 'INBOX.Khách hàng', color: '#16a34a', favorite: true });
    expect(await extras.folderMeta(alice, mine.id)).toEqual([{ path: 'INBOX.Khách hàng', color: '#16a34a', favorite: true }]);
    await expect(extras.folderMeta(bob, mine.id)).rejects.toThrow('Không tìm thấy');
    await expect(extras.saveFolderMeta(bob, mine.id, { path: 'INBOX', favorite: true })).rejects.toThrow('Không tìm thấy');
    await extras.saveFolderMeta(alice, mine.id, { path: 'INBOX.Khách hàng', color: 'đỏ', favorite: false });
    expect(await extras.folderMeta(alice, mine.id)).toEqual([]);
    expect(await extras.notifySettings(alice, mine.id)).toEqual({ mode: 'all' });
    await extras.saveNotifySettings(alice, mine.id, { mode: 'important' });
    expect(await extras.notifySettings(alice, mine.id)).toEqual({ mode: 'important' });
    await expect(extras.saveNotifySettings(alice, mine.id, { mode: 'khac' })).rejects.toThrow('không hợp lệ');
    await expect(extras.notifySettings(bob, mine.id)).rejects.toThrow('Không tìm thấy');
    expect(await extras.notifySettings(bob, theirs.id)).toEqual({ mode: 'all' });
  });
});
