/**
 * Đợt "Connect theo mẫu khách hàng" — phần W3: KHÁCH mời đồng nghiệp, khách tạo nhóm, cây người mời (lưu vết), sự kiện trong nhóm (mẫu màn 5, 6, 20–24).
 * Cùng một hợp đồng cho web (cổng khách + màn nhân viên) và app; nhóm CÁ NHÂN (phần W7) dùng lại các kiểu cây người mời / sự kiện / link nhóm ở đây.
 *
 * Đường dẫn (khách: `/api/connect/v1/...`, thẻ doanh nghiệp `cx1`; nhân viên: `/api/platform/v1/connect/...`; các route `chat/conversations/:id/...` có ở CẢ HAI phía, cùng hậu tố):
 *  - Mời đồng nghiệp (khách): `GET colleague-invites/options`, `GET|POST colleague-invites`, `DELETE colleague-invites/:id`.
 *  - Duyệt đồng nghiệp: khách `GET colleague-requests`, `GET colleague-requests/mine`, `POST colleague-requests/:id/approve|reject`;
 *    nhân viên `GET colleague-requests?customerId=`, `POST colleague-requests/:id/approve|reject`, `GET customers/:id/invite-trace`.
 *  - Danh bạ đồng nghiệp (khách): `GET colleagues`.
 *  - Nhóm do khách tạo: `GET groups/new-options`, `POST groups`.
 *  - Nhóm (hai phía): `GET|PATCH chat/conversations/:id/group-meta`, `GET|POST chat/conversations/:id/invite-links`, `DELETE chat/conversations/:id/invite-links/:linkId`,
 *    `GET chat/conversations/:id/member-tree`, `POST chat/conversations/:id/members/remove`, `POST chat/conversations/:id/members/:memberId/report`,
 *    `GET|POST chat/conversations/:id/events`, `GET|PATCH|DELETE chat/conversations/:id/events/:eventId`, `PUT .../events/:eventId/rsvp`, `PUT .../events/:eventId/contribution`.
 *  - Xem trước lời mời nhóm (công khai, màn 21): `GET invite-preview/:tenantCode?invitation=`.
 *  - Cấu hình (nhân viên quản trị): `GET|PUT invite-group-settings`.
 */
import type { ConnectInviteTrace } from './connect-account.js';
import type { ConnectPortalPermission } from './connect-portal.js';

/* ------------------------------------ Cấu hình theo công ty ------------------------------------ */

/**
 * Cấu hình phần mời/nhóm/sự kiện của một doanh nghiệp (Cài đặt Khách hàng, chỉ quản trị). Mặc định chạy được ngay; mọi hạn/giới hạn đổi được ở đây, không cứng trong code.
 * Lưu ở `connect_schema.settings.invite_group_settings` (jsonb, migration core 0075).
 */
export interface ConnectInviteGroupSettings {
  /** "Cho khách mời đồng nghiệp" (màn 5). */
  readonly customerColleagueInvite: boolean;
  /** "Cho khách tạo nhóm" (màn 6). */
  readonly customerCreateGroups: boolean;
  /** Hạn mặc định của link mời đồng nghiệp (giờ) — mẫu "Hết hạn: 24 giờ". */
  readonly colleagueInviteDefaultHours: number;
  /** Hạn dài nhất khách được chọn (giờ). */
  readonly colleagueInviteMaxHours: number;
  /** Số lượt dùng lớn nhất của một link mời đồng nghiệp. */
  readonly colleagueInviteMaxUses: number;
  /** "Duyệt trước khi vào" bật sẵn khi khách tạo link mời đồng nghiệp. */
  readonly colleagueApprovalDefault: boolean;
  /** Bắt buộc duyệt (khách không tắt được). */
  readonly colleagueApprovalRequired: boolean;
  /** Link mời vào NHÓM: hạn mặc định (giờ, mẫu "7 ngày") và số lượt mặc định/tối đa (mẫu "50"). */
  readonly groupLinkDefaultHours: number;
  readonly groupLinkDefaultUses: number;
  readonly groupLinkMaxUses: number;
  /** Số thành viên tối đa của nhóm do KHÁCH tạo. */
  readonly customerGroupMaxMembers: number;
  /** Sự kiện trong nhóm (màn 22–23). */
  readonly groupEvents: boolean;
  /** Khách tạo nhóm thấy NGƯỜI PHỤ TRÁCH của mình trong "Phía <DN>" (kể cả khi người đó chưa nhắn) và dùng được "Thêm người". Mặc định bật. */
  readonly customerSeesOwner: boolean;
  /** "Danh bạ hiển thị cho khách": phòng ban (cả nhánh) và người cụ thể khách tìm và thêm được vào nhóm (kèm chức danh, phòng ban). Mặc định rỗng. */
  readonly customerDirectory: ConnectCustomerDirectorySetting;
}

/** Danh bạ hiển thị cho khách (đơn vị = `organization_nodes` loại `unit`, cả nhánh dưới; người = `core_schema.users`). */
export interface ConnectCustomerDirectorySetting {
  readonly unitIds: readonly string[];
  readonly userIds: readonly string[];
}

export const CONNECT_CUSTOMER_DIRECTORY_MAX = 200;

export const CONNECT_DEFAULT_INVITE_GROUP_SETTINGS: ConnectInviteGroupSettings = {
  customerColleagueInvite: true,
  customerCreateGroups: true,
  colleagueInviteDefaultHours: 24,
  colleagueInviteMaxHours: 24 * 30,
  colleagueInviteMaxUses: 50,
  colleagueApprovalDefault: true,
  colleagueApprovalRequired: false,
  groupLinkDefaultHours: 24 * 7,
  groupLinkDefaultUses: 50,
  groupLinkMaxUses: 500,
  customerGroupMaxMembers: 100,
  groupEvents: true,
  customerSeesOwner: true,
  customerDirectory: { unitIds: [], userIds: [] },
};

const UUID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidList = (value: unknown, fallback: readonly string[]): readonly string[] =>
  Array.isArray(value) ? [...new Set(value.filter((x): x is string => typeof x === 'string' && UUID_TEXT.test(x)).map((x) => x.toLowerCase()))].slice(0, CONNECT_CUSTOMER_DIRECTORY_MAX) : fallback;

function directoryOf(value: unknown, base: ConnectCustomerDirectorySetting): ConnectCustomerDirectorySetting {
  const raw = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  return { unitIds: uuidList(raw.unitIds, base.unitIds), userIds: uuidList(raw.userIds, base.userIds) };
}

const clampInt = (value: unknown, min: number, max: number, fallback: number): number => {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : fallback;
};
const bool = (value: unknown, fallback: boolean): boolean => (typeof value === 'boolean' ? value : fallback);

/** Ghép cấu hình đã lưu (hoặc phần thay đổi) lên mặc định/cấu hình hiện tại, kẹp mọi số vào khoảng hợp lệ. Bỏ khoá lạ. */
export function normalizeInviteGroupSettings(input: unknown, base: ConnectInviteGroupSettings = CONNECT_DEFAULT_INVITE_GROUP_SETTINGS): ConnectInviteGroupSettings {
  const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const maxHours = clampInt(raw.colleagueInviteMaxHours, 1, 24 * 365, base.colleagueInviteMaxHours);
  const groupMaxUses = clampInt(raw.groupLinkMaxUses, 1, 100_000, base.groupLinkMaxUses);
  return {
    customerColleagueInvite: bool(raw.customerColleagueInvite, base.customerColleagueInvite),
    customerCreateGroups: bool(raw.customerCreateGroups, base.customerCreateGroups),
    colleagueInviteMaxHours: maxHours,
    colleagueInviteDefaultHours: Math.min(clampInt(raw.colleagueInviteDefaultHours, 1, 24 * 365, base.colleagueInviteDefaultHours), maxHours),
    colleagueInviteMaxUses: clampInt(raw.colleagueInviteMaxUses, 1, 100_000, base.colleagueInviteMaxUses),
    colleagueApprovalDefault: bool(raw.colleagueApprovalDefault, base.colleagueApprovalDefault),
    colleagueApprovalRequired: bool(raw.colleagueApprovalRequired, base.colleagueApprovalRequired),
    groupLinkDefaultHours: clampInt(raw.groupLinkDefaultHours, 1, 24 * 365, base.groupLinkDefaultHours),
    groupLinkMaxUses: groupMaxUses,
    groupLinkDefaultUses: Math.min(clampInt(raw.groupLinkDefaultUses, 1, 100_000, base.groupLinkDefaultUses), groupMaxUses),
    customerGroupMaxMembers: clampInt(raw.customerGroupMaxMembers, 2, 1000, base.customerGroupMaxMembers),
    groupEvents: bool(raw.groupEvents, base.groupEvents),
    customerSeesOwner: bool(raw.customerSeesOwner, base.customerSeesOwner ?? true),
    customerDirectory: directoryOf(raw.customerDirectory, base.customerDirectory ?? { unitIds: [], userIds: [] }),
  };
}

/** Lựa chọn "Hết hạn" ở màn 5/20 (giờ). Giao diện chỉ hiện mục ≤ hạn tối đa của công ty. */
export const CONNECT_INVITE_EXPIRY_OPTIONS: ReadonlyArray<{ readonly hours: number; readonly label: string }> = [
  { hours: 24, label: '24 giờ' },
  { hours: 72, label: '3 ngày' },
  { hours: 168, label: '7 ngày' },
  { hours: 720, label: '30 ngày' },
];

/** Lựa chọn "Số lượt" (màn 20). Giao diện chỉ hiện mục ≤ số lượt tối đa của công ty. */
export const CONNECT_INVITE_USES_OPTIONS: readonly number[] = [1, 5, 10, 20, 50, 100, 200, 500];

/* ------------------------------------ Lưu vết người mời ------------------------------------ */

/** Lối vào: QR, link, mã gõ tay, được thêm thẳng (nhân viên hoặc thành viên thêm). Cùng ý nghĩa với `ConnectInviteTrace.via`. */
export type ConnectInviteVia = NonNullable<ConnectInviteTrace['via']>;
export const CONNECT_INVITE_VIA_LABELS: Readonly<Record<ConnectInviteVia, string>> = {
  qr: 'Qua QR',
  link: 'Qua link',
  code: 'Qua mã mời',
  staff_added: 'Được thêm',
  added: 'Được thêm',
};

/** Người mời (khách, nhân viên, hoặc QR công ty). Tên là tên hiện tại (khách: tên trong doanh nghiệp; nhân viên: họ tên). */
export interface ConnectInviterRef {
  readonly kind: 'staff' | 'customer' | 'company_link';
  readonly id: string | null;
  readonly name: string;
}

/** Chuẩn hoá `via` từ client (`?v=qr` trên link QR); lạ/thiếu = `link`. */
export function normalizeInviteVia(value: unknown): 'link' | 'qr' | 'code' {
  return value === 'qr' || value === 'code' ? value : 'link';
}

/* ------------------------------------ Màn 5: mời đồng nghiệp ------------------------------------ */

/** GET `colleague-invites/options` — dựng màn "Mời đồng nghiệp". `allowed = false` thì giao diện hiện `reason`, không hiện QR. */
export interface ColleagueInviteOptions {
  readonly allowed: boolean;
  readonly reason: string | null;
  /** Tên công ty của chính khách (CRM, "Minh Phát"); null khi chưa gắn CRM: giao diện ghi "đồng nghiệp của bạn". */
  readonly companyName: string | null;
  readonly tenantName: string;
  /** Quyền của chính người mời: chỉ cấp được tập con. */
  readonly myPermissions: readonly ConnectPortalPermission[];
  readonly expiryOptions: ReadonlyArray<{ readonly hours: number; readonly label: string }>;
  readonly defaultHours: number;
  readonly approvalDefault: boolean;
  readonly approvalRequired: boolean;
  readonly maxUses: number;
}

/** POST `colleague-invites`. `permissions` phải là tập con quyền của người mời (luôn có `chat`); sai thì 403. */
export interface CreateColleagueInviteBody {
  readonly permissions?: readonly ConnectPortalPermission[];
  readonly expiresInHours?: number;
  /** "Duyệt trước khi vào". Thiếu = mặc định của công ty; công ty bắt buộc thì luôn bật. */
  readonly requireApproval?: boolean;
  /** Số người tối đa dùng link; thiếu = 1 lần… tối đa theo cấu hình. */
  readonly maxUses?: number | null;
}

export interface ColleagueInviteView {
  readonly id: string;
  readonly codeHint: string;
  /** Mã ngắn gõ tay (phần W0 tự gán khi tạo lời mời); null khi máy chủ/CSDL chưa có. */
  readonly shortCode: string | null;
  readonly permissions: readonly ConnectPortalPermission[];
  readonly requireApproval: boolean;
  readonly expiresAt: string;
  readonly maxUses: number | null;
  readonly usedCount: number;
  readonly state: 'active' | 'expired' | 'revoked' | 'used_up';
  readonly createdAt: string;
}

/** Mã GỐC chỉ trả đúng một lần lúc tạo. `path` = `/<mã-dn>/moi/<mã>` (ghép origin của cổng khách); QR dùng `path + '?v=qr'`. */
export interface CreateColleagueInviteResponse {
  readonly invite: ColleagueInviteView;
  readonly code: string;
  readonly path: string;
  /** Câu mời soạn sẵn để chia sẻ (Zalo / Email). */
  readonly shareText: string;
}

/* ------------------------------------ Duyệt đồng nghiệp ------------------------------------ */

export interface ColleagueRequestView {
  readonly id: string;
  readonly accountId: string;
  readonly displayName: string;
  readonly invitedBy: ConnectInviterRef;
  readonly via: 'link' | 'qr' | 'code';
  readonly permissions: readonly ConnectPortalPermission[];
  readonly status: 'pending' | 'approved' | 'rejected';
  readonly createdAt: string;
  readonly decidedAt: string | null;
}

/** Phía nhân viên: thêm tên người phụ trách của người mời (chỉ nhân viên thấy). */
export interface StaffColleagueRequestView extends ColleagueRequestView {
  readonly inviterCustomerId: string | null;
  readonly ownerUserId: string | null;
  readonly ownerName: string | null;
}

/** GET `colleague-requests/mine` (người được mời): đang chờ duyệt hay không. */
export interface MyColleagueRequestStatus {
  readonly pending: boolean;
  readonly inviterName: string | null;
  readonly requestedAt: string | null;
}

/** Lưu vết vào doanh nghiệp của một khách (nhân viên xem ở cột thông tin): ai mời, lối vào, khi nào, và những người khách này đã mời. */
export interface StaffCustomerInviteTrace {
  readonly invitedBy: ConnectInviterRef | null;
  readonly via: ConnectInviteVia | null;
  readonly invitedAt: string | null;
  readonly invited: ReadonlyArray<{ readonly customerId: string; readonly displayName: string; readonly via: ConnectInviteVia | null; readonly joinedAt: string | null; readonly pending: boolean }>;
  readonly pendingRequests: readonly StaffColleagueRequestView[];
}

/* ------------------------------------ Danh bạ: đồng nghiệp ------------------------------------ */

/** Người cùng công ty của khách trong doanh nghiệp này (cùng khách hàng CRM, hoặc mình mời / người mời mình). KHÔNG có số điện thoại. */
export interface ConnectColleague {
  readonly id: string;
  readonly displayName: string;
  readonly relation: 'same_company' | 'invited_by_me' | 'invited_me';
  readonly joinedAt: string | null;
}

export interface ConnectColleaguesResponse {
  readonly companyName: string | null;
  readonly items: readonly ConnectColleague[];
  readonly canInvite: boolean;
}

/* ------------------------------------ Màn 6: nhóm do khách tạo ------------------------------------ */

/** GET `groups/new-options`: "Thành viên phía <doanh nghiệp>" (nhân viên khách đang trao đổi) và "Phía <công ty khách>" (đồng nghiệp). */
export interface CustomerGroupOptions {
  readonly allowed: boolean;
  readonly reason: string | null;
  readonly tenantName: string;
  readonly companyName: string | null;
  /** Nhân viên khách đang trao đổi cùng (đã nhắn với khách / cùng nhóm). */
  readonly staff: ReadonlyArray<{ readonly id: string; readonly displayName: string }>;
  readonly colleagues: readonly ConnectColleague[];
  readonly maxMembers: number;
  readonly canInvite: boolean;
  /** Người phụ trách của khách (công ty bật `customerSeesOwner`); null = không có / không hiện. Máy chủ cũ: vắng. */
  readonly owner?: ConnectDirectoryPerson | null;
  /** Danh bạ hiển thị cho khách (theo cài đặt công ty), đã bỏ người trùng `staff`/`owner`. Máy chủ cũ: vắng. */
  readonly directory?: readonly ConnectDirectoryPerson[];
  /**
   * Có nút "Thêm người": có người phụ trách (công ty cho khách thấy) thì người đó vào nhóm và nhận yêu cầu; không có người phụ trách hoặc công ty ẩn người phụ trách thì
   * yêu cầu tới những người giữ quyền Hộp thư chung (`connect.inbox.shared`), người đầu tiên bấm "Nhận" vào nhóm.
   */
  readonly canAskOwner?: boolean;
  /** Ai nhận yêu cầu "Thêm người": `owner` người phụ trách, `inbox` Hộp thư chung. Máy chủ cũ: vắng (= `owner`). */
  readonly askVia?: 'owner' | 'inbox';
}

/** Một nhân viên khách thấy được khi tạo nhóm: tên, chức danh, phòng ban (không email, không số điện thoại). */
export interface ConnectDirectoryPerson {
  readonly id: string;
  readonly displayName: string;
  readonly jobTitle: string | null;
  readonly unitName: string | null;
}

/** GET `invite-group-settings/directory-options` (chỉ quản trị): phòng ban và nhân viên để chọn "Danh bạ hiển thị cho khách". */
export interface ConnectDirectoryOptions {
  readonly units: ReadonlyArray<{ readonly id: string; readonly name: string; readonly parentId: string | null }>;
  readonly people: readonly ConnectDirectoryPerson[];
}

/** POST `groups` (khách). `crmOrderId`: đơn hàng của CHÍNH công ty khách (máy chủ kiểm); chọn bằng `CustomerOrderPicker` (phần W4). */
export interface CreateCustomerGroupBody {
  readonly title: string;
  readonly crmOrderId?: string | null;
  readonly staffIds?: readonly string[];
  readonly colleagueIds?: readonly string[];
  /** "ẩn lịch sử cũ với người mới". */
  readonly hideHistoryForNew?: boolean;
  /** "lưu trữ khi đóng đơn" (chỉ khi gắn đơn). */
  readonly archiveOnOrderClose?: boolean;
  /** "Thêm người": thêm người phụ trách của khách vào nhóm và báo người đó tự thêm người phù hợp; không có người phụ trách thì báo Hộp thư chung (cần `canAskOwner`). */
  readonly askOwner?: boolean;
}

/* ------------------------------------ Nhóm: thông tin thêm, link, cây ------------------------------------ */

/** GET `chat/conversations/:id/group-meta`. */
export interface ConnectGroupMeta {
  readonly hideHistoryForNew: boolean;
  readonly archiveOnOrderClose: boolean;
  /** Đã lưu trữ (đơn đã đóng): chỉ còn xem lại, như nhóm đã giải tán. */
  readonly archivedAt: string | null;
  readonly linkedOrder: { readonly id: string; readonly code: string | null } | null;
  readonly founder: ConnectInviterRef | null;
  /** Thành viên thường được tạo link mời (`group_settings.membersInvite`; mặc định chỉ trưởng/phó). */
  readonly membersInvite: boolean;
  /** Người xem tạo được link mời. */
  readonly canInvite: boolean;
  readonly canManage: boolean;
}

/** PATCH `chat/conversations/:id/group-meta` (trưởng/phó nhóm). */
export interface UpdateConnectGroupMetaBody {
  readonly hideHistoryForNew?: boolean;
  readonly archiveOnOrderClose?: boolean;
  readonly membersInvite?: boolean;
}

/** Link/QR mời vào nhóm (màn 20): ai tạo (truy vết), hạn, số lượt, có duyệt không. */
export interface GroupInviteLinkView {
  readonly id: string;
  readonly codeHint: string;
  readonly shortCode: string | null;
  readonly createdBy: ConnectInviterRef;
  readonly expiresAt: string;
  readonly maxUses: number | null;
  readonly usedCount: number;
  readonly requireApproval: boolean;
  readonly state: 'active' | 'expired' | 'revoked' | 'used_up';
  readonly createdAt: string;
}

/** POST `chat/conversations/:id/invite-links` — "Thu hồi / tạo mã mới bất kỳ lúc nào". Thành viên thường (khi nhóm cho phép) luôn bị bắt duyệt. */
export interface CreateGroupInviteLinkBody {
  readonly expiresInHours?: number;
  readonly maxUses?: number | null;
  /** "Admin duyệt trước khi vào". */
  readonly requireApproval?: boolean;
  /** Thu hồi các link còn hiệu lực do chính mình tạo trước khi tạo mới ("tạo mã mới"). */
  readonly replaceMine?: boolean;
}

export interface CreateGroupInviteLinkResponse {
  readonly link: GroupInviteLinkView;
  readonly code: string;
  /** `/<mã-dn>/nhom/<mã>`; QR dùng `path + '?v=qr'`. */
  readonly path: string;
  readonly shareText: string;
}

/** Một thành viên trong "Thành viên & cây người mời" (màn 24). */
export interface ConnectTreeMember {
  readonly id: string;
  readonly type: 'staff' | 'customer';
  readonly displayName: string;
  /** owner = "Admin", deputy = "Quản trị". */
  readonly role: 'owner' | 'deputy' | 'member';
  readonly founder: boolean;
  readonly invitedBy: ConnectInviterRef | null;
  readonly via: ConnectInviteVia | null;
  readonly joinedAt: string | null;
  /** Số người (đang trong nhóm) do người này mời — "mời thêm 6 người". */
  readonly invitedCount: number;
}

export interface ConnectTreePending {
  readonly customerId: string;
  readonly displayName: string;
  readonly invitedBy: ConnectInviterRef | null;
  readonly via: ConnectInviteVia | null;
  readonly requestedAt: string;
}

/** GET `chat/conversations/:id/member-tree`. Nhóm theo người mời: "Do Hùng mời (14)". Chờ duyệt chỉ trưởng/phó thấy. */
export interface ConnectMemberTree {
  readonly total: number;
  readonly founder: ConnectTreeMember | null;
  readonly groups: ReadonlyArray<{ readonly inviter: ConnectInviterRef; readonly members: readonly ConnectTreeMember[] }>;
  /** Thành viên không rõ người mời (vào trước khi có lưu vết, hoặc người mời đã rời). */
  readonly others: readonly ConnectTreeMember[];
  readonly pending: readonly ConnectTreePending[];
  readonly canManage: boolean;
}

/** POST `chat/conversations/:id/members/remove`. `includeBranch`: "gỡ cả nhánh người họ mời" (đệ quy). Khách quản trị chỉ gỡ được khách. */
export interface RemoveGroupMemberBody {
  readonly memberType: 'staff' | 'customer';
  readonly memberId: string;
  readonly includeBranch?: boolean;
}

export interface RemoveGroupMemberResponse {
  readonly removed: ReadonlyArray<{ readonly type: 'staff' | 'customer'; readonly id: string }>;
}

/** POST `chat/conversations/:id/members/:memberId/report` — "Báo cáo spam" truy ngược người mời; nhân viên được báo. */
export interface ReportGroupMemberBody {
  readonly memberType?: 'staff' | 'customer';
  readonly reason?: string;
}

export interface ReportGroupMemberResponse {
  readonly reportId: string;
  /** Chuỗi người mời từ người bị báo cáo ngược lên (gần nhất trước). */
  readonly inviterChain: readonly ConnectInviterRef[];
}

/** Một báo cáo (nhân viên xem: GET `chat/conversations/:id/member-reports`). */
export interface ConnectMemberReportView {
  readonly id: string;
  readonly reported: ConnectInviterRef;
  readonly reporter: ConnectInviterRef;
  readonly reason: string;
  readonly inviterChain: readonly ConnectInviterRef[];
  readonly createdAt: string;
}

/** Màn 21: người được mời xem lời mời nhóm (công khai, giới hạn theo IP). Không lộ danh sách thành viên. */
export interface ConnectGroupInvitePreview {
  readonly tenantCode: string;
  readonly tenantName: string;
  readonly groupTitle: string;
  readonly memberCount: number;
  readonly hasAvatar: boolean;
  readonly inviterName: string | null;
  /** "Quản trị viên nhóm" khi người tạo link là trưởng/phó nhóm. */
  readonly inviterRoleLabel: string | null;
  readonly code: string;
  readonly requireApproval: boolean;
}

/* ------------------------------------ Màn 22–23: sự kiện ------------------------------------ */

export const CONNECT_GROUP_EVENT_TYPES = ['birthday', 'meetup', 'party', 'travel', 'other'] as const;
export type ConnectGroupEventType = (typeof CONNECT_GROUP_EVENT_TYPES)[number];
export const CONNECT_GROUP_EVENT_TYPE_LABELS: Readonly<Record<ConnectGroupEventType, { readonly icon: string; readonly label: string }>> = {
  birthday: { icon: 'cake', label: 'Sinh nhật' },
  meetup: { icon: 'handshake', label: 'Gặp mặt' },
  party: { icon: 'utensils', label: 'Tiệc' },
  travel: { icon: 'plane', label: 'Du lịch' },
  other: { icon: 'calendar', label: 'Khác' },
};

/** Lựa chọn nhắc (phút trước giờ sự kiện). */
export const CONNECT_EVENT_REMINDER_PRESETS: ReadonlyArray<{ readonly key: string; readonly label: string; readonly minutes: readonly number[] }> = [
  { key: '1d1h', label: 'trước 1 ngày & 1 giờ', minutes: [1440, 60] },
  { key: '1d', label: 'trước 1 ngày', minutes: [1440] },
  { key: '3d', label: 'trước 3 ngày', minutes: [4320] },
  { key: '1h', label: 'trước 1 giờ', minutes: [60] },
];
export const CONNECT_EVENT_MAX_REMINDERS = 4;
/** Nhắc xa nhất: 30 ngày. */
export const CONNECT_EVENT_MAX_REMINDER_MINUTES = 30 * 24 * 60;

export type ConnectRsvp = 'yes' | 'maybe' | 'no';
export const CONNECT_RSVP_LABELS: Readonly<Record<ConnectRsvp, { readonly icon: string; readonly label: string }>> = {
  yes: { icon: 'thumbs-up', label: 'Tham gia' },
  maybe: { icon: 'help-circle', label: 'Có thể' },
  no: { icon: 'thumbs-down', label: 'Không' },
};

/** POST/PATCH `chat/conversations/:id/events[/:eventId]`. `date` = `YYYY-MM-DD` (giờ Việt Nam); `timeLabel` tự do, vd. "Buổi sáng – 08:30". */
export interface SaveGroupEventBody {
  readonly type?: ConnectGroupEventType;
  readonly title?: string;
  readonly date?: string;
  readonly timeLabel?: string | null;
  readonly place?: string | null;
  readonly repeatYearly?: boolean;
  readonly rsvpEnabled?: boolean;
  /** Phút trước giờ sự kiện (vd. [1440, 60]); rỗng = không nhắc. */
  readonly reminderMinutes?: readonly number[];
  /** "Gom quỹ / chia tiền": chỉ ĐÁNH DẤU ai đã góp, KHÔNG xử lý tiền. */
  readonly contributionEnabled?: boolean;
  readonly contributionNote?: string | null;
}

export interface ConnectGroupEventView {
  readonly id: string;
  readonly conversationId: string;
  readonly type: ConnectGroupEventType;
  readonly icon: string;
  readonly title: string;
  /** `YYYY-MM-DD` của lần đầu. */
  readonly date: string;
  readonly timeLabel: string | null;
  /** Giờ bắt đầu lần đầu (ISO). */
  readonly startsAt: string;
  /** Lần diễn ra kế tiếp (lặp hàng năm thì là năm tới khi đã qua); null khi đã qua và không lặp. */
  readonly nextAt: string | null;
  readonly place: string | null;
  readonly repeatYearly: boolean;
  readonly rsvpEnabled: boolean;
  readonly reminderMinutes: readonly number[];
  /** "Nhắc trước 1 ngày", "nhắc trước 3 ngày"... */
  readonly reminderLabel: string | null;
  readonly contributionEnabled: boolean;
  readonly contributionNote: string | null;
  readonly rsvp: { readonly yes: number; readonly maybe: number; readonly no: number; readonly mine: ConnectRsvp | null };
  /** "🎁 Gom quà: 12/32 đã góp": `count` người đã đánh dấu góp / `total` thành viên. */
  readonly contribution: { readonly count: number; readonly total: number; readonly mine: boolean };
  readonly createdBy: ConnectInviterRef;
  readonly createdAt: string;
  readonly cancelledAt: string | null;
  readonly canEdit: boolean;
}

/** Tin hệ thống thẻ sự kiện trong chat: `systemEvent = { type: 'group.event', eventId }`; giao diện vẽ `GroupEventCard`, bản cũ hiện `body`. */
export const CONNECT_GROUP_EVENT_SYSTEM_EVENT = 'group.event';
/** Tin hệ thống nhóm đã lưu trữ do đóng đơn: `{ type: 'group.archived', orderId }`. */
export const CONNECT_GROUP_ARCHIVED_SYSTEM_EVENT = 'group.archived';

/** Phút nhắc → chữ: [1440, 60] → "trước 1 ngày & 1 giờ". */
export function eventReminderLabel(minutes: readonly number[]): string | null {
  const list = [...new Set(minutes.filter((m) => Number.isFinite(m) && m > 0))].sort((a, b) => b - a);
  if (list.length === 0) return null;
  const one = (m: number) => (m % 1440 === 0 ? `${m / 1440} ngày` : m % 60 === 0 ? `${m / 60} giờ` : `${m} phút`);
  return `trước ${list.map(one).join(' & ')}`;
}

/* ------------------------------------ Thông báo cho nhân viên ------------------------------------ */

/**
 * Thông báo chuông cho NHÂN VIÊN về hoạt động của khách trong phần này (catalog module chat, nhóm "Khách hàng"): khách tạo nhóm có mình, đồng nghiệp của khách chờ duyệt,
 * báo cáo spam, nhắc sự kiện. Người nhận tính sẵn (`recipientUserIds`) hoặc theo quyền (`recipientPermissions`).
 */
export const CONNECT_STAFF_NOTICE_EVENT = 'connect.staff.notice';
export type ConnectStaffNoticeKind =
  | 'group_created'
  | 'colleague_request'
  | 'member_report'
  | 'event_reminder'
  | 'event_created'
  | 'add_people_request'
  | 'reminder'
  /** Đồng nghiệp (cùng công ty) đang là khách của doanh nghiệp khác mời mình vào một nhóm ở đó (cầu nối tài khoản ERP); `deepLink` = trang nhận lời mời. */
  | 'partner_group_invite';
export interface ConnectStaffNoticePayload {
  readonly conversationId: string;
  readonly kind: ConnectStaffNoticeKind;
  readonly title: string;
  readonly body: string;
  readonly actorName: string;
  /** Người tạo ra sự việc (khách hoặc nhân viên); `null` = hệ thống (nhắc sự kiện). */
  readonly actorUserId: string | null;
  readonly recipientUserIds: readonly string[];
  readonly recipientPermissions: readonly string[];
  readonly deepLink: string;
  /** Khoá chống trùng (vd. `eventId:2027-02-24:1440`). */
  readonly sourceKey: string;
}

/**
 * Nhân viên giữ quyền Hộp thư chung mở nhóm khách đang nhờ "Thêm người" mà mình chưa là thành viên: máy chủ trả 403 với mã này (không phải 404) để giao diện hiện nút
 * "Nhận" (vào nhóm rồi thêm người). Người khác không có quyền đó vẫn nhận 404 như mọi nhóm mình không tham gia.
 */
export const CONNECT_GROUP_ADD_REQUEST_CODE = 'group_add_request';

/** Yêu cầu "Thêm người" đang chờ (lưu ở `group_settings.addPeopleRequest` của nhóm) khi chưa ai nhận. */
export interface ConnectAddPeopleRequest {
  readonly customerId: string;
  readonly at: string;
}

/** Đọc yêu cầu "Thêm người" đang chờ từ thiết lập nhóm; không có / sai dạng: null. */
export function addPeopleRequestOf(groupSettings: unknown): ConnectAddPeopleRequest | null {
  const raw = (typeof groupSettings === 'object' && groupSettings !== null ? (groupSettings as Record<string, unknown>).addPeopleRequest : null) as Record<string, unknown> | null | undefined;
  return raw && typeof raw.customerId === 'string' && typeof raw.at === 'string' ? { customerId: raw.customerId, at: raw.at } : null;
}
