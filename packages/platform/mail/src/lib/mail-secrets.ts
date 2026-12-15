import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/** Biến môi trường giữ khoá gốc của Mail; riêng của dịch vụ này, không dùng chung với khoá kho NAS hay khoá khác. */
export const MAIL_SECRET_ENV = 'MAIL_SECRET_KEY';

/** Khoá gốc ngắn hơn mức này coi như chưa đặt: dễ đoán, không đủ làm khoá mã hoá. */
const MIN_SECRET_LENGTH = 32;
const CIPHER_PREFIX = 'v1';

/**
 * Mã hoá mật khẩu hộp thư trước khi ghi DB (AES-256-GCM, khoá con tách từ khoá gốc bằng HKDF). Bản mã
 * `v1.<iv>.<tag>.<nội dung>` base64url. Bản mã gắn với `context` (id tài khoản) làm dữ liệu xác thực kèm theo, nên chép
 * bản mã của người này sang dòng của người khác thì giải mã thất bại.
 */
export class MailSecrets {
  private constructor(private readonly key: Buffer) {}

  /** `undefined` khi chưa đặt khoá gốc hoặc khoá quá ngắn. */
  static fromEnv(env: NodeJS.ProcessEnv = process.env): MailSecrets | undefined {
    const secret = env[MAIL_SECRET_ENV]?.trim();
    if (!secret || secret.length < MIN_SECRET_LENGTH) return undefined;
    return MailSecrets.fromSecret(secret);
  }

  static fromSecret(secret: string): MailSecrets {
    return new MailSecrets(Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.alloc(0), 'mail/account-password', 32)));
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
}
