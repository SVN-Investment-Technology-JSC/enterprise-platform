/**
 * "⚡ Biến thành…" (mẫu màn 15–18, nút "Tạo ticket từ chat" màn 7): biến một tin của khách thành nghiệp vụ ERP — công việc, dự án, hợp đồng,
 * hoá đơn (đợt thanh toán của hợp đồng), sự cố / bảo trì, yêu cầu hỗ trợ (yêu cầu bảo hành CRM). CHỈ NHÂN VIÊN.
 *
 * Máy chủ Connect tạo bản ghi ở phân hệ gốc BẰNG CHÍNH PHIÊN của nhân viên (phân hệ gốc kiểm dữ liệu và quyền như ở màn của nó), rồi ghi một
 * LIÊN KẾT tin ↔ bản ghi (`connect_schema.work_links`, migration core 0077) để mỗi bản ghi "mở lại đúng đoạn chat gốc" và hiện ở Hub
 * "Liên kết từ chat". Sự cố bảo trì có thêm chat phiếu (nhóm Connect) với thẻ phiếu; trạng thái đổi ở Bảo trì → bot báo vào chat.
 *
 * Route nhân viên (`/api/platform/v1/connect`): `GET work/capabilities` · `GET|PUT work/settings` · `GET work/projects?q=` · `GET work/people?q=` ·
 * `GET chat/conversations/:id/work/draft?kind=&messageId=` · `GET work/contracts/:id/payment-terms` · `POST work` · `GET work-links` ·
 * `GET work-links/:id` · `GET chat/conversations/:id/work-links`. Xem `docs/svn-connect-mau/w5-nghiep-vu.md`.
 */
import type { ConnectErpCard, ConnectErpCardSource, ConnectErpCardStage, ConnectErpCardTone } from './connect-erp-card.js';

export const CONNECT_WORK_KINDS = ['task', 'project', 'contract', 'invoice', 'maintenance', 'support'] as const;
export type ConnectWorkKind = (typeof CONNECT_WORK_KINDS)[number];

export function isConnectWorkKind(value: unknown): value is ConnectWorkKind {
  return typeof value === 'string' && (CONNECT_WORK_KINDS as readonly string[]).includes(value);
}

export interface ConnectWorkKindInfo {
  readonly kind: ConnectWorkKind;
  readonly icon: string;
  /** Dòng trong menu "⚡ Biến thành…" (đúng chữ của mẫu màn 15). */
  readonly label: string;
  /** Chip lọc ở Hub (mẫu màn 18). */
  readonly chip: string;
  /** Tiêu đề form. */
  readonly formTitle: string;
  /** Nguồn thẻ ERP tương ứng (`connect-erp-card.ts`). */
  readonly source: ConnectErpCardSource;
}

export const CONNECT_WORK_KIND_INFO: Readonly<Record<ConnectWorkKind, ConnectWorkKindInfo>> = {
  task: { kind: 'task', icon: 'check-circle', label: 'Task – giao việc', chip: 'Task', formTitle: 'Giao việc từ tin nhắn', source: 'workspace.task' },
  project: { kind: 'project', icon: 'folder', label: 'Project – dự án', chip: 'Project', formTitle: 'Tạo dự án từ tin nhắn', source: 'workspace.project' },
  contract: { kind: 'contract', icon: 'file-text', label: 'Contract – hợp đồng', chip: 'Contract', formTitle: 'Lập hợp đồng từ tin nhắn', source: 'crm.contract' },
  invoice: { kind: 'invoice', icon: 'receipt', label: 'Invoice – hoá đơn', chip: 'Invoice', formTitle: 'Gửi hoá đơn (đợt thanh toán)', source: 'crm.payment_term' },
  maintenance: { kind: 'maintenance', icon: 'wrench', label: 'Maintenance – sự cố / bảo trì', chip: 'Maint.', formTitle: 'Phiếu sự cố mới', source: 'maintenance.incident' },
  support: { kind: 'support', icon: 'headphones', label: 'Customer Support – yêu cầu hỗ trợ', chip: 'Support', formTitle: 'Yêu cầu hỗ trợ mới', source: 'crm.warranty' },
};

/** Quyền nhân viên MỚI (danh mục quyền, nhóm "Khách hàng · ERP Connect"): được dùng "Biến thành…" và Hub. Cấu hình trên web. */
export const CONNECT_WORK_PERMISSION = 'connect.work.create';

/** Phân hệ gốc và quyền ghi cần có để tạo từng loại (máy chủ Connect lọc trước; phân hệ gốc kiểm lại khi tạo). */
export const CONNECT_WORK_CREATE_PERMISSIONS: Readonly<Record<ConnectWorkKind, { readonly module: 'workspace' | 'crm' | 'maintenance'; readonly action: string }>> = {
  task: { module: 'workspace', action: 'workspace.task.write' },
  project: { module: 'workspace', action: 'workspace.project.create' },
  contract: { module: 'crm', action: 'crm.contract.write' },
  invoice: { module: 'crm', action: 'crm.contract.write' },
  maintenance: { module: 'maintenance', action: 'maintenance.occurrence.manage' },
  support: { module: 'crm', action: 'crm.warranty.write' },
};

/** Quyền đọc để thấy dòng của loại đó ở Hub (không có quyền đọc phân hệ gốc thì không thấy tên/trạng thái bản ghi). */
export const CONNECT_WORK_READ_PERMISSIONS: Readonly<Record<ConnectWorkKind, string>> = {
  task: 'workspace.read',
  project: 'workspace.read',
  contract: 'crm.read',
  invoice: 'crm.read',
  maintenance: 'maintenance.read',
  support: 'crm.read',
};

/* ------------------------------------------------------------------ Gợi ý theo từ khoá ------------------------------------------------------------------ */

export type ConnectWorkKeywords = Readonly<Record<ConnectWorkKind, readonly string[]>>;

/** Từ khoá mặc định (công ty sửa ở Cài đặt Khách hàng → "Biến tin nhắn thành nghiệp vụ"). */
export const DEFAULT_CONNECT_WORK_KEYWORDS: ConnectWorkKeywords = {
  maintenance: ['dừng', 'lỗi', 'hỏng', 'sự cố', 'bảo trì', 'không chạy', 'không hoạt động', 'kẹt', 'rò rỉ', 'chập', 'mất điện', 'báo lỗi'],
  support: ['bảo hành', 'đổi trả', 'hỗ trợ', 'hướng dẫn', 'khiếu nại'],
  invoice: ['hoá đơn', 'VAT', 'thanh toán', 'công nợ', 'chuyển khoản'],
  contract: ['hợp đồng', 'gia hạn', 'phụ lục'],
  project: ['dự án', 'triển khai', 'lắp đặt', 'mở rộng', 'thi công'],
  task: ['báo giá', 'gửi giúp', 'kiểm tra giúp', 'xử lý giúp', 'nhờ'],
};

/** Cụm bị bỏ qua trước khi dò (để "xin lỗi" không bị gợi ý thành sự cố). */
export const DEFAULT_CONNECT_WORK_IGNORE: readonly string[] = ['xin lỗi', 'thứ lỗi', 'lỗi của em', 'lỗi của mình'];

/** Thứ tự ưu tiên khi một tin khớp nhiều loại: việc gấp trước. */
export const CONNECT_WORK_SUGGEST_ORDER: readonly ConnectWorkKind[] = ['maintenance', 'support', 'invoice', 'contract', 'project', 'task'];

export const CONNECT_WORK_KEYWORD_MAX = 30;
export const CONNECT_WORK_KEYWORD_LENGTH = 40;

/** Dấu thanh đặt hai kiểu (hóa/hoá, thủy/thuỷ): đưa về một kiểu để so. */
const TONE_PLACEMENT: ReadonlyArray<readonly [RegExp, string]> = [
  [/òa/g, 'oà'], [/óa/g, 'oá'], [/ỏa/g, 'oả'], [/õa/g, 'oã'], [/ọa/g, 'oạ'],
  [/òe/g, 'oè'], [/óe/g, 'oé'], [/ỏe/g, 'oẻ'], [/õe/g, 'oẽ'], [/ọe/g, 'oẹ'],
  [/ùy/g, 'uỳ'], [/úy/g, 'uý'], [/ủy/g, 'uỷ'], [/ũy/g, 'uỹ'], [/ụy/g, 'uỵ'],
];

/** Chữ thường, NFC, gọn khoảng trắng, một kiểu đặt dấu thanh. */
export function canonVietnamese(text: string): string {
  let out = text.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
  for (const [pattern, replacement] of TONE_PLACEMENT) out = out.replace(pattern, replacement);
  return out;
}

/** Bỏ dấu (khách gõ không dấu: "may bi loi"). */
export function foldVietnamese(text: string): string {
  return canonVietnamese(text).normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd');
}

/** Chuỗi có dấu tiếng Việt không (có thì so có dấu để "lời" không khớp "lỗi"). */
export function hasVietnameseMarks(text: string): boolean {
  return /\p{M}/u.test(text.normalize('NFD')) || /[đĐ]/.test(text);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Khớp NGUYÊN TỪ/CỤM (không khớp giữa chữ: "nhờ" không khớp trong "nhờn"). */
function containsPhrase(haystack: string, phrase: string): number {
  if (!phrase) return -1;
  const match = new RegExp(`(?:^|[^\\p{L}\\p{N}])(${escapeRegExp(phrase)})(?=$|[^\\p{L}\\p{N}])`, 'u').exec(haystack);
  return match ? match.index + (match[0].length - match[1].length) : -1;
}

export interface ConnectWorkSuggestion {
  readonly kind: ConnectWorkKind;
  /** Từ khoá khớp (đúng chữ trong cấu hình) để giao diện giải thích "Gợi ý vì có chữ “dừng”". */
  readonly keyword: string;
  /** Mọi loại khớp, theo thứ tự ưu tiên. */
  readonly kinds: readonly ConnectWorkKind[];
}

/**
 * Gợi ý loại nghiệp vụ cho một tin theo từ khoá. Tin có dấu thì so có dấu (sau khi thống nhất kiểu đặt dấu); tin gõ không dấu thì so không dấu.
 * Bỏ các cụm trong `ignore` trước. Không khớp gì → null.
 */
export function suggestWorkKind(text: string | null | undefined, keywords: ConnectWorkKeywords = DEFAULT_CONNECT_WORK_KEYWORDS, ignore: readonly string[] = DEFAULT_CONNECT_WORK_IGNORE): ConnectWorkSuggestion | null {
  if (!text || !text.trim()) return null;
  const marked = hasVietnameseMarks(text);
  const norm = marked ? canonVietnamese : foldVietnamese;
  let haystack = norm(text);
  for (const phrase of ignore) {
    const p = norm(phrase);
    if (p) haystack = haystack.split(p).join(' ');
  }
  const kinds: ConnectWorkKind[] = [];
  let first: { kind: ConnectWorkKind; keyword: string } | null = null;
  for (const kind of CONNECT_WORK_SUGGEST_ORDER) {
    const hit = (keywords[kind] ?? []).find((keyword) => containsPhrase(haystack, norm(keyword)) >= 0);
    if (!hit) continue;
    kinds.push(kind);
    if (!first) first = { kind, keyword: hit };
  }
  return first ? { ...first, kinds } : null;
}

/** Chuẩn hoá danh sách từ khoá công ty gửi lên: cắt khoảng trắng, bỏ trùng (không phân biệt dấu thanh), tối đa 30 từ × 40 ký tự mỗi loại. */
export function normalizeWorkKeywords(value: unknown): ConnectWorkKeywords {
  const raw = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const out = {} as Record<ConnectWorkKind, string[]>;
  for (const kind of CONNECT_WORK_KINDS) {
    const list = Array.isArray(raw[kind]) ? (raw[kind] as unknown[]) : null;
    if (!list) {
      out[kind] = [...DEFAULT_CONNECT_WORK_KEYWORDS[kind]];
      continue;
    }
    const seen = new Set<string>();
    const words: string[] = [];
    for (const entry of list) {
      if (typeof entry !== 'string') continue;
      const word = entry.replace(/\s+/g, ' ').trim().slice(0, CONNECT_WORK_KEYWORD_LENGTH);
      const key = canonVietnamese(word);
      if (!word || seen.has(key)) continue;
      seen.add(key);
      words.push(word);
      if (words.length >= CONNECT_WORK_KEYWORD_MAX) break;
    }
    out[kind] = words;
  }
  return out;
}

/* ---------------------------------------------------------------------- Cài đặt ---------------------------------------------------------------------- */

/** Cài đặt của công ty (Cài đặt Khách hàng, chỉ quản trị): `GET|PUT work/settings`. Lưu ở `connect_schema.settings.work_settings` (0077). */
export interface ConnectWorkSettings {
  /** "Dự án nhận việc từ khách": dự án mặc định của công việc tạo từ chat (Workspace bắt buộc công việc thuộc một dự án). */
  readonly taskProjectId: string | null;
  readonly taskProjectName: string | null;
  /** Bật tô viền và gợi ý theo từ khoá. */
  readonly suggestEnabled: boolean;
  readonly keywords: ConnectWorkKeywords;
  /** Mở chat phiếu (nhóm có khách, người tạo, người xử lý) khi tạo sự cố từ chat; tắt thì thẻ phiếu gửi ngay trong chat gốc. */
  readonly ticketChat: boolean;
}

export const DEFAULT_CONNECT_WORK_SETTINGS: ConnectWorkSettings = {
  taskProjectId: null,
  taskProjectName: null,
  suggestEnabled: true,
  keywords: DEFAULT_CONNECT_WORK_KEYWORDS,
  ticketChat: true,
};

/* ---------------------------------------------------------------------- Quyền ---------------------------------------------------------------------- */

export interface ConnectWorkKindAvailability {
  readonly kind: ConnectWorkKind;
  /** Có quyền tạo VÀ công ty đang dùng phân hệ gốc. */
  readonly allowed: boolean;
  /** Vì sao không được (chỉ để giải thích; menu không hiện loại không được phép). */
  readonly reason: string | null;
}

/** `GET work/capabilities`. */
export interface ConnectWorkCapabilities {
  /** Có `connect.work.create` (và Connect bật). Sai thì không có "Biến thành…" và Hub. */
  readonly enabled: boolean;
  readonly kinds: readonly ConnectWorkKindAvailability[];
  /** Loại xem được ở Hub (theo quyền đọc phân hệ gốc). */
  readonly readableKinds: readonly ConnectWorkKind[];
  readonly settings: ConnectWorkSettings;
  /** Quản trị: sửa cài đặt. */
  readonly canConfigure: boolean;
  /** Tên công ty (dòng "Điều người xử lý (SAVINA)", tin hệ thống "SAVINA đã điều…"). */
  readonly tenantName: string;
}

/* ----------------------------------------------------------------- Form điền sẵn (draft) ----------------------------------------------------------------- */

export interface ConnectWorkSourceMessage {
  readonly id: string;
  readonly body: string;
  readonly senderName: string;
  readonly senderType: 'staff' | 'customer' | 'system';
  readonly createdAt: string;
  readonly attachments: readonly { readonly id: string; readonly fileName: string; readonly contentType: string; readonly sizeBytes: number; readonly isImage: boolean }[];
}

export interface ConnectWorkAssignee {
  readonly userId: string;
  readonly name: string;
  /** Số phiếu bảo trì chưa đóng của người này. */
  readonly open: number;
  /** "đang rảnh" = không có phiếu nào chưa đóng. */
  readonly free: boolean;
}

export interface ConnectSupportItem {
  /** Khoá chọn: serial hoặc `line:<orderLineId>`. */
  readonly key: string;
  readonly serial: string | null;
  readonly orderLineId: string | null;
  readonly orderCode: string | null;
  readonly materialName: string;
  readonly quantity: number;
  /** "Còn bảo hành tới 12/08/2027" / "Hết bảo hành". */
  readonly coverageText: string;
  readonly expired: boolean;
  /** Đang có yêu cầu bảo hành mở (không chọn được). */
  readonly openCaseId: string | null;
}

/** `GET chat/conversations/:id/work/draft?kind=&messageId=` (thiếu `messageId`: tin khách gần nhất — nút "Tạo ticket từ chat"). */
export interface ConnectWorkDraft {
  readonly kind: ConnectWorkKind;
  readonly conversationId: string;
  readonly source: ConnectWorkSourceMessage | null;
  /** Khách của hội thoại (hội thoại riêng) và khách hàng CRM đã gắn (0071). */
  readonly customer: { readonly accountId: string | null; readonly name: string; readonly crmCustomerId: string | null } | null;
  /** Tiêu đề gợi ý (dòng đầu của tin, ≤ 120 ký tự). */
  readonly title: string;
  /** Mô tả gợi ý: nội dung tin + nguồn ("Từ chat với … lúc …"). */
  readonly description: string;
  readonly task?: { readonly projectId: string | null; readonly projectName: string | null };
  readonly maintenance?: {
    readonly tenantName: string;
    readonly assets: readonly { readonly code: string; readonly name: string }[];
    readonly assetDirectoryAvailable: boolean;
    readonly assignees: readonly ConnectWorkAssignee[];
    readonly slaEnabled: boolean;
    /** SLA mặc định theo mức (phút). */
    readonly sla: Readonly<Record<ConnectIncidentPriority, { readonly responseMinutes: number; readonly resolveMinutes: number }>>;
    readonly suggestedPriority: ConnectIncidentPriority;
  };
  readonly support?: { readonly items: readonly ConnectSupportItem[]; readonly causes: readonly { readonly value: string; readonly label: string }[] };
  readonly invoice?: { readonly contracts: readonly { readonly id: string; readonly code: string; readonly title: string; readonly statusLabel: string }[] };
  /** Lý do một phần form không tải được (phân hệ chưa phản hồi...). */
  readonly warnings: readonly string[];
}

/** Đợt thanh toán để chọn ở form Invoice: `GET work/contracts/:id/payment-terms`. */
export interface ConnectWorkPaymentTerm {
  readonly id: string;
  readonly seq: number;
  readonly name: string;
  readonly amount: number;
  readonly status: string;
  readonly statusLabel: string;
  readonly dueDate: string | null;
}

/* ---------------------------------------------------------------------- Tạo ---------------------------------------------------------------------- */

/** Mức của sự cố như mẫu màn 16 ("● Khẩn cấp / Cao / Thường"); Thấp vẫn nhận. */
export type ConnectIncidentPriority = 'Emergency' | 'High' | 'Normal' | 'Low';
export const CONNECT_INCIDENT_PRIORITIES: readonly ConnectIncidentPriority[] = ['Emergency', 'High', 'Normal', 'Low'];
export const CONNECT_INCIDENT_PRIORITY_LABEL: Readonly<Record<ConnectIncidentPriority, string>> = { Emergency: 'Khẩn cấp', High: 'Cao', Normal: 'Thường', Low: 'Thấp' };

/** `POST work`: một lời gọi tạo bản ghi + liên kết (+ chat phiếu với sự cố). */
export interface CreateConnectWorkBody {
  readonly kind: ConnectWorkKind;
  readonly conversationId: string;
  /** Tin gốc; vắng = cả hội thoại (nút "Tạo ticket từ chat"). */
  readonly messageId?: string | null;
  readonly title?: string;
  readonly description?: string;
  /** Kèm ảnh/tệp của tin gốc vào bản ghi (mặc định có; phân hệ không nhận tệp thì ghi tên tệp vào mô tả). */
  readonly attachFiles?: boolean;
  readonly task?: { readonly projectId?: string; readonly assigneeUserId?: string | null; readonly dueDate?: string | null; readonly priority?: 'low' | 'normal' | 'high' | 'urgent' };
  readonly project?: { readonly startDate?: string | null; readonly endDate?: string | null };
  readonly contract?: { readonly validFrom?: string; readonly validTo?: string | null; readonly value?: number | null };
  readonly invoice?: { readonly contractId: string; readonly paymentTermId: string };
  readonly maintenance?: {
    /** Mã thiết bị trong Kho; hoặc `assetLabel` gõ tự do (thiết bị của khách). */
    readonly assetCode?: string | null;
    readonly assetLabel?: string | null;
    readonly priority: ConnectIncidentPriority;
    readonly assigneeId?: string | null;
    readonly slaResponseMinutes?: number;
    readonly slaResolveMinutes?: number;
  };
  readonly support?: {
    readonly lines: readonly { readonly serial?: string | null; readonly orderLineId?: string | null; readonly quantity?: number | null }[];
    readonly cause?: string;
    readonly assigneeUserId?: string | null;
  };
}

export interface ConnectWorkCreated {
  readonly link: ConnectWorkLinkView;
  /** Sự cố: chat phiếu vừa mở (nhóm). */
  readonly ticketConversationId: string | null;
  /** Thẻ đã gửi vào chat (thẻ phiếu / thẻ hỗ trợ / thẻ hoá đơn); null = chưa gửi thẻ. */
  readonly cardMessageId: string | null;
  /** Việc phụ không làm được (ví dụ có tệp không chép được); bản ghi vẫn đã tạo. */
  readonly warnings: readonly string[];
}

/* -------------------------------------------------------------------- Liên kết, Hub -------------------------------------------------------------------- */

export interface ConnectWorkLinkView {
  readonly id: string;
  readonly kind: ConnectWorkKind;
  readonly icon: string;
  readonly recordId: string;
  /** MT-2026-0381, CS-0912, HĐ-2026/15… */
  readonly code: string | null;
  readonly title: string;
  readonly statusLabel: string | null;
  readonly statusTone: ConnectErpCardTone;
  /** Người phụ trách bản ghi (dòng "Đang xử lý · Dũng"). */
  readonly ownerName: string | null;
  /** Khẩn cấp / ưu tiên cao chưa xong. */
  readonly urgent: boolean;
  /** Quá hạn (SLA, hạn việc) mà chưa xong. */
  readonly overdue: boolean;
  readonly dueAt: string | null;
  readonly done: boolean;
  /** Hội thoại và tin gốc: bấm dòng → mở đúng tin trong chat (`/customers?conversation=<id>&message=<id>`). */
  readonly conversationId: string;
  readonly messageId: string | null;
  readonly ticketConversationId: string | null;
  readonly customerName: string | null;
  /** Mở bản ghi trong ERP (bắt đầu bằng `/modules/`). */
  readonly staffPath: string | null;
  readonly createdByName: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** `GET work-links?kind=&q=&before=&limit=`: Hub "Liên kết từ chat" (mẫu màn 18). */
export interface ConnectWorkLinkPage {
  readonly items: readonly ConnectWorkLinkView[];
  /** Số dòng theo loại trong phạm vi người xem (chip "Task 4 · Project 2 …"). */
  readonly counts: Readonly<Record<ConnectWorkKind, number>>;
  readonly total: number;
  /** Con trỏ trang sau (`before`); null = hết. */
  readonly nextBefore: string | null;
}

/** "!" ở Hub: khẩn cấp hoặc quá hạn, chưa xong. */
export function workLinkNeedsAttention(link: Pick<ConnectWorkLinkView, 'urgent' | 'overdue' | 'done'>): boolean {
  return !link.done && (link.urgent || link.overdue);
}

/** Dòng phụ ở Hub như mẫu: "Đang xử lý · Dũng". */
export function workLinkSubtitle(link: Pick<ConnectWorkLinkView, 'statusLabel' | 'ownerName'>): string {
  return [link.statusLabel, link.ownerName].filter(Boolean).join(' · ');
}

/* --------------------------------------------------------- Phiếu sự cố trong chat (thẻ, giai đoạn, SLA) --------------------------------------------------------- */

/** Ảnh chụp sự cố để dựng thẻ (cùng hình dạng phần cần dùng của sự kiện `maintenance.incident.changed`). */
export interface ConnectMaintenanceTicket {
  readonly occurrenceId: string;
  readonly code: string;
  readonly title: string;
  readonly assetCode: string;
  readonly priority: string;
  readonly status: string;
  readonly assigneeName: string | null;
  readonly slaResolveDueAt: string | null;
  readonly checkedInAt: string | null;
  readonly completedAt: string | null;
  readonly completionNote: string | null;
  readonly acceptance: { readonly decision: 'accepted' | 'rejected'; readonly note: string | null; readonly byName: string | null; readonly at: string } | null;
}

export const MAINTENANCE_TICKET_STAGES = ['Tiếp nhận', 'Điều người', 'Đang xử lý', 'Nghiệm thu'] as const;

/** Giai đoạn của thẻ phiếu (mẫu màn 17): Tiếp nhận → Điều người → Đang xử lý → Nghiệm thu. */
export function maintenanceTicketStages(ticket: Pick<ConnectMaintenanceTicket, 'status' | 'assigneeName' | 'acceptance' | 'completedAt'>): ConnectErpCardStage[] {
  const completed = ticket.status === 'completed';
  const accepted = completed && ticket.acceptance?.decision === 'accepted';
  const assigned = Boolean(ticket.assigneeName);
  const current = accepted ? 4 : completed ? 3 : assigned ? 2 : 1;
  return MAINTENANCE_TICKET_STAGES.map((label, index) => ({ label, state: index < current || accepted ? 'done' : index === current ? 'current' : 'todo' }));
}

/** "SLA còn 3h12", "SLA còn 45 phút", "Quá hạn SLA 25 phút"; đã xong hoặc không có hạn → null. */
export function slaRemainingText(dueAt: string | null | undefined, now: Date = new Date(), done = false): string | null {
  if (!dueAt || done) return null;
  const due = Date.parse(dueAt);
  if (!Number.isFinite(due)) return null;
  const diff = Math.round((due - now.getTime()) / 60_000);
  const span = (minutes: number) => {
    const m = Math.abs(minutes);
    if (m < 60) return `${m} phút`;
    const days = Math.floor(m / 1440);
    const hours = Math.floor((m % 1440) / 60);
    const rest = m % 60;
    if (days > 0) return `${days} ngày${hours ? ` ${hours}h` : ''}`;
    return `${hours}h${String(rest).padStart(2, '0')}`;
  };
  return diff >= 0 ? `SLA còn ${span(diff)}` : `Quá hạn SLA ${span(diff)}`;
}

export function incidentPriorityLabel(priority: string): string {
  return CONNECT_INCIDENT_PRIORITY_LABEL[priority as ConnectIncidentPriority] ?? priority;
}

export function incidentPriorityTone(priority: string): ConnectErpCardTone {
  return priority === 'Emergency' ? 'danger' : priority === 'High' ? 'warning' : 'neutral';
}

/** "Máy ép #3 – lỗi E42": tiêu đề sự cố, thêm thiết bị nếu tiêu đề chưa nêu. */
export function ticketTitle(ticket: Pick<ConnectMaintenanceTicket, 'title' | 'assetCode'>): string {
  const asset = ticket.assetCode?.trim();
  return asset && !ticket.title.toLowerCase().includes(asset.toLowerCase()) ? `${asset} – ${ticket.title}` : ticket.title;
}

/** Trang Lịch sử của Bảo trì mở thẳng chi tiết phiếu bằng `#history/<id>` (cùng đường với `occurrenceLaunchUrl` của Bảo trì). */
export const maintenanceOccurrenceStaffPath = (occurrenceId: string): string => `/modules/maintenance#history/${encodeURIComponent(occurrenceId)}`;

/**
 * Thẻ phiếu sự cố (mẫu màn 17): "🛠 Maintenance · MT-2026-0381", "Máy ép #3 – lỗi E42 · Khẩn cấp", 4 giai đoạn, "Phụ trách: KS. Dũng · SLA còn 3h12",
 * nền vàng (`accent: 'warning'`). CHỈ trường được phép cho khách: không có ghi chú nội bộ, không có mã khách CRM, không có người tạo.
 */
export function maintenanceTicketCard(ticket: ConnectMaintenanceTicket, now: Date = new Date()): ConnectErpCard {
  const completed = ticket.status === 'completed';
  const accepted = completed && ticket.acceptance?.decision === 'accepted';
  const owner = ticket.assigneeName ? `Phụ trách: ${ticket.assigneeName}` : 'Đang điều người xử lý';
  const sla = slaRemainingText(ticket.slaResolveDueAt, now, completed);
  const tail = accepted ? 'Đã nghiệm thu' : completed ? 'Chờ nghiệm thu' : sla;
  return {
    source: 'maintenance.incident',
    variant: 'ticket',
    recordId: ticket.occurrenceId,
    code: ticket.code,
    // Đầu thẻ do bộ vẽ chung dựng từ icon + mã ("🛠 MT-2026-0381"); tên là thiết bị – sự cố như mẫu ("Máy ép #3 – lỗi E42").
    title: ticketTitle(ticket),
    icon: 'wrench',
    lines: [[owner, tail].filter(Boolean).join(' · ')],
    status: { label: incidentPriorityLabel(ticket.priority), tone: incidentPriorityTone(ticket.priority) },
    stages: maintenanceTicketStages(ticket),
    actions: [],
    links: { customerPath: null, staffPath: maintenanceOccurrenceStaffPath(ticket.occurrenceId) },
    resolved: null,
    accent: 'warning',
    dueAt: completed ? null : ticket.slaResolveDueAt,
    updatedAt: now.toISOString(),
  };
}

export const MAINTENANCE_REPORT_ACTIONS = { accept: 'accept', reject: 'reject' } as const;

/** Thẻ "📎 Báo cáo xử lý – … [Nghiệm thu] [Chưa đạt]" gửi khi phiếu hoàn thành; khách bấm (W4 chuyển tới `maintenanceCardActionHandler`). */
export function maintenanceReportCard(ticket: ConnectMaintenanceTicket, now: Date = new Date()): ConnectErpCard {
  const decision = ticket.acceptance;
  return {
    source: 'maintenance.incident',
    variant: 'report',
    recordId: ticket.occurrenceId,
    code: ticket.code,
    title: `Báo cáo xử lý – ${(ticket.completionNote ?? 'đã xử lý xong').replace(/\s+/g, ' ').slice(0, 160)}`,
    icon: 'paperclip',
    lines: [ticket.assigneeName ? `Người xử lý: ${ticket.assigneeName}` : ticket.title],
    status: decision ? { label: decision.decision === 'accepted' ? 'Đã nghiệm thu' : 'Chưa đạt', tone: decision.decision === 'accepted' ? 'success' : 'danger' } : { label: 'Chờ nghiệm thu', tone: 'info' },
    actions: decision
      ? []
      : [
          { id: MAINTENANCE_REPORT_ACTIONS.accept, label: 'Nghiệm thu', style: 'primary', audience: 'customer' },
          { id: MAINTENANCE_REPORT_ACTIONS.reject, label: 'Chưa đạt', style: 'secondary', audience: 'customer', needsNote: true },
        ],
    links: { customerPath: null, staffPath: maintenanceOccurrenceStaffPath(ticket.occurrenceId) },
    resolved: decision
      ? { actionId: decision.decision === 'accepted' ? MAINTENANCE_REPORT_ACTIONS.accept : MAINTENANCE_REPORT_ACTIONS.reject, label: decision.decision === 'accepted' ? 'Nghiệm thu' : 'Chưa đạt', byName: decision.byName ?? 'Khách hàng', at: decision.at, note: decision.note }
      : null,
    updatedAt: now.toISOString(),
  };
}

/** Câu "bot báo vào chat" cho từng thay đổi của phiếu (mẫu màn 17); null = chỉ làm mới thẻ. */
export function maintenanceTicketLine(change: string, ticket: ConnectMaintenanceTicket & { readonly checkInNote?: string | null }, tenantName: string): string | null {
  switch (change) {
    case 'created':
    case 'assigned':
      return ticket.assigneeName ? `${tenantName} đã điều ${ticket.assigneeName} đến hiện trường.` : `${tenantName} đã tiếp nhận sự cố ${ticket.code}, đang điều người xử lý.`;
    case 'checked_in':
      return `${ticket.assigneeName ?? 'Người xử lý'} đã check-in${ticket.checkInNote ? ` tại ${ticket.checkInNote}` : ' tại hiện trường'}.`;
    case 'completed':
      return `${ticket.assigneeName ?? tenantName} đã xử lý xong sự cố ${ticket.code}. Mời anh/chị nghiệm thu.`;
    case 'accepted':
      return `${ticket.acceptance?.byName ?? 'Khách hàng'} đã nghiệm thu phiếu ${ticket.code}.`;
    case 'acceptance_rejected':
      return `${ticket.acceptance?.byName ?? 'Khách hàng'} báo chưa đạt${ticket.acceptance?.note ? `: ${ticket.acceptance.note}` : ''}. Phiếu được mở lại để xử lý tiếp.`;
    case 'reopened':
      return `Phiếu ${ticket.code} được mở lại để xử lý tiếp.`;
    default:
      return null;
  }
}

/* ------------------------------------------------------------- Nhãn trạng thái (bản đệm ở Hub) ------------------------------------------------------------- */

/** Nhãn trạng thái của bản ghi phân hệ gốc (chỉ để hiện bản đệm ở Hub; nguồn đúng vẫn là phân hệ gốc). */
export const CONNECT_WORK_STATUS_LABELS: Readonly<Record<ConnectWorkKind, Readonly<Record<string, string>>>> = {
  task: { todo: 'Chưa làm', in_progress: 'Đang làm', blocked: 'Vướng mắc', review: 'Chờ duyệt', done: 'Hoàn thành', cancelled: 'Đã huỷ' },
  project: { planning: 'Lập kế hoạch', active: 'Đang thực hiện', on_hold: 'Tạm dừng', completed: 'Hoàn thành', cancelled: 'Đã huỷ' },
  contract: { DRAFT: 'Nháp', ACTIVE: 'Hiệu lực', COMPLETED: 'Hoàn thành', EXPIRED: 'Hết hạn', LIQUIDATED: 'Đã thanh lý', CANCELLED: 'Đã huỷ' },
  invoice: { PENDING: 'Chưa đến hạn', DUE: 'Đến hạn', INVOICED: 'Đã ghi nợ', PAID: 'Đã thu', CANCELLED: 'Đã huỷ' },
  maintenance: { planned: 'Đã lên lịch', dispatch_pending: 'Chờ tạo phiếu', generated: 'Đã tạo phiếu', in_progress: 'Đang xử lý', blocked: 'Bị chặn', failed: 'Lỗi tạo phiếu', completed: 'Hoàn thành' },
  support: { RECEIVED: 'Tiếp nhận', AWAITING_GOODS: 'Chờ nhận hàng', INSPECTING: 'Đang kiểm định', RESOLVING: 'Đang xử lý', RESOLVED: 'Đã xử lý', REJECTED: 'Từ chối', CLOSED: 'Đã đóng' },
};

/** Trạng thái coi là xong (không tính "!" quá hạn). */
export const CONNECT_WORK_DONE_STATUSES: Readonly<Record<ConnectWorkKind, readonly string[]>> = {
  task: ['done', 'cancelled'],
  project: ['completed', 'cancelled'],
  contract: ['COMPLETED', 'LIQUIDATED', 'CANCELLED', 'EXPIRED'],
  invoice: ['PAID', 'CANCELLED'],
  maintenance: ['completed'],
  support: ['RESOLVED', 'REJECTED', 'CLOSED'],
};

export function workStatusLabel(kind: ConnectWorkKind, status: string | null | undefined): string | null {
  if (!status) return null;
  return CONNECT_WORK_STATUS_LABELS[kind][status] ?? status;
}

export function workStatusDone(kind: ConnectWorkKind, status: string | null | undefined): boolean {
  return Boolean(status) && CONNECT_WORK_DONE_STATUSES[kind].includes(String(status));
}

export function workStatusTone(kind: ConnectWorkKind, status: string | null | undefined): ConnectErpCardTone {
  if (!status) return 'neutral';
  if (workStatusDone(kind, status)) return ['cancelled', 'CANCELLED', 'REJECTED'].includes(status) ? 'neutral' : 'success';
  if (['blocked', 'failed', 'on_hold'].includes(status)) return 'danger';
  if (['DRAFT', 'planned', 'todo', 'planning', 'PENDING', 'RECEIVED'].includes(status)) return 'neutral';
  return 'info';
}
