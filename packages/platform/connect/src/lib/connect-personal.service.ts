import { randomUUID } from 'node:crypto';
import {
  cleanDisplayName,
  CONNECT_PERSONAL_ERRORS,
  CONNECT_PERSONAL_SPACE_NAME,
  normalizePhone,
  type AcceptPersonalInviteBody,
  type AcceptPersonalInviteResponse,
  type AddFriendByPhoneBody,
  type AddFriendResponse,
  type ConnectDiaryComment,
  type ConnectDiaryPage,
  type ConnectDiaryPost,
  type ConnectDiaryVisibility,
  type ConnectFriendInviteLink,
  type ConnectFriendRequestView,
  type ConnectFriendVia,
  type ConnectPersonalChatItem,
  type ConnectPersonalEventItem,
  type ConnectPersonalFriend,
  type ConnectPersonalFriendsResponse,
  type ConnectPersonalHome,
  type ConnectPersonalInvitePreview,
  type ConnectPersonalPerson,
  type ConnectPersonalSessionResponse,
  type ConnectPersonalSpaceAdmin,
  type ConnectPersonalSpaceSettings,
  type ConnectConversationView,
  type CreateDiaryPostBody,
  type CreateFriendInviteBody,
  type CreatePersonalGroupBody,
  type InitiateDiaryMediaBody,
  type InitiateDiaryMediaResponse,
  type UpdateDiaryPostBody,
} from '@enterprise-platform/contracts-connect';
import { BadRequestException, ConflictException, ForbiddenException, GoneException, HttpException, HttpStatus, Logger, NotFoundException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import type { AccountRow, ConnectAccountStore } from './connect-account-store.js';
import { privacyOf } from './connect-account-store.js';
import type { ConnectAuthService, IdentityPrincipal, IssuedSession } from './connect-auth.service.js';
import type { ConnectChat, Viewer } from './connect-chat.service.js';
import type { ConnectDatabases, CustomerPrincipal } from './connect-deps.js';
import { writeChanged, writeNotice } from './connect-events.js';
import type { ConnectStorage } from './connect-files.js';
import { eventViews, GroupEventStore, type GroupEventRow } from './connect-group-events.js';
import { asInviteShortCode } from './connect-invite-codes.js';
import { afterMembersAdded, inviterNames, inviterOfInvitation, schemaReady } from './connect-invite-trace.js';
import { requireUuid } from './connect-messaging.js';
import type { OtpRequestContext } from './connect-otp.service.js';
import { clientIp } from './connect-otp.service.js';
import type { ConnectPlatformStore, TenantRef } from './connect-platform-store.js';
import {
  clampInt,
  diaryBodyOf,
  diaryCommentOf,
  DiaryInputError,
  diaryVisibilityOf,
  friendRequestDecision,
  isDiaryImageType,
  pairOf,
  PERSONAL_DIRECT_GROUP_SETTINGS,
  personalFriendInvitePath,
  relayPurgeDue,
} from './connect-personal-logic.js';
import { patchPersonalSettings, type PersonalSpaceRegistry } from './connect-personal-space.js';
import type { RateStore } from './connect-rate-limiter.js';
import * as store from './connect-store.js';
import { randomToken, sha256 } from './connect-store.js';
import type { CustomerTokens } from './customer-tokens.js';

type Queryable = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;

const iso = (value: unknown): string | null => (value ? new Date(value as string).toISOString() : null);
const personalError = (status: HttpStatus, code: string, message: string) => new HttpException({ statusCode: status, code, message }, status);
const NOT_FINDABLE = 'Không tìm thấy tài khoản nhận lời mời kết bạn bằng số này.';
const INVITE_GONE = 'Lời mời không còn hiệu lực.';
/** URL tải ký sẵn của tệp sống ~5 phút: chỉ xoá tệp chuyển tạm khi lần tải cuối đã qua chừng này. */
const RELAY_DOWNLOAD_GRACE_MS = 15 * 60_000;
const DIARY_PAGE = 20;
const SWEEP_EVERY_MS = 30 * 60_000;

/** Giới hạn tốc độ thao tác của vùng cá nhân (theo tài khoản cá nhân; Valkey chung như mọi giới hạn khác của Connect). */
export const PERSONAL_LIMITS = {
  'friend-request': { limit: 30, windowSeconds: 3600 },
  'friend-link': { limit: 30, windowSeconds: 3600 },
  'group-create': { limit: 20, windowSeconds: 3600 },
  'diary-post': { limit: 30, windowSeconds: 3600 },
  'diary-media': { limit: 120, windowSeconds: 3600 },
  'diary-react': { limit: 300, windowSeconds: 3600 },
  'diary-comment': { limit: 120, windowSeconds: 3600 },
  accept: { limit: 30, windowSeconds: 3600 },
  block: { limit: 60, windowSeconds: 3600 },
} as const;
export type PersonalAction = keyof typeof PERSONAL_LIMITS;

interface PostRow {
  readonly id: string;
  readonly author_id: string;
  readonly body: string;
  readonly visibility: ConnectDiaryVisibility;
  readonly created_at: Date;
  readonly updated_at: Date | null;
  readonly like_count: number;
  readonly liked: boolean;
  readonly comment_count: number;
}

/**
 * VÙNG "CÁ NHÂN" của khách (phần W7, docs/svn-connect-mau/w7-ca-nhan.md): dữ liệu ở DB của tenant hệ thống ẩn (không doanh nghiệp nào, không nhân viên ERP nào).
 * Mỗi tài khoản dùng chung có MỘT tài khoản khách trong DB đó (tạo khi dùng lần đầu, `personal_accounts`), nên toàn bộ lõi chat (tin, tệp, đã đọc, cảm xúc, ghim,
 * nhóm, link nhóm có truy vết, cây người mời, sự kiện) dùng lại nguyên vẹn với thẻ của vùng này. Lớp này thêm: phiên cá nhân, bạn bè (số điện thoại / QR / link),
 * chat 1-1 giữa bạn bè (nhóm 2 người), nhóm cá nhân, lịch cá nhân, nhật ký, tệp "chỉ lưu điện thoại", xoá dữ liệu khi xoá tài khoản.
 */
export class ConnectPersonal {
  private readonly logger = new Logger('ConnectPersonal');
  private readonly events = new GroupEventStore();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly databases: ConnectDatabases,
    private readonly platformPool: Queryable,
    private readonly platform: Pick<ConnectPlatformStore, 'tenantById' | 'identitySessionPlatform'>,
    private readonly accounts: Pick<ConnectAccountStore, 'byId' | 'byPhone'>,
    private readonly registry: PersonalSpaceRegistry,
    private readonly auth: Pick<ConnectAuthService, 'issueForAccount' | 'joinGroup'>,
    private readonly chat: Pick<ConnectChat, 'conversationViews'>,
    private readonly storage: ConnectStorage,
    private readonly tokens: Pick<CustomerTokens, 'issue'>,
    private readonly rates: RateStore | null = null,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /* ===================================== Vùng & cấu hình ===================================== */

  /** Tenant của vùng cá nhân + cấu hình. Chưa dựng → 503 `personal_not_ready`; Super admin tắt → 404 `personal_disabled`. */
  async space(): Promise<{ tenant: TenantRef; settings: ConnectPersonalSpaceSettings }> {
    const info = await this.registry.info();
    if (!info.tenantId) throw personalError(HttpStatus.SERVICE_UNAVAILABLE, CONNECT_PERSONAL_ERRORS.notProvisioned, 'Vùng Cá nhân chưa sẵn sàng. Vui lòng thử lại sau.');
    if (!info.settings.enabled) throw personalError(HttpStatus.NOT_FOUND, CONNECT_PERSONAL_ERRORS.disabled, 'Vùng Cá nhân đang tạm đóng.');
    const tenant = await this.platform.tenantById(info.tenantId);
    if (!tenant) throw personalError(HttpStatus.SERVICE_UNAVAILABLE, CONNECT_PERSONAL_ERRORS.notProvisioned, 'Vùng Cá nhân chưa sẵn sàng. Vui lòng thử lại sau.');
    return { tenant, settings: info.settings };
  }

  /** Thẻ phải là thẻ CỦA VÙNG CÁ NHÂN (thẻ doanh nghiệp vào route cá nhân → 403 `personal_wrong_space`). */
  async assertPersonal(principal: CustomerPrincipal): Promise<ConnectPersonalSpaceSettings> {
    const info = await this.registry.info();
    if (!info.tenantId || info.tenantId !== principal.tenantId.toLowerCase()) {
      throw personalError(HttpStatus.FORBIDDEN, CONNECT_PERSONAL_ERRORS.wrongSpace, 'Thẻ này không dùng được cho vùng Cá nhân.');
    }
    if (!info.settings.enabled) throw personalError(HttpStatus.NOT_FOUND, CONNECT_PERSONAL_ERRORS.disabled, 'Vùng Cá nhân đang tạm đóng.');
    return info.settings;
  }

  async limit(action: PersonalAction, accountId: string): Promise<void> {
    if (!this.rates) return;
    const rule = PERSONAL_LIMITS[action];
    const hit = await this.rates.hit(`personal:${action}:${accountId.toLowerCase()}`, rule.windowSeconds);
    if (hit.count > rule.limit) {
      throw new HttpException({ statusCode: 429, code: 'RATE_LIMITED', message: 'Bạn thao tác quá nhanh. Vui lòng thử lại sau ít phút.', retryAfterSeconds: hit.ttlSeconds }, HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  async adminView(): Promise<ConnectPersonalSpaceAdmin> {
    const info = await this.registry.info();
    let count = 0;
    try {
      count = (await this.platformPool.query<{ n: number }>(`SELECT count(*)::int AS n FROM connect_platform_schema.personal_accounts WHERE purged_at IS NULL`)).rows[0]?.n ?? 0;
    } catch {
      count = 0;
    }
    return { provisioned: info.tenantId !== null, settings: info.settings, accounts: count, updatedAt: iso(info.updatedAt) };
  }

  async saveAdmin(patch: unknown, adminId: string): Promise<ConnectPersonalSpaceAdmin> {
    const { settings, problem } = patchPersonalSettings((await this.registry.info()).settings, patch);
    if (problem) throw new BadRequestException(problem);
    await this.registry.saveSettings(settings, adminId);
    return this.adminView();
  }

  /* ===================================== Tài khoản cá nhân & phiên ===================================== */

  private async activeRow(identityId: string): Promise<AccountRow> {
    const row = await this.accounts.byId(identityId);
    if (!row || row.status !== 'active' || row.deleted_at) throw new UnauthorizedException('Phiên đã hết hạn. Vui lòng đăng nhập lại.');
    return row;
  }

  /**
   * Tài khoản khách của tài khoản dùng chung `row` trong DB vùng cá nhân (tạo nếu chưa có; tên đồng bộ theo tài khoản). `enable` = chính người đó đang dùng Cá nhân
   * (ghi `personal_enabled_at`); người được mời kết bạn khi chưa dùng thì chỉ tạo chỗ, không bật. Đã xoá dữ liệu (tài khoản bị xoá) → 401.
   */
  async ensureAccount(row: AccountRow, tenantId: string, enable: boolean): Promise<string> {
    let link = (await this.platformPool.query<{ customer_account_id: string; purged_at: Date | null }>(
      `SELECT customer_account_id::text AS customer_account_id, purged_at FROM connect_platform_schema.personal_accounts WHERE identity_id = $1`,
      [row.id],
    )).rows[0];
    if (!link) {
      const inserted = await this.platformPool.query<{ customer_account_id: string; purged_at: Date | null }>(
        `INSERT INTO connect_platform_schema.personal_accounts (identity_id, customer_account_id) VALUES ($1, $2) ON CONFLICT (identity_id) DO NOTHING
         RETURNING customer_account_id::text AS customer_account_id, purged_at`,
        [row.id, randomUUID()],
      );
      link = inserted.rows[0] ?? (await this.platformPool.query<{ customer_account_id: string; purged_at: Date | null }>(
        `SELECT customer_account_id::text AS customer_account_id, purged_at FROM connect_platform_schema.personal_accounts WHERE identity_id = $1`,
        [row.id],
      )).rows[0];
    }
    if (!link || link.purged_at) throw new UnauthorizedException('Tài khoản không còn hoạt động.');
    const name = cleanDisplayName(row.display_name) || 'Bạn';
    const db = await this.databases.pool(tenantId);
    await db.query(
      `INSERT INTO connect_schema.customer_accounts (id, tenant_id, display_name, identity_id, verification, joined_at)
       VALUES ($1, $2, $3, $4, 'verified', now())
       ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name, updated_at = now()
        WHERE connect_schema.customer_accounts.display_name IS DISTINCT FROM EXCLUDED.display_name AND connect_schema.customer_accounts.status = 'active'`,
      [link.customer_account_id, tenantId, name, row.id],
    );
    if (enable) await this.platformPool.query(`UPDATE connect_platform_schema.connect_identities SET personal_enabled_at = coalesce(personal_enabled_at, now()) WHERE id = $1`, [row.id]);
    return link.customer_account_id.toLowerCase();
  }

  /**
   * POST `personal/session` (thẻ TÀI KHOẢN): thẻ của vùng cá nhân, con của phiên tài khoản (đăng xuất / đổi mật khẩu thu hồi theo). Web: dùng lại phiên cá nhân đang
   * sống của cùng phiên tài khoản (chỉ ký thẻ truy cập mới, không sinh dòng phiên mỗi lần làm mới). App: phiên mới kèm `refreshToken`.
   */
  async session(identity: IdentityPrincipal, context: OtpRequestContext, app: boolean): Promise<ConnectPersonalSessionResponse> {
    const { tenant, settings } = await this.space();
    const row = await this.activeRow(identity.identityId);
    const accountId = await this.ensureAccount(row, tenant.id, true);
    const picked = {
      relayTtlDays: settings.relayTtlDays, relayFileMaxMb: settings.relayFileMaxMb, diaryMaxImages: settings.diaryMaxImages, diaryImageMaxMb: settings.diaryImageMaxMb, groupMaxMembers: settings.groupMaxMembers,
      callsEnabled: settings.callsEnabled, callMax: settings.callMax,
    };
    const db = await this.databases.pool(tenant.id);
    if (!app) {
      const live = (await db.query<{ id: string }>(
        `SELECT id::text AS id FROM connect_schema.customer_sessions WHERE account_id = $1 AND identity_session_id = $2 AND revoked_at IS NULL AND expires_at > now() AND platform = 'web'
          ORDER BY created_at DESC LIMIT 1`,
        [accountId, identity.sessionId],
      )).rows[0];
      if (live) {
        const { token, claims } = this.tokens.issue({ tenantId: tenant.id, accountId, sessionId: live.id });
        await db.query(`UPDATE connect_schema.customer_sessions SET last_used_at = now() WHERE id = $1`, [live.id]);
        return {
          profile: { id: accountId, verification: 'verified', displayName: cleanDisplayName(row.display_name) || 'Bạn', tenantCode: tenant.slug, tenantName: CONNECT_PERSONAL_SPACE_NAME, logoUrl: null, phoneMasked: '' },
          csrfToken: randomToken(24), accessExpiresAt: new Date(claims.expiresAt).toISOString(), joinedConversationId: null, accessToken: token, settings: picked,
        };
      }
    }
    const issued = await this.issue(tenant, accountId, identity.sessionId, context);
    return { ...issued.response, profile: { ...issued.response.profile, tenantName: CONNECT_PERSONAL_SPACE_NAME }, accessToken: issued.accessToken, ...(app ? { refreshToken: issued.refreshToken } : {}), settings: picked };
  }

  private async issue(tenant: TenantRef, accountId: string, accountSessionId: string, context: OtpRequestContext): Promise<IssuedSession> {
    const raw = await this.platform.identitySessionPlatform(accountSessionId);
    const platformName = raw === 'android' || raw === 'ios' ? raw : 'web';
    return this.auth.issueForAccount(tenant, accountId, context, accountSessionId, { platform: platformName, source: 'account', action: 'personal.session', detail: {} });
  }

  /** Thu hồi phiên cá nhân sinh từ các phiên tài khoản này (đăng xuất, đổi mật khẩu, thu hồi máy) — W0 gọi trong `revokeTree`. */
  async revokeForAccountSessions(identityId: string, accountSessionIds: readonly string[]): Promise<void> {
    const info = await this.registry.info();
    if (!info.tenantId || accountSessionIds.length === 0) return;
    const link = (await this.platformPool.query<{ id: string }>(`SELECT customer_account_id::text AS id FROM connect_platform_schema.personal_accounts WHERE identity_id = $1`, [identityId])).rows[0];
    if (!link) return;
    await this.databases.transaction(info.tenantId, async (db) => {
      for (const id of accountSessionIds) await store.revokeSessionsOfIdentitySession(db, id);
    });
  }

  /* ===================================== Người (tên + ảnh) ===================================== */

  /** Tên và ảnh của các tài khoản cá nhân: tên ở DB vùng cá nhân, ảnh của tài khoản dùng chung (URL ký 1 giờ). KHÔNG trả số điện thoại. */
  private async people(db: Queryable, ids: readonly string[]): Promise<Map<string, ConnectPersonalPerson>> {
    const unique = [...new Set(ids.map((id) => id.toLowerCase()))];
    if (unique.length === 0) return new Map();
    const rows = (await db.query<{ id: string; display_name: string; identity_id: string | null; status: string }>(
      `SELECT id::text AS id, display_name, identity_id::text AS identity_id, status FROM connect_schema.customer_accounts WHERE id = ANY($1::uuid[])`,
      [unique],
    )).rows;
    const identities = rows.map((r) => r.identity_id).filter((id): id is string => Boolean(id));
    const avatars = new Map<string, string>();
    if (identities.length > 0) {
      for (const r of (await this.platformPool.query<{ id: string; avatar_key: string | null }>(
        `SELECT id::text AS id, avatar_key FROM connect_platform_schema.connect_identities WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`,
        [identities],
      ).catch(() => ({ rows: [] as Array<{ id: string; avatar_key: string | null }> }))).rows) {
        if (r.avatar_key) avatars.set(r.id.toLowerCase(), r.avatar_key);
      }
    }
    const out = new Map<string, ConnectPersonalPerson>();
    for (const r of rows) {
      const key = r.identity_id ? avatars.get(r.identity_id.toLowerCase()) : undefined;
      const avatarUrl = key && r.status === 'active' ? await this.storage.createDownloadUrl(key, 3600, { inline: true }).catch(() => null) : null;
      out.set(r.id.toLowerCase(), { id: r.id.toLowerCase(), displayName: r.status === 'active' ? r.display_name : 'Tài khoản đã xoá', avatarUrl });
    }
    return out;
  }

  private static person(map: Map<string, ConnectPersonalPerson>, id: string): ConnectPersonalPerson {
    return map.get(id.toLowerCase()) ?? { id: id.toLowerCase(), displayName: 'Người dùng', avatarUrl: null };
  }

  /* ===================================== Trang chính (màn 19) ===================================== */

  async home(p: CustomerPrincipal): Promise<ConnectPersonalHome> {
    const settings = await this.assertPersonal(p);
    const db = await this.databases.pool(p.tenantId);
    const me = p.accountId.toLowerCase();
    const rows = await store.customerConversations(db, me);
    const viewer: Viewer = { type: 'customer', id: me, name: p.displayName };
    const views = new Map((await this.chat.conversationViews(p.tenantId, viewer, rows.map((r) => r.id))).map((v) => [v.id, v] as [string, ConnectConversationView]));
    const directs = new Map((await db.query<{ conversation_id: string; friend_id: string }>(
      `SELECT conversation_id::text AS conversation_id, (CASE WHEN low_id = $1 THEN high_id ELSE low_id END)::text AS friend_id FROM connect_schema.personal_direct_chats WHERE low_id = $1 OR high_id = $1`,
      [me],
    )).rows.map((r) => [r.conversation_id, r.friend_id.toLowerCase()]));
    const people = await this.people(db, [me, ...directs.values()]);
    const groupIds = rows.filter((r) => !directs.has(r.id)).map((r) => r.id);
    const upcoming = new Map<string, { title: string; date: string; icon: string }>();
    if (groupIds.length > 0 && (await schemaReady(db, 'group_events'))) {
      for (const r of (await db.query<{ conversation_id: string; title: string; event_date: string; type: string }>(
        `SELECT DISTINCT ON (conversation_id) conversation_id::text AS conversation_id, title, to_char(event_date, 'YYYY-MM-DD') AS event_date, type
           FROM connect_schema.group_events WHERE conversation_id = ANY($1::uuid[]) AND cancelled_at IS NULL AND next_at IS NOT NULL AND next_at > now()
          ORDER BY conversation_id, next_at`,
        [groupIds],
      )).rows) {
        upcoming.set(r.conversation_id, { title: r.title, date: r.event_date, icon: r.type === 'birthday' ? 'cake' : 'party-popper' });
      }
    }
    const chats: ConnectPersonalChatItem[] = [];
    for (const row of rows) {
      const view = views.get(row.id);
      if (!view) continue;
      const friendId = directs.get(row.id) ?? null;
      const friend = friendId ? ConnectPersonal.person(people, friendId) : null;
      chats.push({
        conversationId: row.id, kind: friendId ? 'friend' : 'group', title: friend ? friend.displayName : (row.title ?? 'Nhóm'), memberCount: view.memberCount, friendId,
        avatarUrl: friend?.avatarUrl ?? null, lastMessagePreview: row.last_message_preview ?? null, lastMessageAt: iso(row.last_message_at), unread: view.unreadCount,
        upcomingEvent: upcoming.get(row.id) ?? null, readOnly: Boolean(row.dissolved_at),
      });
    }
    const counts = (await db.query<{ incoming: number; friends: number }>(
      `SELECT (SELECT count(*)::int FROM connect_schema.personal_friend_requests WHERE to_id = $1 AND status = 'pending') AS incoming,
              (SELECT count(*)::int FROM connect_schema.personal_friends WHERE account_id = $1) AS friends`,
      [me],
    )).rows[0];
    return {
      me: ConnectPersonal.person(people, me), chats, unreadTotal: chats.reduce((sum, c) => sum + c.unread, 0), incomingRequests: counts?.incoming ?? 0, friendCount: counts?.friends ?? 0,
      relayTtlDays: settings.relayTtlDays,
    };
  }

  /* ===================================== Bạn bè ===================================== */

  private async areFriends(db: Queryable, a: string, b: string): Promise<boolean> {
    return ((await db.query(`SELECT 1 FROM connect_schema.personal_friends WHERE account_id = $1 AND friend_id = $2`, [a, b])).rowCount ?? 0) > 0;
  }

  private async blockedEither(db: Queryable, a: string, b: string): Promise<{ byMe: boolean; byThem: boolean }> {
    const rows = (await db.query<{ account_id: string }>(
      `SELECT account_id::text AS account_id FROM connect_schema.personal_blocks WHERE (account_id = $1 AND blocked_id = $2) OR (account_id = $2 AND blocked_id = $1)`,
      [a, b],
    )).rows.map((r) => r.account_id.toLowerCase());
    return { byMe: rows.includes(a.toLowerCase()), byThem: rows.includes(b.toLowerCase()) };
  }

  private async friendView(db: Queryable, me: string, friendId: string): Promise<ConnectPersonalFriend> {
    const people = await this.people(db, [friendId]);
    const { low, high } = pairOf(me, friendId);
    const row = (await db.query<{ since: Date; conversation_id: string | null }>(
      `SELECT f.since, d.conversation_id::text AS conversation_id FROM connect_schema.personal_friends f
         LEFT JOIN connect_schema.personal_direct_chats d ON d.low_id = $3 AND d.high_id = $4
        WHERE f.account_id = $1 AND f.friend_id = $2`,
      [me, friendId, low, high],
    )).rows[0];
    return { ...ConnectPersonal.person(people, friendId), since: iso(row?.since) ?? (this.now().toISOString()), conversationId: row?.conversation_id ?? null };
  }

  async friends(p: CustomerPrincipal): Promise<ConnectPersonalFriendsResponse> {
    await this.assertPersonal(p);
    const db = await this.databases.pool(p.tenantId);
    const me = p.accountId.toLowerCase();
    const friends = (await db.query<{ friend_id: string; since: Date; conversation_id: string | null }>(
      `SELECT f.friend_id::text AS friend_id, f.since, d.conversation_id::text AS conversation_id
         FROM connect_schema.personal_friends f JOIN connect_schema.customer_accounts a ON a.id = f.friend_id AND a.status = 'active'
         LEFT JOIN connect_schema.personal_direct_chats d ON d.low_id = LEAST(f.account_id, f.friend_id) AND d.high_id = GREATEST(f.account_id, f.friend_id)
        WHERE f.account_id = $1 ORDER BY a.display_name LIMIT 5000`,
      [me],
    )).rows;
    const requests = (await db.query<{ id: string; from_id: string; to_id: string; via: ConnectFriendVia; message: string | null; created_at: Date }>(
      `SELECT r.id::text AS id, r.from_id::text AS from_id, r.to_id::text AS to_id, r.via, r.message, r.created_at FROM connect_schema.personal_friend_requests r
         JOIN connect_schema.customer_accounts a ON a.id = CASE WHEN r.from_id = $1 THEN r.to_id ELSE r.from_id END AND a.status = 'active'
        WHERE r.status = 'pending' AND (r.from_id = $1 OR r.to_id = $1) ORDER BY r.created_at DESC LIMIT 500`,
      [me],
    )).rows;
    const blocked = (await db.query<{ blocked_id: string }>(`SELECT blocked_id::text AS blocked_id FROM connect_schema.personal_blocks WHERE account_id = $1 ORDER BY created_at DESC`, [me])).rows;
    const people = await this.people(db, [...friends.map((f) => f.friend_id), ...requests.flatMap((r) => [r.from_id, r.to_id]), ...blocked.map((b) => b.blocked_id)]);
    const requestView = (r: (typeof requests)[number]): ConnectFriendRequestView => {
      const incoming = r.to_id.toLowerCase() === me;
      return { id: r.id, direction: incoming ? 'incoming' : 'outgoing', person: ConnectPersonal.person(people, incoming ? r.from_id : r.to_id), via: r.via, message: r.message, createdAt: iso(r.created_at) as string };
    };
    return {
      friends: friends.map((f) => ({ ...ConnectPersonal.person(people, f.friend_id), since: iso(f.since) as string, conversationId: f.conversation_id })),
      incoming: requests.filter((r) => r.to_id.toLowerCase() === me).map(requestView),
      outgoing: requests.filter((r) => r.from_id.toLowerCase() === me).map(requestView),
      blocked: blocked.map((b) => ConnectPersonal.person(people, b.blocked_id)),
    };
  }

  private async friendCount(db: Queryable, id: string): Promise<number> {
    return (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM connect_schema.personal_friends WHERE account_id = $1`, [id])).rows[0]?.n ?? 0;
  }

  /**
   * Thành bạn bè (hai dòng đối xứng) + chat 1-1 (nhóm 2 người; cặp đã từng là bạn thì mở lại đúng chat cũ). Huỷ mọi lời mời đang chờ giữa hai người. Báo người kia.
   * Gọi TRONG giao dịch của bên gọi.
   */
  private async makeFriends(db: Queryable, tenantId: string, me: { id: string; name: string }, other: string, settings: ConnectPersonalSpaceSettings): Promise<string> {
    if ((await this.friendCount(db, me.id)) >= settings.friendLimit || (await this.friendCount(db, other)) >= settings.friendLimit) {
      throw personalError(HttpStatus.CONFLICT, CONNECT_PERSONAL_ERRORS.friendLimit, `Mỗi người tối đa ${settings.friendLimit} bạn bè.`);
    }
    await db.query(`INSERT INTO connect_schema.personal_friends (account_id, friend_id) VALUES ($1, $2), ($2, $1) ON CONFLICT DO NOTHING`, [me.id, other]);
    await db.query(
      `UPDATE connect_schema.personal_friend_requests SET status = 'accepted', decided_at = now()
        WHERE status = 'pending' AND ((from_id = $1 AND to_id = $2) OR (from_id = $2 AND to_id = $1))`,
      [me.id, other],
    );
    const { low, high } = pairOf(me.id, other);
    let conversationId = (await db.query<{ conversation_id: string }>(`SELECT conversation_id::text AS conversation_id FROM connect_schema.personal_direct_chats WHERE low_id = $1 AND high_id = $2`, [low, high])).rows[0]?.conversation_id;
    if (conversationId) {
      await db.query(`UPDATE connect_schema.conversations SET dissolved_at = NULL, updated_at = now() WHERE id = $1`, [conversationId]);
      await store.addParticipant(db, conversationId, 'customer', low);
      await store.addParticipant(db, conversationId, 'customer', high);
    } else {
      conversationId = (await db.query<{ id: string }>(
        `INSERT INTO connect_schema.conversations (kind, title, created_by_type, created_by, group_settings) VALUES ('group', NULL, 'customer', $1, $2::jsonb) RETURNING id::text AS id`,
        [me.id, JSON.stringify(PERSONAL_DIRECT_GROUP_SETTINGS)],
      )).rows[0].id;
      // Cả hai là thành viên thường (không ai là trưởng nhóm): không ai tạo link mời, đổi tên, thêm người hay giải tán được chat 1-1.
      await store.addParticipant(db, conversationId, 'customer', me.id);
      await store.addParticipant(db, conversationId, 'customer', other);
      await db.query(`INSERT INTO connect_schema.personal_direct_chats (low_id, high_id, conversation_id) VALUES ($1, $2, $3)`, [low, high, conversationId]);
    }
    const { row } = await store.insertMessage(db, { conversationId, senderType: 'customer', senderId: me.id, senderName: me.name, body: `${me.name} và bạn đã là bạn bè`.slice(0, 200), clientMsgId: null, kind: 'system', systemEvent: { type: 'personal.friends' } });
    await store.touchConversationLast(db, conversationId, 'Hai bạn đã là bạn bè', row.created_at);
    await writeChanged(db, tenantId, { conversationId, change: 'members', actorType: 'customer', actorId: me.id, customerRecipientIds: [me.id, other] });
    await writeNotice(db, tenantId, { conversationId, kind: 'invite', actorName: me.name, groupTitle: null, text: `${me.name} và bạn đã là bạn bè`.slice(0, 200), customerRecipientIds: [other] });
    await store.audit(db, { actorType: 'customer', actorId: me.id, action: 'personal.friend', targetType: 'customer', targetId: other });
    return conversationId;
  }

  /** "Thêm bạn bằng số điện thoại": tôn trọng quyền riêng tư của người kia (không cho tìm bằng số / không nhận lời mời / đã chặn mình → cùng 404 như số không có). */
  async addByPhone(p: CustomerPrincipal, body: AddFriendByPhoneBody): Promise<AddFriendResponse> {
    const settings = await this.assertPersonal(p);
    const me = p.accountId.toLowerCase();
    await this.limit('friend-request', me);
    const phone = normalizePhone(body?.phone);
    if (!phone) throw new BadRequestException('Số điện thoại không hợp lệ.');
    const message = typeof body?.message === 'string' ? body.message.trim().slice(0, 200) || null : null;
    const target = await this.accounts.byPhone(phone);
    const found = Boolean(target && target.status === 'active' && !target.deleted_at);
    const targetId = found && target ? await this.ensureAccount(target, p.tenantId, false) : null;
    return this.databases.transaction(p.tenantId, async (db) => {
      const blocks = targetId ? await this.blockedEither(db, me, targetId) : { byMe: false, byThem: false };
      const theyAskedMe = targetId ? ((await db.query(`SELECT 1 FROM connect_schema.personal_friend_requests WHERE from_id = $1 AND to_id = $2 AND status = 'pending'`, [targetId, me])).rowCount ?? 0) > 0 : false;
      const decision = friendRequestDecision({
        selfId: me, targetId, found, byPhone: true, targetPrivacy: target ? privacyOf(target.privacy) : null, blockedByMe: blocks.byMe, blockedByThem: blocks.byThem,
        alreadyFriends: targetId ? await this.areFriends(db, me, targetId) : false, theyAskedMe,
      });
      if (decision === 'not_found' || !targetId) throw new NotFoundException(NOT_FINDABLE);
      if (decision === 'self') throw new BadRequestException('Đây là số của chính bạn.');
      if (decision === 'blocked_by_me') throw new ConflictException('Bạn đang chặn người này. Bỏ chặn trước khi kết bạn.');
      if (decision === 'already_friends') return { status: 'already_friends', friend: await this.friendView(db, me, targetId) };
      if (decision === 'accept_theirs') {
        await this.makeFriends(db, p.tenantId, { id: me, name: p.displayName }, targetId, settings);
        return { status: 'accepted', friend: await this.friendView(db, me, targetId) };
      }
      await db.query(
        `INSERT INTO connect_schema.personal_friend_requests (from_id, to_id, via, message) VALUES ($1, $2, 'phone', $3) ON CONFLICT (from_id, to_id) WHERE status = 'pending' DO NOTHING`,
        [me, targetId, message],
      );
      await store.audit(db, { actorType: 'customer', actorId: me, action: 'personal.friend-request', targetType: 'customer', targetId, detail: { via: 'phone' } });
      return { status: 'sent' };
    });
  }

  async respond(p: CustomerPrincipal, requestId: unknown, accept: boolean): Promise<ConnectPersonalFriendsResponse> {
    const settings = await this.assertPersonal(p);
    const id = requireUuid(requestId, 'Mã lời mời');
    const me = p.accountId.toLowerCase();
    await this.databases.transaction(p.tenantId, async (db) => {
      const row = (await db.query<{ from_id: string }>(`SELECT from_id::text AS from_id FROM connect_schema.personal_friend_requests WHERE id = $1 AND to_id = $2 AND status = 'pending' FOR UPDATE`, [id, me])).rows[0];
      if (!row) throw new NotFoundException('Lời mời kết bạn không còn.');
      if (accept) {
        if ((await this.blockedEither(db, me, row.from_id)).byMe) throw new ConflictException('Bạn đang chặn người này. Bỏ chặn trước khi kết bạn.');
        await this.makeFriends(db, p.tenantId, { id: me, name: p.displayName }, row.from_id.toLowerCase(), settings);
      } else {
        await db.query(`UPDATE connect_schema.personal_friend_requests SET status = 'declined', decided_at = now() WHERE id = $1`, [id]);
        await store.audit(db, { actorType: 'customer', actorId: me, action: 'personal.friend-decline', targetType: 'friend_request', targetId: id });
      }
    });
    return this.friends(p);
  }

  async cancelRequest(p: CustomerPrincipal, requestId: unknown): Promise<void> {
    await this.assertPersonal(p);
    const id = requireUuid(requestId, 'Mã lời mời');
    const db = await this.databases.pool(p.tenantId);
    const done = await db.query(`UPDATE connect_schema.personal_friend_requests SET status = 'cancelled', decided_at = now() WHERE id = $1 AND from_id = $2 AND status = 'pending'`, [id, p.accountId]);
    if ((done.rowCount ?? 0) === 0) throw new NotFoundException('Lời mời kết bạn không còn.');
  }

  /** Huỷ kết bạn: chat 1-1 thành "chỉ xem lại" (kết bạn lại thì mở lại đúng chat đó). */
  private async endFriendship(db: Queryable, tenantId: string, me: string, other: string): Promise<boolean> {
    const removed = await db.query(`DELETE FROM connect_schema.personal_friends WHERE (account_id = $1 AND friend_id = $2) OR (account_id = $2 AND friend_id = $1)`, [me, other]);
    const { low, high } = pairOf(me, other);
    const chat = (await db.query<{ conversation_id: string }>(`SELECT conversation_id::text AS conversation_id FROM connect_schema.personal_direct_chats WHERE low_id = $1 AND high_id = $2`, [low, high])).rows[0];
    if (chat) {
      await db.query(`UPDATE connect_schema.conversations SET dissolved_at = coalesce(dissolved_at, now()), updated_at = now() WHERE id = $1`, [chat.conversation_id]);
      await writeChanged(db, tenantId, { conversationId: chat.conversation_id, change: 'conversation', actorType: 'customer', actorId: me, customerRecipientIds: [me, other] });
    }
    return (removed.rowCount ?? 0) > 0;
  }

  async unfriend(p: CustomerPrincipal, friendId: unknown): Promise<void> {
    await this.assertPersonal(p);
    const other = requireUuid(friendId, 'Mã bạn bè').toLowerCase();
    const me = p.accountId.toLowerCase();
    if (other === me) throw new BadRequestException('Không hợp lệ.');
    await this.databases.transaction(p.tenantId, async (db) => {
      if (!(await this.endFriendship(db, p.tenantId, me, other))) throw new NotFoundException('Không tìm thấy bạn bè.');
      await store.audit(db, { actorType: 'customer', actorId: me, action: 'personal.unfriend', targetType: 'customer', targetId: other });
    });
  }

  /** Chặn: huỷ kết bạn, huỷ lời mời hai chiều, không ai thấy nhật ký của ai, không kết bạn/nhắn 1-1 được nữa. Chỉ chặn được người mình đã gặp (bạn, lời mời, cùng nhóm). */
  async block(p: CustomerPrincipal, otherId: unknown): Promise<void> {
    await this.assertPersonal(p);
    const other = requireUuid(otherId, 'Mã người dùng').toLowerCase();
    const me = p.accountId.toLowerCase();
    if (other === me) throw new BadRequestException('Không thể chặn chính mình.');
    await this.limit('block', me);
    await this.databases.transaction(p.tenantId, async (db) => {
      const known = (await db.query(
        `SELECT 1 FROM connect_schema.customer_accounts a WHERE a.id = $2 AND (
           EXISTS (SELECT 1 FROM connect_schema.personal_friends f WHERE f.account_id = $1 AND f.friend_id = $2)
           OR EXISTS (SELECT 1 FROM connect_schema.personal_friend_requests r WHERE (r.from_id = $1 AND r.to_id = $2) OR (r.from_id = $2 AND r.to_id = $1))
           OR EXISTS (SELECT 1 FROM connect_schema.participants x JOIN connect_schema.participants y ON y.conversation_id = x.conversation_id
                       WHERE x.participant_type = 'customer' AND x.participant_id = $1 AND y.participant_type = 'customer' AND y.participant_id = $2))`,
        [me, other],
      )).rowCount;
      if (!known) throw new NotFoundException('Không tìm thấy người dùng.');
      await db.query(`INSERT INTO connect_schema.personal_blocks (account_id, blocked_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [me, other]);
      await db.query(`UPDATE connect_schema.personal_friend_requests SET status = 'cancelled', decided_at = now() WHERE status = 'pending' AND ((from_id = $1 AND to_id = $2) OR (from_id = $2 AND to_id = $1))`, [me, other]);
      await this.endFriendship(db, p.tenantId, me, other);
      await store.audit(db, { actorType: 'customer', actorId: me, action: 'personal.block', targetType: 'customer', targetId: other });
    });
  }

  async unblock(p: CustomerPrincipal, otherId: unknown): Promise<void> {
    await this.assertPersonal(p);
    const other = requireUuid(otherId, 'Mã người dùng').toLowerCase();
    const db = await this.databases.pool(p.tenantId);
    await db.query(`DELETE FROM connect_schema.personal_blocks WHERE account_id = $1 AND blocked_id = $2`, [p.accountId, other]);
    await store.audit(db, { actorType: 'customer', actorId: p.accountId, action: 'personal.unblock', targetType: 'customer', targetId: other });
  }

  /** QR/link kết bạn (mẫu màn 20 bản bạn bè): người mở link xem trước rồi bấm "Kết bạn" là thành bạn luôn (cầm link là đồng ý của người mời). */
  async createFriendLink(p: CustomerPrincipal, body: CreateFriendInviteBody): Promise<ConnectFriendInviteLink> {
    const settings = await this.assertPersonal(p);
    await this.limit('friend-link', p.accountId);
    const hours = clampInt(body?.expiresInHours, settings.inviteDefaultHours, 1, 24 * 365);
    const maxUses = clampInt(body?.maxUses, settings.inviteDefaultUses, 1, 1000);
    const code = randomToken(24);
    return this.databases.transaction(p.tenantId, async (db) => {
      if (!(await schemaReady(db, 'customer_invitations', 'created_by_type'))) throw new ServiceUnavailableException('Máy chủ chưa cập nhật CSDL. Vui lòng thử lại sau.');
      const inserted = await store.insertInvitation(db, {
        tenantId: p.tenantId, kind: 'friend', codeHash: sha256(code), codeHint: code.slice(-4), label: `Kết bạn với ${p.displayName}`.slice(0, 120), assignedUserId: null, groupConversationId: null,
        expiresAt: new Date(this.now().getTime() + hours * 3_600_000), maxUses, createdBy: p.accountId, extra: { createdByType: 'customer', requiresApproval: false },
      });
      await store.audit(db, { actorType: 'customer', actorId: p.accountId, action: 'personal.friend-link', targetType: 'invitation', targetId: inserted.id, detail: { hours, maxUses } });
      return {
        id: inserted.id, code, shortCode: inserted.short_code, path: personalFriendInvitePath(code), expiresAt: iso(inserted.expires_at) as string, maxUses: inserted.max_uses,
        shareText: `${p.displayName} mời bạn kết bạn trên ERP Connect.`,
      };
    });
  }

  /** Mở/tạo chat 1-1 với một BẠN (bạn cũ đã có chat thì trả chat đó). */
  async friendChat(p: CustomerPrincipal, friendId: unknown): Promise<{ conversationId: string }> {
    await this.assertPersonal(p);
    const other = requireUuid(friendId, 'Mã bạn bè').toLowerCase();
    const me = p.accountId.toLowerCase();
    const db = await this.databases.pool(p.tenantId);
    if (!(await this.areFriends(db, me, other))) throw new NotFoundException('Không tìm thấy bạn bè.');
    const friend = await this.friendView(db, me, other);
    if (!friend.conversationId) throw new NotFoundException('Không tìm thấy cuộc trò chuyện.');
    return { conversationId: friend.conversationId };
  }

  /* ===================================== Nhóm cá nhân ===================================== */

  async createGroup(p: CustomerPrincipal, body: CreatePersonalGroupBody): Promise<ConnectConversationView> {
    const settings = await this.assertPersonal(p);
    const me = p.accountId.toLowerCase();
    const title = cleanDisplayName(body?.title, 120);
    if (!title) throw new BadRequestException('Tên nhóm không được trống.');
    const friendIds = [...new Set((Array.isArray(body?.friendIds) ? body.friendIds : []).map((x) => requireUuid(x, 'Mã bạn bè').toLowerCase()))].filter((x) => x !== me);
    if (1 + friendIds.length > settings.groupMaxMembers) throw new BadRequestException(`Nhóm tối đa ${settings.groupMaxMembers} thành viên.`);
    await this.limit('group-create', me);
    const id = await this.databases.transaction(p.tenantId, async (db) => {
      if (friendIds.length > 0) {
        const ok = (await db.query<{ friend_id: string }>(`SELECT friend_id::text AS friend_id FROM connect_schema.personal_friends WHERE account_id = $1 AND friend_id = ANY($2::uuid[])`, [me, friendIds])).rows.length;
        if (ok !== friendIds.length) throw new BadRequestException('Chỉ thêm thẳng được bạn bè. Người khác mời bằng link hoặc QR của nhóm.');
      }
      const groupSettings = { personalGroup: true, joinApproval: body?.joinApproval !== false, membersInvite: body?.membersInvite === true, hideHistoryForNew: false };
      const groupId = (await db.query<{ id: string }>(
        `INSERT INTO connect_schema.conversations (kind, title, created_by_type, created_by, group_settings) VALUES ('group', $1, 'customer', $2, $3::jsonb) RETURNING id::text AS id`,
        [title, me, JSON.stringify(groupSettings)],
      )).rows[0].id;
      await store.addParticipant(db, groupId, 'customer', me, 'owner');
      for (const fid of friendIds) await store.addParticipant(db, groupId, 'customer', fid);
      await afterMembersAdded(db, { id: groupId, group_settings: groupSettings }, friendIds.map((fid) => ({ type: 'customer' as const, id: fid })), { kind: 'customer', id: me }, { applyHideHistory: false });
      const { row } = await store.insertMessage(db, { conversationId: groupId, senderType: 'customer', senderId: me, senderName: p.displayName, body: `${p.displayName} đã tạo nhóm “${title}”`.slice(0, 200), clientMsgId: null, kind: 'system', systemEvent: { type: 'group.created', title } });
      await store.touchConversationLast(db, groupId, `${p.displayName} đã tạo nhóm`, row.created_at);
      await store.audit(db, { actorType: 'customer', actorId: me, action: 'personal.group-create', targetType: 'conversation', targetId: groupId, detail: { members: friendIds.length } });
      await writeChanged(db, p.tenantId, { conversationId: groupId, change: 'members', actorType: 'customer', actorId: me, customerRecipientIds: [me, ...friendIds] });
      if (friendIds.length > 0) await writeNotice(db, p.tenantId, { conversationId: groupId, kind: 'added', actorName: p.displayName, groupTitle: title, text: `${p.displayName} đã thêm bạn vào nhóm "${title}"`.slice(0, 200), customerRecipientIds: friendIds });
      return groupId;
    });
    return (await this.chat.conversationViews(p.tenantId, { type: 'customer', id: me, name: p.displayName }, [id]))[0];
  }

  /* ===================================== Lời mời (bạn bè / nhóm) ===================================== */

  private async usable(db: Queryable, code: unknown): Promise<store.InvitationRow | null> {
    const raw = typeof code === 'string' ? code.trim() : '';
    if (!raw || raw.length > 200) return null;
    const invitation = await store.usableInvitation(db, sha256(asInviteShortCode(raw) ?? raw));
    return invitation && (invitation.kind === 'friend' || invitation.kind === 'group') ? invitation : null;
  }

  /** Công khai (bên gọi giới hạn theo IP): xem trước lời mời bạn bè / nhóm cá nhân (mẫu màn 21). Không lộ số điện thoại, không lộ danh sách thành viên. */
  async invitePreview(code: unknown): Promise<ConnectPersonalInvitePreview> {
    const { tenant } = await this.space();
    const db = await this.databases.pool(tenant.id);
    const invitation = await this.usable(db, code);
    if (!invitation) throw new NotFoundException(INVITE_GONE);
    const by = inviterOfInvitation(invitation);
    const names = await inviterNames(db, [by]);
    const inviterName = by.kind === 'company_link' ? null : names(by.kind, by.id);
    const display = invitation.code_hint ? `…${invitation.code_hint}` : '';
    if (invitation.kind === 'friend') {
      return { kind: 'friend', title: inviterName ?? 'Bạn bè', memberCount: null, inviterName, inviterRoleLabel: null, code: display, requireApproval: false };
    }
    const group = invitation.group_conversation_id ? await store.conversationById(db, invitation.group_conversation_id) : null;
    if (!group || group.kind !== 'group' || group.dissolved_at) throw new NotFoundException(INVITE_GONE);
    const members = await store.activeParticipants(db, group.id);
    const role = by.id ? (members.find((m) => m.participant_type === by.kind && m.participant_id.toLowerCase() === by.id?.toLowerCase())?.role as string | undefined) : undefined;
    return {
      kind: 'group', title: group.title ?? 'Nhóm', memberCount: members.length, inviterName, inviterRoleLabel: role === 'owner' || role === 'deputy' ? 'Quản trị viên nhóm' : null, code: display,
      requireApproval: invitation.requires_approval || (group.group_settings as { joinApproval?: boolean }).joinApproval === true,
    };
  }

  /** Nhận lời mời bằng tài khoản `row` (đã có tài khoản cá nhân `me`). Gọi trong giao dịch. */
  private async acceptIn(db: Queryable, tenantId: string, me: { id: string; name: string }, code: unknown, via: 'link' | 'qr' | 'code', settings: ConnectPersonalSpaceSettings, ip: string | null): Promise<AcceptPersonalInviteResponse> {
    const invitation = await this.usable(db, code);
    if (!invitation) throw new NotFoundException(INVITE_GONE);
    if (invitation.kind === 'friend') {
      const inviter = invitation.created_by?.toLowerCase();
      if (!inviter) throw new NotFoundException(INVITE_GONE);
      if (inviter === me.id) throw new BadRequestException('Đây là link kết bạn của chính bạn.');
      const blocks = await this.blockedEither(db, me.id, inviter);
      if (blocks.byThem) throw new NotFoundException(INVITE_GONE);
      if (blocks.byMe) throw new ConflictException('Bạn đang chặn người này. Bỏ chặn trước khi kết bạn.');
      if (!(await this.areFriends(db, me.id, inviter))) {
        const redeemed = await store.redeemInvitation(db, invitation.id, me.id, ip);
        if (redeemed === 'unusable') throw new NotFoundException(INVITE_GONE);
        const active = (await db.query(`SELECT 1 FROM connect_schema.customer_accounts WHERE id = $1 AND status = 'active'`, [inviter])).rowCount;
        if (!active) throw new NotFoundException(INVITE_GONE);
        await this.makeFriends(db, tenantId, me, inviter, settings);
      }
      const friend = await this.friendView(db, me.id, inviter);
      return { kind: 'friend', conversationId: friend.conversationId, pending: false, friend };
    }
    const group = invitation.group_conversation_id ? await store.conversationById(db, invitation.group_conversation_id) : null;
    if (!group || group.kind !== 'group' || group.dissolved_at) throw new NotFoundException(INVITE_GONE);
    if ((await store.activeParticipants(db, group.id)).length >= settings.groupMaxMembers) throw new ConflictException('Nhóm đã đủ thành viên.');
    const redeemed = await store.redeemInvitation(db, invitation.id, me.id, ip);
    if (redeemed === 'unusable') throw new NotFoundException(INVITE_GONE);
    const joined = await this.auth.joinGroup(db, tenantId, group, me.id, invitation, via);
    return { kind: 'group', conversationId: joined, pending: joined === null };
  }

  /** POST `personal/invites/accept` (thẻ TÀI KHOẢN): bật Cá nhân nếu chưa, rồi kết bạn / vào nhóm (nhóm bật duyệt thì chờ duyệt). */
  async accept(identity: IdentityPrincipal, body: AcceptPersonalInviteBody, context: OtpRequestContext): Promise<AcceptPersonalInviteResponse> {
    const { tenant, settings } = await this.space();
    const row = await this.activeRow(identity.identityId);
    const me = await this.ensureAccount(row, tenant.id, true);
    await this.limit('accept', me);
    const via = body?.via === 'qr' || body?.via === 'code' ? body.via : 'link';
    const name = cleanDisplayName(row.display_name) || 'Bạn';
    return this.databases.transaction(tenant.id, (db) => this.acceptIn(db, tenant.id, { id: me, name }, body?.code, via, settings, clientIp(context.ip)));
  }

  /**
   * Cho W0 (`account/register`, `account/link` với mã doanh nghiệp = vùng cá nhân): mở lời mời của vùng cá nhân bằng tài khoản vừa tạo/đang đăng nhập rồi cấp phiên
   * cá nhân (con của phiên tài khoản). Lời mời phải còn dùng được TRƯỚC khi tạo tài khoản (`assertInvitation`).
   */
  async assertInvitation(code: unknown): Promise<void> {
    const { tenant } = await this.space();
    if (!(await this.usable(await this.databases.pool(tenant.id), code))) throw new NotFoundException(INVITE_GONE);
  }

  async acceptForAccount(row: AccountRow, accountSessionId: string, body: { invitationCode?: unknown; via?: unknown }, context: OtpRequestContext): Promise<IssuedSession> {
    const { tenant, settings } = await this.space();
    const me = await this.ensureAccount(row, tenant.id, true);
    const via = body?.via === 'qr' || body?.via === 'code' ? body.via : 'link';
    const accepted = await this.databases.transaction(tenant.id, (db) => this.acceptIn(db, tenant.id, { id: me, name: cleanDisplayName(row.display_name) || 'Bạn' }, body?.invitationCode, via, settings, clientIp(context.ip)));
    const issued = await this.issue(tenant, me, accountSessionId, context);
    return { ...issued, response: { ...issued.response, profile: { ...issued.response.profile, tenantName: CONNECT_PERSONAL_SPACE_NAME }, joinedConversationId: accepted.conversationId } };
  }

  /* ===================================== Lịch cá nhân (màn 23: "lịch cá nhân của từng người") ===================================== */

  async calendar(p: CustomerPrincipal, upcoming: boolean): Promise<ConnectPersonalEventItem[]> {
    await this.assertPersonal(p);
    const db = await this.databases.pool(p.tenantId);
    if (!(await schemaReady(db, 'group_events'))) return [];
    const me = p.accountId.toLowerCase();
    const groups = (await db.query<{ id: string; title: string | null }>(
      `SELECT c.id::text AS id, c.title FROM connect_schema.conversations c JOIN connect_schema.participants p ON p.conversation_id = c.id
        WHERE p.participant_type = 'customer' AND p.participant_id = $1 AND p.left_at IS NULL AND c.kind = 'group' AND c.dissolved_at IS NULL`,
      [me],
    )).rows;
    if (groups.length === 0) return [];
    const rows = (await db.query<GroupEventRow>(
      `SELECT ${this.events.columns} FROM connect_schema.group_events e WHERE e.conversation_id = ANY($1::uuid[]) AND e.cancelled_at IS NULL ${upcoming ? 'AND e.next_at IS NOT NULL AND e.next_at > now()' : ''}
        ORDER BY coalesce(e.next_at, e.starts_at) ${upcoming ? 'ASC' : 'DESC'} LIMIT 200`,
      [groups.map((g) => g.id)],
    )).rows;
    const titles = new Map(groups.map((g) => [g.id, g.title ?? 'Nhóm']));
    const viewer = { type: 'customer' as const, id: me };
    const names = await inviterNames(db, rows.map((r) => ({ kind: r.created_by_type, id: r.created_by })));
    const tallies = await this.events.tallies(db, rows.map((r) => r.id));
    const out: ConnectPersonalEventItem[] = [];
    const byGroup = new Map<string, GroupEventRow[]>();
    for (const row of rows) byGroup.set(row.conversation_id, [...(byGroup.get(row.conversation_id) ?? []), row]);
    const views = new Map<string, ConnectPersonalEventItem['event']>();
    for (const [groupId, list] of byGroup) {
      const members = await store.activeParticipants(db, groupId);
      const mine = members.find((m) => m.participant_type === 'customer' && m.participant_id.toLowerCase() === me);
      const canManage = mine?.role === 'owner' || (mine?.role as string | undefined) === 'deputy';
      for (const view of eventViews(list, { viewer, canManage, tallies, creatorName: (type, cid) => names(type, cid), memberKeys: new Set(members.map((m) => `${m.participant_type}:${m.participant_id.toLowerCase()}`)) })) views.set(view.id, view);
    }
    for (const row of rows) {
      const event = views.get(row.id);
      if (event) out.push({ event, groupTitle: titles.get(row.conversation_id) ?? 'Nhóm' });
    }
    return out;
  }

  /* ===================================== Nhật ký cá nhân ===================================== */

  private diaryError(error: unknown): never {
    if (error instanceof DiaryInputError) throw new BadRequestException(error.message);
    throw error;
  }

  private async postViews(db: Queryable, me: string, rows: readonly PostRow[]): Promise<ConnectDiaryPost[]> {
    if (rows.length === 0) return [];
    const people = await this.people(db, rows.map((r) => r.author_id));
    const media = (await db.query<{ id: string; post_id: string; storage_key: string; content_type: string }>(
      `SELECT id::text AS id, post_id::text AS post_id, storage_key, content_type FROM connect_schema.personal_post_media WHERE post_id = ANY($1::uuid[]) AND completed ORDER BY position`,
      [rows.map((r) => r.id)],
    )).rows;
    const images = new Map<string, ConnectDiaryPost['images'][number][]>();
    for (const m of media) {
      const url = await this.storage.createDownloadUrl(m.storage_key, 600, { inline: true, contentType: m.content_type }).catch(() => null);
      images.set(m.post_id, [...(images.get(m.post_id) ?? []), { id: m.id, url, contentType: m.content_type }]);
    }
    return rows.map((r) => ({
      id: r.id, author: ConnectPersonal.person(people, r.author_id), mine: r.author_id.toLowerCase() === me, body: r.body, visibility: r.visibility, images: images.get(r.id) ?? [],
      likeCount: r.like_count, likedByMe: r.liked, commentCount: r.comment_count, createdAt: iso(r.created_at) as string, updatedAt: iso(r.updated_at),
    }));
  }

  /** Điều kiện SQL "người `$1` xem được bài p" (cùng luật với `canSeePost` của connect-personal-logic, có kiểm thử đơn vị). */
  private static readonly VISIBLE = `p.deleted_at IS NULL AND (p.author_id = $1 OR (p.visibility = 'community'
      AND EXISTS (SELECT 1 FROM connect_schema.personal_friends f WHERE f.account_id = $1 AND f.friend_id = p.author_id)
      AND NOT EXISTS (SELECT 1 FROM connect_schema.personal_blocks b WHERE (b.account_id = $1 AND b.blocked_id = p.author_id) OR (b.account_id = p.author_id AND b.blocked_id = $1))))`;

  private static readonly POST_COLUMNS = `p.id::text AS id, p.author_id::text AS author_id, p.body, p.visibility, p.created_at, p.updated_at,
      (SELECT count(*)::int FROM connect_schema.personal_post_likes l WHERE l.post_id = p.id) AS like_count,
      EXISTS (SELECT 1 FROM connect_schema.personal_post_likes l WHERE l.post_id = p.id AND l.account_id = $1) AS liked,
      (SELECT count(*)::int FROM connect_schema.personal_post_comments c WHERE c.post_id = p.id AND c.deleted_at IS NULL) AS comment_count`;

  /** `scope`: `mine` (nhật ký của mình, mọi chế độ), `feed` (mình + bài Cộng đồng của bạn bè), `author` (nhật ký của một người: chỉ phần mình được xem). */
  async diary(p: CustomerPrincipal, query: { scope?: unknown; author?: unknown; before?: unknown }): Promise<ConnectDiaryPage> {
    await this.assertPersonal(p);
    const me = p.accountId.toLowerCase();
    const db = await this.databases.pool(p.tenantId);
    const before = typeof query.before === 'string' && !Number.isNaN(Date.parse(query.before)) ? new Date(query.before) : null;
    const author = query.author ? requireUuid(query.author, 'Mã người viết').toLowerCase() : query.scope === 'mine' ? me : null;
    const rows = (await db.query<PostRow>(
      `SELECT ${ConnectPersonal.POST_COLUMNS} FROM connect_schema.personal_posts p
        WHERE ${ConnectPersonal.VISIBLE} AND ($2::uuid IS NULL OR p.author_id = $2) AND ($3::timestamptz IS NULL OR p.created_at < $3)
        ORDER BY p.created_at DESC LIMIT ${DIARY_PAGE + 1}`,
      [me, author, before],
    )).rows;
    const page = rows.slice(0, DIARY_PAGE);
    return { items: await this.postViews(db, me, page), nextBefore: rows.length > DIARY_PAGE ? (iso(page[page.length - 1].created_at) as string) : null };
  }

  private async visiblePost(db: Queryable, me: string, postId: unknown, lock = false): Promise<PostRow> {
    const id = requireUuid(postId, 'Mã bài viết');
    const row = (await db.query<PostRow>(`SELECT ${ConnectPersonal.POST_COLUMNS} FROM connect_schema.personal_posts p WHERE p.id = $2 AND ${ConnectPersonal.VISIBLE}${lock ? ' FOR UPDATE OF p' : ''}`, [me, id])).rows[0];
    if (!row) throw new NotFoundException('Không tìm thấy bài viết.');
    return row;
  }

  async createPost(p: CustomerPrincipal, body: CreateDiaryPostBody): Promise<ConnectDiaryPost> {
    const settings = await this.assertPersonal(p);
    const me = p.accountId.toLowerCase();
    await this.limit('diary-post', me);
    const mediaIds = [...new Set((Array.isArray(body?.mediaIds) ? body.mediaIds : []).map((x) => requireUuid(x, 'Mã ảnh').toLowerCase()))];
    if (mediaIds.length > settings.diaryMaxImages) throw new BadRequestException(`Mỗi bài tối đa ${settings.diaryMaxImages} ảnh.`);
    const identity = await this.identityOf(p);
    const privacy = privacyOf(identity?.privacy ?? null);
    let text: string;
    let visibility: ConnectDiaryVisibility;
    try {
      text = diaryBodyOf(body?.body, mediaIds.length > 0);
      visibility = diaryVisibilityOf(body?.visibility, privacy.diaryDefaultVisibility);
    } catch (error) {
      this.diaryError(error);
    }
    const id = await this.databases.transaction(p.tenantId, async (db) => {
      const postId = (await db.query<{ id: string }>(`INSERT INTO connect_schema.personal_posts (author_id, body, visibility) VALUES ($1, $2, $3) RETURNING id::text AS id`, [me, text, visibility])).rows[0].id;
      if (mediaIds.length > 0) {
        const owned = (await db.query<{ id: string }>(
          `SELECT id::text AS id FROM connect_schema.personal_post_media WHERE id = ANY($1::uuid[]) AND owner_id = $2 AND completed AND post_id IS NULL FOR UPDATE`,
          [mediaIds, me],
        )).rows.map((r) => r.id.toLowerCase());
        if (owned.length !== mediaIds.length) throw new BadRequestException('Có ảnh chưa tải lên xong hoặc không thuộc bạn.');
        for (const [index, mid] of mediaIds.entries()) await db.query(`UPDATE connect_schema.personal_post_media SET post_id = $2, position = $3 WHERE id = $1`, [mid, postId, index]);
      }
      await store.audit(db, { actorType: 'customer', actorId: me, action: 'personal.diary-post', targetType: 'post', targetId: postId, detail: { visibility, images: mediaIds.length } });
      return postId;
    });
    const db = await this.databases.pool(p.tenantId);
    return (await this.postViews(db, me, [await this.visiblePost(db, me, id)]))[0];
  }

  async updatePost(p: CustomerPrincipal, postId: unknown, body: UpdateDiaryPostBody): Promise<ConnectDiaryPost> {
    await this.assertPersonal(p);
    const me = p.accountId.toLowerCase();
    const db = await this.databases.pool(p.tenantId);
    const row = await this.visiblePost(db, me, postId);
    if (row.author_id.toLowerCase() !== me) throw new ForbiddenException('Chỉ người viết được sửa bài.');
    const images = (await db.query(`SELECT 1 FROM connect_schema.personal_post_media WHERE post_id = $1`, [row.id])).rowCount ?? 0;
    let text = row.body;
    let visibility = row.visibility;
    try {
      if (body?.body !== undefined) text = diaryBodyOf(body.body, images > 0);
      if (body?.visibility !== undefined) visibility = diaryVisibilityOf(body.visibility, row.visibility);
    } catch (error) {
      this.diaryError(error);
    }
    await db.query(`UPDATE connect_schema.personal_posts SET body = $2, visibility = $3, updated_at = now() WHERE id = $1`, [row.id, text, visibility]);
    return (await this.postViews(db, me, [await this.visiblePost(db, me, row.id)]))[0];
  }

  async deletePost(p: CustomerPrincipal, postId: unknown): Promise<void> {
    await this.assertPersonal(p);
    const me = p.accountId.toLowerCase();
    const keys = await this.databases.transaction(p.tenantId, async (db) => {
      const row = await this.visiblePost(db, me, postId, true);
      if (row.author_id.toLowerCase() !== me) throw new ForbiddenException('Chỉ người viết được xoá bài.');
      const media = (await db.query<{ storage_key: string }>(`DELETE FROM connect_schema.personal_post_media WHERE post_id = $1 RETURNING storage_key`, [row.id])).rows.map((r) => r.storage_key);
      await db.query(`UPDATE connect_schema.personal_posts SET deleted_at = now(), body = '' WHERE id = $1`, [row.id]);
      await store.audit(db, { actorType: 'customer', actorId: me, action: 'personal.diary-delete', targetType: 'post', targetId: row.id });
      return media;
    });
    if (keys.length > 0) await this.storage.deleteObjects(keys).catch(() => undefined);
  }

  async like(p: CustomerPrincipal, postId: unknown, liked: unknown): Promise<ConnectDiaryPost> {
    await this.assertPersonal(p);
    const me = p.accountId.toLowerCase();
    await this.limit('diary-react', me);
    const db = await this.databases.pool(p.tenantId);
    const row = await this.visiblePost(db, me, postId);
    if (liked === true) await db.query(`INSERT INTO connect_schema.personal_post_likes (post_id, account_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [row.id, me]);
    else await db.query(`DELETE FROM connect_schema.personal_post_likes WHERE post_id = $1 AND account_id = $2`, [row.id, me]);
    return (await this.postViews(db, me, [await this.visiblePost(db, me, row.id)]))[0];
  }

  async comments(p: CustomerPrincipal, postId: unknown): Promise<ConnectDiaryComment[]> {
    await this.assertPersonal(p);
    const me = p.accountId.toLowerCase();
    const db = await this.databases.pool(p.tenantId);
    const post = await this.visiblePost(db, me, postId);
    // Bình luận của người bị chặn (hai chiều) không hiện với mình.
    const rows = (await db.query<{ id: string; author_id: string; body: string; created_at: Date }>(
      `SELECT c.id::text AS id, c.author_id::text AS author_id, c.body, c.created_at FROM connect_schema.personal_post_comments c
        WHERE c.post_id = $1 AND c.deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM connect_schema.personal_blocks b WHERE (b.account_id = $2 AND b.blocked_id = c.author_id) OR (b.account_id = c.author_id AND b.blocked_id = $2))
        ORDER BY c.created_at LIMIT 500`,
      [post.id, me],
    )).rows;
    const people = await this.people(db, rows.map((r) => r.author_id));
    return rows.map((r) => ({ id: r.id, author: ConnectPersonal.person(people, r.author_id), mine: r.author_id.toLowerCase() === me, body: r.body, createdAt: iso(r.created_at) as string }));
  }

  async addComment(p: CustomerPrincipal, postId: unknown, body: { body?: unknown }): Promise<ConnectDiaryComment[]> {
    await this.assertPersonal(p);
    const me = p.accountId.toLowerCase();
    await this.limit('diary-comment', me);
    let text: string;
    try {
      text = diaryCommentOf(body?.body);
    } catch (error) {
      this.diaryError(error);
    }
    const db = await this.databases.pool(p.tenantId);
    const post = await this.visiblePost(db, me, postId);
    await db.query(`INSERT INTO connect_schema.personal_post_comments (post_id, author_id, body) VALUES ($1, $2, $3)`, [post.id, me, text]);
    return this.comments(p, post.id);
  }

  /** Xoá bình luận: người viết bình luận hoặc chủ bài. */
  async deleteComment(p: CustomerPrincipal, postId: unknown, commentId: unknown): Promise<void> {
    await this.assertPersonal(p);
    const me = p.accountId.toLowerCase();
    const db = await this.databases.pool(p.tenantId);
    const post = await this.visiblePost(db, me, postId);
    const cid = requireUuid(commentId, 'Mã bình luận');
    const done = await db.query(
      `UPDATE connect_schema.personal_post_comments SET deleted_at = now() WHERE id = $1 AND post_id = $2 AND deleted_at IS NULL AND (author_id = $3 OR $4)`,
      [cid, post.id, me, post.author_id.toLowerCase() === me],
    );
    if ((done.rowCount ?? 0) === 0) throw new NotFoundException('Không tìm thấy bình luận.');
  }

  async initiateMedia(p: CustomerPrincipal, body: InitiateDiaryMediaBody): Promise<InitiateDiaryMediaResponse> {
    const settings = await this.assertPersonal(p);
    const me = p.accountId.toLowerCase();
    await this.limit('diary-media', me);
    const contentType = typeof body?.contentType === 'string' ? body.contentType.toLowerCase().split(';')[0].trim() : '';
    if (!isDiaryImageType(contentType)) throw new BadRequestException('Nhật ký chỉ nhận ảnh JPG, PNG, WebP, GIF hoặc HEIC.');
    const sizeBytes = Number(body?.sizeBytes);
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) throw new BadRequestException('Dung lượng ảnh không hợp lệ.');
    if (sizeBytes > settings.diaryImageMaxMb * 1_048_576) throw new BadRequestException(`Mỗi ảnh tối đa ${settings.diaryImageMaxMb} MB.`);
    const id = randomUUID();
    const key = `tenants/${p.tenantId}/connect/personal/diary/${me}/${id}`;
    const db = await this.databases.pool(p.tenantId);
    const pending = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM connect_schema.personal_post_media WHERE owner_id = $1 AND post_id IS NULL`, [me])).rows[0]?.n ?? 0;
    if (pending >= 40) throw new HttpException({ statusCode: 429, code: 'RATE_LIMITED', message: 'Bạn có quá nhiều ảnh chưa đăng. Đăng hoặc bỏ bớt rồi thử lại.' }, HttpStatus.TOO_MANY_REQUESTS);
    await db.query(`INSERT INTO connect_schema.personal_post_media (id, owner_id, storage_key, content_type, size_bytes) VALUES ($1, $2, $3, $4, $5)`, [id, me, key, contentType, sizeBytes]);
    return { id, uploadUrl: await this.storage.createUploadUrl({ key, contentType, sizeBytes }), uploadHeaders: { 'content-type': contentType } };
  }

  async completeMedia(p: CustomerPrincipal, mediaId: unknown): Promise<{ readonly id: string }> {
    await this.assertPersonal(p);
    const id = requireUuid(mediaId, 'Mã ảnh');
    const db = await this.databases.pool(p.tenantId);
    const row = (await db.query<{ storage_key: string; size_bytes: string; completed: boolean }>(`SELECT storage_key, size_bytes, completed FROM connect_schema.personal_post_media WHERE id = $1 AND owner_id = $2`, [id, p.accountId])).rows[0];
    if (!row) throw new NotFoundException('Không tìm thấy ảnh.');
    if (row.completed) return { id };
    let actual: number;
    try {
      actual = (await this.storage.objectMetadata(row.storage_key)).sizeBytes;
    } catch {
      throw new ConflictException('Ảnh chưa tải lên xong. Vui lòng thử lại.');
    }
    if (actual !== Number(row.size_bytes)) {
      await this.storage.deleteObjects([row.storage_key]).catch(() => undefined);
      await db.query(`DELETE FROM connect_schema.personal_post_media WHERE id = $1`, [id]);
      throw new ConflictException('Dung lượng ảnh không khớp với khai báo nên đã bị xoá. Vui lòng tải lại.');
    }
    await db.query(`UPDATE connect_schema.personal_post_media SET completed = true WHERE id = $1`, [id]);
    return { id };
  }

  private async identityOf(p: CustomerPrincipal): Promise<AccountRow | null> {
    const db = await this.databases.pool(p.tenantId);
    const identityId = (await db.query<{ identity_id: string | null }>(`SELECT identity_id::text AS identity_id FROM connect_schema.customer_accounts WHERE id = $1`, [p.accountId])).rows[0]?.identity_id;
    return identityId ? this.accounts.byId(identityId) : null;
  }

  /* ===================================== Tệp "chỉ lưu điện thoại" ===================================== */

  /**
   * Gọi từ `GET chat/attachments/:id/url` của khách TRƯỚC khi ký URL (chỉ khi thẻ là của vùng cá nhân): tệp đã bị xoá khỏi kho → 410 `relay_expired`; người nhận
   * (không phải người gửi) tải → ghi "đã tải" để đủ người thì xoá tệp.
   */
  async beforeDownload(tenantId: string, accountId: string, attachment: Pick<store.AttachmentRow, 'id' | 'uploaded_by'>): Promise<void> {
    if (!(await this.registry.isPersonal(tenantId))) return;
    const db = await this.databases.pool(tenantId);
    if (!(await schemaReady(db, 'attachment_relays'))) return;
    const relay = (await db.query<{ purged_at: Date | null }>(`SELECT purged_at FROM connect_schema.attachment_relays WHERE attachment_id = $1`, [attachment.id])).rows[0];
    if (relay?.purged_at) {
      throw new GoneException({ statusCode: 410, code: CONNECT_PERSONAL_ERRORS.relayExpired, message: 'Tệp chỉ được lưu trên điện thoại của người nhận và đã được xoá khỏi máy chủ.' });
    }
    if (attachment.uploaded_by.toLowerCase() === accountId.toLowerCase()) return;
    await db.query(`INSERT INTO connect_schema.attachment_downloads (attachment_id, account_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [attachment.id, accountId]);
  }

  async maxFileMb(tenantId: string): Promise<number | null> {
    if (!(await this.registry.isPersonal(tenantId))) return null;
    return (await this.registry.info()).settings.relayFileMaxMb;
  }

  /**
   * Quét tệp chuyển tạm của vùng cá nhân: ghi hạn cho tệp mới gửi (lúc gửi + `relayTtlDays`), rồi xoá khỏi kho tệp đã quá hạn hoặc mọi người nhận (thành viên lúc gửi,
   * trừ người gửi, còn trong nhóm) đã tải. Trả số tệp đã xoá. Gọi lại nhiều lần an toàn (xoá object là idempotent).
   */
  async sweepRelays(): Promise<number> {
    const info = await this.registry.info();
    if (!info.tenantId) return 0;
    const db = await this.databases.pool(info.tenantId);
    if (!(await schemaReady(db, 'attachment_relays'))) return 0;
    await db.query(
      `INSERT INTO connect_schema.attachment_relays (attachment_id, conversation_id, uploaded_by, expires_at)
       SELECT a.id, a.conversation_id, a.uploaded_by, a.created_at + make_interval(days => $1::int) FROM connect_schema.attachments a
        WHERE a.completed AND a.message_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM connect_schema.attachment_relays r WHERE r.attachment_id = a.id)
       ON CONFLICT (attachment_id) DO NOTHING`,
      [info.settings.relayTtlDays],
    );
    const live = (await db.query<{ attachment_id: string; conversation_id: string; uploaded_by: string; expires_at: Date; created_at: Date; storage_key: string }>(
      `SELECT r.attachment_id::text AS attachment_id, r.conversation_id::text AS conversation_id, r.uploaded_by::text AS uploaded_by, r.expires_at, a.created_at, a.storage_key
         FROM connect_schema.attachment_relays r JOIN connect_schema.attachments a ON a.id = r.attachment_id
        WHERE r.purged_at IS NULL ORDER BY r.expires_at LIMIT 2000`,
    )).rows;
    let purged = 0;
    const now = this.now();
    for (const relay of live) {
      const recipients = (await db.query<{ id: string }>(
        `SELECT participant_id::text AS id FROM connect_schema.participants WHERE conversation_id = $1 AND participant_type = 'customer' AND left_at IS NULL AND participant_id <> $2 AND joined_at <= $3`,
        [relay.conversation_id, relay.uploaded_by, relay.created_at],
      )).rows.map((r) => r.id.toLowerCase());
      const downloads = new Map((await db.query<{ account_id: string; downloaded_at: Date }>(
        `SELECT account_id::text AS account_id, downloaded_at FROM connect_schema.attachment_downloads WHERE attachment_id = $1`,
        [relay.attachment_id],
      )).rows.map((r) => [r.account_id.toLowerCase(), new Date(r.downloaded_at)] as [string, Date]));
      if (!relayPurgeDue({ now, expiresAt: new Date(relay.expires_at), recipients, downloads, graceMs: RELAY_DOWNLOAD_GRACE_MS })) continue;
      const result = await this.storage.deleteObjects([relay.storage_key]).catch(() => ({ failed: [relay.storage_key] }));
      if (result.failed.length > 0) continue;
      await db.query(`UPDATE connect_schema.attachment_relays SET purged_at = now() WHERE attachment_id = $1 AND purged_at IS NULL`, [relay.attachment_id]);
      purged += 1;
    }
    // Ảnh nhật ký tải lên mà không đăng quá 24 giờ.
    const orphans = (await db.query<{ storage_key: string }>(`DELETE FROM connect_schema.personal_post_media WHERE post_id IS NULL AND created_at < now() - interval '24 hours' RETURNING storage_key`)).rows.map((r) => r.storage_key);
    if (orphans.length > 0) await this.storage.deleteObjects(orphans).catch(() => undefined);
    return purged;
  }

  /* ===================================== Xoá tài khoản ===================================== */

  /**
   * Tài khoản dùng chung bị xoá (W0 `account/delete`): xoá DỮ LIỆU CÁ NHÂN của người đó — bài nhật ký (+ ảnh), thích, bình luận, bạn bè, lời mời, chặn, thành viên mọi
   * nhóm cá nhân (trưởng nhóm thì nhường cho thành viên vào sớm nhất), chat 1-1 thành chỉ xem lại, tệp họ đã gửi (xoá khỏi kho), mọi phiên/thiết bị; tên thành
   * "Tài khoản đã xoá". Tin đã gửi trong nhóm của người khác giữ lại như lịch sử của nhóm. Gọi lại an toàn; lỗi thì lượt quét định kỳ làm lại.
   */
  async purgeAccount(identityId: string): Promise<void> {
    const info = await this.registry.info();
    const link = (await this.platformPool.query<{ id: string; purged_at: Date | null }>(
      `SELECT customer_account_id::text AS id, purged_at FROM connect_platform_schema.personal_accounts WHERE identity_id = $1`,
      [identityId],
    ).catch(() => ({ rows: [] as Array<{ id: string; purged_at: Date | null }> }))).rows[0];
    if (!link || link.purged_at || !info.tenantId) return;
    const tenantId = info.tenantId;
    const me = link.id.toLowerCase();
    const keys = await this.databases.transaction(tenantId, async (db) => {
      const media = (await db.query<{ storage_key: string }>(`DELETE FROM connect_schema.personal_post_media WHERE owner_id = $1 RETURNING storage_key`, [me])).rows.map((r) => r.storage_key);
      await db.query(`DELETE FROM connect_schema.personal_posts WHERE author_id = $1`, [me]);
      await db.query(`DELETE FROM connect_schema.personal_post_likes WHERE account_id = $1`, [me]);
      await db.query(`DELETE FROM connect_schema.personal_post_comments WHERE author_id = $1`, [me]);
      const friends = (await db.query<{ friend_id: string }>(`SELECT friend_id::text AS friend_id FROM connect_schema.personal_friends WHERE account_id = $1`, [me])).rows;
      for (const f of friends) await this.endFriendship(db, tenantId, me, f.friend_id.toLowerCase());
      await db.query(`DELETE FROM connect_schema.personal_friend_requests WHERE from_id = $1 OR to_id = $1`, [me]);
      await db.query(`DELETE FROM connect_schema.personal_blocks WHERE account_id = $1 OR blocked_id = $1`, [me]);
      const groups = (await db.query<{ conversation_id: string; role: string }>(
        `SELECT conversation_id::text AS conversation_id, role FROM connect_schema.participants WHERE participant_type = 'customer' AND participant_id = $1 AND left_at IS NULL`,
        [me],
      )).rows;
      for (const g of groups) {
        await db.query(`UPDATE connect_schema.participants SET left_at = now() WHERE conversation_id = $1 AND participant_type = 'customer' AND participant_id = $2`, [g.conversation_id, me]);
        if (g.role === 'owner') {
          await db.query(
            `UPDATE connect_schema.participants SET role = 'owner' WHERE (conversation_id, participant_type, participant_id) = (
               SELECT conversation_id, participant_type, participant_id FROM connect_schema.participants WHERE conversation_id = $1 AND left_at IS NULL ORDER BY joined_at LIMIT 1)`,
            [g.conversation_id],
          );
        }
        await db.query(`DELETE FROM connect_schema.group_join_requests WHERE conversation_id = $1 AND customer_id = $2`, [g.conversation_id, me]).catch(() => undefined);
      }
      const files = (await db.query<{ id: string; storage_key: string }>(`SELECT id::text AS id, storage_key FROM connect_schema.attachments WHERE uploaded_by_type = 'customer' AND uploaded_by = $1`, [me])).rows;
      for (const f of files) {
        await db.query(
          `INSERT INTO connect_schema.attachment_relays (attachment_id, conversation_id, uploaded_by, expires_at, purged_at)
           SELECT id, conversation_id, uploaded_by, now(), now() FROM connect_schema.attachments WHERE id = $1
           ON CONFLICT (attachment_id) DO UPDATE SET purged_at = coalesce(connect_schema.attachment_relays.purged_at, now())`,
          [f.id],
        );
      }
      await db.query(`DELETE FROM connect_schema.attachment_downloads WHERE account_id = $1`, [me]);
      await db.query(`UPDATE connect_schema.customer_invitations SET revoked_at = coalesce(revoked_at, now()) WHERE created_by = $1 AND revoked_at IS NULL`, [me]);
      await store.revokeAccountSessions(db, me);
      await db.query(`UPDATE connect_schema.customer_accounts SET status = 'deleted', display_name = 'Tài khoản đã xoá', identity_id = NULL, updated_at = now() WHERE id = $1`, [me]);
      await store.audit(db, { actorType: 'system', actorId: null, action: 'personal.purge', targetType: 'customer', targetId: me, detail: { posts: true, friends: friends.length, groups: groups.length, files: files.length } });
      return [...media, ...files.map((f) => f.storage_key)];
    });
    if (keys.length > 0) await this.storage.deleteObjects(keys).catch(() => undefined);
    await this.platformPool.query(`UPDATE connect_platform_schema.personal_accounts SET purged_at = now() WHERE identity_id = $1`, [identityId]);
  }

  /** Tài khoản đã xoá (`deleted_at`) mà dữ liệu cá nhân chưa xoá xong (lỗi lúc xoá): làm lại. */
  async sweepDeletedAccounts(): Promise<number> {
    const rows = (await this.platformPool.query<{ identity_id: string }>(
      `SELECT pa.identity_id::text AS identity_id FROM connect_platform_schema.personal_accounts pa JOIN connect_platform_schema.connect_identities i ON i.id = pa.identity_id
        WHERE pa.purged_at IS NULL AND i.deleted_at IS NOT NULL LIMIT 100`,
    ).catch(() => ({ rows: [] as Array<{ identity_id: string }> }))).rows;
    for (const row of rows) await this.purgeAccount(row.identity_id).catch((error: unknown) => this.logger.warn(`personal purge failed: ${(error as Error).message}`));
    return rows.length;
  }

  /** Quét định kỳ (mỗi 30 phút, lệch ngẫu nhiên): tệp chuyển tạm, ảnh nhật ký bỏ dở, tài khoản đã xoá. Nhiều bản api chạy cùng lúc vẫn an toàn. */
  start(): void {
    if (this.timer || process.env['NODE_ENV'] === 'test') return;
    const run = async () => {
      try {
        await this.sweepRelays();
        await this.sweepDeletedAccounts();
      } catch (error) {
        this.logger.warn(`personal sweep failed: ${(error as Error).message}`);
      }
    };
    this.timer = setInterval(() => void run(), SWEEP_EVERY_MS + Math.floor(Math.random() * 60_000));
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
