import { type createPostgresPool, inTransaction } from '@enterprise-platform/adapter-database';
import {
  PLATFORM_GOOGLE_DRIVE_MODES,
  type PlatformGoogleDriveMode,
  type PlatformGoogleDriveSettings,
  type SavePlatformGoogleDriveRequest,
} from '@enterprise-platform/contracts-identity';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { GoogleDriveAppSecrets } from './google-drive-secrets.js';
import { audit } from './tenant-limits-db.js';

type Pool = ReturnType<typeof createPostgresPool>;

/** Cấu hình đã giải mã cấp cho `shared-api` (cùng hình dạng với `GoogleDriveAppConfig` của contracts-shared). */
export interface GoogleDriveAppInternalConfig {
  readonly configured: true;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly pickerApiKey: string | null;
  readonly pickerAppId: string | null;
  readonly mode: PlatformGoogleDriveMode;
  readonly mobileReturnUrl: string | null;
  readonly redirectUri: string | null;
}

interface AppRow {
  client_id: string | null;
  client_secret_enc: string | null;
  picker_api_key: string | null;
  picker_app_id: string | null;
  mode: PlatformGoogleDriveMode;
  mobile_return_url: string | null;
  redirect_uri: string | null;
  updated_at: Date | null;
}

const SELECT = `SELECT client_id, client_secret_enc, picker_api_key, picker_app_id, mode, mobile_return_url, redirect_uri, updated_at
                  FROM subscription_schema.platform_google_drive_app WHERE id = 1`;

function missingTable(error: unknown): boolean {
  const code = (error as { code?: string }).code;
  return code === '42P01' || code === '42703';
}

/** Địa chỉ https (cho phép http với localhost khi phát triển). */
function webUrl(value: string, label: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new BadRequestException({ code: 'INVALID_INPUT', message: `${label} không phải địa chỉ hợp lệ.` });
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new BadRequestException({ code: 'INVALID_INPUT', message: `${label} phải bắt đầu bằng https://.` });
  }
  if (url.username || url.password || url.hash) {
    throw new BadRequestException({ code: 'INVALID_INPUT', message: `${label} không được chứa tài khoản hay đoạn #.` });
  }
  return url.toString();
}

/** Deep link của ứng dụng di động: lược đồ tuỳ biến, cấm các lược đồ chạy mã. */
function mobileUrl(value: string): string {
  const match = /^([a-z][a-z0-9+.-]*):/i.exec(value);
  const scheme = match?.[1]?.toLowerCase();
  if (!scheme || ['javascript', 'data', 'file', 'vbscript', 'blob'].includes(scheme)) {
    throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Địa chỉ quay về ứng dụng di động không hợp lệ.' });
  }
  if (value.length > 500 || /\s/.test(value)) {
    throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Địa chỉ quay về ứng dụng di động không hợp lệ.' });
  }
  return value;
}

function text(value: unknown, label: string, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new BadRequestException({ code: 'INVALID_INPUT', message: `${label} không hợp lệ.` });
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > max || /[\s"'<>]/.test(trimmed)) {
    throw new BadRequestException({ code: 'INVALID_INPUT', message: `${label} không hợp lệ.` });
  }
  return trimmed;
}

/**
 * Ứng dụng OAuth Google dùng chung của SVN: Super admin đặt client id/secret, khoá Picker, chế độ truy cập (chọn tệp hay duyệt đầy đủ).
 * Mã bí mật chỉ ghi: lưu mã hoá, không bao giờ trả ra giao diện hay nhật ký.
 */
export class GoogleDriveAppService {
  constructor(
    private readonly pool: Pool,
    private readonly secrets: GoogleDriveAppSecrets | undefined = GoogleDriveAppSecrets.fromEnv(),
  ) {}

  private async row(): Promise<AppRow | undefined> {
    try {
      return (await this.pool.query<AppRow>(SELECT)).rows[0];
    } catch (error) {
      if (missingTable(error)) return undefined;
      throw error;
    }
  }

  async settings(): Promise<PlatformGoogleDriveSettings> {
    const row = await this.row();
    return {
      clientId: row?.client_id ?? null,
      clientSecretSet: Boolean(row?.client_secret_enc),
      pickerApiKey: row?.picker_api_key ?? null,
      pickerAppId: row?.picker_app_id ?? null,
      mode: row?.mode ?? 'picker',
      mobileReturnUrl: row?.mobile_return_url ?? null,
      redirectUri: row?.redirect_uri ?? null,
      encryptionAvailable: Boolean(this.secrets),
      configured: Boolean(row?.client_id && row.client_secret_enc && row.redirect_uri),
      updatedAt: row?.updated_at ? row.updated_at.toISOString() : null,
    };
  }

  async save(input: SavePlatformGoogleDriveRequest, actorId: string): Promise<PlatformGoogleDriveSettings> {
    const clientId = input.clientId === undefined ? undefined : text(input.clientId, 'Client ID', 255);
    const pickerApiKey = input.pickerApiKey === undefined ? undefined : text(input.pickerApiKey, 'Khoá trình duyệt', 255);
    const pickerAppId = input.pickerAppId === undefined ? undefined : text(input.pickerAppId, 'Mã dự án', 64);
    if (input.mode !== undefined && !PLATFORM_GOOGLE_DRIVE_MODES.includes(input.mode)) {
      throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Chế độ không hợp lệ.' });
    }
    const redirectUri = input.redirectUri === undefined ? undefined : input.redirectUri?.trim() ? webUrl(input.redirectUri.trim(), 'Địa chỉ chuyển hướng') : null;
    const mobileReturnUrl = input.mobileReturnUrl === undefined ? undefined : input.mobileReturnUrl?.trim() ? mobileUrl(input.mobileReturnUrl.trim()) : null;
    let secretCipher: string | null | undefined;
    if (input.clientSecret !== undefined) {
      if (typeof input.clientSecret !== 'string') throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Mã bí mật không hợp lệ.' });
      const plain = input.clientSecret.trim();
      if (!plain) secretCipher = null;
      else {
        if (!this.secrets) {
          throw new ConflictException({
            code: 'SECRET_KEY_MISSING',
            message: 'Máy chủ chưa có khoá mã hoá GOOGLE_DRIVE_SECRET_KEY nên chưa lưu được mã bí mật. Đặt biến này trên service api rồi thử lại.',
          });
        }
        if (plain.length > 512) throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Mã bí mật không hợp lệ.' });
        secretCipher = this.secrets.encrypt(plain);
      }
    }

    await inTransaction(this.pool, async (client) => {
      const before = await client.query<AppRow>(`${SELECT} FOR UPDATE`);
      const current = before.rows[0];
      await client.query(
        `INSERT INTO subscription_schema.platform_google_drive_app
           (id, client_id, client_secret_enc, picker_api_key, picker_app_id, mode, mobile_return_url, redirect_uri, updated_by, updated_at)
         VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, now())
         ON CONFLICT (id) DO UPDATE SET
           client_id = EXCLUDED.client_id, client_secret_enc = EXCLUDED.client_secret_enc, picker_api_key = EXCLUDED.picker_api_key,
           picker_app_id = EXCLUDED.picker_app_id, mode = EXCLUDED.mode, mobile_return_url = EXCLUDED.mobile_return_url,
           redirect_uri = EXCLUDED.redirect_uri, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [
          clientId === undefined ? (current?.client_id ?? null) : clientId,
          secretCipher === undefined ? (current?.client_secret_enc ?? null) : secretCipher,
          pickerApiKey === undefined ? (current?.picker_api_key ?? null) : pickerApiKey,
          pickerAppId === undefined ? (current?.picker_app_id ?? null) : pickerAppId,
          input.mode ?? current?.mode ?? 'picker',
          mobileReturnUrl === undefined ? (current?.mobile_return_url ?? null) : mobileReturnUrl,
          redirectUri === undefined ? (current?.redirect_uri ?? null) : redirectUri,
          actorId,
        ],
      );
      // Nhật ký không bao giờ chứa mã bí mật, chỉ ghi "đã đặt/đổi/xoá".
      await audit(client, actorId, null, 'platform.google-drive.set', {
        clientId: clientId === undefined ? undefined : clientId,
        mode: input.mode,
        secret: secretCipher === undefined ? 'unchanged' : secretCipher === null ? 'removed' : 'changed',
        pickerApiKeyChanged: pickerApiKey !== undefined,
        redirectUri,
        mobileReturnUrl,
      });
    });
    return this.settings();
  }

  /** Cấu hình đã giải mã cho `shared-api` (route nội bộ có service token). `null` khi chưa đủ hoặc không giải mã được. */
  async internalConfig(): Promise<GoogleDriveAppInternalConfig | null> {
    const row = await this.row();
    if (!row?.client_id || !row.client_secret_enc || !row.redirect_uri || !this.secrets) return null;
    let clientSecret: string;
    try {
      clientSecret = this.secrets.decrypt(row.client_secret_enc);
    } catch {
      return null;
    }
    return {
      configured: true,
      clientId: row.client_id,
      clientSecret,
      pickerApiKey: row.picker_api_key,
      pickerAppId: row.picker_app_id,
      mode: row.mode,
      mobileReturnUrl: row.mobile_return_url,
      redirectUri: row.redirect_uri,
    };
  }
}
