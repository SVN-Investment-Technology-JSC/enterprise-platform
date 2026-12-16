import type { FcmPlatform } from '@enterprise-platform/contracts-chat';
import type { ChatDb } from './chat.store.js';

/** Mỗi người tối đa ngần này thiết bị nhận FCM; đăng ký mới hơn đẩy thiết bị cũ nhất ra. */
export const MAX_FCM_TOKENS_PER_USER = 10;
/** Gửi lỗi tạm thời liên tiếp ngần này lần thì coi token là hỏng và xoá. */
export const MAX_FCM_FAILURES = 20;

export interface FcmDeviceTokenRecord {
  readonly id: string;
  readonly userId: string;
  readonly token: string;
  readonly platform: FcmPlatform;
  /** Token VoIP (PushKit) của thiết bị iOS; có thì cuộc gọi đến được đẩy qua APNs VoIP. */
  readonly voipToken?: string;
  readonly apnsSandbox?: boolean;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const readyPools = new WeakSet<ChatDb>();

function isUuid(value: string | null | undefined): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

export async function fcmTableReady(db: ChatDb): Promise<boolean> {
  if (readyPools.has(db)) return true;
  const result = await db.query<{ relation: string | null }>(
    `SELECT to_regclass('core_schema.fcm_device_tokens')::text AS relation`,
  );
  const ready = Boolean(result.rows[0]?.relation);
  if (ready) readyPools.add(db);
  return ready;
}

const appVersionReadyPools = new WeakSet<ChatDb>();

/** DB tenant đã chạy migration core 0065 (cột `app_version`, `app_build`) chưa; có rồi thì nhớ, chưa thì hỏi lại lần sau. */
export async function fcmAppVersionReady(db: ChatDb): Promise<boolean> {
  if (appVersionReadyPools.has(db)) return true;
  const result = await db.query<{ ready: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'core_schema' AND table_name = 'fcm_device_tokens' AND column_name = 'app_build'
     ) AS ready`,
  );
  const ready = result.rows[0]?.ready === true;
  if (ready) appVersionReadyPools.add(db);
  return ready;
}

/**
 * Lưu FCM token của thiết bị cho người đang đăng nhập.
 * - Nếu cùng `deviceId` trên cùng người dùng vừa đổi token mới, dọn bản ghi token cũ của thiết bị đó.
 * - Nếu token từng thuộc người khác trên cùng máy (đăng nhập tài khoản mới), chuyển chủ sang người mới.
 */
export async function saveFcmDeviceToken(
  db: ChatDb,
  input: {
    readonly userId: string;
    readonly sessionId: string | null;
    readonly token: string;
    readonly platform: FcmPlatform;
    readonly deviceId: string | null;
    readonly userAgent: string | null;
    readonly voipToken?: string | null;
    readonly apnsSandbox?: boolean;
    /** Phiên bản app (migration core 0065); thiếu thì giữ giá trị đã lưu. */
    readonly appVersion?: string | null;
    readonly appBuild?: number | null;
  },
): Promise<void> {
  if (input.deviceId) {
    await db.query(
      `DELETE FROM core_schema.fcm_device_tokens
        WHERE user_id = $1 AND platform = $2 AND device_id = $3 AND token <> $4`,
      [input.userId, input.platform, input.deviceId, input.token],
    );
  }
  const voipToken = input.voipToken ?? null;
  // Một token VoIP chỉ thuộc một dòng: đăng nhập tài khoản khác trên cùng máy / đổi token FCM thì bỏ token VoIP cũ ở dòng khác.
  if (voipToken) {
    await db.query(
      `UPDATE core_schema.fcm_device_tokens SET voip_token = NULL WHERE voip_token = $1 AND token <> $2`,
      [voipToken, input.token],
    );
  }
  await db.query(
    `INSERT INTO core_schema.fcm_device_tokens (user_id, session_id, token, platform, device_id, user_agent, voip_token, apns_sandbox)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (token) DO UPDATE
       SET user_id = EXCLUDED.user_id,
           session_id = EXCLUDED.session_id,
           platform = EXCLUDED.platform,
           device_id = EXCLUDED.device_id,
           user_agent = EXCLUDED.user_agent,
           -- App cũ không gửi token VoIP thì giữ token đã có; có gửi thì thay.
           voip_token = COALESCE(EXCLUDED.voip_token, core_schema.fcm_device_tokens.voip_token),
           apns_sandbox = CASE WHEN EXCLUDED.voip_token IS NULL THEN core_schema.fcm_device_tokens.apns_sandbox ELSE EXCLUDED.apns_sandbox END,
           updated_at = now(),
           failure_count = 0`,
    [input.userId, input.sessionId, input.token, input.platform, input.deviceId, input.userAgent, voipToken, input.apnsSandbox === true],
  );
  // Phiên bản app: chỉ ghi khi app gửi lên và DB tenant đã có cột (0065); app cũ không gửi thì giữ giá trị cũ.
  const appVersion = input.appVersion ?? null;
  const appBuild = input.appBuild ?? null;
  if ((appVersion !== null || appBuild !== null) && (await fcmAppVersionReady(db))) {
    await db.query(
      `UPDATE core_schema.fcm_device_tokens
          SET app_version = COALESCE($2, app_version), app_build = COALESCE($3, app_build)
        WHERE token = $1`,
      [input.token, appVersion, appBuild],
    );
  }
  await db.query(
    `DELETE FROM core_schema.fcm_device_tokens
      WHERE user_id = $1 AND id NOT IN (
        SELECT id FROM core_schema.fcm_device_tokens WHERE user_id = $1 ORDER BY updated_at DESC LIMIT $2)`,
    [input.userId, MAX_FCM_TOKENS_PER_USER],
  );
}

/**
 * Xoá FCM token của chính người đang đăng nhập:
 * ưu tiên theo `token`, không có thì theo `deviceId`, bỏ trống cả hai thì xoá theo `sessionId` hiện tại.
 */
export async function deleteFcmDeviceToken(
  db: ChatDb,
  input: {
    readonly userId: string;
    readonly sessionId: string | null;
    readonly token?: string | null;
    readonly deviceId?: string | null;
  },
): Promise<number> {
  if (!isUuid(input.userId) || !(await fcmTableReady(db))) return 0;
  if (input.token) {
    const result = await db.query(
      `DELETE FROM core_schema.fcm_device_tokens WHERE user_id = $1 AND token = $2`,
      [input.userId, input.token],
    );
    return result.rowCount ?? 0;
  }
  if (input.deviceId) {
    const result = await db.query(
      `DELETE FROM core_schema.fcm_device_tokens WHERE user_id = $1 AND device_id = $2`,
      [input.userId, input.deviceId],
    );
    return result.rowCount ?? 0;
  }
  if (isUuid(input.sessionId)) {
    const result = await db.query(
      `DELETE FROM core_schema.fcm_device_tokens WHERE user_id = $1 AND session_id = $2`,
      [input.userId, input.sessionId],
    );
    return result.rowCount ?? 0;
  }
  return 0;
}

/** Dọn token khi phiên đăng nhập bị thu hồi (`identity.session.revoked`). */
export async function revokeFcmDeviceTokens(
  db: ChatDb,
  input: { readonly userId: string; readonly sessionId: string; readonly reason: string },
): Promise<number> {
  if (!isUuid(input.userId)) return 0;
  if (input.reason === 'user-deleted' || input.reason === 'user-disabled') {
    const result = await db.query(`DELETE FROM core_schema.fcm_device_tokens WHERE user_id = $1`, [input.userId]);
    return result.rowCount ?? 0;
  }
  if (!isUuid(input.sessionId)) return 0;
  const result = await db.query(
    `DELETE FROM core_schema.fcm_device_tokens WHERE user_id = $1 AND session_id = $2`,
    [input.userId, input.sessionId],
  );
  return result.rowCount ?? 0;
}

export async function countUserFcmTokens(db: ChatDb, userId: string): Promise<number> {
  if (!isUuid(userId) || !(await fcmTableReady(db))) return 0;
  const result = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM core_schema.fcm_device_tokens WHERE user_id = $1`,
    [userId],
  );
  return result.rows[0]?.total ?? 0;
}

/** Danh sách FCM token của những người nhận đang hoạt động. */
export async function fcmTokensOf(db: ChatDb, userIds: readonly string[]): Promise<FcmDeviceTokenRecord[]> {
  const validUserIds = userIds.filter(isUuid);
  if (validUserIds.length === 0) return [];
  const result = await db.query<{
    id: string;
    user_id: string;
    token: string;
    platform: FcmPlatform;
    voip_token?: string | null;
    apns_sandbox?: boolean | null;
  }>(
    `SELECT t.id, t.user_id, t.token, t.platform, t.voip_token, t.apns_sandbox
       FROM core_schema.fcm_device_tokens t
       JOIN core_schema.users u ON u.id = t.user_id AND u.status = 'active' AND u.is_active
      WHERE t.user_id = ANY($1::uuid[])`,
    [validUserIds],
  );
  return result.rows.map((row) => ({
    id: row.id,
    userId: row.user_id,
    token: row.token,
    platform: row.platform,
    ...(row.voip_token ? { voipToken: row.voip_token, apnsSandbox: row.apns_sandbox === true } : {}),
  }));
}

/** Token VoIP bị APNs báo hỏng (410, BadDeviceToken, Unregistered): bỏ token VoIP, giữ dòng và token FCM. */
export async function clearVoipTokens(db: ChatDb, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await db.query(`UPDATE core_schema.fcm_device_tokens SET voip_token = NULL, apns_sandbox = false WHERE id = ANY($1::uuid[])`, [ids]);
}

/** Lưu lại môi trường APNs đúng của token VoIP (sau khi gửi được ở máy chủ kia). */
export async function setApnsSandbox(db: ChatDb, ids: readonly string[], sandbox: boolean): Promise<void> {
  if (ids.length === 0) return;
  await db.query(`UPDATE core_schema.fcm_device_tokens SET apns_sandbox = $2 WHERE id = ANY($1::uuid[]) AND voip_token IS NOT NULL`, [ids, sandbox]);
}

export async function markFcmSent(db: ChatDb, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await db.query(
    `UPDATE core_schema.fcm_device_tokens SET last_success_at = now(), failure_count = 0 WHERE id = ANY($1::uuid[])`,
    [ids],
  );
}

export async function removeFcmTokens(db: ChatDb, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await db.query(`DELETE FROM core_schema.fcm_device_tokens WHERE id = ANY($1::uuid[])`, [ids]);
}

export async function markFcmFailed(db: ChatDb, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await db.query(
    `UPDATE core_schema.fcm_device_tokens SET failure_count = failure_count + 1 WHERE id = ANY($1::uuid[])`,
    [ids],
  );
  await db.query(
    `DELETE FROM core_schema.fcm_device_tokens WHERE id = ANY($1::uuid[]) AND failure_count >= $2`,
    [ids, MAX_FCM_FAILURES],
  );
}
