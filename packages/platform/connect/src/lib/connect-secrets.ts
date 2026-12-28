import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

/**
 * Biến môi trường giữ khoá gốc của ERP Connect (mã hoá app secret, refresh/access token của Zalo OA ở DB nền tảng).
 * Riêng của dịch vụ này; không dùng chung với MAIL_SECRET_KEY hay khoá khác. KHÔNG đặt trong code hay repo: đặt ở Coolify (docs/svn-connect.md).
 */
export const CONNECT_SECRET_ENV = 'CONNECT_SECRET_KEY';
const MIN_SECRET_LENGTH = 32;
const CIPHER_PREFIX = 'v1';

/**
 * Mã hoá bí mật (AES-256-GCM, khoá con tách từ khoá gốc bằng HKDF). Bản mã `v1.<iv>.<tag>.<nội dung>` base64url gắn với `context`
 * (tên trường) làm dữ liệu xác thực kèm theo, nên chép bản mã của trường này sang trường khác thì giải mã thất bại.
 */
export class ConnectSecrets {
  private constructor(private readonly key: Buffer, private readonly root: string) {}

  /** `undefined` khi chưa đặt khoá gốc hoặc khoá quá ngắn. */
  static fromEnv(env: NodeJS.ProcessEnv = process.env): ConnectSecrets | undefined {
    const secret = env[CONNECT_SECRET_ENV]?.trim();
    if (!secret || secret.length < MIN_SECRET_LENGTH) return undefined;
    return ConnectSecrets.fromSecret(secret);
  }

  static fromSecret(secret: string): ConnectSecrets {
    return new ConnectSecrets(Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.alloc(0), 'connect/oa-secrets', 32)), secret);
  }

  encrypt(plain: string, context: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(context, 'utf8'));
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return [CIPHER_PREFIX, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
  }

  /** Ném lỗi khi bản mã hỏng, mã bằng khoá gốc khác, hoặc không đúng `context`. */
  decrypt(token: string, context: string): string {
    const [prefix, iv, tag, body] = token.split('.');
    if (prefix !== CIPHER_PREFIX || !iv || !tag || body === undefined) throw new Error('Bản mã không đúng định dạng.');
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64url'));
    decipher.setAAD(Buffer.from(context, 'utf8'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
  }

  /** Khoá băm riêng theo mục đích (mã OTP, IP, số điện thoại trong nhật ký), tách từ khoá gốc. */
  hmac(purpose: string, value: string): string {
    const key = Buffer.from(hkdfSync('sha256', Buffer.from(this.root, 'utf8'), Buffer.alloc(0), `connect/hmac/${purpose}`, 32));
    return createHmac('sha256', key).update(value).digest('hex');
  }
}

/**
 * Khoá băm khi chưa đặt CONNECT_SECRET_KEY (vẫn phải băm OTP/IP được để dùng thử): dẫn xuất từ INTERNAL_SERVICE_TOKEN. Không bao giờ dùng để
 * mã hoá token OA (việc đó đòi CONNECT_SECRET_KEY thật).
 */
export function hashingSecrets(env: NodeJS.ProcessEnv = process.env): ConnectSecrets | undefined {
  const own = ConnectSecrets.fromEnv(env);
  if (own) return own;
  const service = env['INTERNAL_SERVICE_TOKEN']?.trim();
  if (!service) return undefined;
  return ConnectSecrets.fromSecret(createHmac('sha256', service).update('connect-hashing-fallback-v1').digest('hex'));
}
