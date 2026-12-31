import { randomUUID } from 'node:crypto';
import {
  AUDIT_AUTH_ACTIONS,
  AUDIT_AUTH_LABELS,
  AUDIT_CATEGORIES,
  AUDIT_CATEGORY_LABELS,
  AUDIT_EXPORT_MAX_ROWS,
  AUDIT_HOT_MIN_MONTHS,
  AUDIT_LOGIN_TRACE_ACTIONS,
  AUDIT_LOGIN_REASON_LABELS,
  AUDIT_OUTCOMES,
  AUDIT_OUTCOME_LABELS,
  AUDIT_PAGE_MAX,
  AUDIT_RETENTION_MAX_MONTHS,
  AUDIT_RETENTION_MIN_MONTHS,
  auditEventLabel,
  auditModuleLabel,
  type AuditArchiveView,
  type AuditCategory,
  type AuditDeviceUser,
  type AuditEventInput,
  type AuditEventPage,
  type AuditEventView,
  type AuditLoginAttempt,
  type AuditLoginTrace,
  type AuditOutcome,
  type AuditQuery,
  type AuditSettingsView,
  type AuditVerifyResult,
  type TenantAuditSettingsView,
} from '@enterprise-platform/contracts-identity';
import { createPostgresPool, verifyAuditChain, writeAuditEvents, type AuditRowInput } from '@enterprise-platform/adapter-database';
import { BadRequestException, Logger } from '@nestjs/common';

type Pool = ReturnType<typeof createPostgresPool>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_WINDOW_DAYS = 30;
const MAX_INGEST = 2000;

/** Lấy pool DB tenant (TenantCoreAccess.pool trong api; hàm giả trong test). */
export type TenantPoolResolver = (tenantId: string) => Promise<Pool>;

interface ListRow {
  id: string;
  seq: string;
  occurred_at: Date;
  actor_id: string | null;
  actor_name: string | null;
  actor_email: string | null;
  category: string;
  action: string;
  label: string;
  module: string | null;
  method: string | null;
  route: string | null;
  path: string | null;
  target_type: string | null;
  target_id: string | null;
  outcome: string;
  status: number | null;
  reason: string | null;
  ip: string | null;
  user_agent: string | null;
  device: string | null;
  duration_ms: number | null;
  detail: Record<string, unknown> | null;
}

export interface PlatformAuditRow {
  readonly id: string;
  readonly createdAt: string;
  readonly actorId: string | null;
  readonly actorKind: string | null;
  readonly actorName: string | null;
  readonly tenantId: string | null;
  readonly action: string;
  readonly label: string;
  readonly category: string | null;
  readonly outcome: string | null;
  readonly ip: string | null;
  readonly device: string | null;
  readonly route: string | null;
  readonly status: number | null;
  readonly metadata: Record<string, unknown>;
}

function isCategory(value: unknown): value is AuditCategory {
  return typeof value === 'string' && (AUDIT_CATEGORIES as readonly string[]).includes(value);
}

function isOutcome(value: unknown): value is AuditOutcome {
  return typeof value === 'string' && (AUDIT_OUTCOMES as readonly string[]).includes(value);
}

function iso(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) throw new BadRequestException('Thời gian không hợp lệ.');
  return new Date(ms).toISOString();
}

function encodeCursor(occurredAt: Date | string, seq: string | number): string {
  return Buffer.from(`${new Date(occurredAt).toISOString()}|${seq}`).toString('base64url');
}

function decodeCursor(cursor: string | undefined): { at: string; seq: number } | null {
  if (!cursor) return null;
  try {
    const [at, seq] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
    if (!at || !seq || !Number.isFinite(Date.parse(at)) || !/^\d+$/.test(seq)) throw new Error('bad');
    return { at, seq: Number(seq) };
  } catch {
    throw new BadRequestException('Con trỏ trang không hợp lệ.');
  }
}

function reasonLabel(reason: string | null): string | null {
  if (!reason) return null;
  return AUDIT_LOGIN_REASON_LABELS[reason] ?? reason;
}

export function auditView(row: ListRow): AuditEventView {
  const category = isCategory(row.category) ? row.category : 'other';
  const outcome = isOutcome(row.outcome) ? row.outcome : 'error';
  return {
    id: row.id,
    seq: Number(row.seq),
    occurredAt: new Date(row.occurred_at).toISOString(),
    actorId: row.actor_id,
    actorName: row.actor_name,
    actorEmail: row.actor_email,
    category,
    categoryLabel: AUDIT_CATEGORY_LABELS[category],
    action: row.action,
    label: row.label,
    module: row.module,
    moduleLabel: auditModuleLabel(row.module),
    method: row.method,
    route: row.route,
    path: row.path,
    targetType: row.target_type,
    targetId: row.target_id,
    outcome,
    outcomeLabel: AUDIT_OUTCOME_LABELS[outcome],
    status: row.status,
    reason: reasonLabel(row.reason),
    ip: row.ip,
    userAgent: row.user_agent,
    device: row.device,
    durationMs: row.duration_ms,
    detail: row.detail ?? {},
  };
}

/** Kiểm và chuẩn hoá truy vấn; mặc định 30 ngày gần nhất. */
export function parseAuditQuery(raw: Record<string, unknown>): AuditQuery & { from: string; to: string; limit: number } {
  const to = iso(raw['to']) ?? new Date().toISOString();
  const from = iso(raw['from']) ?? new Date(Date.parse(to) - DEFAULT_WINDOW_DAYS * 24 * 3600_000).toISOString();
  if (Date.parse(from) > Date.parse(to)) throw new BadRequestException('"Từ ngày" phải trước "Đến ngày".');
  const limitRaw = Number(raw['limit'] ?? 50);
  const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(AUDIT_PAGE_MAX, Math.floor(limitRaw))) : 50;
  const actorId = typeof raw['actorId'] === 'string' && raw['actorId'] ? raw['actorId'] : undefined;
  if (actorId && !UUID.test(actorId)) throw new BadRequestException('Người dùng không hợp lệ.');
  const category = raw['category'];
  if (category !== undefined && category !== '' && !isCategory(category)) throw new BadRequestException('Loại thao tác không hợp lệ.');
  const outcome = raw['outcome'];
  if (outcome !== undefined && outcome !== '' && !isOutcome(outcome)) throw new BadRequestException('Kết quả không hợp lệ.');
  const text = (key: string, max: number) => {
    const value = raw[key];
    return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
  };
  return {
    from,
    to,
    limit,
    ...(actorId ? { actorId } : {}),
    ...(isCategory(category) ? { category } : {}),
    ...(isOutcome(outcome) ? { outcome } : {}),
    ...(text('module', 64) ? { module: text('module', 64) } : {}),
    ...(text('ip', 64) ? { ip: text('ip', 64) } : {}),
    ...(text('q', 200) ? { q: text('q', 200) } : {}),
    ...(text('cursor', 200) ? { cursor: text('cursor', 200) } : {}),
  };
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let s = String(value);
  // Chặn công thức Excel (CSV injection).
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const VN_TIME = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

/**
 * Nhật ký hoạt động: nhận sự kiện từ các dịch vụ, ghi đăng nhập/bảo mật, tra cứu cho quản trị và cho chính người dùng, xuất CSV,
 * kiểm chuỗi, cấu hình thời hạn lưu (Super admin). docs/nhat-ky-hoat-dong.md.
 */
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(
    private readonly platform: Pool,
    private readonly tenantPool: TenantPoolResolver,
  ) {}

  /** Nhận lô sự kiện từ bộ ghi của một dịch vụ. Sự kiện không hợp lệ bị bỏ (đếm lại), lỗi ghi một tenant không chặn tenant khác. */
  async ingest(raw: unknown): Promise<{ accepted: number; rejected: number }> {
    const events = (raw as { events?: unknown })?.events;
    if (!Array.isArray(events)) throw new BadRequestException('Thiếu danh sách sự kiện.');
    if (events.length > MAX_INGEST) throw new BadRequestException(`Tối đa ${MAX_INGEST} sự kiện mỗi lần.`);
    const byTenant = new Map<string, AuditEventInput[]>();
    const platform: AuditEventInput[] = [];
    let rejected = 0;
    for (const item of events) {
      const event = item as AuditEventInput;
      if (!event || typeof event !== 'object' || !isCategory(event.category) || !isOutcome(event.outcome) || typeof event.action !== 'string' || !event.action) {
        rejected += 1;
        continue;
      }
      if (event.actorKind === 'platform-admin' || !event.tenantId) {
        platform.push(event);
      } else if (UUID.test(event.tenantId)) {
        const list = byTenant.get(event.tenantId) ?? [];
        list.push(event);
        byTenant.set(event.tenantId, list);
      } else {
        rejected += 1;
      }
    }
    let accepted = 0;
    for (const [tenantId, list] of byTenant) {
      try {
        await this.recordTenant(tenantId, list);
        accepted += list.length;
      } catch (error) {
        rejected += list.length;
        this.logger.error(`Không ghi được ${list.length} sự kiện nhật ký của tenant ${tenantId}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (platform.length > 0) {
      try {
        await this.recordPlatform(platform);
        accepted += platform.length;
      } catch (error) {
        rejected += platform.length;
        this.logger.error(`Không ghi được ${platform.length} sự kiện nhật ký nền tảng: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return { accepted, rejected };
  }

  /** Ghi vào nhật ký của một doanh nghiệp (nối chuỗi). */
  async recordTenant(tenantId: string, events: readonly AuditEventInput[]): Promise<void> {
    if (events.length === 0) return;
    const pool = await this.tenantPool(tenantId);
    const rows: AuditRowInput[] = events.map((event) => ({
      occurredAt: event.occurredAt,
      actorId: event.actorId,
      actorName: event.actorName ?? null,
      actorEmail: event.actorEmail ?? null,
      sessionId: event.sessionId ?? null,
      category: event.category,
      action: event.action,
      label: auditEventLabel(event),
      module: event.module ?? null,
      service: event.service ?? null,
      method: event.method ?? null,
      route: event.route ?? null,
      path: event.path ?? null,
      targetType: event.targetType ?? null,
      targetId: event.targetId ?? null,
      outcome: event.outcome,
      status: event.status ?? null,
      reason: event.reason ?? null,
      ip: event.ip ?? null,
      userAgent: event.userAgent ?? null,
      device: event.device ?? null,
      requestId: event.requestId ?? null,
      durationMs: event.durationMs ?? null,
      detail: event.detail ?? {},
    }));
    await writeAuditEvents(pool, rows);
  }

  /** Ghi không chặn luồng gọi (đăng nhập…): lỗi chỉ ghi log máy chủ. */
  recordTenantQuietly(tenantId: string, events: readonly AuditEventInput[]): void {
    void this.recordTenant(tenantId, events).catch((error: unknown) => {
      this.logger.error(`Không ghi được nhật ký (${events[0]?.action ?? '?'}) của tenant ${tenantId}: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  /** Nhật ký cấp nền tảng: thao tác của Super admin, đăng nhập sai không xác định được doanh nghiệp. */
  async recordPlatform(events: readonly AuditEventInput[]): Promise<void> {
    for (const event of events) {
      const metadata = {
        method: event.method ?? null,
        path: event.path ?? null,
        targetType: event.targetType ?? null,
        targetId: event.targetId ?? null,
        reason: event.reason ?? null,
        service: event.service ?? null,
        module: event.module ?? null,
        requestId: event.requestId ?? null,
        durationMs: event.durationMs ?? null,
        actorEmail: event.actorEmail ?? null,
        ...(event.detail ?? {}),
      };
      await this.platform.query(
        `INSERT INTO audit_schema.audit_logs
           (id, actor_id, tenant_id, action, metadata, created_at, actor_kind, actor_name, category, label, outcome, ip, user_agent, device, route, status)
         VALUES ($1, $2, $3, $4, $5::jsonb, coalesce($6::timestamptz, now()), $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
        [
          randomUUID(),
          event.actorId && UUID.test(event.actorId) ? event.actorId : null,
          event.tenantId && UUID.test(event.tenantId) ? event.tenantId : null,
          event.action.slice(0, 160),
          JSON.stringify(metadata),
          event.occurredAt ?? null,
          event.actorKind ?? null,
          event.actorName?.slice(0, 200) ?? null,
          event.category,
          auditEventLabel(event).slice(0, 300),
          event.outcome,
          event.ip?.slice(0, 64) ?? null,
          event.userAgent?.slice(0, 400) ?? null,
          event.device?.slice(0, 160) ?? null,
          event.route?.slice(0, 400) ?? null,
          typeof event.status === 'number' ? event.status : null,
        ],
      );
    }
  }

  recordPlatformQuietly(events: readonly AuditEventInput[]): void {
    void this.recordPlatform(events).catch((error: unknown) => {
      this.logger.error(`Không ghi được nhật ký nền tảng (${events[0]?.action ?? '?'}): ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  /** Trang nhật ký của một doanh nghiệp; `forcedActorId` = chỉ của chính người đó (trang "Lịch sử của tôi"). */
  async list(tenantId: string, raw: Record<string, unknown>, forcedActorId?: string): Promise<AuditEventPage> {
    const query = parseAuditQuery(raw);
    const { where, params } = this.filters(query, forcedActorId);
    const cursor = decodeCursor(query.cursor);
    if (cursor) {
      params.push(cursor.at, cursor.seq);
      where.push(`(occurred_at, seq) < ($${params.length - 1}::timestamptz, $${params.length}::bigint)`);
    }
    params.push(query.limit + 1);
    const pool = await this.tenantPool(tenantId);
    const result = await pool.query<ListRow>(
      `SELECT id, seq, occurred_at, actor_id, actor_name, actor_email, category, action, label, module, method, route, path, target_type,
              target_id, outcome, status, reason, ip, user_agent, device, duration_ms, detail
         FROM core_schema.audit_events
        WHERE ${where.join(' AND ')}
        ORDER BY occurred_at DESC, seq DESC
        LIMIT $${params.length}`,
      params,
    );
    const rows = result.rows.slice(0, query.limit);
    const lastRow = rows[rows.length - 1];
    return {
      items: rows.map(auditView),
      nextCursor: result.rows.length > query.limit && lastRow ? encodeCursor(lastRow.occurred_at, lastRow.seq) : null,
      from: query.from,
      to: query.to,
    };
  }

  /**
   * "Ai đã đăng nhập sai": các lần thử của một dòng nhật ký đăng nhập sai / bị chặn (chính nó) hoặc của cảnh báo "đăng nhập sai nhiều lần" (mọi lần thử vào tài khoản đó
   * trong cửa sổ của cảnh báo). Mỗi lần thử kèm người từng đăng nhập ĐÚNG trên cùng thiết bị (mã thiết bị `detail.deviceId`, 180 ngày). Lần thử cũ chưa có mã thiết bị thì
   * kèm gợi ý: người có hoạt động cùng IP và cùng chuỗi trình duyệt trong ±12 giờ (nhiều máy chung IP văn phòng nên chỉ là gợi ý).
   */
  async loginTrace(tenantId: string, seqValue: unknown): Promise<AuditLoginTrace> {
    const seq = Number(seqValue);
    if (!Number.isSafeInteger(seq) || seq <= 0) throw new BadRequestException('Số thứ tự không hợp lệ.');
    const pool = await this.tenantPool(tenantId);
    const source = (await pool.query<{ action: string; actor_id: string | null; occurred_at: Date; detail: Record<string, unknown> | null }>(
      `SELECT action, actor_id, occurred_at, detail FROM core_schema.audit_events WHERE seq = $1 LIMIT 1`,
      [seq],
    )).rows[0];
    if (!source || !AUDIT_LOGIN_TRACE_ACTIONS.includes(source.action)) return { attempts: [] };
    type AttemptRow = { seq: string; occurred_at: Date; action: string; reason: string | null; ip: string | null; device: string | null; user_agent: string | null; device_id: string | null };
    const columns = `seq, occurred_at, action, reason, ip, device, user_agent, detail->>'deviceId' AS device_id`;
    let rows: AttemptRow[];
    if (source.action === AUDIT_AUTH_ACTIONS.alertFailedLogins) {
      if (!source.actor_id) return { attempts: [] };
      const window = Math.min(Math.max(Number(source.detail?.['windowMinutes']) || 15, 1), 24 * 60);
      rows = (await pool.query<AttemptRow>(
        `SELECT ${columns} FROM core_schema.audit_events
          WHERE action = ANY($1::text[]) AND actor_id = $2::uuid
            AND occurred_at BETWEEN $3::timestamptz - make_interval(mins => $4 + 1) AND $3::timestamptz
          ORDER BY occurred_at, seq LIMIT 50`,
        [[AUDIT_AUTH_ACTIONS.loginFailed, AUDIT_AUTH_ACTIONS.loginBlocked], source.actor_id, source.occurred_at, window],
      )).rows;
    } else {
      rows = (await pool.query<AttemptRow>(`SELECT ${columns} FROM core_schema.audit_events WHERE seq = $1`, [seq])).rows;
    }
    const people = (list: { user_id: string; name: string | null; email: string | null; last_at: Date; n: string }[]): AuditDeviceUser[] =>
      list.map((r) => ({ userId: r.user_id, name: r.name, email: r.email, lastAt: new Date(r.last_at).toISOString(), count: Number(r.n) }));
    const byDevice = new Map<string, AuditDeviceUser[]>();
    const byNetwork = new Map<string, AuditDeviceUser[]>();
    const attempts: AuditLoginAttempt[] = [];
    for (const row of rows) {
      const deviceId = row.device_id && /^[0-9a-f]{8,64}$/.test(row.device_id) ? row.device_id : null;
      let deviceUsers: AuditDeviceUser[] = [];
      let sameNetwork: AuditDeviceUser[] = [];
      if (deviceId) {
        if (!byDevice.has(deviceId)) {
          byDevice.set(deviceId, people((await pool.query<{ user_id: string; name: string | null; email: string | null; last_at: Date; n: string }>(
            `SELECT actor_id AS user_id, max(actor_name) AS name, max(actor_email) AS email, max(occurred_at) AS last_at, count(*) AS n
               FROM core_schema.audit_events
              WHERE action = $1 AND outcome = 'success' AND actor_id IS NOT NULL AND detail->>'deviceId' = $2
                AND occurred_at > now() - interval '180 days'
              GROUP BY actor_id ORDER BY max(occurred_at) DESC LIMIT 5`,
            [AUDIT_AUTH_ACTIONS.loginSuccess, deviceId],
          )).rows));
        }
        deviceUsers = byDevice.get(deviceId) ?? [];
      } else if (row.ip && row.user_agent) {
        const key = `${row.ip}|${row.user_agent}|${new Date(row.occurred_at).toISOString().slice(0, 13)}`;
        if (!byNetwork.has(key)) {
          byNetwork.set(key, people((await pool.query<{ user_id: string; name: string | null; email: string | null; last_at: Date; n: string }>(
            `SELECT actor_id AS user_id, max(actor_name) AS name, max(actor_email) AS email, max(occurred_at) AS last_at, count(*) AS n
               FROM core_schema.audit_events
              WHERE ip = $1 AND user_agent = $2 AND actor_id IS NOT NULL AND outcome = 'success'
                AND occurred_at BETWEEN $3::timestamptz - interval '12 hours' AND $3::timestamptz + interval '12 hours'
              GROUP BY actor_id ORDER BY min(abs(extract(epoch FROM occurred_at - $3::timestamptz))) LIMIT 20`,
            [row.ip, row.user_agent, row.occurred_at],
          )).rows));
        }
        sameNetwork = byNetwork.get(key) ?? [];
      }
      attempts.push({
        seq: Number(row.seq),
        occurredAt: new Date(row.occurred_at).toISOString(),
        action: row.action,
        reason: reasonLabel(row.reason),
        ip: row.ip,
        device: row.device,
        userAgent: row.user_agent,
        hasDevice: deviceId !== null,
        deviceUsers,
        sameNetwork,
      });
    }
    return { attempts };
  }

  private filters(query: ReturnType<typeof parseAuditQuery>, forcedActorId?: string): { where: string[]; params: unknown[] } {
    const where: string[] = ['occurred_at >= $1::timestamptz', 'occurred_at <= $2::timestamptz'];
    const params: unknown[] = [query.from, query.to];
    const actor = forcedActorId ?? query.actorId;
    if (actor) {
      params.push(actor);
      where.push(`actor_id = $${params.length}::uuid`);
    }
    if (query.module) {
      params.push(query.module);
      where.push(`module = $${params.length}`);
    }
    if (query.category) {
      params.push(query.category);
      where.push(`category = $${params.length}`);
    }
    if (query.outcome) {
      params.push(query.outcome);
      where.push(`outcome = $${params.length}`);
    }
    if (query.ip) {
      params.push(query.ip);
      where.push(`ip = $${params.length}`);
    }
    if (query.q) {
      params.push(`%${escapeLike(query.q)}%`);
      const p = `$${params.length}`;
      where.push(
        `(label ILIKE ${p} OR path ILIKE ${p} OR actor_name ILIKE ${p} OR actor_email ILIKE ${p} OR target_id ILIKE ${p} OR ip ILIKE ${p} OR reason ILIKE ${p})`,
      );
    }
    return { where, params };
  }

  /** CSV (UTF-8 có BOM để Excel đọc đúng tiếng Việt), tối đa AUDIT_EXPORT_MAX_ROWS dòng, đọc theo trang. */
  async *exportCsv(tenantId: string, raw: Record<string, unknown>, forcedActorId?: string): AsyncGenerator<string> {
    yield '﻿';
    yield ['Thời gian', 'Người thực hiện', 'Email', 'Phân hệ', 'Thao tác', 'Loại', 'Kết quả', 'Đối tượng', 'Mã đối tượng', 'IP', 'Thiết bị', 'Lý do', 'Đường dẫn', 'Mã HTTP']
      .map(csvCell)
      .join(',') + '\r\n';
    let cursor: string | undefined;
    let total = 0;
    while (total < AUDIT_EXPORT_MAX_ROWS) {
      const page = await this.list(tenantId, { ...raw, limit: AUDIT_PAGE_MAX, ...(cursor ? { cursor } : {}) }, forcedActorId);
      for (const item of page.items) {
        yield [
          VN_TIME.format(new Date(item.occurredAt)),
          item.actorName ?? (item.actorId ? item.actorId : 'Chưa xác định'),
          item.actorEmail,
          item.moduleLabel,
          item.label,
          item.categoryLabel,
          item.outcomeLabel,
          item.targetType,
          item.targetId,
          item.ip,
          item.device,
          item.reason,
          item.path,
          item.status,
        ]
          .map(csvCell)
          .join(',') + '\r\n';
        total += 1;
        if (total >= AUDIT_EXPORT_MAX_ROWS) break;
      }
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
  }

  async verify(tenantId: string): Promise<AuditVerifyResult> {
    const pool = await this.tenantPool(tenantId);
    const result = await verifyAuditChain(pool);
    return { ...result, checkedAt: new Date().toISOString() };
  }

  async archives(tenantId: string): Promise<AuditArchiveView[]> {
    const pool = await this.tenantPool(tenantId);
    const result = await pool.query<{ month: string; row_count: string; bytes: string; archived_at: Date; purged_at: Date | null }>(
      `SELECT to_char(month, 'YYYY-MM') AS month, row_count, bytes, archived_at, purged_at FROM core_schema.audit_archives ORDER BY audit_archives.month DESC`,
    );
    return result.rows.map((row) => ({
      month: row.month,
      rowCount: Number(row.row_count),
      bytes: Number(row.bytes),
      archivedAt: new Date(row.archived_at).toISOString(),
      purgedAt: row.purged_at ? new Date(row.purged_at).toISOString() : null,
    }));
  }

  async archiveObject(tenantId: string, month: string): Promise<{ objectKey: string; purged: boolean } | null> {
    if (!/^\d{4}-\d{2}$/.test(month)) throw new BadRequestException('Tháng không hợp lệ.');
    const pool = await this.tenantPool(tenantId);
    const result = await pool.query<{ object_key: string; purged_at: Date | null }>(
      `SELECT object_key, purged_at FROM core_schema.audit_archives WHERE month = $1::date`,
      [`${month}-01`],
    );
    const row = result.rows[0];
    return row ? { objectKey: row.object_key, purged: row.purged_at !== null } : null;
  }

  /* ------------------------------------------------------------ Nền tảng (Super admin) ------------------------------------------------------------ */

  async platformList(raw: Record<string, unknown>): Promise<{ items: PlatformAuditRow[]; nextCursor: string | null; from: string; to: string }> {
    const query = parseAuditQuery(raw);
    const params: unknown[] = [query.from, query.to];
    const where = ['created_at >= $1::timestamptz', 'created_at <= $2::timestamptz'];
    const tenantId = typeof raw['tenantId'] === 'string' && UUID.test(raw['tenantId']) ? raw['tenantId'] : undefined;
    if (tenantId) {
      params.push(tenantId);
      where.push(`tenant_id = $${params.length}::uuid`);
    }
    if (query.actorId) {
      params.push(query.actorId);
      where.push(`actor_id = $${params.length}::uuid`);
    }
    if (query.category) {
      params.push(query.category);
      where.push(`category = $${params.length}`);
    }
    if (query.outcome) {
      params.push(query.outcome);
      where.push(`outcome = $${params.length}`);
    }
    if (query.q) {
      params.push(`%${escapeLike(query.q)}%`);
      const p = `$${params.length}`;
      where.push(`(action ILIKE ${p} OR label ILIKE ${p} OR actor_name ILIKE ${p} OR ip ILIKE ${p} OR metadata::text ILIKE ${p})`);
    }
    const cursor = decodeCursor(query.cursor);
    if (cursor) {
      params.push(cursor.at);
      where.push(`created_at < $${params.length}::timestamptz`);
    }
    params.push(query.limit + 1);
    const result = await this.platform.query<{
      id: string;
      created_at: Date;
      actor_id: string | null;
      actor_kind: string | null;
      actor_name: string | null;
      tenant_id: string | null;
      action: string;
      label: string | null;
      category: string | null;
      outcome: string | null;
      ip: string | null;
      device: string | null;
      route: string | null;
      status: number | null;
      metadata: Record<string, unknown> | null;
    }>(
      `SELECT id, created_at, actor_id, actor_kind, actor_name, tenant_id, action, label, category, outcome, ip, device, route, status, metadata
         FROM audit_schema.audit_logs WHERE ${where.join(' AND ')}
        ORDER BY created_at DESC, id DESC LIMIT $${params.length}`,
      params,
    );
    const rows = result.rows.slice(0, query.limit);
    const last = rows[rows.length - 1];
    return {
      items: rows.map((row) => ({
        id: row.id,
        createdAt: new Date(row.created_at).toISOString(),
        actorId: row.actor_id,
        actorKind: row.actor_kind,
        actorName: row.actor_name,
        tenantId: row.tenant_id,
        action: row.action,
        label: row.label ?? AUDIT_AUTH_LABELS[row.action] ?? row.action,
        category: row.category,
        outcome: row.outcome,
        ip: row.ip,
        device: row.device,
        route: row.route,
        status: row.status,
        metadata: row.metadata ?? {},
      })),
      nextCursor: result.rows.length > query.limit && last ? encodeCursor(last.created_at, 0) : null,
      from: query.from,
      to: query.to,
    };
  }

  async defaults(): Promise<AuditSettingsView> {
    const result = await this.platform.query<SettingsRow>(`SELECT * FROM audit_schema.audit_settings WHERE id = 1`);
    return settingsView(result.rows[0]);
  }

  async setDefaults(raw: unknown, actorId: string): Promise<AuditSettingsView> {
    const input = parseSettings(raw, false);
    const current = await this.defaults();
    const next = { ...current, ...stripNulls(input) } as AuditSettingsView;
    validateEffective(next);
    await this.platform.query(
      `INSERT INTO audit_schema.audit_settings (id, retention_months, hot_months, failed_login_threshold, failed_login_window_minutes,
                                                export_threshold_per_hour, new_device_alert, updated_by, updated_at)
       VALUES (1, $1, $2, $3, $4, $5, $6, $7, now())
       ON CONFLICT (id) DO UPDATE SET retention_months = EXCLUDED.retention_months, hot_months = EXCLUDED.hot_months,
         failed_login_threshold = EXCLUDED.failed_login_threshold, failed_login_window_minutes = EXCLUDED.failed_login_window_minutes,
         export_threshold_per_hour = EXCLUDED.export_threshold_per_hour, new_device_alert = EXCLUDED.new_device_alert,
         updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [next.retentionMonths, next.hotMonths, next.failedLoginThreshold, next.failedLoginWindowMinutes, next.exportThresholdPerHour, next.newDeviceAlert, actorId],
    );
    return this.defaults();
  }

  async tenantSettings(tenantId: string): Promise<TenantAuditSettingsView> {
    const defaults = await this.defaults();
    const result = await this.platform.query<Partial<SettingsRow>>(`SELECT * FROM audit_schema.tenant_audit_settings WHERE tenant_id = $1`, [tenantId]);
    const row = result.rows[0];
    const override = {
      retentionMonths: row?.retention_months ?? null,
      hotMonths: row?.hot_months ?? null,
      failedLoginThreshold: row?.failed_login_threshold ?? null,
      failedLoginWindowMinutes: row?.failed_login_window_minutes ?? null,
      exportThresholdPerHour: row?.export_threshold_per_hour ?? null,
      newDeviceAlert: row?.new_device_alert ?? null,
    };
    const effective = { ...defaults, ...stripNulls(override) } as AuditSettingsView;
    if (effective.hotMonths > effective.retentionMonths) (effective as { hotMonths: number }).hotMonths = effective.retentionMonths;
    return { defaults, override, effective };
  }

  async setTenantSettings(tenantId: string, raw: unknown, actorId: string): Promise<TenantAuditSettingsView> {
    if (!UUID.test(tenantId)) throw new BadRequestException('Doanh nghiệp không hợp lệ.');
    const input = parseSettings(raw, true);
    const current = await this.tenantSettings(tenantId);
    const merged = { ...current.override, ...input };
    validateEffective({ ...current.defaults, ...stripNulls(merged) } as AuditSettingsView);
    await this.platform.query(
      `INSERT INTO audit_schema.tenant_audit_settings (tenant_id, retention_months, hot_months, failed_login_threshold, failed_login_window_minutes,
                                                       export_threshold_per_hour, new_device_alert, updated_by, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
       ON CONFLICT (tenant_id) DO UPDATE SET retention_months = EXCLUDED.retention_months, hot_months = EXCLUDED.hot_months,
         failed_login_threshold = EXCLUDED.failed_login_threshold, failed_login_window_minutes = EXCLUDED.failed_login_window_minutes,
         export_threshold_per_hour = EXCLUDED.export_threshold_per_hour, new_device_alert = EXCLUDED.new_device_alert,
         updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [tenantId, merged.retentionMonths, merged.hotMonths, merged.failedLoginThreshold, merged.failedLoginWindowMinutes, merged.exportThresholdPerHour, merged.newDeviceAlert, actorId],
    );
    return this.tenantSettings(tenantId);
  }
}

interface SettingsRow {
  retention_months: number;
  hot_months: number;
  failed_login_threshold: number;
  failed_login_window_minutes: number;
  export_threshold_per_hour: number;
  new_device_alert: boolean;
}

const FALLBACK: AuditSettingsView = {
  retentionMonths: 24,
  hotMonths: 24,
  failedLoginThreshold: 5,
  failedLoginWindowMinutes: 15,
  exportThresholdPerHour: 20,
  newDeviceAlert: true,
};

function settingsView(row: SettingsRow | undefined): AuditSettingsView {
  if (!row) return FALLBACK;
  return {
    retentionMonths: row.retention_months,
    hotMonths: row.hot_months,
    failedLoginThreshold: row.failed_login_threshold,
    failedLoginWindowMinutes: row.failed_login_window_minutes,
    exportThresholdPerHour: row.export_threshold_per_hour,
    newDeviceAlert: row.new_device_alert,
  };
}

function stripNulls<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== null && v !== undefined)) as Partial<T>;
}

type SettingsInput = { -readonly [K in keyof AuditSettingsView]?: AuditSettingsView[K] | null };

function parseSettings(raw: unknown, allowNull: boolean): SettingsInput {
  if (!raw || typeof raw !== 'object') throw new BadRequestException('Yêu cầu không hợp lệ.');
  const body = raw as Record<string, unknown>;
  const out: SettingsInput = {};
  const int = (key: keyof AuditSettingsView, min: number, max: number, name: string) => {
    if (!(key in body)) return;
    const value = body[key];
    if (value === null) {
      if (!allowNull) throw new BadRequestException(`${name} không được để trống.`);
      (out as Record<string, unknown>)[key] = null;
      return;
    }
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new BadRequestException(`${name} phải là số nguyên từ ${min} đến ${max}.`);
    (out as Record<string, unknown>)[key] = value;
  };
  int('retentionMonths', AUDIT_RETENTION_MIN_MONTHS, AUDIT_RETENTION_MAX_MONTHS, 'Thời hạn lưu (tháng)');
  int('hotMonths', AUDIT_HOT_MIN_MONTHS, AUDIT_RETENTION_MAX_MONTHS, 'Số tháng giữ trong cơ sở dữ liệu');
  int('failedLoginThreshold', 3, 100, 'Ngưỡng đăng nhập sai');
  int('failedLoginWindowMinutes', 1, 1440, 'Khoảng thời gian đếm đăng nhập sai (phút)');
  int('exportThresholdPerHour', 1, 10000, 'Ngưỡng xuất dữ liệu mỗi giờ');
  if ('newDeviceAlert' in body) {
    const value = body['newDeviceAlert'];
    if (value === null && allowNull) out.newDeviceAlert = null;
    else if (typeof value === 'boolean') out.newDeviceAlert = value;
    else throw new BadRequestException('Cảnh báo thiết bị mới phải là bật/tắt.');
  }
  return out;
}

function validateEffective(value: AuditSettingsView): void {
  if (value.hotMonths > value.retentionMonths) throw new BadRequestException('Số tháng giữ trong cơ sở dữ liệu không được lớn hơn thời hạn lưu.');
}
