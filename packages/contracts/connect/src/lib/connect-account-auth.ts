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
  /**
   * 403: phiên doanh nghiệp CHƯA gắn tài khoản (khách vào nhanh bằng link kiểu cũ, không mật khẩu) → phải xác nhận số + đặt mật khẩu (`account/claim`) trước khi chat
   * tiếp; hoặc gọi `guest/start` (đã bỏ): mở lại link để xác nhận số điện thoại và đặt mật khẩu.
   */
  accountRequired: 'account_required',
  /**
   * 403: tài khoản đã gắn nhưng CHƯA có mật khẩu (vd. danh tính tạo qua OTP cũ) → đặt mật khẩu (`PUT account/password`, lần đầu không cần mật khẩu cũ khi phiên
   * đến từ chính tài khoản đó) trước khi chat tiếp.
   */
  passwordRequired: 'password_required',
  /** 409: lời mời cá nhân gắn sẵn số điện thoại khác số khách nhập / số của tài khoản đang đăng nhập. */
  invitePhoneMismatch: 'invite_phone_mismatch',
  /** 400: nền tảng đang bật xác minh số bằng OTP (Zalo OA): phải kèm `otpRequestId` + `otpCode` của chính số này. */
  otpRequired: 'otp_required',
  /** 403: link này không đặt lại mật khẩu được (tài khoản dùng ở nhiều doanh nghiệp / có vùng Cá nhân, hoặc link không gắn tài khoản). */
  resetNotAllowed: 'reset_not_allowed',
} as const;

/**
 * Route của phiên doanh nghiệp CHƯA đủ điều kiện chat (chưa gắn tài khoản, hoặc tài khoản chưa có mật khẩu) vẫn gọi được (đường sau `/api/connect/v1/`): xem mình,
 * đăng xuất, nhận tài khoản / đặt mật khẩu, xác minh số cũ bằng OTP, gỡ thiết bị nhận đẩy. Mọi route khác trả 403 `account_required` / `password_required`
 * (chặn ở máy chủ, không chỉ ở giao diện).
 */
export const CONNECT_UNLINKED_SESSION_ROUTES: readonly RegExp[] = [/^me$/, /^auth\/logout$/, /^account\/claim$/, /^account\/password$/, /^upgrade\/(request|verify)$/, /^devices\/remove$/];

export function unlinkedSessionRouteAllowed(path: string): boolean {
  const clean = path.replace(/^\/+/, '').split('?')[0].replace(/\/+$/, '');
  return CONNECT_UNLINKED_SESSION_ROUTES.some((pattern) => pattern.test(clean));
}

/**
 * POST `account/invite/phone` (công khai, giới hạn theo IP và theo lời mời) — bước "Xác nhận số điện thoại" của trang mời: số có tài khoản chưa, lời mời có gắn sẵn số
 * không, có phải nhập OTP không. Lời mời gắn sẵn số: bỏ `phone` (máy chủ dùng số của lời mời, chỉ trả dạng che); gửi số khác thì 409 `invite_phone_mismatch`.
 */
export interface ConnectInvitePhoneBody {
  readonly tenantCode: string;
  readonly invitationCode: string;
  readonly phone?: string;
}
export interface ConnectInvitePhoneResponse {
  /** Số sẽ dùng, dạng che ("09•• ••• 123"). */
  readonly phoneMasked: string;
  /** Lời mời cá nhân gắn sẵn số: khách chỉ xác nhận, không đổi được. */
  readonly fixed: boolean;
  /** Số đã có tài khoản → bước nhập mật khẩu; chưa có → bước đặt mật khẩu. */
  readonly hasAccount: boolean;
  /** Nền tảng bật OTP (Zalo OA): xin mã (`auth/otp/request`) và gửi `otpRequestId` + `otpCode` kèm bước tiếp. */
  readonly otpRequired: boolean;
  /** Link do doanh nghiệp cấp cho chính tài khoản này: "Quên mật khẩu" đặt lại ngay được (`account/invite/reset-password`). */
  readonly canReset: boolean;
}

/** POST `account/invite/login` (công khai) — số đã có tài khoản: đăng nhập bằng mật khẩu VÀ áp lời mời trong một lần (trả `session` = phiên doanh nghiệp của lời mời). */
export interface ConnectInviteLoginBody {
  readonly tenantCode: string;
  readonly invitationCode: string;
  /** Bỏ trống khi lời mời gắn sẵn số. */
  readonly phone?: string;
  readonly password: string;
  readonly via?: 'link' | 'qr' | 'code';
  readonly platform?: 'web' | 'android' | 'ios';
  readonly captchaToken?: string;
}

/**
 * POST `account/invite/reset-password` (công khai) — "Quên mật khẩu" bằng link doanh nghiệp cấp cho đúng tài khoản (link cá nhân / "Cấp lại link vào"), theo luật
 * `canResetAccountPasswordWithoutCurrent`: đặt mật khẩu mới, đăng xuất mọi máy khác, vào luôn doanh nghiệp. Không được: 403 `reset_not_allowed`.
 */
export interface ConnectInviteResetPasswordBody {
  readonly tenantCode: string;
  readonly invitationCode: string;
  readonly newPassword: string;
  readonly platform?: 'web' | 'android' | 'ios';
}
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

/** Super admin: GET/PUT `/api/platform/v1/connect-admin/terms`. Sửa nội dung thì phiên bản tự tăng: mọi khách phải đồng ý lại ở lần đăng nhập sau (`termsAcceptanceRequired`). */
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

/**
 * Nội dung mặc định khi Super admin chưa nhập (sửa ở `/platform/connect`; đổi nội dung thì phiên bản tự tăng và khách phải đồng ý lại ở lần đăng nhập sau).
 * Viết theo Luật Bảo vệ dữ liệu cá nhân 2025 (số 91/2025/QH15) + NĐ 356/2025, Luật An ninh mạng 2018 + NĐ 53/2022, NĐ 147/2024.
 * BẢN NHÁP — CẦN PHÁP CHẾ DUYỆT trước khi dùng chính thức (xem docs/connect-tuan-thu-luat.md). Không đưa chữ "bản nháp" vào nội dung cho khách.
 * Đổi nội dung mặc định này thì đổi luôn `version` (khách đã đồng ý bản cũ sẽ được hỏi lại).
 */
export const CONNECT_DEFAULT_ACCOUNT_TERMS: { readonly version: string; readonly title: string; readonly body: string } = {
  version: '2026-12-25',
  title: 'Thoả thuận sử dụng và bảo vệ dữ liệu cá nhân',
  body: [
    [
      '1. Phạm vi',
      'ERP Connect là ứng dụng để bạn trao đổi với các doanh nghiệp mời bạn. Doanh nghiệp quyết định việc xử lý dữ liệu trong trao đổi với bạn. Đơn vị vận hành ERP Connect xử lý dữ liệu để vận hành ứng dụng và quản lý tài khoản của bạn.',
    ],
    [
      '2. Dữ liệu được thu thập',
      '- Số điện thoại, tên hiển thị, ảnh đại diện (nếu bạn đặt).',
      '- Mật khẩu: chỉ lưu dạng mã hoá một chiều, không ai đọc được.',
      '- Nội dung bạn gửi: tin nhắn, tệp, hình ảnh, cuộc gọi (thời điểm, thời lượng), vị trí khi bạn chủ động chia sẻ.',
      '- Nhật ký truy cập: thời điểm đăng nhập, đăng xuất, địa chỉ IP, thiết bị, nền tảng.',
      '- Mã thiết bị để gửi thông báo.',
    ],
    [
      '3. Mục đích',
      '- Tạo, xác thực và bảo vệ tài khoản.',
      '- Để bạn trao đổi, nhận đơn hàng, tài liệu, thông báo từ doanh nghiệp.',
      '- Bảo đảm an ninh, phòng chống gian lận, xử lý vi phạm.',
      '- Thực hiện nghĩa vụ theo pháp luật.',
      'Dữ liệu của bạn không bị bán và không dùng để quảng cáo cho bên thứ ba.',
    ],
    [
      '4. Nơi lưu và thời gian lưu',
      '- Dữ liệu được lưu trên máy chủ đặt tại Việt Nam.',
      '- Nhật ký truy cập: lưu tối thiểu 24 tháng theo quy định, sau đó tự xoá.',
      '- Tin nhắn, tệp: lưu theo chính sách của doanh nghiệp bạn trao đổi và cài đặt "Thời gian lưu lịch sử", "Tự xoá tin" của bạn.',
      '- Khi bạn xoá tài khoản: dữ liệu tài khoản bị xoá; phần doanh nghiệp phải giữ theo luật (chứng từ, nhật ký) được giữ đến hết thời hạn luật định.',
    ],
    [
      '5. Ai được xem',
      '- Doanh nghiệp bạn đang trao đổi: chỉ thấy trao đổi, đơn hàng, tài liệu giữa bạn và doanh nghiệp đó; không thấy bạn làm việc với doanh nghiệp khác.',
      '- Vùng Cá nhân (bạn bè, nhóm, nhật ký): chỉ bạn và người bạn chia sẻ.',
      '- Đơn vị vận hành: chỉ khi cần vận hành, hỗ trợ kỹ thuật, bảo đảm an ninh.',
      '- Cơ quan nhà nước có thẩm quyền: khi có yêu cầu theo quy định pháp luật.',
    ],
    [
      '6. Quyền của bạn',
      '- Được biết về việc xử lý dữ liệu của mình.',
      '- Đồng ý hoặc không đồng ý.',
      '- Rút lại sự đồng ý bất cứ lúc nào: Cài đặt > Thoả thuận > Rút lại đồng ý. Rút lại đồng ý là yêu cầu xoá tài khoản; không ảnh hưởng việc xử lý đã làm trước đó.',
      '- Xem, sửa thông tin: Cài đặt > Hồ sơ.',
      '- Yêu cầu xoá dữ liệu: Cài đặt > Xoá tài khoản.',
      '- Yêu cầu hạn chế, phản đối xử lý; khiếu nại, tố cáo, khởi kiện và yêu cầu bồi thường theo quy định.',
    ],
    [
      '7. Trách nhiệm của bạn',
      '- Giữ bí mật mật khẩu, không chia sẻ tài khoản.',
      '- Không gửi nội dung vi phạm pháp luật. Doanh nghiệp có thể gỡ tin, khoá tài khoản vi phạm; nội dung bị gỡ được lưu trong nhật ký kiểm duyệt theo quy định.',
    ],
    [
      '8. Liên hệ',
      '- Về trao đổi với một doanh nghiệp: nhắn trực tiếp doanh nghiệp đó.',
      '- Về tài khoản và dữ liệu cá nhân: liên hệ bộ phận hỗ trợ ERP Connect. Yêu cầu được trả lời trong thời hạn luật định.',
    ],
    [
      '9. Thay đổi thoả thuận',
      'Khi thoả thuận thay đổi, bạn sẽ được đề nghị đọc và đồng ý lại ở lần đăng nhập tiếp theo.',
    ],
  ]
    .map((block) => block.join('\n'))
    .join('\n\n'),
};

/**
 * Khách phải đọc và đồng ý lại thoả thuận trước khi dùng tiếp (đăng nhập sau khi Super admin đổi nội dung, hoặc tài khoản cũ chưa từng đồng ý).
 * Giao diện chặn vào ứng dụng với màn "Thoả thuận" (Đồng ý / Không đồng ý = đăng xuất).
 */
export function termsAcceptanceRequired(terms: { readonly version: string; readonly acceptedVersion: string | null } | null | undefined): boolean {
  return Boolean(terms && terms.version && terms.acceptedVersion !== terms.version);
}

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
