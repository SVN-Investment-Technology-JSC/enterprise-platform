import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';

/**
 * Biến môi trường giữ khoá gốc của tính năng Google Drive cá nhân (riêng, không dùng chung với khoá Mail hay kho NAS). Chủ dự án đặt
 * trong Coolify cho `api` và `shared-api`; thiếu thì tính năng tự ẩn vì không lưu được mã làm mới một cách an toàn.
 */
export const GOOGLE_DRIVE_SECRET_ENV = 'GOOGLE_DRIVE_SECRET_KEY';

const MIN_SECRET_LENGTH = 32;
const CIPHER_PREFIX = 'v1';

/**
 * Mã hoá mã làm mới (refresh token) của Google và mã xác minh PKCE trước khi ghi DB: AES-256-GCM, khoá con tách từ khoá gốc bằng
 * HKDF. Bản mã `v1.<iv>.<tag>.<nội dung>` base64url, gắn với `context` (tenant và người dùng) làm dữ liệu xác thực kèm theo: chép bản mã
 * của người này sang dòng của người khác thì giải mã thất bại.
 */
export class GoogleDriveSecrets {
  private constructor(private readonly key: Buffer) {}

  static fromEnv(env: NodeJS.ProcessEnv = process.env): GoogleDriveSecrets | undefined {
    const secret = env[GOOGLE_DRIVE_SECRET_ENV]?.trim();
    if (!secret || secret.length < MIN_SECRET_LENGTH) return undefined;
    return GoogleDriveSecrets.fromSecret(secret);
  }

  static fromSecret(secret: string): GoogleDriveSecrets {
    return new GoogleDriveSecrets(Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.alloc(0), 'google-drive/user-tokens', 32)));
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

/** Băm một giá trị bí mật dùng một lần (state OAuth) để lưu DB: DB lộ cũng không dựng lại được liên kết đăng nhập. */
export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export const randomToken = (bytes = 32): string => randomBytes(bytes).toString('base64url');

/** PKCE S256: `code_challenge` từ `code_verifier`. */
export const pkceChallenge = (verifier: string): string => createHash('sha256').update(verifier).digest('base64url');
