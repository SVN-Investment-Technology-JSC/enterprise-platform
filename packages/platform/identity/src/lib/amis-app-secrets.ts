import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/**
 * Biến môi trường giữ khoá gốc của "Kết nối AMIS Kế toán". Riêng cho tính năng này, không dùng chung với khoá Mail, Google Drive hay kho.
 * Chủ dự án đặt trong Coolify (cùng giá trị cho `api` và `inventory-api`); không có trong repo.
 */
export const AMIS_SECRET_ENV = 'AMIS_SECRET_KEY';

const MIN_SECRET_LENGTH = 32;
const CIPHER_PREFIX = 'v1';
const CONTEXT = 'platform/amis-app';

/**
 * Mã hoá Client ID của ứng dụng đối tác MISA trước khi ghi DB: AES-256-GCM, khoá con HKDF (nhãn riêng của platform, khác nhãn
 * inventory-api dùng cho mã kết nối), bản mã `v1.<iv>.<tag>.<nội dung>` base64url.
 */
export class AmisAppSecrets {
  private constructor(private readonly key: Buffer) {}

  static fromEnv(env: NodeJS.ProcessEnv = process.env): AmisAppSecrets | undefined {
    const secret = env[AMIS_SECRET_ENV]?.trim();
    if (!secret || secret.length < MIN_SECRET_LENGTH) return undefined;
    return AmisAppSecrets.fromSecret(secret);
  }

  static fromSecret(secret: string): AmisAppSecrets {
    return new AmisAppSecrets(Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.alloc(0), 'amis/app-client-id', 32)));
  }

  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(CONTEXT, 'utf8'));
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return [CIPHER_PREFIX, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
  }

  decrypt(token: string): string {
    const [prefix, iv, tag, body] = token.split('.');
    if (prefix !== CIPHER_PREFIX || !iv || !tag || body === undefined) throw new Error('Bản mã không đúng định dạng.');
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64url'));
    decipher.setAAD(Buffer.from(CONTEXT, 'utf8'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
  }
}
