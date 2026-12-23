/**
 * TÀI KHOẢN KHÁCH DÙNG CHUNG — phần đăng nhập/đăng ký/nhận tài khoản/liên kết doanh nghiệp, mã mời gõ tay, thoả thuận, phiên (slice W0, docs/svn-connect-mau/w0.md).
 * Bổ sung cho `connect-account.ts` (không đổi tên/không bỏ gì ở đó). Mọi route dưới `/api/connect/v1`.
 */
import type { CustomerSessionResponse } from './connect-contracts.js';
import type { ConnectAccountCompany, ConnectAccountPrivacy, ConnectAccountSessionResponse, ConnectAutoDelete, ConnectHistoryRetention } from './connect-account.js';

/** Mã lỗi máy chủ trả trong `{ statusCode, code, message }` của các route tài khoản (giao diện dựa vào `code`, không dựa vào câu chữ). */
export const CONNECT_ACCOUNT_ERRORS = {
  /** 409: số điện thoại đã có tài khoản → giao diện mời "Đăng nhập để liên kết". */
  phoneTaken: 'phone_taken',
  /** 409: phiên bản thoả thuận khách đồng ý không còn là bản hiện hành → tải lại thoả thuận rồi đồng ý lại. */
  termsOutdated: 'terms_outdated',
  /** 409: tài khoản này đã có một tài khoản khách KHÁC ở doanh nghiệp đó (không gộp hai tài khoản trong một doanh nghiệp). */
  companyAlreadyLinked: 'company_already_linked',
  /** 409: tài khoản khách của doanh nghiệp (phiên hiện tại / lời mời gắn sẵn) đã thuộc một tài khoản chung khác. */
  accountAlreadyLinked: 'account_already_linked',
  /** 400: đổi mật khẩu cần mật khẩu hiện tại. */
  currentPasswordRequired: 'current_password_required',
  /** 403: doanh nghiệp đã chặn tài khoản khách này. */
  companyBlocked: 'company_blocked',
} as const;
export type ConnectAccountErrorCode = (typeof CONNECT_ACCOUNT_ERRORS)[keyof typeof CONNECT_ACCOUNT_ERRORS];

/** Giới hạn đăng nhập (mặc định; máy chủ đọc được từ cấu hình): cửa sổ 15 phút theo IP và theo số, khoá 15 phút sau 10 lần sai liên tiếp. Sai gì cũng 401 chung. */
export const CONNECT_ACCOUNT_LOGIN_LIMITS = { perIp: 30, perPhone: 10, windowMinutes: 15, lockAttempts: 10, lockMinutes: 15 } as const;
/** Mã chuyển đăng nhập từ trang ERP sang cổng khách sống chừng này giây, dùng một lần. */
export const CONNECT_ACCOUNT_HANDOFF_SECONDS = 60;
/** Lối vào phiên DOANH NGHIỆP được tính là "do doanh nghiệp cấp" cho luật đặt lại mật khẩu: link cá nhân/link gửi lại và "Cấp lại link vào". */
export const CONNECT_ACCOUNT_RESET_SESSION_SOURCES: readonly string[] = ['link', 'reentry'];

/** Ảnh đại diện: JPG/PNG/WebP ≤ 5 MB. Máy chủ KHÔNG có thư viện ảnh nên giao diện cắt vuông trước khi gửi (như ảnh đại diện nhân viên). */
export const CONNECT_ACCOUNT_AVATAR_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const CONNECT_ACCOUNT_AVATAR_MAX_BYTES = 5 * 1024 * 1024;

/** POST `account/login` với `handoff: true` (trang ERP): KHÔNG đặt cookie, chỉ trả đường dẫn cổng khách kèm mã một lần ở phần `#`. */
export interface ConnectAccountHandoffResponse {
  readonly handoffUrl: string;
}
export type ConnectAccountLoginResponse = ConnectAccountSessionResponse | ConnectAccountHandoffResponse;
export function isAccountHandoff(value: ConnectAccountLoginResponse): value is ConnectAccountHandoffResponse {
  return typeof (value as ConnectAccountHandoffResponse).handoffUrl === 'string' && !('account' in value);
}

/** POST `account/handoff` (cổng khách, trang `/dang-nhap#<mã>`) → `ConnectAccountSessionResponse` (đặt cookie tài khoản trên tên miền cổng). */
export interface ConnectAccountHandoffBody {
  readonly code: string;
}

/** POST `account/link` → doanh nghiệp vừa nối + phiên doanh nghiệp đó (vào luôn hội thoại/nhóm của lời mời: `session.joinedConversationId`). */
export interface ConnectAccountLinkResponse {
  readonly companies: readonly ConnectAccountCompany[];
  readonly session: CustomerSessionResponse;
}

/** GET `account/companies` (vùng "Công việc"): tối đa 50 doanh nghiệp, mới nhắn trước. */
export interface ConnectAccountCompaniesResponse {
  readonly companies: readonly ConnectAccountCompany[];
}

/** GET `account/password`. Gọi được bằng phiên TÀI KHOẢN, hoặc phiên DOANH NGHIỆP của tài khoản đã nối (khách quên mật khẩu, vào lại bằng link nhân viên cấp). */
export interface ConnectAccountPasswordStatus {
  readonly hasPassword: boolean;
  /** Số đăng nhập của chính khách (dạng +84…); null với tài khoản đã xoá số. */
  readonly phone: string | null;
  readonly canResetWithoutCurrent: boolean;
  /** Yêu cầu đến bằng phiên doanh nghiệp (không phải phiên tài khoản). */
  readonly viaCompanySession: boolean;
}

/** Một phiên đăng nhập của tài khoản (GET `account/sessions`; DELETE `account/sessions/:id` đăng xuất máy đó và mọi phiên doanh nghiệp sinh ra từ nó). */
export interface ConnectAccountSessionView {
  readonly id: string;
  readonly platform: 'web' | 'android' | 'ios' | string;
  readonly deviceLabel: string;
  readonly createdAt: string;
  readonly lastUsedAt: string;
  readonly current: boolean;
  /** Máy này đã bật mở khoá bằng vân tay/Face ID. */
  readonly biometric: boolean;
}

/** PUT `account/biometric` (phiên tài khoản hiện tại): app bật/tắt mở khoá sinh trắc học trên máy này. Bí mật do app giữ; máy chủ chỉ ghi nhận để liệt kê. */
export interface SetConnectAccountBiometricBody {
  readonly enabled: boolean;
  /** Tên máy hiển thị ở "Phương thức đăng nhập" (vd. "iPhone 15 của Lan"); vắng thì máy chủ đoán theo trình duyệt/app. */
  readonly deviceLabel?: string;
}

/** POST `account/terms/accept`. */
export interface AcceptConnectAccountTermsBody {
  readonly version: string;
}

/** POST `invite-code/resolve` (công khai). */
export interface ResolveInviteShortCodeBody {
  readonly code: string;
}

/** Super admin: GET/PUT `/api/platform/v1/connect-admin/terms`. Sửa nội dung thì phiên bản tự tăng (khách phải đồng ý lại khi đăng ký/nhận tài khoản). */
export interface ConnectAccountTermsAdmin {
  readonly version: string;
  readonly title: string;
  readonly body: string;
  readonly updatedAt: string | null;
  /** Chưa ai sửa: đang dùng nội dung mặc định trong mã. */
  readonly isDefault: boolean;
}
export interface SaveConnectAccountTermsBody {
  readonly title: string;
  readonly body: string;
}

export const CONNECT_TERMS_TITLE_MAX = 160;
export const CONNECT_TERMS_BODY_MAX = 50_000;

/** Nội dung mặc định khi Super admin chưa nhập (sửa ở `/platform/connect`). */
export const CONNECT_DEFAULT_ACCOUNT_TERMS: { readonly version: string; readonly title: string; readonly body: string } = {
  version: '2026-12-23',
  title: 'Thoả thuận ứng dụng SVN Connect',
  body: [
    '1. Tài khoản: bạn dùng số điện thoại và mật khẩu của mình để đăng nhập; không chia sẻ mật khẩu cho người khác.',
    '2. Doanh nghiệp: mỗi doanh nghiệp mời bạn chỉ thấy cuộc trò chuyện, đơn hàng và tài liệu của chính doanh nghiệp đó với bạn; doanh nghiệp này không thấy bạn làm việc với doanh nghiệp khác.',
    '3. Dữ liệu: tin nhắn và tệp trao đổi với doanh nghiệp được doanh nghiệp lưu theo chính sách của họ (chứng từ, nhật ký kiểm toán); bạn có thể rời doanh nghiệp hoặc xoá tài khoản bất cứ lúc nào.',
    '4. Cá nhân: dữ liệu ở vùng Cá nhân (bạn bè, nhóm, nhật ký) là của riêng bạn, không doanh nghiệp nào xem được.',
    '5. Quyền riêng tư: bạn chọn hiện "Đã xem", "đang nhập", thời gian lưu lịch sử và tự xoá tin trong phần Cài đặt.',
  ].join('\n'),
};

/** "XOÁ" (hoặc "XOA", không phân biệt hoa thường) để xác nhận xoá tài khoản. */
export function isAccountDeleteConfirm(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const word = value.normalize('NFC').trim().toUpperCase();
  // "XOÁ" theo mẫu; "XÓA" (bỏ dấu kiểu cũ) và "XOA" (không dấu) cũng nhận.
  return ['XOÁ', 'XÓA', 'XOA'].includes(word);
}

/** Đường dẫn trong cổng khách để mở một lời mời bằng mã ngắn (`/<mã-dn>/moi/ABC-7K2Q`, link chung: `chung`, nhóm: `nhom`). */
export function inviteShortCodePath(tenantCode: string, pathKind: 'moi' | 'chung' | 'nhom', code: string): string {
  return `/${tenantCode}/${pathKind}/${code}`;
}

/** "hết hạn sau 7 ngày, dùng 1 lần" (mẫu màn 1) từ dữ liệu thật của lời mời. Hạn ≥ 10 năm (QR công ty) thì không nói hạn. */
export function inviteExpiryText(expiresAt: string | null | undefined, maxUses: number | null | undefined, now: Date = new Date()): string {
  const parts: string[] = [];
  if (expiresAt) {
    const ms = new Date(expiresAt).getTime() - now.getTime();
    if (Number.isFinite(ms) && ms > 0 && ms < 10 * 365 * 86_400_000) {
      const hours = Math.ceil(ms / 3_600_000);
      parts.push(hours >= 48 ? `hết hạn sau ${Math.round(hours / 24)} ngày` : `hết hạn sau ${hours} giờ`);
    }
  }
  if (maxUses === 1) parts.push('dùng 1 lần');
  else if (typeof maxUses === 'number' && maxUses > 1) parts.push(`dùng ${maxUses} lần`);
  return parts.join(', ');
}

const RETENTIONS: readonly ConnectHistoryRetention[] = ['forever', '1y', '6m', '3m', '1m'];
const AUTO_DELETES: readonly ConnectAutoDelete[] = ['off', '24h', '7d', '30d'];

/**
 * Gộp phần đổi quyền riêng tư (PUT `account/privacy`, gửi một phần cũng được) vào giá trị hiện tại. Khoá lạ bị bỏ qua; giá trị sai kiểu trả `error` (tiếng Việt).
 * Dùng chung máy chủ và giao diện.
 */
export function mergeAccountPrivacy(base: ConnectAccountPrivacy, patch: unknown): { readonly value: ConnectAccountPrivacy } | { readonly error: string } {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return { error: 'Thiết lập quyền riêng tư không hợp lệ.' };
  const input = patch as Record<string, unknown>;
  const next: Record<string, unknown> = { ...base };
  const bools: Array<keyof ConnectAccountPrivacy> = ['readReceipts', 'typingIndicator', 'autoSaveMedia', 'discoverableByPhone', 'showOnlineStatus'];
  for (const key of bools) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== 'boolean') return { error: 'Thiết lập quyền riêng tư không hợp lệ.' };
    next[key] = input[key];
  }
  if (input['historyRetention'] !== undefined) {
    if (!RETENTIONS.includes(input['historyRetention'] as ConnectHistoryRetention)) return { error: 'Thời gian lưu lịch sử không hợp lệ.' };
    next['historyRetention'] = input['historyRetention'];
  }
  if (input['autoDelete'] !== undefined) {
    if (!AUTO_DELETES.includes(input['autoDelete'] as ConnectAutoDelete)) return { error: 'Thời gian tự xoá tin không hợp lệ.' };
    next['autoDelete'] = input['autoDelete'];
  }
  if (input['friendRequests'] !== undefined) {
    if (input['friendRequests'] !== 'everyone' && input['friendRequests'] !== 'nobody') return { error: 'Thiết lập lời mời kết bạn không hợp lệ.' };
    next['friendRequests'] = input['friendRequests'];
  }
  if (input['diaryDefaultVisibility'] !== undefined) {
    if (input['diaryDefaultVisibility'] !== 'private' && input['diaryDefaultVisibility'] !== 'community') return { error: 'Chế độ mặc định của nhật ký không hợp lệ.' };
    next['diaryDefaultVisibility'] = input['diaryDefaultVisibility'];
  }
  return { value: next as unknown as ConnectAccountPrivacy };
}
