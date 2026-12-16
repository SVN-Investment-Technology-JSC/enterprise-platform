import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/** Biến môi trường giữ khoá gốc mã hoá bí mật của trang "Phiên bản ứng dụng di động" (JSON service account Google Play). */
export const MOBILE_APP_SECRET_ENV = 'MOBILE_APP_SECRET_KEY';

const MIN_SECRET_LENGTH = 32;
const CIPHER_PREFIX = 'v1';
const CONTEXT = 'mobile-app/play-credentials';

/**
 * Mã hoá JSON service account Google Play trước khi ghi DB platform (AES-256-GCM, khoá con tách từ khoá gốc bằng HKDF; cùng cách với
 * `MailSecrets`). Bản mã `v1.<iv>.<tag>.<nội dung>` base64url. Chưa đặt khoá (hoặc khoá ngắn hơn 32 ký tự) thì không lưu được service
 * account, trang quản trị báo rõ.
 */
export class AppReleaseSecrets {
  private constructor(private readonly key: Buffer) {}

  static fromEnv(env: NodeJS.ProcessEnv = process.env): AppReleaseSecrets | undefined {
    const secret = env[MOBILE_APP_SECRET_ENV]?.trim();
    if (!secret || secret.length < MIN_SECRET_LENGTH) return undefined;
    return AppReleaseSecrets.fromSecret(secret);
  }

  static fromSecret(secret: string): AppReleaseSecrets {
    return new AppReleaseSecrets(Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.alloc(0), CONTEXT, 32)));
  }

  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(CONTEXT, 'utf8'));
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return [CIPHER_PREFIX, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
  }

  /** Ném lỗi khi bản mã hỏng hoặc mã bằng khoá gốc khác. */
  decrypt(token: string): string {
    const [prefix, iv, tag, body] = token.split('.');
    if (prefix !== CIPHER_PREFIX || !iv || !tag || body === undefined) throw new Error('Bản mã không đúng định dạng.');
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64url'));
    decipher.setAAD(Buffer.from(CONTEXT, 'utf8'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
  }
}
