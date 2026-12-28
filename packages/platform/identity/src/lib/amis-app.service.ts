import { type createPostgresPool, inTransaction } from '@enterprise-platform/adapter-database';
import {
  AMIS_DEFAULT_BASE_URL,
  type PlatformAmisInternalConfig,
  type PlatformAmisSettings,
  type SavePlatformAmisRequest,
} from '@enterprise-platform/contracts-identity';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { AmisAppSecrets } from './amis-app-secrets.js';
import { audit } from './tenant-limits-db.js';

type Pool = ReturnType<typeof createPostgresPool>;

interface AppRow {
  client_id_enc: string | null;
  base_url: string | null;
  updated_at: Date | null;
}

const SELECT = `SELECT client_id_enc, base_url, updated_at FROM subscription_schema.platform_amis_app WHERE id = 1`;

function missingTable(error: unknown): boolean {
  const code = (error as { code?: string }).code;
  return code === '42P01' || code === '42703';
}

/** Địa chỉ https (cho phép http với localhost khi phát triển, để chạy MISA giả). */
export function amisBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Địa chỉ API không hợp lệ.' });
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Địa chỉ API phải bắt đầu bằng https://.' });
  }
  if (url.username || url.password || url.hash || url.search) {
    throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Địa chỉ API không được chứa tài khoản, tham số hay đoạn #.' });
  }
  return url.toString().replace(/\/+$/, '');
}

/**
 * Ứng dụng đối tác MISA dùng chung của SVN: Super admin đặt Client ID (chỉ ghi, mã hoá) và địa chỉ API. Bật theo công ty là tính năng
 * `feature.amis_accounting`; mã kết nối riêng của từng công ty nằm ở DB tenant (inventory-api), không ở đây.
 */
export class AmisAppService {
  constructor(
    private readonly pool: Pool,
    private readonly secrets: AmisAppSecrets | undefined = AmisAppSecrets.fromEnv(),
  ) {}

  private async row(): Promise<AppRow | undefined> {
    try {
      return (await this.pool.query<AppRow>(SELECT)).rows[0];
    } catch (error) {
      if (missingTable(error)) return undefined;
      throw error;
    }
  }

  private hint(row: AppRow | undefined): string | null {
    if (!row?.client_id_enc || !this.secrets) return null;
    try {
      const plain = this.secrets.decrypt(row.client_id_enc);
      return plain.length > 4 ? plain.slice(-4) : null;
    } catch {
      return null;
    }
  }

  async settings(): Promise<PlatformAmisSettings> {
    const row = await this.row();
    return {
      clientIdSet: Boolean(row?.client_id_enc),
      clientIdHint: this.hint(row),
      baseUrl: row?.base_url ?? AMIS_DEFAULT_BASE_URL,
      encryptionAvailable: Boolean(this.secrets),
      configured: Boolean(row?.client_id_enc && this.secrets),
      updatedAt: row?.updated_at ? row.updated_at.toISOString() : null,
    };
  }

  async save(input: SavePlatformAmisRequest, actorId: string): Promise<PlatformAmisSettings> {
    let cipher: string | null | undefined;
    if (input.clientId !== undefined) {
      if (typeof input.clientId !== 'string') throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Client ID không hợp lệ.' });
      const plain = input.clientId.trim();
      if (!plain) cipher = null;
      else {
        if (!this.secrets) {
          throw new ConflictException({
            code: 'SECRET_KEY_MISSING',
            message: 'Máy chủ chưa có khoá mã hoá AMIS_SECRET_KEY nên chưa lưu được Client ID. Đặt biến này trên service api rồi thử lại.',
          });
        }
        if (plain.length > 128 || /[\s"'<>]/.test(plain)) {
          throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Client ID không hợp lệ.' });
        }
        cipher = this.secrets.encrypt(plain);
      }
    }
    if (input.baseUrl !== undefined && input.baseUrl !== null && typeof input.baseUrl !== 'string') {
      throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Địa chỉ API không hợp lệ.' });
    }
    const baseUrl = input.baseUrl === undefined ? undefined : input.baseUrl?.trim() ? amisBaseUrl(input.baseUrl.trim()) : AMIS_DEFAULT_BASE_URL;

    await inTransaction(this.pool, async (client) => {
      const current = (await client.query<AppRow>(`${SELECT} FOR UPDATE`)).rows[0];
      await client.query(
        `INSERT INTO subscription_schema.platform_amis_app (id, client_id_enc, base_url, updated_by, updated_at)
         VALUES (1, $1, $2, $3, now())
         ON CONFLICT (id) DO UPDATE SET client_id_enc = EXCLUDED.client_id_enc, base_url = EXCLUDED.base_url,
           updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [
          cipher === undefined ? (current?.client_id_enc ?? null) : cipher,
          baseUrl ?? current?.base_url ?? AMIS_DEFAULT_BASE_URL,
          actorId,
        ],
      );
      // Nhật ký không chứa Client ID, chỉ ghi "đã đặt/đổi/xoá".
      await audit(client, actorId, null, 'platform.amis.set', {
        clientId: cipher === undefined ? 'unchanged' : cipher === null ? 'removed' : 'changed',
        baseUrl,
      });
    });
    return this.settings();
  }

  /** Cấu hình đã giải mã cho `inventory-api` (route nội bộ có service token). `null` khi chưa đủ hoặc không giải mã được. */
  async internalConfig(): Promise<PlatformAmisInternalConfig | null> {
    const row = await this.row();
    if (!row?.client_id_enc || !this.secrets) return null;
    try {
      return { configured: true, clientId: this.secrets.decrypt(row.client_id_enc), baseUrl: row.base_url ?? AMIS_DEFAULT_BASE_URL };
    } catch {
      return null;
    }
  }
}
