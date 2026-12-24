import { createHash } from 'node:crypto';
import { CONNECT_INVITE_SHORT_CODE_ALPHABET, inviteShortCodePath, isPersonalSpaceCode, normalizeInviteShortCode, type ResolveInviteShortCodeResponse } from '@enterprise-platform/contracts-connect';
import type { Pool, PoolClient } from 'pg';
import type { ConnectSecrets } from './connect-secrets.js';

type Queryable = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;

/**
 * MÃ MỜI GÕ TAY (mẫu màn 1 "Nhập mã mời: ABC-7K2Q"): mỗi lời mời tạo qua `store.insertInvitation` có thêm một mã 7 ký tự (bảng chữ bỏ 0/O, 1/I), mở được đúng lời mời
 * đó như mã dài. Mã được DẪN XUẤT từ băm mã dài bằng khoá bí mật của máy chủ (HMAC), nên:
 *  - không lưu mã rõ ở đâu cả (DB doanh nghiệp giữ `short_code_hash`, DB nền tảng giữ chỉ mục `invite_short_codes` để tra mã → doanh nghiệp);
 *  - ai đang có link dài (trang mời, màn QR công ty) thì máy chủ dựng lại được mã ngắn để hiện, không cần lưu.
 * Không gian mã ~3,4 × 10^10 nên mã ngắn CHỈ an toàn nhờ giới hạn tốc độ: mọi chỗ nhận mã ngắn (tra mã, trang mời, vào nhanh, đăng ký, liên kết) dùng
 * {@link SHORT_CODE_LOOKUP_LIMITS} theo IP và theo doanh nghiệp, sai thì 404 chung.
 */

/** Số lần thử dẫn xuất khi trùng mã ở chỉ mục nền tảng (xác suất trùng cực nhỏ). */
export const INVITE_SHORT_CODE_ATTEMPTS = 4;
/** Giới hạn tra mã ngắn: mỗi IP 20 lần / 15 phút, mỗi doanh nghiệp 300 lần / giờ (dò mã của một doanh nghiệp từ nhiều IP). */
export const SHORT_CODE_LOOKUP_LIMITS = { perIp: 20, ipWindowSeconds: 15 * 60, perTenant: 300, tenantWindowSeconds: 3600 } as const;

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

/** Băm lưu trữ của mã ngắn (dạng chuẩn `ABC-7K2Q`): trùng cách các nơi khác băm mã lời mời (`sha256(mã)`), nên mã ngắn dùng được ở mọi chỗ nhận mã mời. */
export const inviteShortCodeHash = (code: string): string => sha256(code);

/** Mã ngắn thứ `attempt` của lời mời có băm mã dài `codeHash`. 256 chia hết cho 32 nên mỗi ký tự phân bố đều. */
export function deriveInviteShortCode(secrets: Pick<ConnectSecrets, 'hmac'>, codeHash: string, attempt: number): string {
  const bytes = Buffer.from(secrets.hmac('invite-short-code', `${codeHash}:${attempt}`), 'hex');
  let raw = '';
  for (let i = 0; i < 7; i += 1) raw += CONNECT_INVITE_SHORT_CODE_ALPHABET[bytes[i] % CONNECT_INVITE_SHORT_CODE_ALPHABET.length];
  return `${raw.slice(0, 3)}-${raw.slice(3)}`;
}

/** Chuỗi khách gõ/dán có phải mã ngắn không (dạng chuẩn), để áp giới hạn tốc độ riêng. */
export function asInviteShortCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  // Mã dài (24 byte base64url) không bao giờ ngắn như vậy.
  if (trimmed.length > 9) return null;
  return normalizeInviteShortCode(trimmed);
}

export interface InviteShortCodeInput {
  readonly tenantId: string;
  readonly invitationId: string;
  readonly codeHash: string;
  readonly kind: 'tenant' | 'group' | 'colleague' | 'personal_group' | 'friend';
  readonly shared: boolean;
  readonly expiresAt: Date;
}

/** Nơi cấp và dựng lại mã ngắn (hiện thực thật: {@link PlatformInviteShortCodes}). */
export interface InviteShortCodeIssuer {
  issue(input: InviteShortCodeInput): Promise<string | null>;
  /** Mã ngắn của lời mời có băm mã dài `codeHash` và băm mã ngắn đã lưu `shortCodeHash`; null khi không khớp. */
  recover(codeHash: string, shortCodeHash: string | null | undefined): string | null;
}

let issuer: InviteShortCodeIssuer | null = null;

/**
 * Đăng ký nơi cấp mã ngắn cho `store.insertInvitation` (module Connect gọi lúc dựng). Chưa đăng ký (kiểm thử cũ, công cụ dòng lệnh) thì lời mời không có mã ngắn.
 * Dùng biến của module vì mọi đường tạo lời mời (nhân viên, CRM, khách mời đồng nghiệp…) đều đi qua `insertInvitation` chỉ có DB doanh nghiệp trong tay.
 */
export function setInviteShortCodeIssuer(next: InviteShortCodeIssuer | null): void {
  issuer = next;
}

export function currentInviteShortCodeIssuer(): InviteShortCodeIssuer | null {
  return issuer;
}

const isMissingTable = (error: unknown): boolean => typeof error === 'object' && error !== null && (error as { code?: string }).code === '42P01';

export interface ShortCodeRow {
  readonly tenant_id: string;
  readonly invitation_id: string;
  readonly kind: string;
  readonly path_kind: 'moi' | 'chung' | 'nhom';
}

/** Chỉ mục mã ngắn ở DB nền tảng (bảng `connect_platform_schema.invite_short_codes`, migration platform 0036). */
export class PlatformInviteShortCodes implements InviteShortCodeIssuer {
  constructor(
    private readonly pool: Queryable,
    private readonly secrets: Pick<ConnectSecrets, 'hmac'>,
  ) {}

  async issue(input: InviteShortCodeInput): Promise<string | null> {
    const pathKind = input.kind === 'group' ? 'nhom' : input.shared ? 'chung' : 'moi';
    for (let attempt = 0; attempt < INVITE_SHORT_CODE_ATTEMPTS; attempt += 1) {
      const code = deriveInviteShortCode(this.secrets, input.codeHash, attempt);
      const hash = inviteShortCodeHash(code);
      try {
        const inserted = await this.pool.query(
          `INSERT INTO connect_platform_schema.invite_short_codes (code_hash, tenant_id, invitation_id, kind, path_kind, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (code_hash) DO NOTHING`,
          [hash, input.tenantId, input.invitationId, input.kind, pathKind, input.expiresAt],
        );
        if ((inserted.rowCount ?? 0) === 1) return code;
        // Trùng: mã đã thuộc ĐÚNG lời mời này (gọi lại) thì dùng tiếp; thuộc lời mời khác thì thử mã kế.
        const same = await this.pool.query(`SELECT 1 FROM connect_platform_schema.invite_short_codes WHERE code_hash = $1 AND tenant_id = $2 AND invitation_id = $3`, [hash, input.tenantId, input.invitationId]);
        if ((same.rowCount ?? 0) > 0) return code;
      } catch (error) {
        // DB nền tảng chưa chạy 0036: lời mời vẫn tạo được, chỉ không có mã ngắn.
        if (isMissingTable(error)) return null;
        throw error;
      }
    }
    return null;
  }

  recover(codeHash: string, shortCodeHash: string | null | undefined): string | null {
    if (!shortCodeHash) return null;
    for (let attempt = 0; attempt < INVITE_SHORT_CODE_ATTEMPTS; attempt += 1) {
      const code = deriveInviteShortCode(this.secrets, codeHash, attempt);
      if (inviteShortCodeHash(code) === shortCodeHash.trim()) return code;
    }
    return null;
  }

  /**
   * Mã (dạng chuẩn) → doanh nghiệp + lời mời, chưa hết hạn ở chỉ mục. Đối chiếu thật (hết hạn, thu hồi, hết lượt) do bên gọi làm ở DB doanh nghiệp.
   * Link cá nhân (`moi`) bỏ qua hạn ở chỉ mục: hạn thật nằm ở DB doanh nghiệp, nơi migration core 0083 mở lại lời mời chưa dùng (không hết hạn) mà chỉ mục không biết.
   */
  async lookup(code: string): Promise<ShortCodeRow | null> {
    try {
      const result = await this.pool.query<ShortCodeRow>(
        `SELECT tenant_id::text AS tenant_id, invitation_id::text AS invitation_id, kind, path_kind FROM connect_platform_schema.invite_short_codes
          WHERE code_hash = $1 AND (expires_at > now() OR (kind = 'tenant' AND path_kind = 'moi'))`,
        [inviteShortCodeHash(code)],
      );
      return result.rows[0] ?? null;
    } catch (error) {
      if (isMissingTable(error)) return null;
      throw error;
    }
  }
}

/**
 * Áp giới hạn tra mã ngắn khi mã khách đưa (link `/<mã-dn>/moi/<mã>`, ô "Nhập mã mời") là mã ngắn: theo IP và theo doanh nghiệp. Mã dài không bị giới hạn thêm.
 * `limiter` là `ConnectOtpService` (throttle dùng chung Valkey, ném 429).
 */
export async function limitShortCodeUse(
  limiter: { throttle(key: string, limit: number, windowSeconds: number): Promise<void>; hashIp(ip: string): string },
  code: unknown,
  ip: string,
  tenantId: string | null,
): Promise<void> {
  if (!asInviteShortCode(code)) return;
  await limiter.throttle(`invite-code:ip:${limiter.hashIp(ip)}`, SHORT_CODE_LOOKUP_LIMITS.perIp, SHORT_CODE_LOOKUP_LIMITS.ipWindowSeconds);
  if (tenantId) await limiter.throttle(`invite-code:tenant:${tenantId}`, SHORT_CODE_LOOKUP_LIMITS.perTenant, SHORT_CODE_LOOKUP_LIMITS.tenantWindowSeconds);
}

/** Phản hồi `invite-code/resolve` từ dòng chỉ mục (đường dẫn dùng chính mã ngắn: cổng khách và app mở như link mời thường). */
export function resolvedShortCode(tenantCode: string, row: ShortCodeRow, code: string): ResolveInviteShortCodeResponse {
  const found: ResolveInviteShortCodeResponse['kind'] = (['tenant', 'group', 'colleague', 'personal_group', 'friend'] as const).find((k) => k === row.kind) ?? 'tenant';
  // Vùng Cá nhân (phần W7) lưu nhóm cá nhân như nhóm thường ('group') trong DB của nó; app nhận ra bằng `kind` này hoặc `tenantCode` = 'ca-nhan'.
  const kind: ResolveInviteShortCodeResponse['kind'] = isPersonalSpaceCode(tenantCode) && found === 'group' ? 'personal_group' : found;
  return { tenantCode, kind, path: inviteShortCodePath(tenantCode, row.path_kind, code) };
}
