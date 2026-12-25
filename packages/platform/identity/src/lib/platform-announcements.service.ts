import { randomUUID } from 'node:crypto';
import { type createPostgresPool, inTransaction } from '@enterprise-platform/adapter-database';
import type {
  PlatformAdminPrincipal,
  PlatformAnnouncement,
  PlatformAnnouncementKind,
  PlatformAnnouncementScope,
  PlatformAnnouncementTarget,
  PlatformAnnouncementView,
  SendPlatformAnnouncementRequest,
} from '@enterprise-platform/contracts-identity';
import {
  createIntegrationEvent,
  PLATFORM_ANNOUNCEMENT_PUBLISHED,
  type PlatformAnnouncementPublishedPayload,
} from '@enterprise-platform/contracts-integration';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { audit } from './tenant-limits-db.js';

type Pool = ReturnType<typeof createPostgresPool>;

/** Đếm người dùng đang hoạt động của một doanh nghiệp (`TenantUsageService.usage(id, 'active_users')` thoả giao diện này). */
export interface ActiveUserCounter {
  usage(tenantId: string, resourceKey: string): Promise<{ readonly used: number }>;
}

export interface PlatformAnnouncementsOptions {
  /** Số doanh nghiệp đếm cùng lúc. */
  readonly concurrency?: number;
  /** Thời gian tối đa đếm một doanh nghiệp; quá thì coi là không đếm được (null), không chặn việc gửi. */
  readonly tenantTimeoutMs?: number;
  readonly historyLimit?: number;
}

interface AnnouncementRow {
  id: string;
  kind: PlatformAnnouncementKind;
  title: string;
  body: string;
  scope: PlatformAnnouncementScope;
  tenant_count: number;
  recipient_estimate: number | null;
  created_at: Date;
  created_by_name: string | null;
  tenants: { id: string; name: string }[] | null;
}

const SELECT_ANNOUNCEMENT = `SELECT a.id, a.kind, a.title, a.body, a.scope, coalesce(cardinality(a.tenant_ids), 0)::int AS tenant_count,
        a.recipient_estimate, a.created_at, a.created_by_name,
        (SELECT coalesce(json_agg(json_build_object('id', t.id, 'name', t.name) ORDER BY t.name), '[]'::json)
           FROM tenancy_schema.tenants t WHERE t.id = ANY(a.tenant_ids)) AS tenants
   FROM subscription_schema.platform_announcements a`;

/** Doanh nghiệp nhận được thông báo: đang hoạt động và không phải tenant hệ thống (vùng Cá nhân của SVN Connect). */
const ACTIVE_TENANTS = `SELECT id, slug, name FROM tenancy_schema.tenants
  WHERE status = 'active' AND system_kind IS NULL ORDER BY name, slug`;

function missingTable(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === '42P01';
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toAnnouncement(row: AnnouncementRow): PlatformAnnouncement {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    scope: row.scope,
    tenants: row.tenants ?? [],
    tenantCount: Number(row.tenant_count),
    recipientCount: row.recipient_estimate === null ? null : Number(row.recipient_estimate),
    createdAt: toIso(row.created_at),
    createdByName: row.created_by_name,
  };
}

/**
 * Thông báo hệ thống của Super admin. Gửi = MỘT giao dịch ở DB nền tảng: dòng lịch sử + mỗi doanh nghiệp một sự kiện
 * `platform.announcement.published` trong outbox nền tảng + nhật ký audit. Worker phát outbox lên RabbitMQ, notification-worker tạo
 * thông báo cho mọi người dùng đang hoạt động của từng doanh nghiệp (chuông web, đẩy mobile, trợ lý máy tính). Mỗi doanh nghiệp là
 * một sự kiện riêng nên lỗi ở một doanh nghiệp (DB chậm, thử lại) không chặn doanh nghiệp khác; sự kiện nhận lại bị bỏ qua theo
 * mã sự kiện + người nhận. Mã thông báo do trình duyệt tạo: gửi lại cùng mã trả về bản đã gửi, không phát thêm.
 */
export class PlatformAnnouncementsService {
  private readonly concurrency: number;
  private readonly tenantTimeoutMs: number;
  private readonly historyLimit: number;

  constructor(
    private readonly pool: Pool,
    private readonly counter: ActiveUserCounter,
    options: PlatformAnnouncementsOptions = {},
  ) {
    this.concurrency = options.concurrency ?? 3;
    this.tenantTimeoutMs = options.tenantTimeoutMs ?? 5_000;
    this.historyLimit = options.historyLimit ?? 200;
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }

  /** Doanh nghiệp có thể nhận thông báo, kèm số người dùng đang hoạt động (để Super admin thấy số người dự kiến trước khi gửi). */
  async targets(): Promise<PlatformAnnouncementTarget[]> {
    const tenants = await this.pool.query<{ id: string; slug: string; name: string }>(ACTIVE_TENANTS);
    const results: PlatformAnnouncementTarget[] = new Array(tenants.rows.length);
    let next = 0;
    const worker = async () => {
      for (;;) {
        const index = next++;
        if (index >= tenants.rows.length) return;
        const row = tenants.rows[index];
        results[index] = { id: row.id, slug: row.slug, name: row.name, activeUsers: await this.activeUsers(row.id) };
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(this.concurrency, tenants.rows.length)) }, worker));
    return results;
  }

  async list(): Promise<PlatformAnnouncement[]> {
    try {
      const result = await this.pool.query<AnnouncementRow>(`${SELECT_ANNOUNCEMENT} ORDER BY a.created_at DESC LIMIT $1`, [
        this.historyLimit,
      ]);
      return result.rows.map(toAnnouncement);
    } catch (error) {
      // Chưa chạy migration 0040: chưa có gì đã gửi.
      if (missingTable(error)) return [];
      throw error;
    }
  }

  async send(input: SendPlatformAnnouncementRequest, admin: PlatformAdminPrincipal): Promise<PlatformAnnouncement> {
    const existing = await this.find(input.id);
    if (existing) return existing;

    const active = await this.targets();
    let recipients: PlatformAnnouncementTarget[];
    if (input.scope === 'all') {
      recipients = active;
    } else {
      const byId = new Map(active.map((tenant) => [tenant.id.toLowerCase(), tenant]));
      const missing = (input.tenantIds ?? []).filter((id) => !byId.has(id.toLowerCase()));
      if (missing.length > 0)
        throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Có doanh nghiệp đã chọn không còn hoạt động. Tải lại rồi chọn lại.' });
      recipients = (input.tenantIds ?? []).map((id) => byId.get(id.toLowerCase()) as PlatformAnnouncementTarget);
    }
    if (recipients.length === 0)
      throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Chưa có doanh nghiệp nào đang hoạt động để gửi.' });
    const counts = recipients.map((tenant) => tenant.activeUsers);
    const estimate = counts.every((count) => count === null) ? null : counts.reduce<number>((sum, count) => sum + (count ?? 0), 0);

    await inTransaction(this.pool, async (client) => {
      const row = await client.query(
        `INSERT INTO subscription_schema.platform_announcements
           (id, kind, title, body, scope, tenant_ids, recipient_estimate, created_by, created_by_name)
         VALUES ($1, $2, $3, $4, $5, $6::uuid[], $7, $8, $9)
         ON CONFLICT (id) DO NOTHING
         RETURNING id`,
        [
          input.id,
          input.kind,
          input.title,
          input.body,
          input.scope,
          recipients.map((tenant) => tenant.id),
          estimate,
          admin.userId,
          (admin.displayName || admin.email || '').slice(0, 200) || null,
        ],
      );
      // Lần gửi khác cùng mã vừa ghi xong (bấm hai lần): không phát thêm.
      if (!row.rowCount) return;
      for (const tenant of recipients) {
        const payload: PlatformAnnouncementPublishedPayload = {
          announcementId: input.id,
          kind: input.kind,
          title: input.title,
          body: input.body,
          actorUserId: null,
        };
        const event = createIntegrationEvent({
          id: randomUUID(),
          type: PLATFORM_ANNOUNCEMENT_PUBLISHED,
          version: 1,
          tenantId: tenant.id,
          source: 'platform-core',
          correlationId: input.id,
          payload,
        });
        await client.query(
          `INSERT INTO integration_schema.outbox_events
             (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
           VALUES ($1, 'platform-announcement', $2, $3, $4, $5::jsonb, $6)`,
          [event.id, input.id, event.type, event.version, JSON.stringify(event), event.occurredAt],
        );
      }
      await audit(client, admin.userId, null, 'platform.announcement.sent', {
        announcementId: input.id,
        kind: input.kind,
        title: input.title,
        scope: input.scope,
        tenantIds: recipients.map((tenant) => tenant.id),
        recipientEstimate: estimate,
      });
    });
    const saved = await this.find(input.id);
    if (!saved) throw new NotFoundException();
    return saved;
  }

  /** Người dùng của doanh nghiệp chỉ đọc được thông báo đã phát tới doanh nghiệp mình; không thì như không tồn tại. */
  async viewForTenant(id: string, tenantId: string): Promise<PlatformAnnouncementView> {
    let row: { id: string; kind: PlatformAnnouncementKind; title: string; body: string; created_at: Date } | undefined;
    try {
      const result = await this.pool.query<{ id: string; kind: PlatformAnnouncementKind; title: string; body: string; created_at: Date }>(
        `SELECT id, kind, title, body, created_at FROM subscription_schema.platform_announcements
          WHERE id = $1 AND $2::uuid = ANY(tenant_ids)`,
        [id, tenantId],
      );
      row = result.rows[0];
    } catch (error) {
      if (!missingTable(error)) throw error;
    }
    if (!row) throw new NotFoundException({ code: 'ANNOUNCEMENT_NOT_FOUND', message: 'Không tìm thấy thông báo.' });
    return { id: row.id, kind: row.kind, title: row.title, body: row.body, createdAt: toIso(row.created_at) };
  }

  private async find(id: string): Promise<PlatformAnnouncement | undefined> {
    const result = await this.pool.query<AnnouncementRow>(`${SELECT_ANNOUNCEMENT} WHERE a.id = $1`, [id]);
    return result.rows[0] ? toAnnouncement(result.rows[0]) : undefined;
  }

  private async activeUsers(tenantId: string): Promise<number | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const value = await Promise.race([
        this.counter.usage(tenantId, 'active_users'),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('timeout')), this.tenantTimeoutMs);
        }),
      ]);
      return Number(value.used);
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
