import { randomUUID } from 'node:crypto';
import {
  canonVietnamese,
  CONNECT_INCIDENT_PRIORITIES,
  CONNECT_WORK_CREATE_PERMISSIONS,
  CONNECT_WORK_KIND_INFO,
  CONNECT_WORK_KINDS,
  CONNECT_WORK_PERMISSION,
  CONNECT_WORK_READ_PERMISSIONS,
  DEFAULT_CONNECT_WORK_SETTINGS,
  isConnectWorkKind,
  maintenanceOccurrenceStaffPath,
  maintenanceTicketCard,
  maintenanceTicketLine,
  normalizeWorkKeywords,
  ticketTitle,
  workStatusLabel,
  type ConnectErpCard,
  type ConnectIncidentPriority,
  type ConnectMaintenanceTicket,
  type ConnectSupportItem,
  type ConnectWorkAssignee,
  type ConnectWorkCapabilities,
  type ConnectWorkCreated,
  type ConnectWorkDraft,
  type ConnectWorkKind,
  type ConnectWorkKindAvailability,
  type ConnectWorkLinkPage,
  type ConnectWorkLinkView,
  type ConnectWorkPaymentTerm,
  type ConnectWorkSettings,
  type ConnectWorkSourceMessage,
  type CreateConnectWorkBody,
} from '@enterprise-platform/contracts-connect';
import { isTenantAdmin } from '@enterprise-platform/contracts-identity';
import { BadRequestException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { ConnectDatabases } from './connect-deps.js';
import { writeChanged, writeNotice } from './connect-events.js';
import type { ConnectStorage } from './connect-files.js';
import type { ConnectChat } from './connect-chat.service.js';
import { isUuid, requireUuid } from './connect-messaging.js';
import { staffCan, type ConnectStaffService, type StaffPrincipal } from './connect-staff.service.js';
import * as store from './connect-store.js';
import type { ConnectPaymentTermCardPort } from './connect-work-cards.js';
import { MODULE_LABEL, type ConnectModuleClient, type ConnectWorkModule, type ModuleViewer } from './connect-work-modules.js';
import {
  createTicketGroup,
  emptyWorkCounts,
  erpCardReady,
  insertErpCardMessage,
  insertSystemLine,
  readWorkSettings,
  saveWorkSettings,
  setWorkLinkMessages,
  signalConversation,
  updateWorkLinkStatus,
  upsertWorkLink,
  WORK_LINK_COLUMNS,
  workLinksReady,
  workLinkView,
  type WorkLinkRow,
} from './connect-work-store.js';

/** Kho tệp của Connect, thêm đọc thẳng object (S3ObjectStorage có `getObject` qua endpoint nội bộ) để chép tệp của tin sang phiếu. */
export type WorkFileStorage = ConnectStorage & { getObject?(key: string, options?: { maxBytes?: number }): Promise<{ body: Uint8Array; contentType: string; sizeBytes: number }> };

type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

const HUB_PAGE = 30;
const HUB_MAX = 100;
const STALE_MS = 10 * 60_000;
const REFRESH_MAX = 8;
const COPY_MAX_FILES = 10;
const COPY_MAX_BYTES = 25 * 1024 * 1024;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Nguyên nhân bảo hành (khớp `WARRANTY_CAUSES` của Bán hàng). */
const WARRANTY_CAUSES: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'TECHNICAL_FAULT', label: 'Lỗi kỹ thuật' },
  { value: 'WRONG_ITEM', label: 'Giao sai' },
  { value: 'SHORTAGE', label: 'Giao thiếu' },
  { value: 'CHANGE_OF_MIND', label: 'Khách đổi ý' },
  { value: 'POLICY_RETURN', label: 'Trả theo chính sách' },
];

const MONEY = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 0 });
const money = (value: unknown): string => `${MONEY.format(Number(value) || 0)}đ`;
/** Giờ Việt Nam (UTC+7, không đổi giờ mùa hè), định dạng cố định để máy chủ nào cũng ra như nhau. */
const vnParts = (at: Date | string) => {
  const d = new Date(new Date(at).getTime() + 7 * 3600_000);
  const two = (n: number) => String(n).padStart(2, '0');
  return { date: `${two(d.getUTCDate())}/${two(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`, time: `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}` };
};
const vnTime = (at: Date | string): string => {
  const p = vnParts(at);
  return `${p.time} ${p.date}`;
};
const vnDate = (at: Date | string): string => vnParts(at).date;
/** Hôm nay theo giờ Việt Nam, `YYYY-MM-DD`. */
export function vietnamToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 7 * 3600_000).toISOString().slice(0, 10);
}
/** Cuối ngày (giờ Việt Nam) của một ngày `YYYY-MM-DD`: hạn của việc/đợt thanh toán. */
export function endOfVietnamDay(date: string | null | undefined): string | null {
  if (!date || !DATE_ONLY.test(date.slice(0, 10))) return null;
  return new Date(`${date.slice(0, 10)}T23:59:59+07:00`).toISOString();
}

const cleanText = (value: unknown, max: number): string => (typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim().slice(0, max) : '');
const oneLine = (value: string, max: number): string => value.replace(/\s+/g, ' ').trim().slice(0, max);

/** Tiêu đề gợi ý từ tin: dòng đầu, ≤ 120 ký tự; tin chỉ có tệp thì theo loại và tên khách. */
export function suggestWorkTitle(body: string | null | undefined, kind: ConnectWorkKind, customerName: string | null): string {
  const first = (body ?? '').split('\n').map((line) => line.trim()).find(Boolean);
  if (first) return oneLine(first, 120);
  const who = customerName ? ` của ${customerName}` : '';
  return kind === 'maintenance' ? `Sự cố${who}` : kind === 'support' ? `Yêu cầu hỗ trợ${who}` : `Yêu cầu${who}`;
}

/** Mô tả gợi ý: nội dung tin + nguồn ("Từ chat với … lúc …") + tên tệp kèm. */
export function suggestWorkDescription(message: Pick<ConnectWorkSourceMessage, 'body' | 'senderName' | 'createdAt' | 'attachments'> | null, customerName: string | null): string {
  if (!message) return customerName ? `Từ chat với ${customerName}.` : '';
  const files = message.attachments.length ? `\nTệp kèm trong chat: ${message.attachments.map((a) => a.fileName).join(', ')}` : '';
  return `${message.body.trim()}\n\n— Từ chat với ${customerName ?? message.senderName} lúc ${vnTime(message.createdAt)}${files}`.trim().slice(0, 4000);
}

/** Tin có chữ "gấp/khẩn/dừng/cháy" thì gợi ý mức Khẩn cấp, còn lại Cao (mặc định sự cố). */
export function suggestIncidentPriority(body: string | null | undefined): ConnectIncidentPriority {
  const text = canonVietnamese(body ?? '');
  return /(^|[^\p{L}])(gấp|khẩn|khẩn cấp|dừng|cháy|ngay lập tức)($|[^\p{L}])/u.test(text) ? 'Emergency' : 'High';
}

interface SourceContext {
  readonly conversation: store.ConversationRow;
  readonly message: store.MessageRow | null;
  readonly source: ConnectWorkSourceMessage | null;
  readonly customer: { readonly accountId: string | null; readonly name: string; readonly crmCustomerId: string | null } | null;
  /** Khách của hội thoại (vào chat phiếu). */
  readonly customerIds: readonly string[];
  /** Tệp của tin (kèm khoá kho để chép). */
  readonly files: ReadonlyArray<{ id: string; fileName: string; contentType: string; sizeBytes: number; storageKey: string }>;
}

type Principal = StaffPrincipal & { tenantSlug?: string };

/**
 * "⚡ Biến thành…" và Hub "Liên kết từ chat" (W5, `docs/svn-connect-mau/w5-nghiep-vu.md`). Mọi bản ghi tạo ở phân hệ gốc BẰNG PHIÊN của nhân viên
 * (`ConnectModuleClient`); ở đây chỉ kiểm cổng Connect (tính năng, quyền `connect.work.create`, phạm vi hội thoại như mọi đường chat), dựng form
 * điền sẵn, ghi liên kết, mở chat phiếu và gửi thẻ. Không DTO nào ở đây trả cho khách.
 */
export class ConnectWork {
  private readonly moduleCache = new Map<string, { keys: Set<string>; at: number }>();

  constructor(
    private readonly databases: ConnectDatabases,
    private readonly chat: ConnectChat,
    private readonly staff: ConnectStaffService,
    private readonly modules: ConnectModuleClient,
    private readonly storage: WorkFileStorage,
    /** Phân hệ đang bật của tenant (khoá `workspace`, `crm`, `maintenance`...). */
    private readonly activeModuleKeys: (tenantId: string) => Promise<readonly string[]>,
    /** Bộ gửi thẻ đợt thanh toán của W4; vắng = chỉ tạo liên kết. */
    private readonly paymentTermCards: ConnectPaymentTermCardPort | null = null,
    private readonly fetcher: Fetcher = (input, init) => fetch(input, init),
  ) {}

  /* ------------------------------------------------------------------- Quyền ------------------------------------------------------------------- */

  private async activeModules(tenantId: string): Promise<Set<string>> {
    const cached = this.moduleCache.get(tenantId);
    if (cached && Date.now() - cached.at < 60_000) return cached.keys;
    const keys = new Set(await this.activeModuleKeys(tenantId).catch(() => [] as string[]));
    this.moduleCache.set(tenantId, { keys, at: Date.now() });
    return keys;
  }

  private canConfigure(p: Principal): boolean {
    return isTenantAdmin(p.roles) || p.permissions.includes('tenant.manage');
  }

  /** Cổng chung: Connect bật, được dùng Khách hàng, có `connect.work.create`. */
  async requireWork(p: Principal): Promise<void> {
    await this.staff.requireAccess(p);
    if (!staffCan(p, CONNECT_WORK_PERMISSION)) throw new ForbiddenException('Bạn chưa được cấp quyền "Biến tin nhắn khách thành nghiệp vụ".');
  }

  private availability(p: Principal, active: Set<string>, enabled: boolean): ConnectWorkKindAvailability[] {
    return CONNECT_WORK_KINDS.map((kind) => {
      const need = CONNECT_WORK_CREATE_PERMISSIONS[kind];
      const reason = !enabled
        ? 'Chưa được cấp quyền Biến thành nghiệp vụ.'
        : !active.has(need.module)
          ? `Công ty chưa dùng phân hệ ${MODULE_LABEL[need.module]}.`
          : !staffCan(p, need.action)
            ? `Bạn chưa có quyền tạo ở ${MODULE_LABEL[need.module]}.`
            : null;
      return { kind, allowed: reason === null, reason };
    });
  }

  private async requireKind(p: Principal, kind: ConnectWorkKind): Promise<void> {
    await this.requireWork(p);
    const found = this.availability(p, await this.activeModules(p.tenantId), true).find((item) => item.kind === kind);
    if (!found?.allowed) throw new ForbiddenException(found?.reason ?? 'Bạn chưa được tạo loại này.');
  }

  private async readableKinds(p: Principal): Promise<ConnectWorkKind[]> {
    const active = await this.activeModules(p.tenantId);
    return CONNECT_WORK_KINDS.filter((kind) => active.has(CONNECT_WORK_CREATE_PERMISSIONS[kind].module) && staffCan(p, CONNECT_WORK_READ_PERMISSIONS[kind]));
  }

  async capabilities(p: Principal): Promise<ConnectWorkCapabilities> {
    let enabled = true;
    try {
      await this.requireWork(p);
    } catch {
      enabled = false;
    }
    const active = await this.activeModules(p.tenantId);
    const db = await this.databases.pool(p.tenantId).catch(() => null);
    const settings = db ? await readWorkSettings(db).catch(() => DEFAULT_CONNECT_WORK_SETTINGS) : DEFAULT_CONNECT_WORK_SETTINGS;
    return {
      enabled,
      kinds: this.availability(p, active, enabled),
      readableKinds: enabled ? await this.readableKinds(p) : [],
      settings,
      canConfigure: enabled && this.canConfigure(p),
      tenantName: await this.chat.tenantDisplayName(p.tenantId).catch(() => ''),
    };
  }

  /* ------------------------------------------------------------------- Cài đặt ------------------------------------------------------------------- */

  async settings(p: Principal): Promise<ConnectWorkSettings> {
    await this.requireWork(p);
    return readWorkSettings(await this.databases.pool(p.tenantId));
  }

  /** Chỉ quản trị: dự án nhận việc từ khách, từ khoá gợi ý, bật/tắt gợi ý và chat phiếu. */
  async updateSettings(p: Principal, body: Partial<ConnectWorkSettings>): Promise<ConnectWorkSettings> {
    await this.staff.requireAccess(p);
    if (!this.canConfigure(p)) throw new ForbiddenException('Chỉ quản trị công ty sửa được cài đặt này.');
    const db = await this.databases.pool(p.tenantId);
    if (!(await store.hasColumn(db, 'settings', 'work_settings'))) throw new ServiceUnavailableException('Khách hàng chưa cập nhật cơ sở dữ liệu (0077). Vui lòng thử lại sau khi cập nhật.');
    const current = await readWorkSettings(db);
    const projectId = body.taskProjectId === undefined ? current.taskProjectId : body.taskProjectId === null || body.taskProjectId === '' ? null : String(body.taskProjectId).trim().slice(0, 64);
    if (projectId && !/^[A-Za-z0-9-]{1,64}$/.test(projectId)) throw new BadRequestException('Dự án không hợp lệ.');
    const next: ConnectWorkSettings = {
      taskProjectId: projectId,
      taskProjectName: projectId ? (body.taskProjectName === undefined ? current.taskProjectName : cleanText(body.taskProjectName, 300) || null) : null,
      suggestEnabled: typeof body.suggestEnabled === 'boolean' ? body.suggestEnabled : current.suggestEnabled,
      keywords: body.keywords === undefined ? current.keywords : normalizeWorkKeywords(body.keywords),
      ticketChat: typeof body.ticketChat === 'boolean' ? body.ticketChat : current.ticketChat,
    };
    await this.databases.transaction(p.tenantId, async (tx) => {
      await saveWorkSettings(tx, next, p.userId);
      await store.audit(tx, { actorType: 'staff', actorId: p.userId, action: 'work.settings', targetType: 'settings', targetId: null, detail: { taskProjectId: next.taskProjectId, suggestEnabled: next.suggestEnabled, ticketChat: next.ticketChat } });
    });
    return next;
  }

  /* --------------------------------------------------------------- Ô chọn (dự án, người) --------------------------------------------------------------- */

  /** Dự án ĐANG THỰC HIỆN để chọn "dự án nhận việc" (Workspace lọc theo quyền của người gọi). */
  async projects(p: Principal, viewer: ModuleViewer, q: unknown): Promise<{ items: Array<{ id: string; code: string; name: string }> }> {
    await this.requireWork(p);
    const params = new URLSearchParams({ status: 'active', pageSize: '20' });
    const search = cleanText(q, 80);
    if (search) params.set('search', search);
    const payload = await this.modules.call<unknown>(viewer, 'workspace', `/v1/projects?${params.toString()}`);
    const list = Array.isArray(payload) ? payload : Array.isArray((payload as { items?: unknown })?.items) ? (payload as { items: unknown[] }).items : [];
    return {
      items: list.slice(0, 20).flatMap((raw) => {
        const row = raw as { id?: unknown; code?: unknown; name?: unknown };
        return typeof row?.id === 'string' && typeof row.name === 'string' ? [{ id: row.id, code: typeof row.code === 'string' ? row.code : '', name: row.name }] : [];
      }),
    };
  }

  /** Nhân viên đang hoạt động (giao việc, người xử lý hỗ trợ): tìm theo tên/email, tối đa 20. */
  async people(p: Principal, q: unknown): Promise<{ items: Array<{ userId: string; name: string }> }> {
    await this.requireWork(p);
    const db = await this.databases.pool(p.tenantId);
    const search = cleanText(q, 80);
    const result = await db.query<{ id: string; full_name: string | null; email: string | null }>(
      `SELECT id, full_name, email FROM core_schema.users
        WHERE status = 'active' AND is_active = true ${search ? `AND (full_name ILIKE $1 ESCAPE '\\' OR email ILIKE $1 ESCAPE '\\')` : ''}
        ORDER BY full_name NULLS LAST LIMIT 20`,
      search ? [`%${search.replace(/[\\%_]/g, (m) => `\\${m}`)}%`] : [],
    );
    return { items: result.rows.map((row: { id: string; full_name: string | null; email: string | null }) => ({ userId: row.id, name: row.full_name?.trim() || row.email || 'Nhân viên' })) };
  }

  /* -------------------------------------------------------------- Hội thoại, tin gốc -------------------------------------------------------------- */

  private async sourceContext(p: Principal, conversationId: unknown, messageId: unknown): Promise<SourceContext> {
    const viewer = this.staff.viewerOf(p);
    const access = await this.chat.access(p.tenantId, viewer, conversationId);
    const conversation = access.conversation;
    const db = await this.databases.pool(p.tenantId);
    let message: store.MessageRow | null = null;
    if (messageId !== undefined && messageId !== null && messageId !== '') {
      message = await store.messageById(db, conversation.id, requireUuid(messageId, 'Mã tin'));
      if (!message || message.deleted_at) throw new NotFoundException('Không tìm thấy tin nhắn (có thể đã thu hồi).');
      if (message.kind !== 'text') throw new BadRequestException('Chỉ biến được tin nhắn chữ hoặc tệp.');
    } else {
      // Nút "Tạo ticket từ chat": tin gần nhất của khách làm tin gốc.
      message = (await db.query<store.MessageRow>(
        `SELECT ${store.MESSAGE_COLUMNS} FROM connect_schema.messages WHERE conversation_id = $1 AND sender_type = 'customer' AND kind = 'text' AND deleted_at IS NULL ORDER BY seq DESC LIMIT 1`,
        [conversation.id],
      )).rows[0] ?? null;
    }
    type FileRow = { id: string; file_name: string; content_type: string; size_bytes: string; storage_key: string; is_image: boolean };
    const fileRows: FileRow[] = message
      ? (await db.query<FileRow>(
          `SELECT id, file_name, content_type, size_bytes::text, storage_key, is_image FROM connect_schema.attachments WHERE message_id = $1 AND completed ORDER BY created_at`,
          [message.id],
        )).rows
      : [];
    const customerIds = conversation.kind === 'direct' && conversation.customer_id
      ? [conversation.customer_id]
      : (await store.activeParticipants(db, conversation.id)).filter((m) => m.participant_type === 'customer').map((m) => m.participant_id);
    const accountId = customerIds[0] ?? null;
    let customer: SourceContext['customer'] = null;
    if (accountId) {
      const crmColumn = await store.hasColumn(db, 'customer_accounts', 'crm_customer_id');
      const row = (await db.query<{ display_name: string; crm_customer_id?: string | null }>(
        `SELECT display_name${crmColumn ? ', crm_customer_id' : ''} FROM connect_schema.customer_accounts WHERE id = $1`,
        [accountId],
      )).rows[0];
      customer = { accountId, name: row?.display_name ?? 'Khách', crmCustomerId: row?.crm_customer_id ?? null };
    }
    const source: ConnectWorkSourceMessage | null = message
      ? {
          id: message.id,
          body: message.body,
          senderName: message.sender_name,
          senderType: message.sender_type,
          createdAt: new Date(message.created_at).toISOString(),
          attachments: fileRows.map((f) => ({ id: f.id, fileName: f.file_name, contentType: f.content_type, sizeBytes: Number(f.size_bytes), isImage: f.is_image })),
        }
      : null;
    return {
      conversation,
      message,
      source,
      customer,
      customerIds,
      files: fileRows.map((f) => ({ id: f.id, fileName: f.file_name, contentType: f.content_type, sizeBytes: Number(f.size_bytes), storageKey: f.storage_key })),
    };
  }

  /* -------------------------------------------------------------------- Form điền sẵn -------------------------------------------------------------------- */

  async draft(p: Principal, viewer: ModuleViewer, conversationId: string, query: { kind?: unknown; messageId?: unknown }): Promise<ConnectWorkDraft> {
    if (!isConnectWorkKind(query.kind)) throw new BadRequestException('Loại nghiệp vụ không hợp lệ.');
    const kind = query.kind;
    await this.requireKind(p, kind);
    const ctx = await this.sourceContext(p, conversationId, query.messageId);
    const db = await this.databases.pool(p.tenantId);
    const settings = await readWorkSettings(db).catch(() => DEFAULT_CONNECT_WORK_SETTINGS);
    const warnings: string[] = [];
    const base = {
      kind,
      conversationId: ctx.conversation.id,
      source: ctx.source,
      customer: ctx.customer,
      title: suggestWorkTitle(ctx.source?.body, kind, ctx.customer?.name ?? null),
      description: suggestWorkDescription(ctx.source, ctx.customer?.name ?? null),
    };
    const crm = ctx.customer?.crmCustomerId ?? null;
    switch (kind) {
      case 'task':
        return { ...base, task: { projectId: settings.taskProjectId, projectName: settings.taskProjectName }, warnings: settings.taskProjectId ? [] : ['Chưa đặt "Dự án nhận việc từ khách" ở Cài đặt Khách hàng: hãy chọn dự án cho việc này.'] };
      case 'maintenance': {
        const [options, organization] = await Promise.all([
          this.modules.call<{ assets?: Array<{ code: string; name: string }>; assetDirectoryAvailable?: boolean; openByAssignee?: Array<{ userId: string; open: number }>; sla?: { enabled?: boolean; byPriority?: Record<string, { responseMinutes: number; resolveMinutes: number }> } }>(viewer, 'maintenance', '/v1/occurrences/incident-options').catch((error: unknown) => {
            warnings.push(error instanceof Error ? error.message : 'Bảo trì chưa phản hồi.');
            return null;
          }),
          this.modules.call<{ members?: Array<{ userId: string; displayName: string }> }>(viewer, 'maintenance', '/v1/organization-context').catch(() => null),
        ]);
        const open = new Map((options?.openByAssignee ?? []).map((row) => [String(row.userId).toLowerCase(), Number(row.open) || 0]));
        const assignees: ConnectWorkAssignee[] = (organization?.members ?? [])
          .filter((m) => typeof m?.userId === 'string' && isUuid(m.userId))
          .map((m) => {
            const count = open.get(m.userId.toLowerCase()) ?? 0;
            return { userId: m.userId, name: m.displayName || 'Nhân viên', open: count, free: count === 0 };
          })
          .sort((a, b) => Number(b.free) - Number(a.free) || a.open - b.open || a.name.localeCompare(b.name, 'vi'))
          .slice(0, 300);
        const sla = {} as Record<ConnectIncidentPriority, { responseMinutes: number; resolveMinutes: number }>;
        const fallback: Record<ConnectIncidentPriority, { responseMinutes: number; resolveMinutes: number }> = { Emergency: { responseMinutes: 30, resolveMinutes: 240 }, High: { responseMinutes: 60, resolveMinutes: 480 }, Normal: { responseMinutes: 240, resolveMinutes: 1440 }, Low: { responseMinutes: 480, resolveMinutes: 4320 } };
        for (const priority of CONNECT_INCIDENT_PRIORITIES) {
          const row = options?.sla?.byPriority?.[priority];
          sla[priority] = row && Number(row.responseMinutes) > 0 && Number(row.resolveMinutes) > 0 ? { responseMinutes: Number(row.responseMinutes), resolveMinutes: Number(row.resolveMinutes) } : fallback[priority];
        }
        return {
          ...base,
          maintenance: {
            tenantName: await this.chat.tenantDisplayName(p.tenantId).catch(() => ''),
            assets: (options?.assets ?? []).filter((a) => typeof a?.code === 'string').slice(0, 2000).map((a) => ({ code: a.code, name: String(a.name ?? a.code) })),
            assetDirectoryAvailable: options?.assetDirectoryAvailable !== false && Boolean(options),
            assignees,
            slaEnabled: options?.sla?.enabled !== false,
            sla,
            suggestedPriority: suggestIncidentPriority(ctx.source?.body),
          },
          warnings,
        };
      }
      case 'support': {
        if (!crm) return { ...base, support: { items: [], causes: WARRANTY_CAUSES }, warnings: ['Khách chưa gắn khách hàng ở Kinh doanh nên chưa tra được hàng đã giao.'] };
        const items = await this.modules.call<unknown[]>(viewer, 'crm', `/v1/warranty/lookup?customerId=${encodeURIComponent(crm)}`).catch((error: unknown) => {
          warnings.push(error instanceof Error ? error.message : 'Kinh doanh chưa phản hồi.');
          return [] as unknown[];
        });
        return { ...base, support: { items: supportItems(items), causes: WARRANTY_CAUSES }, warnings };
      }
      case 'invoice': {
        if (!crm) return { ...base, invoice: { contracts: [] }, warnings: ['Khách chưa gắn khách hàng ở Kinh doanh nên chưa chọn được hợp đồng.'] };
        const page = await this.modules.call<{ items?: unknown[] }>(viewer, 'crm', `/v1/contracts?customerId=${encodeURIComponent(crm)}&limit=50`).catch((error: unknown) => {
          warnings.push(error instanceof Error ? error.message : 'Kinh doanh chưa phản hồi.');
          return { items: [] };
        });
        const contracts = (page?.items ?? []).flatMap((raw) => {
          const row = raw as { id?: unknown; code?: unknown; title?: unknown; status?: unknown };
          return typeof row?.id === 'string' && row.status !== 'CANCELLED'
            ? [{ id: row.id, code: String(row.code ?? ''), title: String(row.title ?? ''), statusLabel: workStatusLabel('contract', String(row.status ?? '')) ?? '' }]
            : [];
        });
        return { ...base, invoice: { contracts }, warnings };
      }
      case 'contract':
        return { ...base, warnings: crm ? [] : ['Khách chưa gắn khách hàng ở Kinh doanh: chưa lập hợp đồng được.'] };
      case 'project':
        return { ...base, warnings: crm ? [] : ['Khách chưa gắn khách hàng ở Kinh doanh: dự án sẽ không có khách hàng chủ quản.'] };
    }
  }

  /** Đợt thanh toán của một hợp đồng (form Invoice). */
  async paymentTerms(p: Principal, viewer: ModuleViewer, contractId: string): Promise<{ items: ConnectWorkPaymentTerm[] }> {
    await this.requireKind(p, 'invoice');
    const detail = await this.modules.call<{ paymentTerms?: unknown[] }>(viewer, 'crm', `/v1/contracts/${encodeURIComponent(requireUuid(contractId, 'Hợp đồng'))}`);
    return { items: paymentTermsOf(detail) };
  }

  /* --------------------------------------------------------------------------- Tạo --------------------------------------------------------------------------- */

  async create(p: Principal, viewer: ModuleViewer, body: CreateConnectWorkBody): Promise<ConnectWorkCreated> {
    if (!isConnectWorkKind(body?.kind)) throw new BadRequestException('Loại nghiệp vụ không hợp lệ.');
    const kind = body.kind;
    await this.requireKind(p, kind);
    await this.chat.limiter?.check('message', p.tenantId, p.userId);
    const db = await this.databases.pool(p.tenantId);
    if (!(await workLinksReady(db))) throw new ServiceUnavailableException('Khách hàng chưa cập nhật cơ sở dữ liệu (0077): chưa biến tin nhắn thành nghiệp vụ được.');
    const ctx = await this.sourceContext(p, body.conversationId, body.messageId);
    this.chat.assertActive({ conversation: ctx.conversation });
    const customerName = ctx.customer?.name ?? null;
    const title = oneLine(cleanText(body.title, 300), 255) || suggestWorkTitle(ctx.source?.body, kind, customerName);
    let description = cleanText(body.description, 4000) || suggestWorkDescription(ctx.source, customerName);
    const attach = body.attachFiles !== false;
    if (!attach && ctx.files.length) description = description.replace(/\nTệp kèm trong chat: .*$/m, '');
    const crm = ctx.customer?.crmCustomerId ?? null;
    const warnings: string[] = [];
    switch (kind) {
      case 'task':
        return this.createTask(p, viewer, ctx, title, description, body, warnings);
      case 'project':
        return this.createProject(p, viewer, ctx, title, description, body, crm, warnings);
      case 'contract':
        return this.createContract(p, viewer, ctx, title, description, body, crm, warnings);
      case 'invoice':
        return this.createInvoice(p, viewer, ctx, body, crm, warnings);
      case 'maintenance':
        return this.createMaintenance(p, viewer, ctx, title, description, body, crm, attach, warnings);
      case 'support':
        return this.createSupport(p, viewer, ctx, title, description, body, crm, warnings);
    }
  }

  private async finish(p: Principal, link: WorkLinkRow, extra: { ticketConversationId?: string | null; cardMessageId?: string | null }, warnings: string[]): Promise<ConnectWorkCreated> {
    const db = await this.databases.pool(p.tenantId);
    await store.audit(db, { actorType: 'staff', actorId: p.userId, action: `work.create.${link.kind}`, targetType: 'work_link', targetId: link.id, detail: { recordId: link.record_id, code: link.record_code, conversationId: link.conversation_id, messageId: link.message_id } });
    return { link: workLinkView(link), ticketConversationId: extra.ticketConversationId ?? null, cardMessageId: extra.cardMessageId ?? null, warnings };
  }

  private linkBase(p: Principal, ctx: SourceContext) {
    return { conversationId: ctx.conversation.id, messageId: ctx.message?.id ?? null, customerId: ctx.customer?.accountId ?? null, crmCustomerId: ctx.customer?.crmCustomerId ?? null, createdBy: p.userId, createdByName: p.displayName };
  }

  private async nameOf(tenantId: string, userId: string | null | undefined): Promise<string | null> {
    if (!userId || !isUuid(userId)) return null;
    return (await store.staffNames(await this.databases.pool(tenantId), [userId])).get(userId) ?? null;
  }

  private async createTask(p: Principal, viewer: ModuleViewer, ctx: SourceContext, title: string, description: string, body: CreateConnectWorkBody, warnings: string[]): Promise<ConnectWorkCreated> {
    const settings = await readWorkSettings(await this.databases.pool(p.tenantId));
    const projectId = cleanText(body.task?.projectId, 64) || settings.taskProjectId;
    if (!projectId) throw new BadRequestException('Chưa chọn dự án cho công việc (đặt "Dự án nhận việc từ khách" ở Cài đặt Khách hàng).');
    const assignee = body.task?.assigneeUserId ? requireUuid(body.task.assigneeUserId, 'Người được giao') : null;
    const dueDate = body.task?.dueDate && DATE_ONLY.test(body.task.dueDate) ? body.task.dueDate : null;
    const priority = body.task?.priority && ['low', 'normal', 'high', 'urgent'].includes(body.task.priority) ? body.task.priority : 'normal';
    const item = await this.modules.call<{ id: string; code?: string; title?: string; status?: string; assigneeUserId?: string; plannedEnd?: string }>(viewer, 'workspace', '/v1/work-items', {
      method: 'POST',
      body: { projectId, title, description, priority, ...(assignee ? { assigneeUserId: assignee } : {}), ...(dueDate ? { plannedEnd: dueDate } : {}) },
    });
    if (!item?.id) throw new ServiceUnavailableException('Dự án & Công việc trả kết quả không đọc được.');
    const link = await upsertWorkLink(await this.databases.pool(p.tenantId), {
      ...this.linkBase(p, ctx),
      kind: 'task',
      recordId: item.id,
      code: item.code ?? null,
      title: item.title ?? title,
      status: item.status ?? 'todo',
      statusLabel: workStatusLabel('task', item.status ?? 'todo'),
      ownerName: await this.nameOf(p.tenantId, item.assigneeUserId ?? assignee),
      urgent: priority === 'urgent' || priority === 'high',
      dueAt: endOfVietnamDay(item.plannedEnd ?? dueDate),
      staffPath: `/modules/workspace?project=${encodeURIComponent(projectId)}#projects`,
    });
    return this.finish(p, link, {}, warnings);
  }

  private async createProject(p: Principal, viewer: ModuleViewer, ctx: SourceContext, title: string, description: string, body: CreateConnectWorkBody, crm: string | null, warnings: string[]): Promise<ConnectWorkCreated> {
    let customerId: string | undefined;
    if (crm) {
      // Khách Bán hàng → bản sao khách trong Workspace (luồng sẵn có "chọn khách Bán hàng cho dự án").
      const linked = await this.modules.call<{ id?: string }>(viewer, 'workspace', `/v1/crm-customers/${encodeURIComponent(crm)}/link`, { method: 'POST', body: {} }).catch((error: unknown) => {
        warnings.push(`Chưa gắn được khách hàng cho dự án: ${error instanceof Error ? error.message : 'lỗi'}`);
        return null;
      });
      if (linked?.id) customerId = linked.id;
    }
    const startDate = body.project?.startDate && DATE_ONLY.test(body.project.startDate) ? body.project.startDate : undefined;
    const endDate = body.project?.endDate && DATE_ONLY.test(body.project.endDate) ? body.project.endDate : undefined;
    const project = await this.modules.call<{ id: string; code?: string; name?: string; status?: string; ownerUserId?: string; endDate?: string }>(viewer, 'workspace', '/v1/projects', {
      method: 'POST',
      body: { name: title, description, ...(customerId ? { customerId } : {}), ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}) },
    });
    if (!project?.id) throw new ServiceUnavailableException('Dự án & Công việc trả kết quả không đọc được.');
    const link = await upsertWorkLink(await this.databases.pool(p.tenantId), {
      ...this.linkBase(p, ctx),
      kind: 'project',
      recordId: project.id,
      code: project.code ?? null,
      title: project.name ?? title,
      status: project.status ?? 'planning',
      statusLabel: workStatusLabel('project', project.status ?? 'planning'),
      ownerName: (await this.nameOf(p.tenantId, project.ownerUserId)) ?? p.displayName,
      urgent: false,
      dueAt: endOfVietnamDay(project.endDate ?? endDate),
      staffPath: `/modules/workspace?project=${encodeURIComponent(project.id)}#projects`,
    });
    return this.finish(p, link, {}, warnings);
  }

  private async createContract(p: Principal, viewer: ModuleViewer, ctx: SourceContext, title: string, description: string, body: CreateConnectWorkBody, crm: string | null, warnings: string[]): Promise<ConnectWorkCreated> {
    if (!crm) throw new BadRequestException('Khách chưa gắn với khách hàng ở Kinh doanh: chưa lập hợp đồng được.');
    const validFrom = body.contract?.validFrom && DATE_ONLY.test(body.contract.validFrom) ? body.contract.validFrom : vietnamToday();
    const validTo = body.contract?.validTo && DATE_ONLY.test(body.contract.validTo) ? body.contract.validTo : null;
    const value = typeof body.contract?.value === 'number' && Number.isFinite(body.contract.value) && body.contract.value >= 0 ? body.contract.value : null;
    // Tạo nhanh đúng như ô "Lập hợp đồng" của Workspace: cùng kiểm tra và quyền của Bán hàng (hợp đồng ở trạng thái Nháp).
    const created = await this.modules.call<{ id: string; code?: string; label?: string; status?: string; launchUrl?: string }>(viewer, 'crm', '/v1/linkable/create?kind=crm.contract', {
      method: 'POST',
      body: { values: { type: 'SALE', customerId: crm, title, validFrom, ...(validTo ? { validTo } : {}), ...(value !== null ? { value } : {}), note: description.slice(0, 4000) } },
    });
    if (!created?.id) throw new ServiceUnavailableException('Kinh doanh trả kết quả không đọc được.');
    const detail = await this.modules.call<{ code?: string; title?: string; status?: string; ownerUserId?: string; validTo?: string | null }>(viewer, 'crm', `/v1/contracts/${encodeURIComponent(created.id)}`).catch(() => null);
    const link = await upsertWorkLink(await this.databases.pool(p.tenantId), {
      ...this.linkBase(p, ctx),
      kind: 'contract',
      recordId: created.id,
      code: detail?.code ?? created.code ?? null,
      title: detail?.title ?? title,
      status: detail?.status ?? null,
      statusLabel: workStatusLabel('contract', detail?.status) ?? created.status ?? null,
      ownerName: (await this.nameOf(p.tenantId, detail?.ownerUserId)) ?? p.displayName,
      urgent: false,
      dueAt: null,
      staffPath: created.launchUrl?.startsWith('/modules/') ? created.launchUrl : `/modules/crm#contracts/${encodeURIComponent(created.id)}`,
    });
    return this.finish(p, link, {}, warnings);
  }

  private async createInvoice(p: Principal, viewer: ModuleViewer, ctx: SourceContext, body: CreateConnectWorkBody, crm: string | null, warnings: string[]): Promise<ConnectWorkCreated> {
    const contractId = requireUuid(body.invoice?.contractId, 'Hợp đồng');
    const termId = cleanText(body.invoice?.paymentTermId, 64);
    if (!termId) throw new BadRequestException('Chọn đợt thanh toán.');
    const detail = await this.modules.call<{ id: string; code?: string; title?: string; customerId?: string; paymentTerms?: unknown[] }>(viewer, 'crm', `/v1/contracts/${encodeURIComponent(contractId)}`);
    if (crm && detail?.customerId && detail.customerId !== crm) throw new BadRequestException('Hợp đồng không thuộc khách hàng của cuộc trò chuyện này.');
    const term = paymentTermsOf(detail).find((t) => t.id === termId);
    if (!term) throw new NotFoundException('Không tìm thấy đợt thanh toán của hợp đồng.');
    const db = await this.databases.pool(p.tenantId);
    let cardMessageId: string | null = null;
    if (this.paymentTermCards) {
      // Thẻ hoá đơn (nút Xác nhận / Yêu cầu chỉnh sửa) do W4 dựng và gửi.
      const sent = await this.paymentTermCards
        .send({
          tenantId: p.tenantId, conversationId: ctx.conversation.id, contractId, paymentTermId: termId, replyToMessageId: ctx.message?.id ?? null, actor: { id: p.userId, name: p.displayName },
          viewer: this.staff.viewerOf(p), forward: { token: viewer.accessToken, csrf: viewer.csrfToken ?? null },
        })
        .catch((error: unknown) => {
          warnings.push(`Chưa gửi được thẻ hoá đơn: ${error instanceof Error ? error.message : 'lỗi'}`);
          return null;
        });
      cardMessageId = sent?.messageId ?? null;
    } else {
      warnings.push('Đã ghi liên kết hoá đơn; thẻ hoá đơn trong chat chưa bật ở bản này.');
    }
    const link = await upsertWorkLink(db, {
      ...this.linkBase(p, ctx),
      kind: 'invoice',
      recordId: termId,
      code: `${detail?.code ?? 'HĐ'} · Đợt ${term.seq}`,
      title: `${term.name} · ${money(term.amount)}`,
      status: term.status,
      statusLabel: term.statusLabel,
      ownerName: p.displayName,
      urgent: false,
      dueAt: endOfVietnamDay(term.dueDate),
      staffPath: `/modules/crm#contracts/${encodeURIComponent(contractId)}`,
    });
    if (cardMessageId) await setWorkLinkMessages(db, link.id, { cardMessageId });
    return this.finish(p, link, { cardMessageId }, warnings);
  }

  private async createMaintenance(p: Principal, viewer: ModuleViewer, ctx: SourceContext, title: string, description: string, body: CreateConnectWorkBody, crm: string | null, attach: boolean, warnings: string[]): Promise<ConnectWorkCreated> {
    const input = body.maintenance;
    const priority = CONNECT_INCIDENT_PRIORITIES.find((value) => value === input?.priority);
    if (!priority) throw new BadRequestException('Chọn mức độ: Khẩn cấp, Cao hoặc Thường.');
    const assetCode = cleanText(input?.assetCode, 80);
    const assetLabel = oneLine(cleanText(input?.assetLabel, 120), 80);
    if (!assetCode && !assetLabel) throw new BadRequestException('Chọn thiết bị hoặc nhập tên thiết bị.');
    const db = await this.databases.pool(p.tenantId);
    const assigneeId = input?.assigneeId ? requireUuid(input.assigneeId, 'Người xử lý') : null;
    if (assigneeId && !(await store.activeStaffIds(db, [assigneeId])).has(assigneeId)) throw new BadRequestException('Người xử lý không tồn tại hoặc đã ngừng hoạt động.');
    const assigneeName = await this.nameOf(p.tenantId, assigneeId);
    const settings = await readWorkSettings(db);
    const ticketId = settings.ticketChat ? randomUUID() : null;
    const minutes = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.round(value) : undefined);
    const occurrence = await this.modules.call<{ id: string; code?: string; title?: string; assetCode?: string; priority?: string; status?: string; assigneeName?: string; slaResolveDueAt?: string }>(viewer, 'maintenance', '/v1/occurrences/incidents', {
      method: 'POST',
      body: {
        assetCode: assetCode || assetLabel,
        ...(assetCode ? {} : { unlistedAsset: true }),
        title,
        description,
        priority,
        ...(assigneeId ? { assigneeId, assigneeName: assigneeName ?? undefined } : {}),
        ...(crm ? { crmCustomerId: crm } : {}),
        connect: { conversationId: ticketId ?? ctx.conversation.id, ...(ctx.message ? { messageId: ctx.message.id } : {}) },
        ...(minutes(input?.slaResponseMinutes) ? { slaResponseMinutes: minutes(input?.slaResponseMinutes) } : {}),
        ...(minutes(input?.slaResolveMinutes) ? { slaResolveMinutes: minutes(input?.slaResolveMinutes) } : {}),
      },
    });
    if (!occurrence?.id) throw new ServiceUnavailableException('Bảo trì trả kết quả không đọc được.');
    const ticket: ConnectMaintenanceTicket = {
      occurrenceId: occurrence.id,
      code: occurrence.code ?? '',
      title: occurrence.title ?? title,
      assetCode: occurrence.assetCode ?? (assetCode || assetLabel),
      priority: occurrence.priority ?? priority,
      status: occurrence.status ?? 'in_progress',
      assigneeName: occurrence.assigneeName ?? assigneeName,
      slaResolveDueAt: occurrence.slaResolveDueAt ?? null,
      checkedInAt: null,
      completedAt: null,
      completionNote: null,
      acceptance: null,
    };
    // Ảnh/video/tệp của tin gốc chép sang phiếu (ngoài giao dịch DB: lỗi một tệp chỉ thành cảnh báo).
    if (attach && ctx.files.length) warnings.push(...(await this.copyFilesToIncident(viewer, occurrence.id, ctx.files)));
    const tenantName = await this.chat.tenantDisplayName(p.tenantId).catch(() => 'Doanh nghiệp');
    const result = await this.databases.transaction(p.tenantId, async (tx) => {
      const chatId = ticketId ?? ctx.conversation.id;
      if (ticketId) {
        const groupTitle = `${ticket.code} ${ticketTitle(ticket)}`.trim();
        await createTicketGroup(tx, { id: ticketId, title: groupTitle, createdBy: p.userId, staffIds: [p.userId, ...(assigneeId ? [assigneeId] : [])], customerIds: ctx.customerIds });
        await writeChanged(tx, p.tenantId, { conversationId: ticketId, change: 'members', actorType: 'staff', actorId: p.userId, customerRecipientIds: [...ctx.customerIds] });
        if (ctx.customerIds.length) await writeNotice(tx, p.tenantId, { conversationId: ticketId, kind: 'added', actorName: tenantName, groupTitle, text: `${tenantName} đã mở phiếu ${ticket.code} cho yêu cầu của bạn`, customerRecipientIds: [...ctx.customerIds] });
      }
      let cardMessageId: string | null = null;
      if (await erpCardReady(tx)) {
        cardMessageId = (await insertErpCardMessage(tx, { conversationId: chatId, senderType: 'staff', senderId: p.userId, senderName: p.displayName, card: maintenanceTicketCard(ticket), replyToId: ticketId ? null : (ctx.message?.id ?? null) })).id;
      } else warnings.push('Cơ sở dữ liệu chưa có thẻ nghiệp vụ (0071): phiếu đã tạo, chưa gửi thẻ vào chat.');
      const line = maintenanceTicketLine(assigneeId ? 'assigned' : 'created', ticket, tenantName);
      if (line) await insertSystemLine(tx, chatId, line, tenantName, { type: 'work.maintenance', change: 'created', recordId: occurrence.id });
      if (ticketId) {
        // Chat gốc: một dòng để khách biết trao đổi tiếp ở nhóm phiếu.
        await insertSystemLine(tx, ctx.conversation.id, `🛠 Đã tạo phiếu ${ticket.code}. Trao đổi tiếp trong nhóm “${ticket.code}”.`, tenantName, { type: 'work.ticket-opened', recordId: occurrence.id, ticketConversationId: ticketId });
      }
      const link = await upsertWorkLink(tx, {
        ...this.linkBase(p, ctx),
        kind: 'maintenance',
        recordId: occurrence.id,
        code: ticket.code || null,
        title: ticketTitle(ticket),
        status: ticket.status,
        statusLabel: workStatusLabel('maintenance', ticket.status),
        ownerName: ticket.assigneeName,
        urgent: priority === 'Emergency' || priority === 'High',
        dueAt: ticket.slaResolveDueAt,
        ticketConversationId: ticketId,
        staffPath: maintenanceOccurrenceStaffPath(occurrence.id),
      });
      if (cardMessageId) await setWorkLinkMessages(tx, link.id, { cardMessageId });
      await signalConversation(tx, p.tenantId, chatId, { type: 'staff', id: p.userId });
      if (ticketId) await signalConversation(tx, p.tenantId, ctx.conversation.id, { type: 'staff', id: p.userId });
      return { link, cardMessageId };
    });
    return this.finish(p, result.link, { ticketConversationId: ticketId, cardMessageId: result.cardMessageId }, warnings);
  }

  /** Chép tệp của tin sang phiếu bảo trì (Bảo trì cấp URL tải lên ký sẵn); lỗi từng tệp thành cảnh báo. */
  private async copyFilesToIncident(viewer: ModuleViewer, occurrenceId: string, files: SourceContext['files']): Promise<string[]> {
    const warnings: string[] = [];
    for (const file of files.slice(0, COPY_MAX_FILES)) {
      try {
        if (file.sizeBytes > COPY_MAX_BYTES) throw new Error('lớn hơn 25 MB');
        const slot = await this.modules.call<{ uploadUrl?: string }>(viewer, 'maintenance', `/v1/occurrences/${encodeURIComponent(occurrenceId)}/attachments`, {
          method: 'POST',
          body: { fileName: file.fileName, contentType: file.contentType, sizeBytes: file.sizeBytes, note: 'Từ chat khách hàng' },
        });
        if (!slot?.uploadUrl) throw new Error('Bảo trì không cấp chỗ tải lên');
        const bytes = await this.readFile(file.storageKey, file.contentType);
        const put = await this.fetcher(slot.uploadUrl, { method: 'PUT', headers: { 'content-type': file.contentType }, body: bytes as unknown as RequestInit['body'], signal: AbortSignal.timeout(60_000) });
        if (!put.ok) throw new Error(`kho trả ${put.status}`);
      } catch (error) {
        warnings.push(`Chưa chép được tệp “${file.fileName}”: ${error instanceof Error ? error.message : 'lỗi'}`);
      }
    }
    if (files.length > COPY_MAX_FILES) warnings.push(`Chỉ chép ${COPY_MAX_FILES} tệp đầu; tệp còn lại xem trong chat gốc.`);
    return warnings;
  }

  private async readFile(key: string, contentType: string): Promise<Uint8Array> {
    if (this.storage.getObject) return (await this.storage.getObject(key, { maxBytes: COPY_MAX_BYTES })).body;
    const url = await this.storage.createDownloadUrl(key, 120, { contentType });
    const response = await this.fetcher(url, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error(`không đọc được tệp (${response.status})`);
    return new Uint8Array(await response.arrayBuffer());
  }

  private async createSupport(p: Principal, viewer: ModuleViewer, ctx: SourceContext, title: string, description: string, body: CreateConnectWorkBody, crm: string | null, warnings: string[]): Promise<ConnectWorkCreated> {
    if (!crm) throw new BadRequestException('Khách chưa gắn với khách hàng ở Kinh doanh: chưa mở được yêu cầu hỗ trợ (bảo hành).');
    const raw = Array.isArray(body.support?.lines) ? body.support.lines : [];
    type Line = { serial: string } | { orderLineId: string; quantity: number };
    const lines = raw.slice(0, 50).flatMap((line): Line[] => {
      const serial = cleanText(line?.serial, 120);
      if (serial) return [{ serial }];
      const orderLineId = typeof line?.orderLineId === 'string' && isUuid(line.orderLineId) ? line.orderLineId : null;
      const quantity = Number(line?.quantity);
      return orderLineId ? [{ orderLineId, quantity: Number.isFinite(quantity) && quantity > 0 ? quantity : 1 }] : [];
    });
    if (!lines.length) throw new BadRequestException('Chọn ít nhất một serial hoặc dòng hàng đã giao cần hỗ trợ.');
    const cause = WARRANTY_CAUSES.some((c) => c.value === body.support?.cause) ? body.support?.cause : 'TECHNICAL_FAULT';
    const assignee = body.support?.assigneeUserId ? requireUuid(body.support.assigneeUserId, 'Người xử lý') : null;
    const created = await this.modules.call<{ id: string; code?: string; status?: string; customerId?: string; assigneeUserId?: string | null }>(viewer, 'crm', '/v1/warranty/cases', {
      method: 'POST',
      body: { cause, description: `${title}\n\n${description}`.slice(0, 4000), ...(assignee ? { assigneeUserId: assignee } : {}), lines },
    });
    if (!created?.id) throw new ServiceUnavailableException('Kinh doanh trả kết quả không đọc được.');
    if (created.customerId && created.customerId !== crm) warnings.push('Hàng được chọn thuộc khách hàng khác ở Kinh doanh; kiểm lại yêu cầu bảo hành.');
    const ownerName = (await this.nameOf(p.tenantId, created.assigneeUserId ?? assignee)) ?? p.displayName;
    const status = created.status ?? 'RECEIVED';
    const staffPath = `/modules/crm#warranty/${encodeURIComponent(created.id)}`;
    const result = await this.databases.transaction(p.tenantId, async (tx) => {
      let cardMessageId: string | null = null;
      if (await erpCardReady(tx)) {
        cardMessageId = (await insertErpCardMessage(tx, { conversationId: ctx.conversation.id, senderType: 'staff', senderId: p.userId, senderName: p.displayName, card: supportCard(created.id, created.code ?? '', title, status, ownerName, staffPath), replyToId: ctx.message?.id ?? null })).id;
      }
      const link = await upsertWorkLink(tx, {
        ...this.linkBase(p, ctx),
        kind: 'support',
        recordId: created.id,
        code: created.code ?? null,
        title,
        status,
        statusLabel: workStatusLabel('support', status),
        ownerName,
        urgent: false,
        dueAt: null,
        staffPath,
      });
      if (cardMessageId) {
        await setWorkLinkMessages(tx, link.id, { cardMessageId });
        await signalConversation(tx, p.tenantId, ctx.conversation.id, { type: 'staff', id: p.userId });
      }
      return { link, cardMessageId };
    });
    return this.finish(p, result.link, { cardMessageId: result.cardMessageId }, warnings);
  }

  /* --------------------------------------------------------------------------- Hub --------------------------------------------------------------------------- */

  /**
   * Phạm vi Hub (SQL): liên kết của hội thoại người xem MỞ ĐƯỢC (cùng luật với khung chat: nhóm mình tham gia / quản lý nhóm; hội thoại 1-1 riêng của mình;
   * hội thoại chính của khách trong phạm vi), hoặc chat phiếu mình là thành viên, hoặc do chính mình tạo; chỉ loại xem được ở phân hệ gốc.
   */
  private async hubWhere(p: Principal, values: unknown[], kinds: readonly ConnectWorkKind[]): Promise<string[]> {
    const push = (value: unknown) => {
      values.push(value);
      return `$${values.length}`;
    };
    const me = push(p.userId);
    const viewer = this.staff.viewerOf(p);
    const ctx = await this.chat.scope.context(p.tenantId, this.staff.scopeActor(p));
    const scope = this.chat.scope.predicate(ctx, 'ca', values);
    const member = (conversation: string) => `EXISTS (SELECT 1 FROM connect_schema.participants mp WHERE mp.conversation_id = ${conversation} AND mp.participant_type = 'staff' AND mp.participant_id = ${me}::uuid AND mp.left_at IS NULL)`;
    return [
      `l.kind = ANY(${push(kinds)}::text[])`,
      `(l.created_by = ${me}::uuid
        OR (c.kind = 'group' AND (${viewer.groupAdmin ? 'true' : member('c.id')}))
        OR (c.kind = 'direct' AND c.peer_staff_id = ${me}::uuid)
        OR (c.kind = 'direct' AND c.peer_staff_id IS NULL AND ${scope})
        OR (l.ticket_conversation_id IS NOT NULL AND ${member('l.ticket_conversation_id')}))`,
    ];
  }

  async links(p: Principal, viewer: ModuleViewer, query: { kind?: unknown; q?: unknown; before?: unknown; limit?: unknown }): Promise<ConnectWorkLinkPage> {
    await this.requireWork(p);
    const db = await this.databases.pool(p.tenantId);
    const empty: ConnectWorkLinkPage = { items: [], counts: emptyWorkCounts(), total: 0, nextBefore: null };
    if (!(await workLinksReady(db))) return empty;
    const readable = await this.readableKinds(p);
    if (!readable.length) return empty;
    const values: unknown[] = [];
    const where = await this.hubWhere(p, values, readable);
    const join = `FROM connect_schema.work_links l JOIN connect_schema.conversations c ON c.id = l.conversation_id LEFT JOIN connect_schema.customer_accounts ca ON ca.id = c.customer_id`;
    const search = cleanText(query.q, 80);
    if (search) {
      values.push(`%${search.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
      const like = `$${values.length}`;
      where.push(`(coalesce(l.record_code, '') ILIKE ${like} OR l.title ILIKE ${like} OR coalesce(ca.display_name, '') ILIKE ${like} OR coalesce(l.owner_name, '') ILIKE ${like})`);
    }
    const counts = emptyWorkCounts();
    const grouped: Array<{ kind: string; n: number }> = (await db.query<{ kind: string; n: number }>(`SELECT l.kind, count(*)::int AS n ${join} WHERE ${where.join(' AND ')} GROUP BY l.kind`, values)).rows;
    for (const row of grouped) {
      const kind: unknown = row.kind;
      if (isConnectWorkKind(kind)) counts[kind] = Number(row.n) || 0;
    }
    const pageValues = [...values];
    const pageWhere = [...where];
    if (isConnectWorkKind(query.kind)) {
      pageValues.push(query.kind);
      pageWhere.push(`l.kind = $${pageValues.length}`);
    }
    if (typeof query.before === 'string' && query.before.includes('|')) {
      const [at, id] = query.before.split('|');
      if (Number.isFinite(Date.parse(at ?? '')) && isUuid(id)) {
        pageValues.push(new Date(at as string), id);
        pageWhere.push(`(l.created_at, l.id) < ($${pageValues.length - 1}::timestamptz, $${pageValues.length}::uuid)`);
      }
    }
    const limit = Math.min(Math.max(Number(query.limit) || HUB_PAGE, 1), HUB_MAX);
    const rows = (await db.query<WorkLinkRow>(
      `SELECT ${WORK_LINK_COLUMNS}, coalesce(ca.display_name, (SELECT a.display_name FROM connect_schema.customer_accounts a WHERE a.id = l.customer_id)) AS customer_name
         ${join} WHERE ${pageWhere.join(' AND ')} ORDER BY l.created_at DESC, l.id DESC LIMIT ${limit + 1}`,
      pageValues,
    )).rows;
    const page = rows.slice(0, limit);
    const refreshed = await this.refreshStale(p, viewer, page);
    const last = page[page.length - 1];
    return {
      items: refreshed.map((row) => workLinkView(row)),
      counts,
      total: Object.values(counts).reduce((sum, n) => sum + n, 0),
      nextBefore: rows.length > limit && last ? `${new Date(last.created_at).toISOString()}|${last.id}` : null,
    };
  }

  /** Liên kết của MỘT hội thoại (chip dưới tin, mục "Ticket" ở cột thông tin): tin gốc ở đây hoặc đây là chat phiếu. */
  async conversationLinks(p: Principal, conversationId: string): Promise<{ items: ConnectWorkLinkView[] }> {
    await this.requireWork(p);
    const access = await this.chat.access(p.tenantId, this.staff.viewerOf(p), conversationId);
    const db = await this.databases.pool(p.tenantId);
    if (!(await workLinksReady(db))) return { items: [] };
    const readable = await this.readableKinds(p);
    if (!readable.length) return { items: [] };
    const rows = (await db.query<WorkLinkRow>(
      `SELECT ${WORK_LINK_COLUMNS} FROM connect_schema.work_links l
        WHERE (l.conversation_id = $1 OR l.ticket_conversation_id = $1) AND l.kind = ANY($2::text[]) ORDER BY l.created_at DESC LIMIT 200`,
      [access.conversation.id, readable],
    )).rows;
    return { items: rows.map((row: WorkLinkRow) => workLinkView(row)) };
  }

  /** Một liên kết (mở lại đoạn chat gốc từ bản ghi): kiểm như khung chat, ngoài phạm vi 404. */
  async link(p: Principal, id: string): Promise<ConnectWorkLinkView> {
    await this.requireWork(p);
    const db = await this.databases.pool(p.tenantId);
    if (!(await workLinksReady(db))) throw new NotFoundException('Không tìm thấy liên kết.');
    const row = (await db.query<WorkLinkRow>(`SELECT ${WORK_LINK_COLUMNS} FROM connect_schema.work_links l WHERE l.id = $1`, [requireUuid(id, 'Mã liên kết')])).rows[0];
    if (!row || !(await this.readableKinds(p)).includes(row.kind as ConnectWorkKind)) throw new NotFoundException('Không tìm thấy liên kết.');
    if (row.created_by !== p.userId) {
      try {
        await this.chat.access(p.tenantId, this.staff.viewerOf(p), row.conversation_id);
      } catch {
        if (!row.ticket_conversation_id) throw new NotFoundException('Không tìm thấy liên kết.');
        await this.chat.access(p.tenantId, this.staff.viewerOf(p), row.ticket_conversation_id);
      }
    }
    return workLinkView(row);
  }

  /**
   * Bản đệm trạng thái cũ (> 10 phút, chưa xong) của vài dòng trên trang Hub: đọc lại ở phân hệ gốc bằng phiên của người xem (lỗi/không quyền thì giữ bản
   * đệm). Sự cố bảo trì cập nhật theo sự kiện nên không đọc lại.
   */
  private async refreshStale(p: Principal, viewer: ModuleViewer, rows: WorkLinkRow[]): Promise<WorkLinkRow[]> {
    const now = Date.now();
    const stale = rows.filter((row) => !row.done && row.kind !== 'maintenance' && now - new Date(row.status_synced_at).getTime() > STALE_MS).slice(0, REFRESH_MAX);
    if (!stale.length || !viewer.accessToken) return rows;
    const db = await this.databases.pool(p.tenantId);
    const updated = new Map<string, WorkLinkRow>();
    await Promise.all(
      stale.map(async (row) => {
        const kind = row.kind as ConnectWorkKind;
        try {
          const patch = await this.readStatus(viewer, kind, row);
          if (!patch) return;
          const { ownerUserId, ...status } = patch;
          const saved = await updateWorkLinkStatus(db, kind, row.record_id, { ...status, ownerName: ownerUserId === undefined ? undefined : await this.nameOf(p.tenantId, ownerUserId) });
          if (saved) updated.set(row.id, { ...saved, customer_name: row.customer_name });
        } catch {
          /* giữ bản đệm */
        }
      }),
    );
    return rows.map((row) => updated.get(row.id) ?? row);
  }

  private async readStatus(viewer: ModuleViewer, kind: ConnectWorkKind, row: WorkLinkRow): Promise<{ status: string | null; statusLabel: string | null; ownerUserId?: string | null; dueAt?: string | null } | null> {
    const call = <T>(module: ConnectWorkModule, path: string) => this.modules.call<T>(viewer, module, path, { timeoutMs: 3_000 });
    switch (kind) {
      case 'task': {
        const item = await call<{ status?: string; assigneeUserId?: string | null; plannedEnd?: string | null }>('workspace', `/v1/work-items/${encodeURIComponent(row.record_id)}`);
        return { status: item?.status ?? null, statusLabel: workStatusLabel('task', item?.status), ownerUserId: item?.assigneeUserId ?? null, dueAt: endOfVietnamDay(item?.plannedEnd) };
      }
      case 'project': {
        const project = await call<{ status?: string; ownerUserId?: string }>('workspace', `/v1/projects/${encodeURIComponent(row.record_id)}`);
        return { status: project?.status ?? null, statusLabel: workStatusLabel('project', project?.status), ownerUserId: project?.ownerUserId ?? null };
      }
      case 'contract': {
        const contract = await call<{ status?: string; ownerUserId?: string }>('crm', `/v1/contracts/${encodeURIComponent(row.record_id)}`);
        return { status: contract?.status ?? null, statusLabel: workStatusLabel('contract', contract?.status), ownerUserId: contract?.ownerUserId ?? null };
      }
      case 'support': {
        const item = await call<{ status?: string; assigneeUserId?: string | null }>('crm', `/v1/warranty/cases/${encodeURIComponent(row.record_id)}`);
        return { status: item?.status ?? null, statusLabel: workStatusLabel('support', item?.status), ownerUserId: item?.assigneeUserId ?? null };
      }
      case 'invoice': {
        const contractId = /#contracts\/([0-9a-f-]{36})/i.exec(row.staff_path ?? '')?.[1];
        if (!contractId) return null;
        const term = paymentTermsOf(await call<{ paymentTerms?: unknown[] }>('crm', `/v1/contracts/${contractId}`)).find((t) => t.id === row.record_id);
        return term ? { status: term.status, statusLabel: term.statusLabel, dueAt: endOfVietnamDay(term.dueDate) } : null;
      }
      default:
        return null;
    }
  }
}

/** Đợt thanh toán từ chi tiết hợp đồng của Bán hàng (đọc phòng thủ). */
export function paymentTermsOf(detail: { paymentTerms?: unknown[] } | null | undefined): ConnectWorkPaymentTerm[] {
  return (detail?.paymentTerms ?? []).flatMap((raw) => {
    const t = raw as { id?: unknown; seq?: unknown; name?: unknown; amount?: unknown; status?: unknown; dueDate?: unknown };
    if (typeof t?.id !== 'string') return [];
    const status = String(t.status ?? 'PENDING');
    return [{ id: t.id, seq: Number(t.seq) || 0, name: String(t.name ?? `Đợt ${Number(t.seq) || ''}`).trim(), amount: Number(t.amount) || 0, status, statusLabel: workStatusLabel('invoice', status) ?? status, dueDate: typeof t.dueDate === 'string' ? t.dueDate : null }];
  });
}

/** Hàng đã giao (tra bảo hành của Bán hàng) → lựa chọn ở form hỗ trợ. */
export function supportItems(raw: readonly unknown[]): ConnectSupportItem[] {
  return raw.slice(0, 200).flatMap((entry) => {
    const item = entry as { serial?: unknown; orderLineId?: unknown; orderCode?: unknown; materialName?: unknown; materialCode?: unknown; quantity?: unknown; coverage?: { warrantyUntil?: unknown; expired?: unknown }; openCaseId?: unknown };
    const serial = typeof item?.serial === 'string' && item.serial ? item.serial : null;
    const orderLineId = typeof item?.orderLineId === 'string' ? item.orderLineId : null;
    if (!serial && !orderLineId) return [];
    const until = typeof item.coverage?.warrantyUntil === 'string' ? item.coverage.warrantyUntil : null;
    const expired = item.coverage?.expired === true;
    return [{
      key: serial ?? `line:${orderLineId}`,
      serial,
      orderLineId,
      orderCode: typeof item.orderCode === 'string' ? item.orderCode : null,
      materialName: String(item.materialName ?? item.materialCode ?? 'Hàng'),
      quantity: Number(item.quantity) || 1,
      coverageText: expired ? 'Hết bảo hành' : until ? `Còn bảo hành tới ${vnDate(until)}` : 'Không có bảo hành',
      expired,
      openCaseId: typeof item.openCaseId === 'string' ? item.openCaseId : null,
    }];
  });
}

/** Thẻ yêu cầu hỗ trợ (source `crm.warranty`) gửi vào chat gốc: mã, tên, trạng thái, người phụ trách. Không có ghi chú nội bộ hay giá. */
export function supportCard(id: string, code: string, title: string, status: string, ownerName: string | null, staffPath: string, now: Date = new Date()): ConnectErpCard {
  return {
    source: 'crm.warranty',
    recordId: id,
    code,
    title,
    icon: CONNECT_WORK_KIND_INFO.support.icon,
    lines: [ownerName ? `Phụ trách: ${ownerName}` : 'Đang tiếp nhận'],
    status: { label: workStatusLabel('support', status) ?? status, tone: 'info' },
    actions: [],
    links: { customerPath: null, staffPath },
    resolved: null,
    updatedAt: now.toISOString(),
  };
}
