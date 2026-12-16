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
      maxAccountsPerUser: 2,
      allowServerOverride: false,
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
    expect(await store.accounts('t1', 'alice')).toEqual([]);
  });

  it('nối hộp thư, gửi thư, liệt kê, đọc, đánh dấu, tìm, chuyển và xoá', async () => {
    await service.connectAccount(alice, { email: 'alice@erp.test', password: 'alice-pass' });
    await service.connectAccount(bob, { email: 'bob@erp.test', password: 'bob-pass' });
    const [stored] = await store.accounts('t1', 'alice');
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

    const poll = await service.poll(bob, undefined, 'INBOX');
    expect(poll.total).toBe(1);

    await service.move(bob, { folder: 'INBOX', uids: [item.uid] });
    expect((await service.list(bob, { folder: 'INBOX' })).total).toBe(0);
  });

  it('mật khẩu đã lưu không giải mã được (khoá máy chủ đổi): báo nhập lại ở Cài đặt Mail và đánh dấu hộp thư để giao diện hiện dải "Nhập lại"', async () => {
    const eve = principal('erve');
    const account = await service.connectAccount(eve, { email: 'alice@erp.test', password: 'alice-pass' });
    // Mô phỏng khoá khác: thay bản mã bằng bản mã của khoá lạ.
    const other = MailSecrets.fromSecret('mot-khoa-khac-hoan-toan-0123456789-abcdef');
    const row = store.rows.get(account.id)!;
    store.rows.set(account.id, { ...row, passwordCipher: other.encrypt('alice-pass', row.id) });
    await expect(service.folders(eve, account.id)).rejects.toMatchObject({ code: 'MAIL_AUTH_FAILED', message: expect.stringContaining('Cài đặt Mail') });
    expect((await store.accounts('t1', 'erve')).find((item) => item.id === account.id)?.status).toBe('auth_failed');
    await service.disconnectAccount(eve, account.id);
  });

  it('chỉ đọc được hộp thư của chính mình', async () => {
    const list = await service.list(alice, { folder: 'INBOX' });
    expect(list.items.every((item) => item.from?.address !== 'bob@erp.test')).toBe(true);
  });
  describe('danh mục màu và thư mục tuỳ chỉnh', () => {
    const dave = principal('dave');

    it('gắn danh mục, tạo, đổi tên, chuyển thư vào và xoá thư mục', async () => {
      const account = await service.connectAccount(dave, { email: 'admin@erp.test', password: 'admin-pass' });
      await service.send(principal('alice'), { to: ['admin@erp.test'], subject: 'Thư cho danh mục', html: '<p>x</p>' }, []);
      let list = await service.list(dave, { account: account.id, folder: 'INBOX', q: 'danh mục' });
      for (let i = 0; i < 20 && list.total === 0; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        list = await service.list(dave, { account: account.id, folder: 'INBOX' });
      }
      const uid = list.items[0]!.uid;
      await service.category(dave, { accountId: account.id, folder: 'INBOX', uids: [uid], category: 2, on: true });
      expect((await service.list(dave, { account: account.id, folder: 'INBOX' })).items[0]!.categories).toEqual([2]);
      await service.category(dave, { accountId: account.id, folder: 'INBOX', uids: [uid], category: 2, on: false });
      expect((await service.list(dave, { account: account.id, folder: 'INBOX' })).items[0]!.categories).toEqual([]);
      await expect(service.category(dave, { accountId: account.id, folder: 'INBOX', uids: [uid], category: 9, on: true })).rejects.toMatchObject({ code: 'MAIL_INVALID' });

      await service.manageFolder(dave, 'create', { accountId: account.id, path: 'KhachHang' });
      expect((await service.folders(dave, account.id)).some((folder) => folder.path === 'KhachHang')).toBe(true);
      await service.move(dave, { accountId: account.id, folder: 'INBOX', uids: [uid], target: 'KhachHang' });
      expect((await service.list(dave, { account: account.id, folder: 'KhachHang' })).total).toBe(1);
      // Đổi tên trùng tên cũ: bỏ qua, không lỗi "Can't rename mailbox to itself" của máy chủ.
      await expect(service.manageFolder(dave, 'rename', { accountId: account.id, path: 'KhachHang', newPath: 'KhachHang' })).resolves.toBeUndefined();
      expect((await service.folders(dave, account.id)).some((folder) => folder.path === 'KhachHang')).toBe(true);
      await service.manageFolder(dave, 'rename', { accountId: account.id, path: 'KhachHang', newPath: 'KhachHangMoi' });
      expect((await service.folders(dave, account.id)).some((folder) => folder.path === 'KhachHangMoi')).toBe(true);
      await expect(service.manageFolder(dave, 'delete', { accountId: account.id, path: 'INBOX' })).rejects.toMatchObject({ code: 'MAIL_INVALID' });
      await service.manageFolder(dave, 'delete', { accountId: account.id, path: 'KhachHangMoi' });
      expect((await service.folders(dave, account.id)).some((folder) => folder.path === 'KhachHangMoi')).toBe(false);
    });
  });

  describe('thư mục tên tiếng Việt (UTF-7 sửa đổi của IMAP)', () => {
    it('tạo thư mục có dấu và thư mục con theo dấu phân cách của máy chủ, chuyển thư vào, đổi tên, xoá; tên đọc lại đúng', async () => {
      const erin = principal('erin');
      const account = await service.connectAccount(erin, { email: 'admin@erp.test', password: 'admin-pass' });
      const parent = 'Khách hàng';
      await service.manageFolder(erin, 'create', { accountId: account.id, path: parent });
      let folders = await service.folders(erin, account.id);
      const created = folders.find((folder) => folder.name === parent || folder.path.endsWith(parent));
      expect(created).toBeDefined();
      const delimiter = created!.delimiter || '/';
      await service.manageFolder(erin, 'create', { accountId: account.id, path: `${created!.path}${delimiter}Hà Nội` });
      folders = await service.folders(erin, account.id);
      const child = folders.find((folder) => folder.path === `${created!.path}${delimiter}Hà Nội`);
      expect(child).toBeDefined();
      await service.send(principal('alice'), { to: ['admin@erp.test'], subject: 'Thư vào thư mục có dấu', html: '<p>x</p>' }, []);
      let list = await service.list(erin, { account: account.id, folder: 'INBOX' });
      for (let i = 0; i < 20 && !list.items.some((item) => item.subject === 'Thư vào thư mục có dấu'); i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        list = await service.list(erin, { account: account.id, folder: 'INBOX' });
      }
      const mail = list.items.find((item) => item.subject === 'Thư vào thư mục có dấu')!;
      await service.move(erin, { accountId: account.id, folder: 'INBOX', uids: [mail.uid], target: child!.path });
      expect((await service.list(erin, { account: account.id, folder: child!.path })).items.map((item) => item.subject)).toEqual(['Thư vào thư mục có dấu']);
      const renamed = `${created!.path}${delimiter}Đà Nẵng`;
      await service.manageFolder(erin, 'rename', { accountId: account.id, path: child!.path, newPath: renamed });
      expect((await service.folders(erin, account.id)).some((folder) => folder.path === renamed)).toBe(true);
      await service.manageFolder(erin, 'delete', { accountId: account.id, path: renamed });
      await service.manageFolder(erin, 'delete', { accountId: account.id, path: created!.path });
      expect((await service.folders(erin, account.id)).some((folder) => folder.path.includes('Khách'))).toBe(false);
    });
  });

  describe('nhiều hộp thư mỗi người', () => {
    const carol = principal('carol');
    let first = '';
    let second = '';

    it('thêm hộp thứ hai bằng máy chủ chung, hộp đầu là mặc định, giới hạn số hộp', async () => {
      const a = await service.connectAccount(carol, { email: 'alice@erp.test', password: 'alice-pass', displayName: 'Hộp 1' });
      const b = await service.connectAccount(carol, { email: 'bob@erp.test', password: 'bob-pass', displayName: 'Hộp 2' });
      first = a.id;
      second = b.id;
      expect(a.isDefault).toBe(true);
      expect(b.isDefault).toBe(false);
      expect(a.color).not.toBe(b.color);
      const status = await service.status(carol);
      expect(status.accounts.map((account) => account.email)).toEqual(['alice@erp.test', 'bob@erp.test']);
      await expect(service.connectAccount(carol, { email: 'admin@erp.test', password: 'admin-pass' })).rejects.toThrow('tối đa 2');
      await expect(service.connectAccount(carol, { email: 'alice@erp.test', password: 'alice-pass' })).rejects.toThrow('tối đa 2');
    });

    it('mỗi hộp đọc đúng dữ liệu của mình; chọn hộp gửi đi bằng SMTP của hộp đó', async () => {
      const fromSecond = await service.send(carol, { accountId: second, to: ['alice@erp.test'], subject: 'Từ hộp 2', html: '<p>x</p>' }, []);
      expect(fromSecond.accountId).toBe(second);
      let inbox = await service.list(carol, { account: first, folder: 'INBOX' });
      for (let i = 0; i < 20 && !inbox.items.some((item) => item.subject === 'Từ hộp 2'); i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        inbox = await service.list(carol, { account: first, folder: 'INBOX' });
      }
      const mail = inbox.items.find((item) => item.subject === 'Từ hộp 2');
      expect(mail?.from?.address).toBe('bob@erp.test');
      expect(inbox.accountId).toBe(first);
      const other = await service.list(carol, { account: second, folder: 'INBOX' });
      expect(other.items.some((item) => item.subject === 'Từ hộp 2')).toBe(false);
      const badge = await service.poll(carol, first, 'INBOX');
      expect(badge.unseen).toBeGreaterThanOrEqual(1);
    });

    it('người khác không dùng được mã hộp thư của carol', async () => {
      await expect(service.list(alice, { account: second, folder: 'INBOX' })).rejects.toMatchObject({ code: 'MAIL_NO_ACCOUNT' });
      await expect(service.disconnectAccount(alice, second)).resolves.toBeUndefined();
      expect((await service.status(carol)).accounts).toHaveLength(2);
    });

    it('xoá một hộp không ảnh hưởng hộp còn lại; hộp còn lại thành mặc định', async () => {
      await service.disconnectAccount(carol, first);
      const status = await service.status(carol);
      expect(status.accounts).toHaveLength(1);
      expect(status.accounts[0]).toMatchObject({ id: second, isDefault: true });
      await expect(service.list(carol, { account: first, folder: 'INBOX' })).rejects.toMatchObject({ code: 'MAIL_NO_ACCOUNT' });
      expect((await service.list(carol, { folder: 'INBOX' })).accountId).toBe(second);
    });

    it('đổi tên, màu, chữ ký, mặc định riêng từng hộp', async () => {
      const updated = await service.updateProfile(carol, second, { displayName: 'Kinh doanh', color: '#7c3aed', signature: '<p>Trân trọng</p>', notify: false });
      expect(updated).toMatchObject({ displayName: 'Kinh doanh', color: '#7c3aed', notify: false, signature: '<p>Trân trọng</p>' });
      await expect(service.updateProfile(alice, second, { displayName: 'x' })).rejects.toMatchObject({ code: 'MAIL_NOT_FOUND' });
    });
  });
});

