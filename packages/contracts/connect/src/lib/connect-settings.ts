/**
 * CÀI ĐẶT PHÍA KHÁCH (phần W1 của đợt "Connect theo mẫu khách hàng"): mẫu màn 8 (Cài đặt), 9 (Hồ sơ), 10 (Bảo mật), 11 (Tin nhắn & quyền riêng tư)
 * và danh sách "Cài đặt người dùng" của sơ đồ (thông báo, thoả thuận, phương thức đăng nhập, ngôn ngữ, lưu trữ, xoá tài khoản, riêng tư khác).
 *
 * Hai loại phiên ở cổng khách:
 *  - phiên TÀI KHOẢN (thẻ `cid1`, cookie `ep_connect_id`): cài đặt dùng chung mọi doanh nghiệp, route `account/*` (hợp đồng `connect-account.ts`);
 *  - phiên DOANH NGHIỆP (thẻ `cx1`, cookie `ep_connect`): khách vãng lai CHƯA có tài khoản vẫn có tên, thông báo, thiết bị, quyền riêng tư (`me/privacy`)
 *    và lối "Tạo tài khoản" (`account/claim`).
 *
 * Máy chủ áp quyền riêng tư ở DB từng doanh nghiệp, đọc `customer_accounts.privacy` (jsonb; tài khoản đồng bộ xuống mọi doanh nghiệp):
 *  - `readReceipts = false`: người khác không thấy "Đã xem" / vị trí đã đọc của khách (`members[].lastReadAt = null` ở trang tin);
 *  - `typingIndicator = false`: không phát "đang nhập" của khách (`connect.typing` bị bỏ);
 *  - `historyRetention`: danh sách tin, tìm kiếm, ảnh/tệp, ghim, xuất PDF của CHÍNH khách bỏ tin cũ hơn mốc (doanh nghiệp vẫn lưu);
 *  - `autoDelete`: tin khách gửi có `messages.expires_at`; hết hạn thì ẩn khỏi mọi khung chat của khách, nhân viên thấy "Tin đã tự xoá" (`autoDeleted`).
 */
import { CONNECT_DEFAULT_ACCOUNT_PRIVACY, type ConnectAccountPrivacy, type ConnectAutoDelete, type ConnectHistoryRetention } from './connect-account.js';
import { CONNECT_PASSWORD_MIN_LENGTH } from './connect-contracts.js';

export const CONNECT_HISTORY_RETENTIONS: readonly ConnectHistoryRetention[] = ['forever', '1y', '6m', '3m', '1m'];
export const CONNECT_HISTORY_RETENTION_LABELS: Readonly<Record<ConnectHistoryRetention, string>> = {
  forever: 'Mãi mãi',
  '1y': '1 năm',
  '6m': '6 tháng',
  '3m': '3 tháng',
  '1m': '1 tháng',
};

export const CONNECT_AUTO_DELETES: readonly ConnectAutoDelete[] = ['off', '24h', '7d', '30d'];
export const CONNECT_AUTO_DELETE_LABELS: Readonly<Record<ConnectAutoDelete, string>> = {
  off: 'Không',
  '24h': '24 giờ',
  '7d': '7 ngày',
  '30d': '30 ngày',
};

/** Chữ thay nội dung tin đã tự xoá (phía nhân viên; phía khách tin bị ẩn hẳn). */
export const CONNECT_AUTO_DELETED_TEXT = 'Tin đã tự xoá';

const bool = (value: unknown, fallback: boolean): boolean => (typeof value === 'boolean' ? value : fallback);
const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T => (typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback);

/** Chuẩn hoá quyền riêng tư đọc từ CSDL (jsonb có thể thiếu khoá/sai kiểu, hoặc cột chưa có): luôn ra đủ trường, giá trị lạ về mặc định. */
export function normalizeAccountPrivacy(input: unknown): ConnectAccountPrivacy {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const d = CONNECT_DEFAULT_ACCOUNT_PRIVACY;
  return {
    readReceipts: bool(raw['readReceipts'], d.readReceipts),
    typingIndicator: bool(raw['typingIndicator'], d.typingIndicator),
    historyRetention: oneOf(raw['historyRetention'], CONNECT_HISTORY_RETENTIONS, d.historyRetention),
    autoDelete: oneOf(raw['autoDelete'], CONNECT_AUTO_DELETES, d.autoDelete),
    autoSaveMedia: bool(raw['autoSaveMedia'], d.autoSaveMedia),
    discoverableByPhone: bool(raw['discoverableByPhone'], d.discoverableByPhone),
    friendRequests: oneOf(raw['friendRequests'], ['everyone', 'nobody'] as const, d.friendRequests),
    diaryDefaultVisibility: oneOf(raw['diaryDefaultVisibility'], ['private', 'community'] as const, d.diaryDefaultVisibility),
    showOnlineStatus: bool(raw['showOnlineStatus'], d.showOnlineStatus),
  };
}

/**
 * Áp một bản sửa (PUT `me/privacy` hoặc `account/privacy`, gửi một phần) lên quyền riêng tư hiện có. Khoá lạ bị bỏ qua; giá trị sai kiểu trả lỗi
 * (`invalid` liệt kê khoá sai) để máy chủ báo 400 thay vì lặng lẽ đổi về mặc định.
 */
export function applyPrivacyPatch(current: ConnectAccountPrivacy, patch: unknown): { readonly value: ConnectAccountPrivacy; readonly invalid: readonly string[] } {
  const raw = (patch && typeof patch === 'object' ? patch : {}) as Record<string, unknown>;
  const invalid: string[] = [];
  const next: { -readonly [K in keyof ConnectAccountPrivacy]: ConnectAccountPrivacy[K] } = { ...current };
  const flags = ['readReceipts', 'typingIndicator', 'autoSaveMedia', 'discoverableByPhone', 'showOnlineStatus'] as const;
  for (const key of flags) {
    if (raw[key] === undefined) continue;
    if (typeof raw[key] === 'boolean') next[key] = raw[key] as boolean;
    else invalid.push(key);
  }
  const choice = <K extends 'historyRetention' | 'autoDelete' | 'friendRequests' | 'diaryDefaultVisibility'>(key: K, allowed: readonly ConnectAccountPrivacy[K][]) => {
    if (raw[key] === undefined) return;
    if (typeof raw[key] === 'string' && (allowed as readonly string[]).includes(raw[key] as string)) next[key] = raw[key] as ConnectAccountPrivacy[K];
    else invalid.push(key);
  };
  choice('historyRetention', CONNECT_HISTORY_RETENTIONS);
  choice('autoDelete', CONNECT_AUTO_DELETES);
  choice('friendRequests', ['everyone', 'nobody']);
  choice('diaryDefaultVisibility', ['private', 'community']);
  return { value: next, invalid };
}

/** Mốc "Lưu lịch sử chat": tin tạo TRƯỚC mốc này ẩn với chính khách. `forever` = không có mốc. Tính theo lịch (1 tháng = cùng ngày tháng trước). */
export function historyRetentionCutoff(retention: ConnectHistoryRetention, now: Date = new Date()): Date | null {
  if (retention === 'forever') return null;
  const at = new Date(now.getTime());
  if (retention === '1y') at.setFullYear(at.getFullYear() - 1);
  else at.setMonth(at.getMonth() - (retention === '6m' ? 6 : retention === '3m' ? 3 : 1));
  return at;
}

const AUTO_DELETE_MS: Readonly<Record<Exclude<ConnectAutoDelete, 'off'>, number>> = {
  '24h': 24 * 3_600_000,
  '7d': 7 * 24 * 3_600_000,
  '30d': 30 * 24 * 3_600_000,
};

/** Hạn của một tin khách vừa gửi theo "Tự xoá tin nhắn sau…"; `off` = không hạn. */
export function autoDeleteExpiry(autoDelete: ConnectAutoDelete, sentAt: Date = new Date()): Date | null {
  return autoDelete === 'off' ? null : new Date(sentAt.getTime() + AUTO_DELETE_MS[autoDelete]);
}

/** Tin đã quá hạn tự xoá chưa. */
export function isAutoDeleted(expiresAt: string | Date | null | undefined, now: Date = new Date()): boolean {
  if (!expiresAt) return false;
  const at = expiresAt instanceof Date ? expiresAt.getTime() : Date.parse(expiresAt);
  return Number.isFinite(at) && at <= now.getTime();
}

/** PUT `/api/connect/v1/me/privacy` (thẻ doanh nghiệp; khách vãng lai): gửi một phần → `ConnectAccountPrivacy` đầy đủ. Có tài khoản thì dùng `account/privacy`. */
export type UpdateConnectPrivacyBody = Partial<ConnectAccountPrivacy>;

/** GET `/api/connect/v1/me/privacy` → quyền riêng tư + công ty có cho dùng tự xoá / xuất PDF không. */
export interface ConnectPrivacyState {
  readonly privacy: ConnectAccountPrivacy;
  /** Công ty cho khách "Tự xoá tin nhắn sau…" (Cài đặt Khách hàng); tắt thì ô chọn bị khoá. */
  readonly autoDeleteAllowed: boolean;
  /** Công ty cho khách "Xuất cuộc trò chuyện (PDF)". */
  readonly exportAllowed: boolean;
  /** DB doanh nghiệp đã có cột lưu quyền riêng tư chưa (chưa thì chỉ xem được mặc định, lưu báo "chưa sẵn sàng"). */
  readonly ready: boolean;
}

/** POST `/api/connect/v1/chat/conversations/clear-all` → số cuộc đã xoá phía khách (ẩn khỏi danh sách + xoá lịch sử phía mình). */
export interface ConnectClearAllResponse {
  readonly count: number;
}

/** Một ảnh/tệp trong "Dung lượng & lưu trữ" (GET `/api/connect/v1/chat/storage`). Không có URL: tải qua `chat/attachments/:id/url` như trong khung chat. */
export interface ConnectStorageItem {
  readonly attachmentId: string;
  readonly conversationId: string;
  readonly conversationTitle: string;
  readonly fileName: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly isImage: boolean;
  /** Khách gửi (`sent`) hay nhận (`received`). */
  readonly direction: 'sent' | 'received';
  readonly createdAt: string;
}

/** GET `/api/connect/v1/chat/storage?limit=` — ảnh/tệp khách gửi và nhận ở doanh nghiệp hiện tại (đã bỏ tin thu hồi, tự xoá, đã xoá lịch sử, ngoài mốc lưu). */
export interface ConnectStorageSummary {
  readonly sentBytes: number;
  readonly receivedBytes: number;
  readonly sentCount: number;
  readonly receivedCount: number;
  /** Mới đến cũ, tối đa `limit` (mặc định 100, tối đa 300). */
  readonly items: readonly ConnectStorageItem[];
  readonly truncated: boolean;
}

/** Một phiên đăng nhập của tài khoản (GET `account/sessions`; thu hồi `DELETE account/sessions/:id`). */
export interface ConnectAccountSessionRow {
  readonly id: string;
  readonly platform: string;
  readonly deviceLabel: string | null;
  readonly userAgent: string;
  readonly createdAt: string;
  readonly lastUsedAt: string;
  readonly current: boolean;
}

/** "Cuộc gọi & họp online": tuỳ chọn THEO MÁY (web: localStorage `connect.call-prefs`; app: bộ nhớ máy), không gửi lên máy chủ. */
export interface ConnectCallDevicePrefs {
  /** Bật micro khi vào cuộc gọi/họp. */
  readonly micOnJoin: boolean;
  /** Bật camera khi vào cuộc gọi video/họp. */
  readonly cameraOnJoin: boolean;
  /** Đổ chuông khi có cuộc gọi đến (tắt: chỉ hiện thông báo, không phát tiếng). */
  readonly ringtone: boolean;
}

export const CONNECT_DEFAULT_CALL_DEVICE_PREFS: ConnectCallDevicePrefs = { micOnJoin: true, cameraOnJoin: false, ringtone: true };

export function normalizeCallDevicePrefs(input: unknown): ConnectCallDevicePrefs {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const d = CONNECT_DEFAULT_CALL_DEVICE_PREFS;
  return { micOnJoin: bool(raw['micOnJoin'], d.micOnJoin), cameraOnJoin: bool(raw['cameraOnJoin'], d.cameraOnJoin), ringtone: bool(raw['ringtone'], d.ringtone) };
}

/** Độ mạnh mật khẩu (màn 10: "Mạnh · ≥ 8 ký tự, gồm chữ hoa, số, ký tự đặc biệt"). `score` 0–4; `ok` = đủ độ dài tối thiểu của máy chủ. */
export function connectPasswordStrength(password: string): { readonly score: 0 | 1 | 2 | 3 | 4; readonly label: 'Yếu' | 'Trung bình' | 'Khá' | 'Mạnh'; readonly ok: boolean } {
  const long = password.length >= CONNECT_PASSWORD_MIN_LENGTH;
  const kinds = [/[a-zà-ỹđ]/.test(password), /[A-ZÀ-ỸĐ]/.test(password), /\d/.test(password), /[^\p{L}\d]/u.test(password)].filter(Boolean).length;
  let score = (long ? 1 : 0) + Math.max(0, kinds - 1);
  if (password.length >= 12 && score >= 3) score += 1;
  const clamped = Math.min(4, password ? Math.max(score, 0) : 0) as 0 | 1 | 2 | 3 | 4;
  const label = clamped >= 4 ? 'Mạnh' : clamped === 3 ? 'Khá' : clamped === 2 ? 'Trung bình' : 'Yếu';
  return { score: clamped, label, ok: long };
}

/** Xuất PDF một cuộc trò chuyện: tối đa chừng này tin mới nhất (máy chủ cắt bớt tin cũ, ghi rõ trong tệp). */
export const CONNECT_EXPORT_MAX_MESSAGES = 5000;
