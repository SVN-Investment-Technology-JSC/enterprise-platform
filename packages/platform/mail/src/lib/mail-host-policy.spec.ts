import { MailHostBlocked, MailHostPolicy } from './mail-host-policy.js';

describe('MailHostPolicy', () => {
  const policy = (allow?: string, answers: Record<string, string[]> = {}) =>
    new MailHostPolicy(allow, async (host) => {
      const found = answers[host];
      if (!found) throw new Error('ENOTFOUND');
      return found;
    });

  it('cho máy chủ công khai và trả về IP đã kiểm', async () => {
    await expect(policy(undefined, { 'mail.congty.vn': ['203.0.113.7'] }).resolve('mail.congty.vn')).resolves.toBe('203.0.113.7');
  });

  it('chặn IP mạng riêng, loopback, tên nội bộ', async () => {
    const p = policy(undefined, { 'mail.x.vn': ['10.0.0.5'], 'rebind.x.vn': ['203.0.113.1', '127.0.0.1'] });
    for (const host of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.1.1', '::1', 'localhost', 'tenant-db', 'mail.x.vn', 'rebind.x.vn', 'a.internal']) {
      await expect(p.resolve(host)).rejects.toBeInstanceOf(MailHostBlocked);
    }
  });

  it('danh sách cho phép mở đúng máy chủ nội bộ', async () => {
    const p = policy('127.0.0.1,mail.noibo.vn,10.20.0.0/16', { 'mail.noibo.vn': ['10.9.9.9'] });
    await expect(p.resolve('127.0.0.1')).resolves.toBe('127.0.0.1');
    await expect(p.resolve('10.20.1.1')).resolves.toBe('10.20.1.1');
    await expect(p.resolve('mail.noibo.vn')).resolves.toBe('10.9.9.9');
    await expect(p.resolve('10.30.0.1')).rejects.toBeInstanceOf(MailHostBlocked);
  });

  it('không phân giải được thì báo lỗi dễ hiểu', async () => {
    await expect(policy().resolve('khong-co.example.vn')).rejects.toThrow('Không phân giải được');
  });
});
