/**
 * Nhật ký hoạt động (audit trail) — hợp đồng dùng chung cho bộ ghi ở các dịch vụ, máy chủ nền tảng và giao diện (docs/nhat-ky-hoat-dong.md).
 *
 * Ai xem: chỉ quản trị doanh nghiệp (vai trò hệ thống `tenant-admin`) xem nhật ký của mọi người; mỗi người xem lịch sử của chính mình;
 * Super admin xem nhật ký cấp nền tảng và đặt thời hạn lưu. Không có quyền tuỳ chỉnh nào mở thêm việc xem nhật ký của người khác.
 */

export const AUDIT_CATEGORIES = ['auth', 'create', 'update', 'delete', 'view', 'export', 'download', 'admin', 'security', 'other'] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

export const AUDIT_OUTCOMES = ['success', 'denied', 'failed', 'error'] as const;
export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];

export const AUDIT_CATEGORY_LABELS: Readonly<Record<AuditCategory, string>> = {
  auth: 'Đăng nhập',
  create: 'Tạo mới',
  update: 'Cập nhật',
  delete: 'Xoá',
  view: 'Xem dữ liệu nhạy cảm',
  export: 'Xuất dữ liệu',
  download: 'Tải tệp',
  admin: 'Quản trị',
  security: 'Bảo mật',
  other: 'Khác',
};

export const AUDIT_OUTCOME_LABELS: Readonly<Record<AuditOutcome, string>> = {
  success: 'Thành công',
  denied: 'Bị từ chối',
  failed: 'Thất bại',
  error: 'Lỗi hệ thống',
};

/** Tên phân hệ hiển thị theo mã phân hệ/dịch vụ ghi trong nhật ký. */
export const AUDIT_MODULE_LABELS: Readonly<Record<string, string>> = {
  platform: 'Nền tảng',
  identity: 'Tài khoản & phân quyền',
  auth: 'Đăng nhập',
  hrm: 'Nhân sự',
  workspace: 'Dự án & Công việc',
  procedure: 'Quy trình',
  'procedure-engine': 'Quy trình',
  inventory: 'Kho & Tài sản',
  maintenance: 'Bảo trì',
  finance: 'Tài chính',
  crm: 'Kinh doanh',
  correspondence: 'Văn thư',
  shared: 'Tài liệu dùng chung',
  social: 'Mạng nội bộ',
  realtime: 'Thông báo & Gọi',
  chat: 'Tin nhắn',
  connect: 'Khách hàng',
  mail: 'Thư điện tử',
  calendar: 'Lịch biểu',
  report: 'Báo cáo',
  reports: 'Báo cáo',
  assistant: 'Trợ lý',
  brand: 'Giao diện',
  audit: 'Nhật ký hoạt động',
};

export function auditModuleLabel(module: string | null | undefined): string {
  if (!module) return '';
  return AUDIT_MODULE_LABELS[module] ?? module;
}

/** Hành động đăng nhập/bảo mật do máy chủ nền tảng ghi chủ động (không qua bộ ghi HTTP). */
export const AUDIT_AUTH_ACTIONS = {
  loginSuccess: 'auth.login.success',
  loginFailed: 'auth.login.failed',
  loginBlocked: 'auth.login.blocked',
  logout: 'auth.logout',
  desktopSession: 'auth.desktop.session',
  passwordChanged: 'security.password.changed',
  passwordReset: 'security.password.reset',
  passwordForgot: 'security.password.forgot',
  loginUnlocked: 'security.login.unlocked',
  auditExported: 'audit.exported',
  auditVerified: 'audit.verified',
  auditArchiveDownloaded: 'audit.archive.downloaded',
  alertFailedLogins: 'security.alert.failed_logins',
  alertNewDevice: 'security.alert.new_device',
  alertMassExport: 'security.alert.mass_export',
  alertChainBroken: 'security.alert.chain_broken',
} as const;

export const AUDIT_AUTH_LABELS: Readonly<Record<string, string>> = {
  [AUDIT_AUTH_ACTIONS.loginSuccess]: 'Đăng nhập',
  [AUDIT_AUTH_ACTIONS.loginFailed]: 'Đăng nhập thất bại',
  [AUDIT_AUTH_ACTIONS.loginBlocked]: 'Đăng nhập bị chặn (thử sai nhiều lần)',
  [AUDIT_AUTH_ACTIONS.logout]: 'Đăng xuất',
  [AUDIT_AUTH_ACTIONS.desktopSession]: 'Đăng nhập trên trợ lý máy tính',
  [AUDIT_AUTH_ACTIONS.passwordChanged]: 'Đổi mật khẩu',
  [AUDIT_AUTH_ACTIONS.passwordReset]: 'Đặt lại mật khẩu',
  [AUDIT_AUTH_ACTIONS.passwordForgot]: 'Yêu cầu quên mật khẩu',
  [AUDIT_AUTH_ACTIONS.loginUnlocked]: 'Mở khoá đăng nhập',
  [AUDIT_AUTH_ACTIONS.auditExported]: 'Xuất nhật ký hoạt động',
  [AUDIT_AUTH_ACTIONS.auditVerified]: 'Kiểm tra toàn vẹn nhật ký',
  [AUDIT_AUTH_ACTIONS.auditArchiveDownloaded]: 'Tải bản lưu trữ nhật ký',
  [AUDIT_AUTH_ACTIONS.alertFailedLogins]: 'Cảnh báo: đăng nhập sai nhiều lần',
  [AUDIT_AUTH_ACTIONS.alertNewDevice]: 'Cảnh báo: đăng nhập từ thiết bị mới',
  [AUDIT_AUTH_ACTIONS.alertMassExport]: 'Cảnh báo: xuất dữ liệu nhiều bất thường',
  [AUDIT_AUTH_ACTIONS.alertChainBroken]: 'Cảnh báo: nhật ký bị sửa/xoá ngoài hệ thống',
};

/** Lý do đăng nhập thất bại (cột `reason`). */
export const AUDIT_LOGIN_REASON_LABELS: Readonly<Record<string, string>> = {
  wrong_password: 'Sai mật khẩu',
  unknown_account: 'Tài khoản không tồn tại',
  inactive_account: 'Tài khoản đã khoá hoặc ngừng hoạt động',
  unknown_company: 'Không xác định được công ty',
  too_many_attempts: 'Thử sai quá nhiều lần',
  captcha_failed: 'Xác minh chống máy tự động không đạt',
};

/** Sự kiện một dịch vụ gửi về máy chủ nền tảng (đã gắn người làm, IP, thiết bị). */
export interface AuditEventInput {
  readonly tenantId: string | null;
  readonly occurredAt: string;
  readonly actorId: string | null;
  readonly actorKind?: 'tenant-user' | 'platform-admin' | 'anonymous';
  readonly actorName?: string | null;
  readonly actorEmail?: string | null;
  readonly sessionId?: string | null;
  readonly category: AuditCategory;
  readonly action: string;
  readonly label?: string | null;
  readonly module?: string | null;
  readonly service?: string | null;
  readonly method?: string | null;
  readonly route?: string | null;
  readonly path?: string | null;
  readonly targetType?: string | null;
  readonly targetId?: string | null;
  readonly outcome: AuditOutcome;
  readonly status?: number | null;
  readonly reason?: string | null;
  readonly ip?: string | null;
  readonly userAgent?: string | null;
  readonly device?: string | null;
  readonly requestId?: string | null;
  readonly durationMs?: number | null;
  readonly detail?: Readonly<Record<string, unknown>>;
}

export interface AuditIngestRequest {
  readonly events: readonly AuditEventInput[];
}

/** Một dòng nhật ký trả cho giao diện. */
export interface AuditEventView {
  readonly id: string;
  readonly seq: number;
  readonly occurredAt: string;
  readonly actorId: string | null;
  readonly actorName: string | null;
  readonly actorEmail: string | null;
  readonly category: AuditCategory;
  readonly categoryLabel: string;
  readonly action: string;
  readonly label: string;
  readonly module: string | null;
  readonly moduleLabel: string;
  readonly method: string | null;
  readonly route: string | null;
  readonly path: string | null;
  readonly targetType: string | null;
  readonly targetId: string | null;
  readonly outcome: AuditOutcome;
  readonly outcomeLabel: string;
  readonly status: number | null;
  readonly reason: string | null;
  readonly ip: string | null;
  readonly userAgent: string | null;
  readonly device: string | null;
  readonly durationMs: number | null;
  readonly detail: Readonly<Record<string, unknown>>;
}

/**
 * Mã thiết bị đăng nhập: trình duyệt (web, trợ lý máy tính) giữ cookie `ep_did` do máy chủ cấp, app gửi header `x-ep-device` (mã cài đặt). Nhật ký chỉ lưu dấu băm ngắn
 * (`detail.deviceId`) để nối lần đăng nhập sai với người từng đăng nhập ĐÚNG trên cùng thiết bị.
 */
export const LOGIN_DEVICE_COOKIE = 'ep_did';
export const LOGIN_DEVICE_HEADER = 'x-ep-device';
/** Mã thiết bị hợp lệ client gửi lên: 16–64 ký tự base64url / UUID. */
export const LOGIN_DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
/** Thao tác có mục "Lần đăng nhập sai" trong chi tiết nhật ký. */
export const AUDIT_LOGIN_TRACE_ACTIONS: readonly string[] = [AUDIT_AUTH_ACTIONS.loginFailed, AUDIT_AUTH_ACTIONS.loginBlocked, AUDIT_AUTH_ACTIONS.alertFailedLogins];

/** Một người dùng gắn với thiết bị / mạng của một lần đăng nhập sai. */
export interface AuditDeviceUser {
  readonly userId: string;
  readonly name: string | null;
  readonly email: string | null;
  /** Lần gần nhất (đăng nhập đúng trên thiết bị đó, hoặc hoạt động cùng IP + trình duyệt). */
  readonly lastAt: string;
  readonly count: number;
}

export interface AuditLoginAttempt {
  readonly seq: number;
  readonly occurredAt: string;
  readonly action: string;
  readonly reason: string | null;
  readonly ip: string | null;
  readonly device: string | null;
  readonly userAgent: string | null;
  /** Lần thử có mã thiết bị (ghi từ khi bật tính năng). */
  readonly hasDevice: boolean;
  /** Người từng đăng nhập ĐÚNG trên cùng thiết bị (180 ngày), mới nhất trước. Chắc chắn hơn `sameNetwork`. */
  readonly deviceUsers: readonly AuditDeviceUser[];
  /** Chỉ khi không có mã thiết bị: người có hoạt động cùng IP và cùng chuỗi trình duyệt trong ±12 giờ (gợi ý, không chắc chắn). */
  readonly sameNetwork: readonly AuditDeviceUser[];
}

/** `GET /api/platform/v1/audit/events/:seq/login-trace`: các lần đăng nhập sai của dòng nhật ký (một lần, hoặc cả cửa sổ của cảnh báo). */
export interface AuditLoginTrace {
  readonly attempts: readonly AuditLoginAttempt[];
}

export interface AuditEventPage {
  readonly items: readonly AuditEventView[];
  /** Con trỏ trang sau (null = hết). */
  readonly nextCursor: string | null;
  /** Khoảng thời gian thật đã tra (mặc định 30 ngày gần nhất khi không truyền `from`). */
  readonly from: string;
  readonly to: string;
}

export interface AuditQuery {
  readonly actorId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly module?: string;
  readonly category?: AuditCategory;
  readonly outcome?: AuditOutcome;
  readonly ip?: string;
  readonly q?: string;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface AuditVerifyResult {
  readonly checked: number;
  readonly ok: boolean;
  readonly fromSeq: number | null;
  readonly toSeq: number | null;
  /** seq đầu tiên sai hash hoặc bị hở số (dòng bị xoá thẳng). */
  readonly firstBrokenSeq: number | null;
  readonly problem: 'hash_mismatch' | 'gap' | 'prev_mismatch' | null;
  readonly checkedAt: string;
}

export interface AuditArchiveView {
  readonly month: string;
  readonly rowCount: number;
  readonly bytes: number;
  readonly archivedAt: string;
  readonly purgedAt: string | null;
}

export interface AuditSettingsView {
  readonly retentionMonths: number;
  readonly hotMonths: number;
  readonly failedLoginThreshold: number;
  readonly failedLoginWindowMinutes: number;
  readonly exportThresholdPerHour: number;
  readonly newDeviceAlert: boolean;
}

export interface TenantAuditSettingsView {
  readonly defaults: AuditSettingsView;
  /** Ghi đè của doanh nghiệp (null = theo mặc định). */
  readonly override: { readonly [K in keyof AuditSettingsView]: AuditSettingsView[K] | null };
  readonly effective: AuditSettingsView;
}

export const AUDIT_RETENTION_MIN_MONTHS = 24;
export const AUDIT_RETENTION_MAX_MONTHS = 120;
export const AUDIT_HOT_MIN_MONTHS = 3;

export const AUDIT_INGEST_PATH = '/api/platform/internal/v1/audit-events';
export const AUDIT_API_ROOT = '/api/platform/v1/audit';
export const AUDIT_PAGE_MAX = 200;
export const AUDIT_EXPORT_MAX_ROWS = 100_000;

/* ------------------------------------------------------------------------------------------------------------------------------ */
/* Chọn request nào được ghi (bộ ghi HTTP ở mọi dịch vụ dùng chung)                                                               */
/* ------------------------------------------------------------------------------------------------------------------------------ */

/** Request ghi dữ liệu nhưng là nhịp nền / đánh dấu, không phải thao tác của người dùng: không ghi để nhật ký không bị ngập. */
const NOISE_MUTATION = [
  /\/(viewing|typing|presence|heartbeat|ping|seen|keepalive)(\/|$)/i,
  /\/read(-all)?(\/|$)/i,
  /\/(refresh|sync|resync)(\/|$)/i,
  /\/devices?(\/|$)/i,
  /\/push(-tokens?)?(\/|$)/i,
  /\/(telemetry|client-logs?|metrics|beacon)(\/|$)/i,
  /\/calls\/[^/]+\/(events|signal|stats)(\/|$)/i,
  /\/(ringing|ring)(\/|$)/i,
  /\/drafts?\/autosave(\/|$)/i,
  /\/socket\.io(\/|$)/i,
  /\/health(\/|$)/i,
  /\/v1\/internal\//i,
  /\/internal\/v1\//i,
  // Đăng nhập, làm mới phiên, đổi/đặt lại mật khẩu: máy chủ nền tảng ghi chủ động kèm lý do (không ghi trùng ở bộ ghi HTTP).
  /^\/api\/auth\//i,
];

/** GET lấy dữ liệu ra khỏi hệ thống hoặc xem dữ liệu nhạy cảm: có ghi. */
const SENSITIVE_GET: ReadonlyArray<{ readonly pattern: RegExp; readonly category: AuditCategory }> = [
  { pattern: /\/(export|exports|xuat|excel|xlsx|csv|print|in-an|report-file)(\/|$|\.|\?)/i, category: 'export' },
  { pattern: /\.(xlsx|csv|pdf|docx|zip)(\?|$)/i, category: 'export' },
  { pattern: /\/(download|downloads|tai-ve|raw|original)(\/|$|\?)/i, category: 'download' },
  // Lấy link để hiện ảnh/xem tệp (chat gọi mỗi lần hiện ảnh): ghi là Xem, không tính vào cảnh báo tải hàng loạt.
  { pattern: /\/(attachments?|files?|documents?)\/[^/]+\/(url|signed-url|content|preview)(\/|$|\?)/i, category: 'view' },
  { pattern: /\/(salar(y|ies)|payroll|payslips?|luong|phieu-luong|compensation)(\/|$|\?)/i, category: 'view' },
  { pattern: /\/(identity-cards?|cccd|cmnd|passports?|bank-accounts?|tax-codes?)(\/|$|\?)/i, category: 'view' },
  { pattern: /\/audit\/(events|archives)(\/|$|\?)/i, category: 'view' },
];

export interface AuditRequestClass {
  readonly record: boolean;
  readonly category: AuditCategory;
}

/** Quyết định một request HTTP có ghi nhật ký không và thuộc loại nào. */
export function classifyAuditRequest(method: string, path: string): AuditRequestClass {
  const m = method.toUpperCase();
  const p = path.split('?')[0] ?? '';
  if (m === 'OPTIONS' || m === 'HEAD') return { record: false, category: 'other' };
  if (m === 'GET') {
    if (/\/audit\/me(\/|$)/i.test(p) || /\/health(\/|$)/i.test(p) || /\/internal\//i.test(p)) return { record: false, category: 'view' };
    for (const rule of SENSITIVE_GET) if (rule.pattern.test(path)) return { record: true, category: rule.category };
    return { record: false, category: 'view' };
  }
  if (NOISE_MUTATION.some((pattern) => pattern.test(p))) return { record: false, category: 'other' };
  if (/\/(export|exports|xuat|print)(\/|$)/i.test(p)) return { record: true, category: 'export' };
  if (/\/(import|imports|upload|uploads)(\/|$)/i.test(p)) return { record: true, category: 'create' };
  if (/\/(roles?|permissions?|grants?|authorization|members?\/[^/]+\/role|data-scopes?|users?\/[^/]+\/(status|lock|unlock|roles?|password))(\/|$)/i.test(p)) {
    return { record: true, category: 'admin' };
  }
  if (m === 'DELETE') return { record: true, category: 'delete' };
  if (m === 'POST') {
    const last = lastLiteralSegment(p);
    if (last && ACTION_VERBS[last] && !CREATE_VERBS.has(last)) return { record: true, category: 'update' };
    return { record: true, category: 'create' };
  }
  return { record: true, category: 'update' };
}

/* ------------------------------------------------------------------------------------------------------------------------------ */
/* Nhãn tiếng Việt                                                                                                                */
/* ------------------------------------------------------------------------------------------------------------------------------ */

/** Đoạn cuối của đường dẫn là động từ → nhãn hành động. */
const ACTION_VERBS: Readonly<Record<string, string>> = {
  approve: 'Duyệt',
  approvals: 'Duyệt',
  reject: 'Từ chối',
  submit: 'Gửi duyệt',
  resubmit: 'Gửi lại',
  withdraw: 'Rút',
  recall: 'Thu hồi',
  cancel: 'Huỷ',
  restore: 'Khôi phục',
  archive: 'Lưu trữ',
  unarchive: 'Bỏ lưu trữ',
  assign: 'Giao',
  reassign: 'Giao lại',
  transfer: 'Chuyển',
  complete: 'Hoàn thành',
  done: 'Hoàn thành',
  reopen: 'Mở lại',
  close: 'Đóng',
  lock: 'Khoá',
  unlock: 'Mở khoá',
  block: 'Chặn',
  unblock: 'Bỏ chặn',
  pin: 'Ghim',
  unpin: 'Bỏ ghim',
  publish: 'Phát hành',
  unpublish: 'Gỡ phát hành',
  sign: 'Ký',
  confirm: 'Xác nhận',
  accept: 'Chấp nhận',
  decline: 'Từ chối',
  leave: 'Rời',
  join: 'Tham gia',
  invite: 'Mời',
  invitations: 'Mời',
  share: 'Chia sẻ',
  shares: 'Chia sẻ',
  forward: 'Chuyển tiếp',
  reply: 'Trả lời',
  react: 'Thả cảm xúc',
  reactions: 'Thả cảm xúc',
  rename: 'Đổi tên',
  move: 'Di chuyển',
  copy: 'Sao chép',
  clone: 'Nhân bản',
  duplicate: 'Nhân bản',
  import: 'Nhập dữ liệu',
  imports: 'Nhập dữ liệu',
  upload: 'Tải lên',
  uploads: 'Tải lên',
  export: 'Xuất',
  exports: 'Xuất',
  print: 'In',
  download: 'Tải về',
  status: 'Đổi trạng thái',
  password: 'Đổi mật khẩu',
  role: 'Đổi vai trò',
  roles: 'Đổi vai trò',
  recalculate: 'Tính lại',
  recompute: 'Tính lại',
  calculate: 'Tính',
  run: 'Chạy',
  execute: 'Thực hiện',
  send: 'Gửi',
  messages: 'Gửi tin',
  comments: 'Bình luận',
  hide: 'Ẩn',
  save: 'Lưu',
  unread: 'Đánh dấu chưa đọc',
  reaction: 'Thả cảm xúc',
  'check-in': 'Chấm công vào',
  'check-out': 'Chấm công ra',
  checkin: 'Chấm công vào',
  checkout: 'Chấm công ra',
};

/** DELETE vào đoạn động từ = bỏ thao tác đó (DELETE …/save là bỏ lưu, không phải "lưu"). */
const UNDO_VERBS: Readonly<Record<string, string>> = { pin: 'Bỏ ghim', save: 'Bỏ lưu', reaction: 'Bỏ cảm xúc', hide: 'Bỏ ẩn' };

/** Danh từ chỉ dùng khi đứng GIỮA đường dẫn (đứng cuối thì là động từ: POST …/messages = gửi tin). */
const INNER_NOUNS: Readonly<Record<string, string>> = { messages: 'tin nhắn' };

/** Động từ ở đoạn cuối nhưng bản chất là tạo bản ghi mới (POST …/comments tạo bình luận). */
const CREATE_VERBS = new Set(['messages', 'comments', 'reactions', 'invitations', 'shares', 'uploads', 'upload', 'imports', 'import', 'reply', 'clone', 'duplicate', 'copy']);

/** Danh từ đối tượng thường gặp (slug đường dẫn → tiếng Việt). Thiếu thì hiện slug đã làm sạch. */
const RESOURCE_NOUNS: Readonly<Record<string, string>> = {
  users: 'người dùng',
  'tenant-users': 'người dùng',
  members: 'thành viên',
  roles: 'vai trò',
  permissions: 'quyền',
  'data-scopes': 'phạm vi xem',
  employees: 'nhân sự',
  departments: 'phòng ban',
  'organization-nodes': 'sơ đồ tổ chức',
  organization: 'sơ đồ tổ chức',
  positions: 'chức danh',
  'leave-requests': 'đơn nghỉ phép',
  'absence-requests': 'đơn vắng mặt',
  'ot-requests': 'đơn tăng ca',
  'business-trip-requests': 'đơn công tác',
  'attendance-corrections': 'đơn giải trình công',
  'custom-requests': 'đơn từ',
  requests: 'đơn từ',
  attendance: 'chấm công',
  timesheets: 'bảng công',
  timesheet: 'bảng công',
  payroll: 'bảng lương',
  payslips: 'phiếu lương',
  salary: 'lương',
  salaries: 'lương',
  contracts: 'hợp đồng',
  decisions: 'quyết định',
  'personnel-decisions': 'quyết định nhân sự',
  projects: 'dự án',
  tasks: 'công việc',
  'work-items': 'công việc',
  'standalone-tasks': 'công việc',
  documents: 'tài liệu',
  folders: 'thư mục',
  files: 'tệp',
  attachments: 'tệp đính kèm',
  procedures: 'quy trình',
  instances: 'phiếu quy trình',
  steps: 'bước',
  tickets: 'phiếu',
  customers: 'khách hàng',
  contacts: 'liên hệ',
  opportunities: 'cơ hội',
  orders: 'đơn hàng',
  quotes: 'báo giá',
  quotations: 'báo giá',
  invoices: 'hoá đơn',
  vouchers: 'chứng từ',
  payments: 'thanh toán',
  receipts: 'phiếu thu',
  expenses: 'phiếu chi',
  budgets: 'ngân sách',
  accounts: 'tài khoản',
  items: 'mặt hàng',
  products: 'sản phẩm',
  warehouses: 'kho',
  'stock-documents': 'phiếu kho',
  assets: 'tài sản',
  'purchase-requests': 'đề nghị mua hàng',
  'purchase-orders': 'đơn mua hàng',
  suppliers: 'nhà cung cấp',
  occurrences: 'sự cố',
  incidents: 'sự cố',
  'work-orders': 'lệnh công việc',
  equipment: 'thiết bị',
  correspondence: 'công văn',
  incoming: 'công văn đến',
  outgoing: 'công văn đi',
  posts: 'bài viết',
  conversations: 'cuộc trò chuyện',
  groups: 'nhóm',
  notes: 'ghi chú',
  polls: 'bình chọn',
  reminders: 'nhắc hẹn',
  events: 'sự kiện',
  calendar: 'lịch',
  meetings: 'cuộc họp',
  calls: 'cuộc gọi',
  reports: 'báo cáo',
  settings: 'cấu hình',
  config: 'cấu hình',
  templates: 'mẫu',
  notifications: 'thông báo',
  announcements: 'thông báo hệ thống',
  mail: 'thư',
  brand: 'giao diện',
  modules: 'phân hệ',
  tenants: 'doanh nghiệp',
  plans: 'gói dịch vụ',
  limits: 'hạn mức',
  features: 'tính năng',
};

function lastLiteralSegment(path: string): string | null {
  const segments = path.split('?')[0]?.split('/').filter(Boolean) ?? [];
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const seg = segments[i] as string;
    if (seg.startsWith(':') || isIdLike(seg)) continue;
    return seg.toLowerCase();
  }
  return null;
}

function isIdLike(segment: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment) || /^\d+$/.test(segment) || /^[A-Za-z0-9_-]{20,}$/.test(segment);
}

function humanize(slug: string): string {
  return slug.replace(/[-_]+/g, ' ').trim();
}

/** Đoạn đường dẫn sau tiền tố `/api/<dịch vụ>/v1/` (bỏ tham số), dùng để dựng nhãn và loại đối tượng. */
function routeSegments(route: string): string[] {
  const clean = route.split('?')[0] ?? '';
  const parts = clean.split('/').filter(Boolean);
  const v = parts.findIndex((part) => /^v\d+$/i.test(part));
  return v >= 0 ? parts.slice(v + 1) : parts.slice(1);
}

/** Loại đối tượng và mã đối tượng từ mẫu đường dẫn (`/…/leave-requests/:id/approve`) và tham số thật. */
export function auditTarget(route: string, params: Readonly<Record<string, unknown>> = {}): { targetType: string | null; targetId: string | null } {
  const segments = routeSegments(route);
  let targetType: string | null = null;
  let targetId: string | null = null;
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const seg = segments[i] as string;
    if (seg.startsWith(':')) {
      if (targetId === null) {
        const value = params[seg.slice(1)];
        targetId = typeof value === 'string' || typeof value === 'number' ? String(value).slice(0, 200) : null;
        const owner = segments[i - 1];
        if (owner && !owner.startsWith(':')) targetType = owner.toLowerCase().slice(0, 120);
      }
    } else if (isIdLike(seg) && targetId === null) {
      targetId = seg.slice(0, 200);
      const owner = segments[i - 1];
      if (owner && !owner.startsWith(':') && !isIdLike(owner)) targetType = owner.toLowerCase().slice(0, 120);
    }
  }
  if (targetType === null) {
    const literal = segments.filter((seg) => !seg.startsWith(':') && !isIdLike(seg));
    const noun = literal.reverse().find((seg) => RESOURCE_NOUNS[seg.toLowerCase()] !== undefined || !ACTION_VERBS[seg.toLowerCase()]);
    targetType = noun ? noun.toLowerCase().slice(0, 120) : null;
  }
  return { targetType, targetId };
}

const CATEGORY_VERB: Readonly<Record<AuditCategory, string>> = {
  auth: 'Đăng nhập',
  create: 'Tạo',
  update: 'Cập nhật',
  delete: 'Xoá',
  view: 'Xem',
  export: 'Xuất',
  download: 'Tải',
  admin: 'Thay đổi',
  security: 'Bảo mật',
  other: 'Thao tác',
};

/** Nhãn tiếng Việt cho một thao tác HTTP: "Duyệt đơn nghỉ phép", "Xoá công việc", "Xuất bảng lương"… */
export function auditHttpLabel(category: AuditCategory, route: string): string {
  const segments = routeSegments(route).filter((seg) => !seg.startsWith(':') && !isIdLike(seg)).map((seg) => seg.toLowerCase());
  const last = segments[segments.length - 1];
  let verb = CATEGORY_VERB[category];
  let nounSegments = segments;
  if (last && ACTION_VERBS[last] && segments.length > 1 && !RESOURCE_NOUNS[last]) {
    verb = category === 'delete' && UNDO_VERBS[last] ? UNDO_VERBS[last] : ACTION_VERBS[last] ?? verb;
    nounSegments = segments.slice(0, -1);
  } else if (last && ACTION_VERBS[last] && segments.length === 1) {
    verb = ACTION_VERBS[last] ?? verb;
  }
  const nounOf = (seg: string): string | undefined => RESOURCE_NOUNS[seg] ?? INNER_NOUNS[seg];
  const nounSlug = [...nounSegments].reverse().find((seg) => nounOf(seg) !== undefined) ?? nounSegments[nounSegments.length - 1];
  const noun = nounSlug ? (nounOf(nounSlug) ?? humanize(nounSlug)) : '';
  return `${verb}${noun ? ` ${noun}` : ''}`.slice(0, 300);
}

const QUOTE_DECISION_LABELS: ReadonlyArray<readonly [string, string]> = [
  ['approve', 'Duyệt báo giá'],
  ['reject', 'Từ chối báo giá'],
];

/**
 * Lượt duyệt mà mẫu đường dẫn không nói được tên, vì duyệt hay từ chối nằm ở tham số hoặc trong body. `pick` chỉ dùng để
 * chọn một nhãn cố định trong bảng; giá trị gửi lên không được ghi.
 */
const NAMED_ACTIONS: ReadonlyArray<{
  readonly route: RegExp;
  readonly labels: ReadonlyMap<string, string>;
  readonly pick: (match: RegExpExecArray, params: Readonly<Record<string, unknown>>, body: unknown) => unknown;
}> = [
  {
    // Duyệt tại chỗ trong Bán hàng một báo giá đang chạy ở Quy trình.
    route: /^\/api\/crm\/v1\/procedure-approvals\/:[^/]+\/decision$/,
    labels: new Map(QUOTE_DECISION_LABELS),
    pick: (_match, _params, body) => (body as { readonly action?: unknown } | null | undefined)?.action,
  },
  {
    route: /^\/api\/crm\/v1\/quotes\/:[^/]+\/versions\/:[^/]+\/:action$/,
    labels: new Map([['submit', 'Gửi duyệt báo giá'], ...QUOTE_DECISION_LABELS]),
    pick: (_match, params) => params['action'],
  },
  {
    route: /^\/api\/crm\/v1\/quotes\/:[^/]+\/versions\/:[^/]+\/business-plan\/(submit|approve|reject)$/,
    labels: new Map([
      ['submit', 'Gửi duyệt phương án kinh doanh'],
      ['approve', 'Duyệt phương án kinh doanh'],
      ['reject', 'Từ chối phương án kinh doanh'],
    ]),
    pick: (match) => match[1],
  },
];

/** Tên và loại của một lượt duyệt đặc biệt; `null` = đặt tên chung theo đường dẫn. */
export function auditNamedAction(route: string, params: Readonly<Record<string, unknown>>, body: unknown): { label: string; category: AuditCategory } | null {
  for (const rule of NAMED_ACTIONS) {
    const match = rule.route.exec(route);
    if (!match) continue;
    const value = rule.pick(match, params, body);
    const label = typeof value === 'string' ? rule.labels.get(value) : undefined;
    return label ? { label, category: 'update' } : null;
  }
  return null;
}

/** Nhãn của một sự kiện: sự kiện đăng nhập/bảo mật theo bảng, còn lại dựng từ đường dẫn. */
export function auditEventLabel(event: Pick<AuditEventInput, 'action' | 'category' | 'route' | 'path' | 'label'>): string {
  if (event.label && event.label.trim()) return event.label.trim().slice(0, 300);
  const fixed = AUDIT_AUTH_LABELS[event.action];
  if (fixed) return fixed;
  const route = event.route || event.path;
  if (route) return auditHttpLabel(event.category, route);
  return CATEGORY_VERB[event.category];
}

/* ------------------------------------------------------------------------------------------------------------------------------ */
/* Làm sạch dữ liệu trước khi ghi                                                                                                 */
/* ------------------------------------------------------------------------------------------------------------------------------ */

/** Tên trường/khoá không bao giờ được ghi giá trị (và cũng che khỏi chuỗi truy vấn). */
export const AUDIT_SECRET_KEY = /pass(word|code)?|secret|token|^otp|otp[_-]?code|^pin$|pin[_-]?code|captcha|cvv|card[_-]?number|authorization|cookie|signature|private[_-]?key|api[_-]?key|access[_-]?key/i;

/** Che giá trị nhạy cảm trong chuỗi truy vấn (`?token=…` → `?token=***`). */
export function maskQueryString(path: string): string {
  const at = path.indexOf('?');
  if (at < 0) return path;
  const params = new URLSearchParams(path.slice(at + 1));
  const out: string[] = [];
  for (const [key, value] of params) out.push(`${encodeURIComponent(key)}=${AUDIT_SECRET_KEY.test(key) ? '***' : encodeURIComponent(value.slice(0, 200))}`);
  return `${path.slice(0, at)}${out.length ? `?${out.join('&')}` : ''}`;
}

/** Tên các trường được gửi lên (cấp 1), bỏ trường bí mật; không ghi giá trị. */
export function auditFieldNames(body: unknown, max = 40): string[] {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return [];
  return Object.keys(body as Record<string, unknown>)
    .filter((key) => !AUDIT_SECRET_KEY.test(key))
    .slice(0, max)
    .map((key) => key.slice(0, 80));
}

/** Thiết bị/ứng dụng từ User-Agent và header của app ("Web · Chrome", "App Android", "Trợ lý máy tính"…). */
export function auditDevice(userAgent: string | null | undefined, appHeader?: string | null): string {
  const ua = userAgent ?? '';
  const app = (appHeader ?? '').toLowerCase();
  if (app.includes('desktop') || /SVN-ERP-Assistant/i.test(ua)) return 'Trợ lý máy tính';
  if (app.includes('android') || (/Dart\//.test(ua) && /android/i.test(app))) return 'App Android';
  if (app.includes('ios') || (/Dart\//.test(ua) && /ios/i.test(app))) return 'App iOS';
  if (/Dart\//.test(ua)) return 'App di động';
  const os = /Windows/i.test(ua) ? 'Windows' : /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iOS/i.test(ua) ? 'iOS' : /Mac OS X|Macintosh/i.test(ua) ? 'macOS' : /Linux/i.test(ua) ? 'Linux' : '';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  const parts = ['Web', browser, os].filter(Boolean);
  return parts.length > 1 ? parts.join(' · ') : ua ? 'Khác' : '';
}
