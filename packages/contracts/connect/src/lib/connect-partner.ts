import { normalizeInviteShortCode } from './connect-account.js';
import type { ConnectConversationView } from './connect-contracts.js';

/**
 * NHÂN VIÊN ERP LÀ KHÁCH CỦA DOANH NGHIỆP KHÁC bằng CHÍNH tài khoản ERP (docs/connect-tai-khoan-erp.md).
 * Nhân viên công ty A mở link/QR/mã mời Connect của công ty B khi đang đăng nhập ERP A → vào chat của B ngay, không tạo tài khoản khách mới, không đăng xuất ERP.
 * Máy chủ nối người dùng ERP với một danh tính khách (DB nền tảng, `connect_identity_erp_links`, platform 0043) và dựng phiên khách của B ở máy chủ; client KHÔNG BAO GIỜ
 * cầm thẻ của B. Mọi route dùng thẻ NHÂN VIÊN (cookie `ep_access` + `x-csrf-token` khi ghi, hoặc `Authorization: Bearer <JWT nhân viên>` cho app).
 */
export const CONNECT_PARTNER_API_ROOT = '/api/platform/v1/connect/partner';

/** Trang ERP nhận lời mời bằng tài khoản ERP: `<ERP>/connect/nhan-loi-moi#<mã-dn>/<moi|chung|nhom>/<mã>[/qr]` (phần `#` không gửi lên máy chủ). */
export const CONNECT_PARTNER_ACCEPT_PATH = '/connect/nhan-loi-moi';

/** Loại đường dẫn mời ở cổng khách: link cá nhân/đồng nghiệp (`moi`), link/QR chung của công ty (`chung`), link nhóm (`nhom`). */
export type ConnectInvitePathKind = 'moi' | 'chung' | 'nhom';
export type ConnectPartnerVia = 'link' | 'qr' | 'code';

export const CONNECT_PARTNER_ERRORS = {
  /** Lời mời là của chính công ty mình (nhân viên không làm khách của chính công ty mình). */
  ownCompany: 'own_company',
  /** Lời mời của vùng Cá nhân (bạn bè, nhóm cá nhân): không dùng được bằng tài khoản ERP. */
  personalInvite: 'personal_invite',
  /** DB nền tảng chưa chạy platform 0043. */
  notReady: 'partner_not_ready',
  /** Gộp tài khoản SĐT: cả hai tài khoản đều đã là khách của cùng một doanh nghiệp (kèm `conflicts`). */
  mergeConflict: 'merge_conflict',
  /** Gộp tài khoản SĐT: tài khoản SĐT đã gắn với một tài khoản ERP khác. */
  mergeLinked: 'merge_linked',
  /** Gộp tài khoản SĐT: dữ liệu không gộp tự động được (vd. danh tính ERP có vùng Cá nhân). */
  mergeUnsupported: 'merge_unsupported',
  /**
   * Gộp tài khoản SĐT: sai số/mật khẩu, tài khoản bị khoá tạm hay không tồn tại (một lỗi chung). Trả 400 (không phải 401) để client ERP không hiểu nhầm là phiên
   * NHÂN VIÊN hết hạn (401 làm trình duyệt làm mới phiên rồi gửi lại).
   */
  mergeLoginFailed: 'merge_login_failed',
} as const;

/**
 * GỘP TÀI KHOẢN KHÁCH BẰNG SĐT vào tài khoản ERP (`POST partner/merge-preview`, `POST partner/merge`): người dùng ERP chứng minh mình là chủ tài khoản SĐT bằng số +
 * mật khẩu (cùng giới hạn, khoá tạm như đăng nhập; sai thì lỗi chung 400 `merge_login_failed`; không cấp phiên khách nào), máy chủ nối tài khoản SĐT vào liên kết ERP của mình. Doanh nghiệp và hội thoại cũ
 * của hai bên giữ nguyên; tài khoản SĐT vẫn đăng nhập bằng SĐT như cũ.
 */
export interface PartnerMergeBody {
  readonly phone: string;
  readonly password: string;
}

/** Một doanh nghiệp của tài khoản SĐT. `ownCompany`: công ty của chính mình (không hiện trong ERP, vẫn vào bằng SĐT). */
export interface PartnerMergeCompany {
  readonly tenantCode: string;
  readonly tenantName: string;
  readonly ownCompany: boolean;
}

/**
 * `ready`: gộp được; `already`: đã gộp (gọi `merge` lại không đổi gì); `conflict`: cả hai đều là khách của doanh nghiệp trong `conflicts`;
 * `linked`: tài khoản SĐT đã gắn với tài khoản ERP khác; `unsupported`: không gộp tự động được.
 */
export type PartnerMergeStatus = 'ready' | 'already' | 'conflict' | 'linked' | 'unsupported';

/** POST `partner/merge-preview` → xem trước (chỉ trả khi đúng số + mật khẩu). */
export interface PartnerMergePreview {
  readonly status: PartnerMergeStatus;
  readonly phoneMasked: string;
  readonly displayName: string;
  /** Doanh nghiệp đang hoạt động của tài khoản SĐT (sau khi gộp mở được bằng ERP, trừ `ownCompany`). */
  readonly companies: readonly PartnerMergeCompany[];
  readonly conflicts: readonly PartnerMergeCompany[];
}

/** POST `partner/merge` → đã gộp. `movedTenants`: số doanh nghiệp của tài khoản ERP chuyển sang tài khoản gộp. */
export interface PartnerMergeResponse {
  readonly already: boolean;
  readonly movedTenants: number;
  readonly companies: readonly PartnerMergeCompany[];
}

/** POST `partner/join`. `tenantCode` có thể bỏ trống khi `invitationCode` là mã gõ tay (ABC-7K2Q): máy chủ tự tra doanh nghiệp. */
export interface PartnerJoinBody {
  readonly tenantCode?: string;
  readonly invitationCode: string;
  readonly via?: ConnectPartnerVia;
}

/**
 * Kết quả vào doanh nghiệp. `conversationId`: hội thoại mở ngay (1-1 với doanh nghiệp, hoặc nhóm của link nhóm). `pending`: phải chờ duyệt
 * (`pendingKind` `colleague` = lời mời đồng nghiệp bật duyệt, chưa có hội thoại; `group` = link nhóm cần duyệt, đã có 1-1 ở `directConversationId`).
 */
export interface PartnerJoinResponse {
  readonly tenantCode: string;
  readonly tenantName: string;
  readonly conversationId: string | null;
  readonly directConversationId: string | null;
  readonly pending: boolean;
  readonly pendingKind: 'colleague' | 'group' | null;
  /** Mã tài khoản khách của mình ở doanh nghiệp đó (cùng không gian với `senderId`/`people.id` trong DTO chat). */
  readonly customerId: string;
  /** Lần đầu nối (vừa tạo tài khoản khách ở doanh nghiệp này). */
  readonly created: boolean;
}

/** GET `partner/preview?tenantCode=&invitationCode=`: trang nhận lời mời hiện "Tham gia <doanh nghiệp>?" trước khi bấm. */
export interface PartnerInvitePreview {
  readonly tenantCode: string;
  readonly tenantName: string;
  /** null = lời mời hết hạn/đã dùng (vẫn vào lại được nếu đã là khách: `member`). */
  readonly invitation: { readonly kind: 'tenant' | 'group' | 'colleague'; readonly label: string; readonly inviterName: string | null; readonly requireApproval: boolean } | null;
  /** Đã là khách của doanh nghiệp này bằng tài khoản ERP. */
  readonly member: boolean;
  /** Tên sẽ hiện với doanh nghiệp (tên ERP của mình). */
  readonly displayName: string;
}

/* ------------------------- Mời đồng nghiệp ERP vào nhóm của doanh nghiệp mình đang là khách ------------------------- */

/**
 * Người dùng ERP công ty A đang là khách của doanh nghiệp B (cầu nối) CHỌN đồng nghiệp trong danh bạ ERP của A để mời vào một NHÓM của B. Máy chủ tạo một link nhóm có
 * truy vết (đúng luật link nhóm: trưởng/phó nhóm luôn được; thành viên thường khi nhóm bật `membersInvite` và người vào LUÔN phải chờ trưởng/phó duyệt) rồi báo chuông
 * từng người được mời ở ERP A (`connect.staff.notice` kind `partner_group_invite`, mở `/connect/nhan-loi-moi#<mã B>/nhom/<mã>`). Người được mời tự bấm nhận bằng tài
 * khoản ERP của mình như mọi lời mời. Hai route RIÊNG của cầu nối (thẻ nhân viên A, CSRF khi ghi).
 */
export const PARTNER_GROUP_INVITE_MAX = 20;
/** Hạn của link nhóm dùng cho lời mời đồng nghiệp ERP (giờ). */
export const PARTNER_GROUP_INVITE_HOURS = 24 * 7;

/** `available`: mời được; `invited`: đã được mời, lời mời còn hạn; `pending`: đã nhận lời mời, chờ trưởng/phó nhóm duyệt; `member`: đã trong nhóm. */
export type PartnerColleagueStatus = 'available' | 'invited' | 'pending' | 'member';

export interface PartnerColleagueOption {
  readonly userId: string;
  readonly displayName: string;
  readonly jobTitle: string | null;
  readonly unitName: string | null;
  readonly status: PartnerColleagueStatus;
}

/** GET `partner/group-invite-options?tenantCode=&conversationId=`: đồng nghiệp đang hoạt động trong công ty của mình (trừ chính mình), kèm trạng thái với nhóm. */
export interface PartnerGroupInviteOptions {
  /** Mình được mời người vào nhóm này (trưởng/phó, hoặc nhóm bật cho thành viên mời). Không được thì `colleagues` rỗng. */
  readonly canInvite: boolean;
  /** Người được mời phải chờ trưởng/phó nhóm duyệt (mình là thành viên thường). */
  readonly requireApproval: boolean;
  readonly groupTitle: string;
  /** Doanh nghiệp B (chủ nhóm). */
  readonly tenantName: string;
  /** Công ty của chính mình (danh bạ đồng nghiệp). */
  readonly companyName: string;
  readonly colleagues: readonly PartnerColleagueOption[];
}

/** POST `partner/group-invite`. `userIds`: người dùng ERP của công ty mình, 1..`PARTNER_GROUP_INVITE_MAX`. */
export interface PartnerGroupInviteBody {
  readonly tenantCode: string;
  readonly conversationId: string;
  readonly userIds: readonly string[];
}

/** `invited`: số người đã gửi lời mời; `skipped`: người đã trong nhóm / đang chờ duyệt / không còn hoạt động (bỏ qua). */
export interface PartnerGroupInviteResponse {
  readonly invited: number;
  readonly skipped: number;
  readonly requireApproval: boolean;
  readonly expiresAt: string | null;
}

/** Link thông báo mời nhóm gửi người được mời: trang nhận lời mời của ERP. */
export function partnerGroupInviteLink(tenantCode: string, invitationCode: string): string {
  return `${CONNECT_PARTNER_ACCEPT_PATH}${partnerAcceptHash(tenantCode, 'nhom', invitationCode)}`;
}

/** Một doanh nghiệp mình đang là khách (bằng tài khoản ERP), trừ công ty của chính mình. */
export interface PartnerTenant {
  readonly tenantCode: string;
  readonly tenantName: string;
  readonly logoUrl: string | null;
  readonly unread: number;
  readonly customerId: string;
}

export interface PartnerTenantsResponse {
  readonly tenants: readonly PartnerTenant[];
}

/** Hội thoại của mình (phía KHÁCH) ở một doanh nghiệp khác: DTO khách (`ConnectConversationView`) + doanh nghiệp + mã khách của mình ở đó. */
export interface PartnerConversation extends ConnectConversationView {
  readonly tenantCode: string;
  readonly tenantName: string;
  readonly customerId: string;
}

/** GET `partner/conversations`: gộp mọi doanh nghiệp (tối đa `CONNECT_PARTNER_MAX_TENANTS`), mới nhất trước. */
export interface PartnerConversationsResponse {
  readonly items: readonly PartnerConversation[];
  readonly unreadTotal: number;
  readonly tenants: readonly PartnerTenant[];
}

export const CONNECT_PARTNER_MAX_TENANTS = 30;

/** Đường NỘI BỘ cho realtime-api: phòng `connect:customer:<tenantId>:<customerId>` mà socket nhân viên vào thêm. */
export interface PartnerRoom {
  readonly tenantId: string;
  readonly tenantCode: string;
  readonly customerId: string;
}

/**
 * Route của KHÁCH dùng được qua cầu nối `/api/platform/v1/connect/partner/<mã-dn>/<đường>` (cùng thân/phản hồi với `/api/connect/v1/<đường>`). Còn lại (đăng nhập,
 * tài khoản, danh tính, ghép máy, vùng Cá nhân, phiên, đơn hàng) trả 404. Gọi và vào phòng họp: realtime-api (`connectPartnerCallRestRoot`). Danh sách này là hợp đồng
 * với mobile.
 */
export const CONNECT_PARTNER_ROUTES: readonly RegExp[] = [
  /^chat(\/[A-Za-z0-9._~%-]+)*$/,
  /^me$/,
  /^me\/notifications$/,
  /^push\/config$/,
  /^devices(\/remove)?$/,
  /^colleague-invites(\/options|\/[0-9a-fA-F-]{36})?$/,
  /^colleague-requests(\/mine|\/[0-9a-fA-F-]{36}\/(approve|reject))?$/,
  /^colleagues$/,
  /^groups(\/new-options)?$/,
  // Họp online phía khách (cấu hình, danh sách, tạo, xem, huỷ) và thiết bị mặc định khi gọi. Vào phòng / gọi: realtime-api `connect-partner/<mã-dn>/calls`.
  /^meetings(\/config|\/[0-9a-fA-F-]{36}(\/cancel)?)?$/,
  /^me\/call-prefs$/,
];

/** Đường (sau `partner/<mã-dn>/`, không có `?`) có dùng được qua cầu nối không. */
export function partnerRouteAllowed(path: string): boolean {
  const clean = path.split('?')[0].replace(/^\/+|\/+$/g, '');
  if (!clean || clean.includes('..') || clean.includes('//')) return false;
  return CONNECT_PARTNER_ROUTES.some((pattern) => pattern.test(clean));
}

const TENANT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CODE = /^[A-Za-z0-9_-]{4,128}$/;
const KINDS: readonly ConnectInvitePathKind[] = ['moi', 'chung', 'nhom'];

export interface ParsedConnectInvite {
  readonly tenantCode: string;
  readonly kind: ConnectInvitePathKind;
  readonly invitationCode: string;
  readonly via: ConnectPartnerVia;
}

/** `#<mã-dn>/<moi|chung|nhom>/<mã>[/qr|/code]` cho trang ERP nhận lời mời. */
export function partnerAcceptHash(tenantCode: string, kind: ConnectInvitePathKind, invitationCode: string, via: ConnectPartnerVia = 'link'): string {
  return `#${encodeURIComponent(tenantCode)}/${kind}/${encodeURIComponent(invitationCode)}${via === 'link' ? '' : `/${via}`}`;
}

/** Đọc phần `#` của trang nhận lời mời; sai dạng thì null. */
export function parsePartnerAcceptHash(hash: string): ParsedConnectInvite | null {
  const parts = hash.replace(/^#/, '').split('/').map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return '';
    }
  });
  if (parts.length < 3 || parts.length > 4) return null;
  const [tenantCode, kind, invitationCode, via] = parts;
  if (!TENANT.test(tenantCode) || tenantCode.length > 63 || !KINDS.includes(kind as ConnectInvitePathKind) || !CODE.test(invitationCode)) return null;
  if (via !== undefined && via !== 'qr' && via !== 'code' && via !== 'link') return null;
  return { tenantCode, kind: kind as ConnectInvitePathKind, invitationCode, via: (via as ConnectPartnerVia | undefined) ?? 'link' };
}

/**
 * Ô "Dán link / nhập mã" ở tab Khách hàng: nhận link mời của cổng khách (`https://connect…/<mã-dn>/<moi|chung|nhom>/<mã>[?v=qr]`), đường tương đối
 * `<mã-dn>/moi/<mã>`, hoặc mã gõ tay (ABC-7K2Q → `{ code }`, máy chủ tự tra doanh nghiệp). Sai dạng thì null.
 */
export function parseConnectInviteInput(input: string): ParsedConnectInvite | { readonly code: string } | null {
  const text = input.trim();
  if (!text) return null;
  const short = text.length <= 9 ? normalizeInviteShortCode(text) : null;
  if (short) return { code: short };
  let path = text;
  let via: ConnectPartnerVia = 'link';
  try {
    if (/^https?:\/\//i.test(text)) {
      const url = new URL(text);
      path = url.pathname;
      if (url.searchParams.get('v') === 'qr') via = 'qr';
    }
  } catch {
    return null;
  }
  const parts = path.split('?')[0].replace(/^\/+|\/+$/g, '').split('/');
  if (parts.length !== 3) return null;
  const parsed = parsePartnerAcceptHash(`#${parts[0].toLowerCase()}/${parts[1]}/${parts[2]}`);
  return parsed ? { ...parsed, via } : null;
}

/** Mã mục của hội thoại khách-ở-doanh-nghiệp-khác trong danh sách chat của ERP (`p~<mã-dn>~<id>`), để không trùng hội thoại khách của chính công ty mình. */
export function partnerItemId(tenantCode: string, conversationId: string): string {
  return `p~${tenantCode}~${conversationId}`;
}

export function parsePartnerItemId(id: string): { readonly tenantCode: string; readonly conversationId: string } | null {
  const match = /^p~([a-z0-9]+(?:-[a-z0-9]+)*)~([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(id);
  return match ? { tenantCode: match[1].toLowerCase(), conversationId: match[2].toLowerCase() } : null;
}
