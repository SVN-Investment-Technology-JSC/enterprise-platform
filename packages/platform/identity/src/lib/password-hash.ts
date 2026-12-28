import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derivePassword = promisify(scrypt);

/**
 * Băm mật khẩu dùng chung của nền tảng (mật khẩu nhân viên, mật khẩu đăng nhập của khách ERP Connect): `scrypt$<muối>$<khoá 64 byte>` (base64url).
 * Đổi định dạng ở đây là đổi cho mọi nơi; `verifyPassword` đọc được mọi bản băm đã lưu.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('base64url');
  const derived = (await derivePassword(password, salt, 64)) as Buffer;
  return `scrypt$${salt}$${derived.toString('base64url')}`;
}

/** So mật khẩu với bản băm đã lưu (so thời gian hằng); bản băm sai dạng hay thuật toán lạ thì false. */
export async function verifyPassword(stored: string, password: string): Promise<boolean> {
  const [algorithm, salt, encoded] = stored.split('$');
  if (algorithm !== 'scrypt' || !salt || !encoded) return false;
  const expected = Buffer.from(encoded, 'base64url');
  const actual = (await derivePassword(password, salt, expected.length)) as Buffer;
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
