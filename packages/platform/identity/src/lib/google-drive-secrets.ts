import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/**
 * Biến môi trường giữ khoá gốc của tính năng Google Drive cá nhân. Riêng cho tính năng này, không dùng chung với khoá Mail hay khoá kho NAS.
 * Chủ dự án đặt trong Coolify (cùng giá trị cho `api` và `shared-api`); không có trong repo.
 */
export const GOOGLE_DRIVE_SECRET_ENV = 'GOOGLE_DRIVE_SECRET_KEY';

/** Khoá gốc ngắn hơn mức này coi như chưa đặt: dễ đoán, không đủ làm khoá mã hoá. */
const MIN_SECRET_LENGTH = 32;
const CIPHER_PREFIX = 'v1';
const CONTEXT = 'platform/google-drive-app';

/**
 * Mã hoá mã bí mật (client secret) của ứng dụng Google trước khi ghi DB: AES-256-GCM, khoá con tách từ khoá gốc bằng HKDF, bản mã
 * `v1.<iv>.<tag>.<nội dung>` base64url. Mã bí mật chỉ được giải mã khi cấp cho `shared-api` qua route nội bộ có service token.
 */
export class GoogleDriveAppSecrets {
  private constructor(private readonly key: Buffer) {}

  /** `undefined` khi chưa đặt khoá gốc hoặc khoá quá ngắn. */
  static fromEnv(env: NodeJS.ProcessEnv = process.env): GoogleDriveAppSecrets | undefined {
    const secret = env[GOOGLE_DRIVE_SECRET_ENV]?.trim();
    if (!secret || secret.length < MIN_SECRET_LENGTH) return undefined;
    return GoogleDriveAppSecrets.fromSecret(secret);
  }

  static fromSecret(secret: string): GoogleDriveAppSecrets {
    return new GoogleDriveAppSecrets(Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.alloc(0), 'google-drive/app-client-secret', 32)));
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
