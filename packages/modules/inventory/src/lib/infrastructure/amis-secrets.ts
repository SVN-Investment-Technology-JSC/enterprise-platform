import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import type { AmisSecretsPort } from '../application/amis.port.js';

/** Khoá gốc của Kết nối AMIS (cùng biến với `api`, khác nhãn HKDF). Đặt trong Coolify cho `inventory-api`; không có trong repo. */
export const AMIS_SECRET_ENV = 'AMIS_SECRET_KEY';

const MIN_SECRET_LENGTH = 32;
const CIPHER_PREFIX = 'v1';

/**
 * Mã hoá mã kết nối và token AMIS của từng công ty: AES-256-GCM, khoá con HKDF nhãn `amis/tenant-secrets`, dữ liệu xác thực kèm
 * theo `tenant:<id>:<loại>` nên bản mã của công ty này không giải được ở công ty khác hay đổi loại cho nhau.
 */
export class AmisTenantSecrets implements AmisSecretsPort {
  private constructor(private readonly key: Buffer) {}

  static fromEnv(env: NodeJS.ProcessEnv = process.env): AmisTenantSecrets | undefined {
    const secret = env[AMIS_SECRET_ENV]?.trim();
    if (!secret || secret.length < MIN_SECRET_LENGTH) return undefined;
    return AmisTenantSecrets.fromSecret(secret);
  }

  static fromSecret(secret: string): AmisTenantSecrets {
    return new AmisTenantSecrets(Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.alloc(0), 'amis/tenant-secrets', 32)));
  }

  encrypt(tenantId: string, purpose: 'access-code' | 'token', plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(`tenant:${tenantId}:${purpose}`, 'utf8'));
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return [CIPHER_PREFIX, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
  }

  decrypt(tenantId: string, purpose: 'access-code' | 'token', token: string): string {
    const [prefix, iv, tag, body] = token.split('.');
    if (prefix !== CIPHER_PREFIX || !iv || !tag || body === undefined) throw new Error('Bản mã không đúng định dạng.');
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64url'));
    decipher.setAAD(Buffer.from(`tenant:${tenantId}:${purpose}`, 'utf8'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
  }
}
