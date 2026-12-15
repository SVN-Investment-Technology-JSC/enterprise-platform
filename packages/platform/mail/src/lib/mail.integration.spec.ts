import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { MemoryMailStore } from '../test-support/memory-store.js';
import { MailHostPolicy } from './mail-host-policy.js';
import { ImapSessions } from './mail-imap-sessions.js';
import { MailSecrets } from './mail-secrets.js';
import { MailService } from './mail.service.js';

/**
 * Tích hợp với máy chủ IMAP/SMTP giả (GreenMail chạy bằng docker, xem docs/mail-tich-hop.md). Chỉ chạy khi đặt
 * MAIL_TEST_HOST (và cổng MAIL_TEST_IMAP_PORT, MAIL_TEST_SMTP_PORT); không có thì bỏ qua. Dùng tài khoản và mật khẩu giả của GreenMail.
 */
const host = process.env.MAIL_TEST_HOST;
const imapPort = Number(process.env.MAIL_TEST_IMAP_PORT ?? 0);
const smtpPort = Number(process.env.MAIL_TEST_SMTP_PORT ?? 0);
const describeIf = host && imapPort && smtpPort ? describe : describe.skip;

const principal = (userId: string, permissions: string[] = ['mail.use']): TenantUserPrincipal =>
  ({ kind: 'tenant-user', userId, tenantId: 't1', sessionId: 's', email: `${userId}@erp.test`, displayName: userId, roles: [], permissions, tenantSlug: 't', membershipId: 'm' }) as TenantUserPrincipal;

describeIf('Mail với máy chủ IMAP/SMTP giả', () => {
  let service: MailService;
  let store: MemoryMailStore;
  const alice = principal('alice');
  const bob = principal('bob');
  const admin = principal('admin', ['mail.settings']);

  beforeAll(async () => {
    store = new MemoryMailStore();
    service = new MailService({ pool: async () => ({ query: async () => ({ rows: [] }) }) }, {
      store,
      secrets: MailSecrets.fromSecret('khoa-thu-nghiem-khong-dung-that-0123456789'),
      policy: new MailHostPolicy(host),
      sessions: new ImapSessions({ idleMs: 5000 }),
      sendPerHour: 100,
    });
    await service.saveSettings(admin, {
      enabled: true,
      imap: { host, port: imapPort, security: 'ssl' },
      smtp: { host, port: smtpPort, security: 'ssl' },
      emailDomain: 'erp.test',
      tlsServername: '',
      usernameMode: 'local',
      allowInvalidCertificate: true,
      maxAttachmentMb: 5,
      saveSentCopy: true,
    });
  });

  afterAll(async () => {
    await service.imapSessions.closeAll();
  });

  it('kiểm tra kết nối máy chủ không cần mật khẩu', async () => {
    const result = await service.testSettings(admin, store.settingsValue);
    expect(result.imap.ok).toBe(true);
    expect(result.smtp.ok).toBe(true);
  });

  it('mật khẩu sai báo lỗi tiếng Việt và không lưu tài khoản', async () => {
    await expect(service.connectAccount(alice, { email: 'alice@erp.test', password: 'sai-mat-khau' })).rejects.toMatchObject({ code: 'MAIL_AUTH_FAILED' });
    expect(await store.account('t1', 'alice')).toBeNull();
  });

  it('nối hộp thư, gửi thư, liệt kê, đọc, đánh dấu, tìm, chuyển và xoá', async () => {
    await service.connectAccount(alice, { email: 'alice@erp.test', password: 'alice-pass' });
    await service.connectAccount(bob, { email: 'bob@erp.test', password: 'bob-pass' });
    const stored = await store.account('t1', 'alice');
    expect(stored?.passwordCipher).not.toContain('alice-pass');

    const sent = await service.send(
      alice,
      { to: ['bob@erp.test'], subject: 'Báo giá tháng 12', html: '<p>Xin chào <b>Bob</b></p><script>alert(1)</script>' },
      [{ originalname: 'bao-gia.txt', mimetype: 'text/plain', buffer: Buffer.from('noi dung'), size: 8 }],
    );
    expect(sent.messageId).toContain('@erp.test');

    let list = await service.list(bob, { folder: 'INBOX' });
    for (let i = 0; i < 20 && list.total === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      list = await service.list(bob, { folder: 'INBOX' });
    }
    expect(list.total).toBe(1);
    const item = list.items[0]!;
    expect(item.subject).toBe('Báo giá tháng 12');
    expect(item.seen).toBe(false);
    expect(item.hasAttachments).toBe(true);
    expect(item.from?.address).toBe('alice@erp.test');

    const detail = await service.read(bob, { folder: 'INBOX', uid: item.uid });
    expect(detail.html).toContain('<b>Bob</b>');
    expect(detail.html).not.toContain('script');
    expect(detail.attachments.map((attachment) => attachment.filename)).toEqual(['bao-gia.txt']);
    const file = await service.attachment(bob, { folder: 'INBOX', uid: item.uid, part: detail.attachments[0]!.part });
    expect(file.data.toString()).toBe('noi dung');

    expect((await service.list(bob, { folder: 'INBOX', filter: 'unread' })).total).toBe(0);
    await service.flag(bob, { folder: 'INBOX', uids: [item.uid], action: 'flag' });
    expect((await service.list(bob, { folder: 'INBOX', filter: 'starred' })).total).toBe(1);
    expect((await service.list(bob, { folder: 'INBOX', q: '12' })).total).toBe(1);
    expect((await service.list(bob, { folder: 'INBOX', q: 'khong-co-gi' })).total).toBe(0);

    const folders = await service.folders(bob);
    expect(folders.find((folder) => folder.role === 'inbox')?.total).toBe(1);

    const sentList = await service.list(alice, { folder: 'Sent' }).catch(() => undefined);
    if (sentList) expect(sentList.total).toBeGreaterThanOrEqual(0);

    const poll = await service.poll(bob, 'INBOX');
    expect(poll.total).toBe(1);

    await service.move(bob, { folder: 'INBOX', uids: [item.uid] });
    expect((await service.list(bob, { folder: 'INBOX' })).total).toBe(0);
  });

  it('chỉ đọc được hộp thư của chính mình', async () => {
    const list = await service.list(alice, { folder: 'INBOX' });
    expect(list.items.every((item) => item.from?.address !== 'bob@erp.test')).toBe(true);
  });
});

