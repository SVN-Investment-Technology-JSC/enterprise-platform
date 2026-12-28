/**
 * TÀI KHOẢN KHÁCH DÙNG CHUNG (sơ đồ user 23/12): MỘT tài khoản (số điện thoại + mật khẩu, KHÔNG cần OTP) cho mọi doanh nghiệp khách làm việc cùng
 * và cho không gian Cá nhân. Lưu ở DB nền tảng: mở rộng `connect_platform_schema.connect_identities` (trước đây chỉ có danh tính đã xác minh OTP).
 * Mỗi doanh nghiệp vẫn có `customer_accounts` RIÊNG (tên trong DN, trạng thái chặn, quyền cổng, liên kết CRM) nối qua `connect_identity_tenants`.
 *
 * Thay cho mật khẩu theo từng doanh nghiệp của đợt 23/12 sáng (`customer_credentials`, chưa deploy): đăng nhập bằng số + mật khẩu ra PHIÊN TÀI KHOẢN
 * (thẻ danh tính `cid1`), rồi đổi lấy phiên từng doanh nghiệp (`cx1`) khi mở doanh nghiệp đó.
 *
 * Số điện thoại CHƯA xác minh (không có OTP) nên KHÔNG BAO GIỜ tự gộp tài khoản theo số: doanh nghiệp chỉ được nối vào tài khoản khi CHÍNH khách mở
 * lời mời của doanh nghiệp đó trong lúc đang đăng nhập (hoặc tự đăng ký từ lời mời). Khi có OTP Zalo, số đã xác minh thắng số chưa xác minh.
 *
 * Mọi route dưới `/api/connect/v1/account/*` (thẻ danh tính: cookie `ep_connect_id` + `x-connect-csrf` cho request ghi, hoặc Bearer với app).
 */
import type { ConnectPortalPermission } from './connect-portal.js';
import type { CustomerSessionResponse, IdentitySessionResponse } from './connect-contracts.js';

/** Ai đã mời khách vào doanh nghiệp này / vào nhóm này ("Có người mời → Lưu vết"). */
export interface ConnectInviteTrace {
  readonly invitedByKind: 'staff' | 'customer' | 'company_link' | null;
  readonly invitedById: string | null;
  readonly invitedByName: string | null;
  /** `added`: được một thành viên (khách) thêm thẳng vào nhóm (phần W3). */
  readonly via: 'link' | 'qr' | 'code' | 'staff_added' | 'added' | null;
  readonly invitedAt: string | null;
}

/** Hồ sơ tài khoản (chính chủ xem). `phone` là số đăng nhập đầy đủ (chính chủ được thấy), dạng +84…. */
export interface ConnectAccountProfile {
  readonly id: string;
  readonly displayName: string;
  readonly avatarUrl: string | null;
  readonly jobTitle: string | null;
  readonly phone: string | null;
  readonly phoneVerified: boolean;
  readonly language: 'vi' | 'en';
  readonly hasPassword: boolean;
  readonly createdAt: string;
}

/** Một dòng ở vùng "Công việc": một doanh nghiệp (POSO, SAVINA…) khách đang làm việc cùng. */
export interface ConnectAccountCompany {
  readonly tenantCode: string;
  readonly tenantName: string;
  readonly logoUrl: string | null;
  readonly unread: number;
  readonly lastMessagePreview: string | null;
  readonly lastMessageAt: string | null;
  readonly status: 'active' | 'blocked' | 'left';
  readonly portalPermissions: readonly ConnectPortalPermission[];
  /** Tên công ty của CHÍNH khách theo CRM của doanh nghiệp (vd. "Cty Minh Phát"); null khi chưa gắn CRM. */
  readonly myCompanyName: string | null;
  readonly inviteTrace: ConnectInviteTrace | null;
  /**
   * Màu nhấn của doanh nghiệp (`--ept-accent` trong giao diện công ty, dạng #rrggbb) để tô ô logo ở danh sách doanh nghiệp; null = công ty dùng mặc định ERP.
   * Vắng ở máy chủ cũ.
   */
  readonly accent?: string | null;
}

export type ConnectHistoryRetention = 'forever' | '1y' | '6m' | '3m' | '1m';
export type ConnectAutoDelete = 'off' | '24h' | '7d' | '30d';

/** "Tin nhắn & quyền riêng tư" (màn 11) + riêng tư của vùng Cá nhân. Áp cho MỌI doanh nghiệp của tài khoản (đồng bộ xuống từng `customer_accounts`). */
export interface ConnectAccountPrivacy {
  /** Hiện "Đã xem" cho người khác; tắt thì người khác không thấy mình đã xem. */
  readonly readReceipts: boolean;
  /** Hiện trạng thái "đang nhập" của mình cho người khác. */
  readonly typingIndicator: boolean;
  /** Lưu lịch sử chat: tin cũ hơn mốc này ẨN với CHÍNH mình (doanh nghiệp vẫn lưu theo chính sách). */
  readonly historyRetention: ConnectHistoryRetention;
  /** Tự xoá tin MÌNH gửi sau…: hết hạn thì ẩn với mọi người trong chat; chứng từ ERP và nhật ký kiểm toán của doanh nghiệp vẫn lưu. */
  readonly autoDelete: ConnectAutoDelete;
  /** App: tự lưu ảnh/tệp nhận được vào máy. */
  readonly autoSaveMedia: boolean;
  /** Cá nhân: cho người khác tìm mình bằng số điện thoại để kết bạn. */
  readonly discoverableByPhone: boolean;
  readonly friendRequests: 'everyone' | 'nobody';
  /** Cá nhân: bài nhật ký mới mặc định riêng tư hay cộng đồng (bạn bè). */
  readonly diaryDefaultVisibility: 'private' | 'community';
  readonly showOnlineStatus: boolean;
}

export const CONNECT_DEFAULT_ACCOUNT_PRIVACY: ConnectAccountPrivacy = {
  readReceipts: true,
  typingIndicator: true,
  historyRetention: 'forever',
  autoDelete: 'off',
  autoSaveMedia: false,
  discoverableByPhone: true,
  friendRequests: 'everyone',
  diaryDefaultVisibility: 'private',
  showOnlineStatus: true,
};

/** Thoả thuận ứng dụng (điều khoản + chính sách dữ liệu). Nội dung chỉnh ở Super admin (không cứng trong code); `version` tăng khi đổi nội dung. */
export interface ConnectAccountTerms {
  readonly version: string;
  readonly title: string;
  /** Markdown đơn giản. */
  readonly body: string;
  readonly acceptedVersion: string | null;
  readonly acceptedAt: string | null;
}

/** Phương thức đăng nhập (màn Cài đặt › Phương thức đăng nhập). Vân tay/Face ID là của TỪNG MÁY (app tự giữ), máy chủ chỉ ghi nhận để liệt kê. */
export interface ConnectAccountLoginMethods {
  readonly password: boolean;
  readonly otpAvailable: boolean;
  readonly qrPairing: boolean;
  readonly biometricDevices: readonly { readonly sessionId: string; readonly deviceLabel: string; readonly enabledAt: string }[];
}

/** GET `account/me` */
export interface ConnectAccountMeResponse {
  readonly account: ConnectAccountProfile;
  readonly companies: readonly ConnectAccountCompany[];
  readonly privacy: ConnectAccountPrivacy;
  readonly terms: ConnectAccountTerms;
  /** Đặt lại mật khẩu không cần mật khẩu cũ được không (xem `canResetAccountPasswordWithoutCurrent`). */
  readonly canResetPasswordWithoutCurrent: boolean;
  /** Vùng Cá nhân đã bật cho tài khoản chưa (đã có dữ liệu cá nhân thì quên mật khẩu không đặt lại qua link doanh nghiệp được). */
  readonly personalEnabled: boolean;
}

/** Phiên tài khoản: như `IdentitySessionResponse` (cookie/thẻ danh tính) + hồ sơ + danh sách doanh nghiệp. */
export interface ConnectAccountSessionResponse extends IdentitySessionResponse {
  readonly account: ConnectAccountProfile;
  readonly companies: readonly ConnectAccountCompany[];
  /** Đăng nhập từ trang ERP (khác tên miền): mã chuyển tiếp một lần ~60 giây; cổng tự vào. Khi có thì KHÔNG đặt cookie. */
  readonly handoffUrl?: string;
}

/** POST `account/login` — ô đăng nhập CHUNG (trang ERP, cổng khách, app). Sai: 401 "Số điện thoại hoặc mật khẩu không đúng." */
export interface ConnectAccountLoginBody {
  readonly phone: string;
  readonly password: string;
  readonly platform?: 'web' | 'android' | 'ios';
  readonly handoff?: boolean;
  readonly captchaToken?: string;
}

/**
 * POST `account/register` — tạo tài khoản từ lời mời (link/QR/mã) và vào luôn doanh nghiệp/nhóm của lời mời; lưu vết người mời.
 * Số đã có tài khoản: 409 `{ code: 'phone_taken' }` → giao diện bảo đăng nhập rồi gọi `account/link`.
 */
export interface ConnectAccountRegisterBody {
  readonly tenantCode: string;
  readonly invitationCode: string;
  readonly displayName: string;
  /** Bỏ trống khi lời mời gắn sẵn số (máy chủ dùng số của lời mời); số khác số của lời mời: 409 `invite_phone_mismatch`. */
  readonly phone?: string;
  readonly password: string;
  /** OTP của chính số này khi nền tảng bật xác minh số (`otpRequired`); thiếu: 400 `otp_required`. */
  readonly otpRequestId?: string;
  readonly otpCode?: string;
  /** Phiên bản thoả thuận khách đã đồng ý (bắt buộc bằng phiên bản hiện hành). */
  readonly acceptTermsVersion: string;
  readonly via?: 'link' | 'qr' | 'code';
  readonly platform?: 'web' | 'android' | 'ios';
  readonly captchaToken?: string;
}

/**
 * POST `account/claim` — khách ĐANG ở phiên doanh nghiệp (vào bằng link, chưa có tài khoản) tạo tài khoản và nối doanh nghiệp hiện tại vào.
 * Gọi bằng thẻ DOANH NGHIỆP (`cx1`), trả phiên tài khoản. 409 `phone_taken` như trên.
 */
export interface ConnectAccountClaimBody {
  readonly phone: string;
  readonly password: string;
  readonly displayName?: string;
  /** Bắt buộc khi tạo tài khoản mới; bỏ qua khi `existing`. */
  readonly acceptTermsVersion: string;
  /**
   * `true`: số này ĐÃ có tài khoản (sau 409 `phone_taken`, "Đăng nhập để liên kết"): máy chủ kiểm mật khẩu của tài khoản đó (giới hạn như đăng nhập) rồi nối doanh nghiệp
   * hiện tại vào tài khoản đó. Tài khoản đã có tài khoản khác ở doanh nghiệp này: 409 `company_already_linked`.
   */
  readonly existing?: boolean;
}

/** POST `account/link` — đang đăng nhập tài khoản, mở lời mời của doanh nghiệp/nhóm khác → nối vào (lưu vết người mời). */
export interface ConnectAccountLinkBody {
  readonly tenantCode: string;
  readonly invitationCode: string;
  readonly via?: 'link' | 'qr' | 'code';
}

/** PATCH `account/me` (ảnh đại diện: POST/DELETE `account/me/avatar`, multipart `file`, JPG/PNG/WebP ≤ 5 MB, máy chủ cắt vuông). */
export interface UpdateConnectAccountBody {
  readonly displayName?: string;
  readonly jobTitle?: string | null;
  readonly language?: 'vi' | 'en';
}

/** PUT `account/me/phone` — đổi số đăng nhập (cần mật khẩu). Số đã thuộc tài khoản khác: 409. */
export interface ChangeConnectAccountPhoneBody {
  readonly phone: string;
  readonly password: string;
}

/** PUT `account/password`. Đổi xong: các phiên KHÁC của tài khoản bị đăng xuất. */
export interface SetConnectAccountPasswordBody {
  readonly newPassword: string;
  /** Bắt buộc trừ khi `canResetPasswordWithoutCurrent`. */
  readonly currentPassword?: string;
}

/** POST `account/delete` — xoá tài khoản: rời mọi doanh nghiệp (DN vẫn giữ hội thoại theo chính sách), xoá dữ liệu Cá nhân, thu hồi mọi phiên. */
export interface DeleteConnectAccountBody {
  readonly password: string;
  /** Phải gõ đúng "XOÁ" (hoặc "XOA"). */
  readonly confirm: string;
}

/**
 * Quên mật khẩu khi KHÔNG có OTP: chỉ được đặt lại không cần mật khẩu cũ khi phiên vừa vào bằng link/QR do doanh nghiệp cấp (≤ 30 phút) VÀ
 * tài khoản chỉ gắn đúng MỘT doanh nghiệp VÀ chưa có dữ liệu Cá nhân. Ngược lại phải duyệt từ một máy đang đăng nhập (ghép QR) — tránh nhân viên
 * doanh nghiệp A chiếm tài khoản đang dùng ở doanh nghiệp B hoặc đọc dữ liệu Cá nhân.
 */
export function canResetAccountPasswordWithoutCurrent(input: {
  readonly freshCompanySession: boolean;
  readonly linkedCompanies: number;
  readonly personalEnabled: boolean;
}): boolean {
  return input.freshCompanySession && input.linkedCompanies <= 1 && !input.personalEnabled;
}

/** Mã mời gõ tay (màn 1 "Nhập mã mời: ABC-7K2Q"): 3 ký tự + gạch + 4 ký tự, chữ in hoa và số, bỏ ký tự dễ nhầm (0/O, 1/I). */
export const CONNECT_INVITE_SHORT_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const CONNECT_INVITE_SHORT_CODE_PATTERN = /^[23456789A-HJ-NP-Z]{3}-[23456789A-HJ-NP-Z]{4}$/;

export function normalizeInviteShortCode(input: string): string | null {
  const compact = input.toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (compact.length !== 7) return null;
  const code = `${compact.slice(0, 3)}-${compact.slice(3)}`;
  return CONNECT_INVITE_SHORT_CODE_PATTERN.test(code) ? code : null;
}

/** POST `invite-code/resolve` `{ code }` (công khai, giới hạn tốc độ) → nơi mở lời mời. Sai/hết hạn: 404 chung. */
export interface ResolveInviteShortCodeResponse {
  readonly tenantCode: string;
  readonly kind: 'tenant' | 'group' | 'colleague' | 'personal_group' | 'friend';
  /** Đường dẫn trong cổng khách để mở tiếp (vd. `/<mã-dn>/moi/<mã-dài>`), app dùng `ConnectLink` tương ứng. */
  readonly path: string;
}

/** POST `account/companies/:tenantCode/token` → phiên doanh nghiệp (thẻ `cx1`) để vào chat/đơn hàng của doanh nghiệp đó. */
export type ConnectAccountCompanyTokenResponse = CustomerSessionResponse;
