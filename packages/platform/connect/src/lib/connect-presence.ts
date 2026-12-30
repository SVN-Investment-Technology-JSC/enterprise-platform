import { timingSafeEqual } from 'node:crypto';
import { parsePresenceIds, type ConnectPresenceItem, type ConnectPresenceResponse } from '@enterprise-platform/contracts-connect';
import { connectPresenceSpace, PRESENCE_KEYS } from '@enterprise-platform/contracts-realtime';
import { Controller, Get, Header, Inject, NotFoundException, Param, Query, Req, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import type { Pool } from 'pg';
import { createClient } from 'redis';
import { ConnectAuthService } from './connect-auth.service.js';
import type { ConnectChat, Viewer } from './connect-chat.service.js';
import { customerViewer } from './connect-customer.service.js';
import type { ConnectDatabases } from './connect-deps.js';
import { ConnectStaffService, type StaffPrincipal } from './connect-staff.service.js';
import { TenantCoreAccess } from '@enterprise-platform/platform-identity';

const NO_STORE = 'no-store';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Khách thấy tối đa chừng này nhân viên mỗi hội thoại (người phụ trách + người nhắn gần nhất). */
const STAFF_PER_CONVERSATION = 5;
/** Tín hiệu vào/rời mạng của một khách tới tối đa chừng này nhân viên. */
const MAX_RECIPIENTS = 50;

export interface PresenceState {
  readonly online: boolean;
  readonly lastSeenAt: string | null;
}

/**
 * Nơi đọc trạng thái trực tuyến do realtime-api ghi (Valkey, khoá `PRESENCE_KEYS`). Lỗi / chưa cấu hình: map rỗng = "chưa biết" (giao diện không hiện gì,
 * không bao giờ báo sai là ngoại tuyến).
 */
export interface PresenceSource {
  read(space: string, ids: readonly string[], now: number): Promise<Map<string, PresenceState>>;
}

type RedisLike = ReturnType<typeof createClient>;

export class ValkeyPresenceSource implements PresenceSource {
  private readonly client: RedisLike;
  private ready: Promise<unknown> | undefined;

  constructor(url: string) {
    this.client = createClient({ url, socket: { reconnectStrategy: (retries) => Math.min(retries * 200, 3_000), connectTimeout: 2_000 } });
    this.client.on('error', () => undefined);
  }

  async read(space: string, ids: readonly string[], now: number): Promise<Map<string, PresenceState>> {
    const out = new Map<string, PresenceState>();
    if (ids.length === 0) return out;
    try {
      this.ready ??= this.client.connect();
      await this.ready;
      const multi = this.client.multi();
      for (const id of ids) multi.zCount(PRESENCE_KEYS.sockets(space, id), now, '+inf');
      multi.hmGet(PRESENCE_KEYS.lastSeen(space), [...ids]);
      const replies = (await multi.exec()) as unknown[];
      const seen = (Array.isArray(replies[ids.length]) ? replies[ids.length] : []) as Array<string | null>;
      ids.forEach((id, index) => {
        const online = Number(replies[index] ?? 0) > 0;
        const at = seen[index];
        out.set(id, { online, lastSeenAt: online || typeof at !== 'string' ? null : at });
      });
      return out;
    } catch {
      return new Map();
    }
  }

  async close(): Promise<void> {
    if (this.ready) await this.client.quit().catch(() => undefined);
  }
}

/** Không có VALKEY_URL (dev một tiến trình): không biết ai trực tuyến. */
export const NO_PRESENCE: PresenceSource = { read: async () => new Map() };

export function presenceSourceFromEnv(env: NodeJS.ProcessEnv = process.env): PresenceSource {
  const url = env['VALKEY_URL']?.trim();
  return url ? new ValkeyPresenceSource(url) : NO_PRESENCE;
}

/** Nhân viên trong `ids` đã bật "Ẩn trạng thái hoạt động" (chat nội bộ, migration core 0094): khách không thấy họ trực tuyến. Chưa có bảng/cột: không ai. */
async function presenceHiddenStaff(db: Pick<Pool, 'query'>, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  try {
    const ready = (await db.query<{ ready: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'chat_schema' AND table_name = 'user_settings' AND column_name = 'hide_presence') AS ready`,
    )).rows[0]?.ready;
    if (!ready) return new Set();
    const rows = (await db.query<{ user_id: string }>(
      `SELECT user_id::text AS user_id FROM chat_schema.user_settings WHERE hide_presence AND user_id = ANY($1::uuid[])`,
      [ids.filter((id) => UUID.test(id))],
    )).rows;
    return new Set(rows.map((row) => row.user_id.toLowerCase()));
  } catch {
    // Không đọc được: thà không hiện ai còn hơn hiện người đã ẩn.
    return new Set(ids.map((id) => id.toLowerCase()));
  }
}

/**
 * Trạng thái trực tuyến trong chat với khách (hợp đồng `connect-presence.ts` của contracts-connect).
 *  - Nhân viên xem KHÁCH của các hội thoại 1-1 mình xem được (đúng luật của `ConnectChat.access` cho hội thoại 1-1, gom một lượt: hội thoại riêng của nhân viên khác bị
 *    bỏ, còn lại lọc theo phạm vi xem khách), chỉ khách bật "Hiện trạng thái trực tuyến".
 *  - Khách xem NHÂN VIÊN đã hiện với mình ở hội thoại 1-1 mình là thành viên (người phụ trách + nhân viên đã nhắn), như `people` của khách.
 * Khách nằm ở không gian trực tuyến riêng (`connect:<tenant>`), không bao giờ ở danh sách trực tuyến của công ty.
 */
export class ConnectPresence {
  constructor(
    private readonly databases: ConnectDatabases,
    private readonly chat: Pick<ConnectChat, 'scope' | 'privacy'>,
    private readonly source: PresenceSource,
    private readonly now: () => number = Date.now,
  ) {}

  async forStaff(tenantId: string, viewer: Viewer, rawIds: unknown): Promise<ConnectPresenceResponse> {
    const ids = parsePresenceIds(rawIds);
    if (viewer.type !== 'staff' || ids.length === 0) return { items: [] };
    const db = await this.databases.pool(tenantId);
    const rows = (await db.query<{ id: string; customer_id: string; peer_staff_id: string | null }>(
      `SELECT c.id, c.customer_id, c.peer_staff_id FROM connect_schema.conversations c
        WHERE c.id = ANY($1::uuid[]) AND c.kind = 'direct' AND c.customer_id IS NOT NULL`,
      [ids],
    )).rows;
    // Hội thoại riêng của một nhân viên: chỉ chính người đó (như `access`); hội thoại chính: theo phạm vi xem khách.
    const own = rows.filter((row) => row.peer_staff_id === viewer.id);
    const shared = rows.filter((row) => row.peer_staff_id === null);
    let visible = new Set<string>();
    if (shared.length > 0) {
      const ctx = await this.chat.scope.context(tenantId, viewer.scope ?? { userId: viewer.id, viewAll: false, inboxShared: false, messageAny: false });
      visible = await this.chat.scope.visibleCustomerIds(db, ctx, shared.map((row) => row.customer_id));
    }
    const allowed = [...own, ...shared.filter((row) => visible.has(row.customer_id))];
    if (allowed.length === 0) return { items: [] };
    const privacy = await this.chat.privacy.of(tenantId, db, allowed.map((row) => row.customer_id));
    const shown = allowed.filter((row) => privacy.get(row.customer_id)?.showOnlineStatus !== false);
    const states = await this.source.read(connectPresenceSpace(tenantId), [...new Set(shown.map((row) => row.customer_id))], this.now());
    const items: ConnectPresenceItem[] = [];
    for (const row of shown) {
      const state = states.get(row.customer_id);
      if (state) items.push({ conversationId: row.id, participantType: 'customer', participantId: row.customer_id, ...state });
    }
    return { items };
  }

  async forCustomer(tenantId: string, viewer: Viewer, rawIds: unknown): Promise<ConnectPresenceResponse> {
    const ids = parsePresenceIds(rawIds);
    if (viewer.type !== 'customer' || ids.length === 0) return { items: [] };
    const db = await this.databases.pool(tenantId);
    const rows = (await db.query<{ id: string; owner: string | null }>(
      `SELECT c.id, COALESCE(c.peer_staff_id, c.assigned_user_id) AS owner FROM connect_schema.conversations c
         JOIN connect_schema.participants p ON p.conversation_id = c.id AND p.participant_type = 'customer' AND p.participant_id = $2 AND p.left_at IS NULL
        WHERE c.id = ANY($1::uuid[]) AND c.kind = 'direct'`,
      [ids, viewer.id],
    )).rows;
    if (rows.length === 0) return { items: [] };
    const posters = (await db.query<{ conversation_id: string; sender_id: string }>(
      `SELECT conversation_id, sender_id FROM (
         SELECT m.conversation_id, m.sender_id, row_number() OVER (PARTITION BY m.conversation_id ORDER BY max(m.seq) DESC) AS n
           FROM connect_schema.messages m
          WHERE m.conversation_id = ANY($1::uuid[]) AND m.sender_type = 'staff' AND m.sender_id IS NOT NULL
          GROUP BY m.conversation_id, m.sender_id
       ) x WHERE x.n <= $2`,
      [rows.map((row) => row.id), STAFF_PER_CONVERSATION],
    )).rows;
    const staffOf = new Map<string, string[]>();
    for (const row of rows) staffOf.set(row.id, row.owner ? [row.owner] : []);
    for (const poster of posters) {
      const list = staffOf.get(poster.conversation_id);
      if (list && !list.includes(poster.sender_id) && list.length < STAFF_PER_CONVERSATION) list.push(poster.sender_id);
    }
    const hidden = await presenceHiddenStaff(db, [...new Set([...staffOf.values()].flat())]);
    const staffIds = [...new Set([...staffOf.values()].flat())].filter((id) => !hidden.has(id.toLowerCase()));
    const states = await this.source.read(tenantId, staffIds, this.now());
    const items: ConnectPresenceItem[] = [];
    for (const [conversationId, list] of staffOf) {
      for (const staffId of list) {
        const state = states.get(staffId);
        if (state) items.push({ conversationId, participantType: 'staff', participantId: staffId, ...state });
      }
    }
    return { items };
  }

  /**
   * Nhân viên nhận tín hiệu khi một khách vào/rời mạng (đường nội bộ của realtime-api): người phụ trách, người được giao riêng và nhân viên trong các hội thoại 1-1 của
   * khách. Khách tắt "Hiện trạng thái trực tuyến": không ai nhận.
   */
  async recipients(tenantId: string, customerId: string): Promise<string[]> {
    const db = await this.databases.pool(tenantId);
    if ((await this.chat.privacy.one(tenantId, db, customerId)).showOnlineStatus === false) return [];
    const result = await db.query<{ id: string }>(
      `SELECT DISTINCT s.id FROM (
         SELECT c.assigned_user_id AS id FROM connect_schema.conversations c WHERE c.customer_id = $1 AND c.kind = 'direct'
         UNION SELECT c.peer_staff_id FROM connect_schema.conversations c WHERE c.customer_id = $1 AND c.kind = 'direct'
         UNION SELECT p.participant_id FROM connect_schema.participants p JOIN connect_schema.conversations c ON c.id = p.conversation_id
                WHERE c.customer_id = $1 AND c.kind = 'direct' AND p.participant_type = 'staff' AND p.left_at IS NULL
       ) s WHERE s.id IS NOT NULL LIMIT ${MAX_RECIPIENTS}`,
      [customerId],
    );
    return result.rows.map((row) => row.id);
  }
}

/** Nhân viên: `GET /api/platform/v1/connect/chat/presence?conversationIds=`. Quyền như mọi đường đọc chat với khách. */
@Controller('platform/v1/connect/chat')
export class ConnectPresenceStaffController {
  constructor(
    @Inject(TenantCoreAccess) private readonly access: TenantCoreAccess,
    @Inject(ConnectStaffService) private readonly staff: ConnectStaffService,
    @Inject(ConnectPresence) private readonly presence: ConnectPresence,
  ) {}

  @Get('presence')
  @Header('Cache-Control', NO_STORE)
  async presenceOf(@Req() request: Request, @Query('conversationIds') ids?: unknown): Promise<ConnectPresenceResponse> {
    const principal: StaffPrincipal = await this.access.authorizedPrincipal(request);
    const { tenantId, viewer } = await this.staff.chatFor(principal);
    return this.presence.forStaff(tenantId, viewer, ids);
  }
}

/** Khách (và tài khoản ERP làm khách qua cầu nối): `GET /api/connect/v1/chat/presence?conversationIds=`. */
@Controller('connect/v1/chat')
export class ConnectPresenceCustomerController {
  constructor(
    @Inject(ConnectAuthService) private readonly auth: ConnectAuthService,
    @Inject(ConnectPresence) private readonly presence: ConnectPresence,
  ) {}

  @Get('presence')
  @Header('Cache-Control', NO_STORE)
  async presenceOf(@Req() request: Request, @Query('conversationIds') ids?: unknown): Promise<ConnectPresenceResponse> {
    const principal = await this.auth.principal(request);
    return this.presence.forCustomer(principal.tenantId, customerViewer(principal), ids);
  }
}

/** Đường NỘI BỘ (`x-service-token`): realtime-api hỏi ai nhận tín hiệu khi một khách vào/rời mạng. */
@Controller('platform/internal/v1/connect')
export class ConnectPresenceInternalController {
  constructor(@Inject(ConnectPresence) private readonly presence: ConnectPresence) {}

  @Get('presence-recipients/:tenantId/:customerId')
  @Header('Cache-Control', NO_STORE)
  async recipients(@Req() request: Request, @Param('tenantId') tenantId: string, @Param('customerId') customerId: string): Promise<{ staffUserIds: string[] }> {
    const expected = process.env['INTERNAL_SERVICE_TOKEN'];
    const given = request.headers['x-service-token'];
    if (!expected || typeof given !== 'string' || given.length !== expected.length || !timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
      throw new UnauthorizedException('Service identity không hợp lệ.');
    }
    if (!UUID.test(tenantId) || !UUID.test(customerId)) throw new NotFoundException();
    return { staffUserIds: await this.presence.recipients(tenantId.toLowerCase(), customerId.toLowerCase()) };
  }
}
