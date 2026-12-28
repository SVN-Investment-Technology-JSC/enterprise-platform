/**
 * TUÂN THỦ LUẬT cho ERP Connect (kênh chat với khách ngoài):
 *  - Nhật ký truy cập của khách (Luật An ninh mạng 2018, NĐ 53/2022, NĐ 147/2024): đăng nhập, đăng xuất, hết phiên, thu hồi phiên, kèm thời gian, IP, nền tảng,
 *    thiết bị; giữ tối thiểu 24 tháng (Super admin chỉnh được, không dưới 24) rồi tự xoá bản ghi quá hạn.
 *  - Kiểm duyệt (NĐ 147/2024: gỡ nội dung, khoá tài khoản vi phạm khi cơ quan chức năng yêu cầu): gỡ tin của khách, khoá / mở khoá tài khoản khách theo doanh nghiệp;
 *    mỗi thao tác bắt nhập lý do và được ghi nhật ký (ai, lúc nào, lý do, bản gốc của tin bị gỡ).
 * Thoả thuận + quyền riêng tư (Luật BVDLCN 2025, NĐ 356/2025) ở `connect-account-auth.ts` (`CONNECT_DEFAULT_ACCOUNT_TERMS`, `termsAcceptanceRequired`).
 */

/* ---------------------------------- Nhật ký truy cập ---------------------------------- */

/** Giữ nhật ký truy cập tối thiểu chừng này tháng (NĐ 147/2024: ít nhất 2 năm). Super admin chỉ được đặt từ mức này trở lên. */
export const CONNECT_ACCESS_LOG_MIN_MONTHS = 24;
export const CONNECT_ACCESS_LOG_MAX_MONTHS = 120;
export const CONNECT_ACCESS_LOG_DEFAULT_MONTHS = CONNECT_ACCESS_LOG_MIN_MONTHS;
/** Mỗi lần xem tối đa chừng này dòng (mới trước); xuất tệp tối đa `CONNECT_ACCESS_LOG_EXPORT_LIMIT`. */
export const CONNECT_ACCESS_LOG_PAGE_LIMIT = 500;
export const CONNECT_ACCESS_LOG_EXPORT_LIMIT = 20_000;

export type ConnectAccessEvent = 'login' | 'logout' | 'expired' | 'revoked';
export const CONNECT_ACCESS_EVENTS: readonly ConnectAccessEvent[] = ['login', 'logout', 'expired', 'revoked'];
export const CONNECT_ACCESS_EVENT_LABELS: Readonly<Record<ConnectAccessEvent, string>> = {
  login: 'Đăng nhập',
  logout: 'Đăng xuất',
  expired: 'Hết phiên',
  revoked: 'Thu hồi phiên',
};

/** `account`: phiên tài khoản chung (số điện thoại + mật khẩu, mọi doanh nghiệp); `company`: phiên vào một doanh nghiệp. */
export type ConnectAccessScope = 'account' | 'company';

/** Một dòng nhật ký truy cập. */
export interface ConnectAccessLogEntry {
  readonly id: string;
  /** Thời điểm (ISO). */
  readonly at: string;
  readonly event: ConnectAccessEvent;
  readonly scope: ConnectAccessScope;
  /** Tài khoản chung (DB nền tảng); null với khách vào nhanh kiểu cũ chưa có tài khoản. */
  readonly identityId: string | null;
  /** Tài khoản khách ở doanh nghiệp (phiên `company`). */
  readonly accountId: string | null;
  readonly tenantId: string | null;
  /** Tên doanh nghiệp (chỉ trang Super admin). */
  readonly tenantName?: string | null;
  /** Tên khách (tài khoản chung, hoặc tên ở doanh nghiệp). */
  readonly customerName: string | null;
  /** Số điện thoại đã che ("09•• ••• 123"); Super admin thấy số đầy đủ. */
  readonly phone: string | null;
  readonly platform: string;
  /** Thiết bị ngắn gọn ("Android · Chrome", tên máy khách đặt...). */
  readonly device: string;
  readonly ip: string | null;
  /** Cách vào / lý do kết thúc phiên (mật khẩu, lời mời, khoá tài khoản...), nếu biết. */
  readonly reason: string | null;
}

export interface ConnectAccessLogPage {
  readonly entries: readonly ConnectAccessLogEntry[];
  /** Còn dòng cũ hơn ngoài giới hạn một lần xem. */
  readonly truncated: boolean;
  /** Thời hạn giữ hiện hành (tháng). */
  readonly retentionMonths: number;
}

/** Bộ lọc (chuỗi truy vấn): `customerId` (khách ở doanh nghiệp), `phone` (Super admin), `tenantId` (Super admin), `from`/`to` (YYYY-MM-DD, giờ VN), `event`. */
export interface ConnectAccessLogQuery {
  readonly customerId?: string;
  readonly phone?: string;
  readonly tenantId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly event?: ConnectAccessEvent;
  readonly limit?: number;
}

/** Super admin: GET/PUT `/api/platform/v1/connect-admin/access-log/retention`. */
export interface ConnectAccessLogRetention {
  readonly months: number;
}

/** Thời hạn giữ hợp lệ (số nguyên, từ 24 tới 120 tháng); sai thì trả câu báo lỗi tiếng Việt. */
export function accessLogRetentionProblem(value: unknown): string | null {
  const n = Number(value);
  if (!Number.isInteger(n)) return 'Thời hạn giữ phải là số tháng nguyên.';
  if (n < CONNECT_ACCESS_LOG_MIN_MONTHS) return `Thời hạn giữ tối thiểu ${CONNECT_ACCESS_LOG_MIN_MONTHS} tháng.`;
  if (n > CONNECT_ACCESS_LOG_MAX_MONTHS) return `Thời hạn giữ tối đa ${CONNECT_ACCESS_LOG_MAX_MONTHS} tháng.`;
  return null;
}

/** "YYYY-MM-DD" hợp lệ (ngày có thật). */
export function isIsoDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Hai đầu khoảng ngày (giờ Việt Nam, UTC+7) thành mốc thời gian: `from` từ 00:00, `to` hết 23:59:59 ngày đó. Ngày sai thì bỏ qua. */
export function accessLogRange(from: unknown, to: unknown): { readonly from: Date | null; readonly to: Date | null } {
  const start = isIsoDay(from) ? new Date(`${from}T00:00:00+07:00`) : null;
  const end = isIsoDay(to) ? new Date(new Date(`${to}T00:00:00+07:00`).getTime() + 86_400_000) : null;
  return { from: start, to: end };
}

/** Bảng CSV (UTF-8 có BOM để Excel đọc đúng tiếng Việt) của nhật ký truy cập. */
export function accessLogCsv(entries: readonly ConnectAccessLogEntry[], options: { readonly withTenant?: boolean } = {}): string {
  const head = ['Thời gian', 'Sự kiện', 'Khách', 'Số điện thoại', ...(options.withTenant ? ['Doanh nghiệp'] : []), 'Phạm vi', 'Nền tảng', 'Thiết bị', 'IP', 'Ghi chú'];
  const cell = (value: string | null | undefined) => {
    const text = (value ?? '').replace(/\r?\n/g, ' ');
    return /[",;]/.test(text) || /^[=+\-@]/.test(text) ? `"${text.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"` : text;
  };
  const time = (iso: string) => new Date(iso).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour12: false });
  const rows = entries.map((e) =>
    [
      time(e.at),
      CONNECT_ACCESS_EVENT_LABELS[e.event] ?? e.event,
      e.customerName,
      e.phone,
      ...(options.withTenant ? [e.tenantName ?? ''] : []),
      e.scope === 'account' ? 'Tài khoản' : 'Doanh nghiệp',
      e.platform,
      e.device,
      e.ip,
      e.reason,
    ]
      .map(cell)
      .join(','),
  );
  return `\uFEFF${[head.map(cell).join(','), ...rows].join('\r\n')}\r\n`;
}

/* ------------------------------------- Kiểm duyệt ------------------------------------- */

/** Lý do bắt buộc cho mọi thao tác kiểm duyệt. */
export const CONNECT_MODERATION_REASON_MIN = 3;
export const CONNECT_MODERATION_REASON_MAX = 500;
/** Câu hiện thay cho tin đã bị quản trị gỡ (mọi phía). */
export const CONNECT_MODERATED_TEXT = 'Tin nhắn đã bị gỡ';
/** Câu báo khi tài khoản khách đã bị doanh nghiệp khoá (đăng nhập, nhắn, danh sách doanh nghiệp). */
export const CONNECT_ACCOUNT_LOCKED_TEXT = 'Tài khoản đã bị khoá';

/** Lý do đã làm sạch, hoặc null nếu thiếu / quá ngắn. */
export function moderationReason(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, CONNECT_MODERATION_REASON_MAX);
  return text.length >= CONNECT_MODERATION_REASON_MIN ? text : null;
}

/** POST `staff/messages/:id/moderate` (quyền `connect.moderate`): gỡ tin của khách. */
export interface ModerateConnectMessageBody {
  readonly reason: string;
}

/** PUT `staff/customers/:id/status` (quyền `connect.moderate`): khoá (`blocked`) / mở khoá (`active`); lý do bắt buộc. */
export interface SetConnectCustomerStatusBody {
  readonly status: 'active' | 'blocked';
  readonly reason: string;
}

export type ConnectModerationAction = 'message.moderate' | 'customer.block' | 'customer.unblock';
export const CONNECT_MODERATION_ACTION_LABELS: Readonly<Record<ConnectModerationAction, string>> = {
  'message.moderate': 'Gỡ tin',
  'customer.block': 'Khoá tài khoản',
  'customer.unblock': 'Mở khoá',
};

/** Một dòng nhật ký kiểm duyệt (GET `staff/moderation-log`). */
export interface ConnectModerationEntry {
  readonly id: string;
  readonly at: string;
  readonly action: ConnectModerationAction;
  readonly actorId: string | null;
  readonly actorName: string;
  readonly customerId: string | null;
  readonly customerName: string | null;
  readonly conversationId: string | null;
  readonly messageId: string | null;
  readonly reason: string;
  /** Bản gốc của tin bị gỡ (chỉ người có quyền kiểm duyệt xem được). */
  readonly original: { readonly body: string; readonly sentAt: string | null; readonly attachments: readonly { readonly name: string; readonly mimeType: string; readonly sizeBytes: number }[] } | null;
}

export interface ConnectModerationPage {
  readonly entries: readonly ConnectModerationEntry[];
  readonly truncated: boolean;
}
