import { randomBytes, scryptSync } from 'node:crypto';
import { hashPassword, verifyPassword } from './password-hash.js';

describe('băm mật khẩu dùng chung (nhân viên, khách ERP Connect)', () => {
  it('scrypt$<muối>$<khoá>: so đúng/sai, mỗi lần một muối', async () => {
    const a = await hashPassword('mat-khau-dung');
    const b = await hashPassword('mat-khau-dung');
    expect(a).toMatch(/^scrypt\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/);
    expect(a).not.toBe(b);
    expect(await verifyPassword(a, 'mat-khau-dung')).toBe(true);
    expect(await verifyPassword(a, 'mat-khau-sai')).toBe(false);
  });

  it('đọc được bản băm đã lưu theo định dạng cũ; bản băm sai dạng hay thuật toán lạ là false', async () => {
    const salt = randomBytes(16).toString('base64url');
    const legacy = ['scrypt', salt, scryptSync('cu-van-dung', salt, 64).toString('base64url')].join('$');
    expect(await verifyPassword(legacy, 'cu-van-dung')).toBe(true);
    for (const stored of ['', 'x', 'bcrypt$a$b', 'scrypt$$']) expect(await verifyPassword(stored, 'x')).toBe(false);
  });
});
