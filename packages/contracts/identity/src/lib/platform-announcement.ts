/**
 * Thông báo hệ thống: Super admin soạn một thông báo (bảo trì, nghỉ lễ...) và phát tới mọi người dùng đang hoạt động của tất cả hoặc
 * một số doanh nghiệp, qua chuông thông báo, đẩy mobile và trợ lý máy tính. Chỉ web (super admin); ghi cần CSRF.
 * Người nhận bấm thông báo thì mở Bảng điều khiển kèm `?announcement=<id>` để xem nội dung đầy đủ.
 */
export const PLATFORM_ANNOUNCEMENTS_ENDPOINT = '/api/platform/v1/platform-settings/announcements';
export const PLATFORM_ANNOUNCEMENT_TARGETS_ENDPOINT = '/api/platform/v1/platform-settings/announcements/targets';
/** Người dùng của doanh nghiệp đọc một thông báo đã gửi tới doanh nghiệp mình: `GET <endpoint>/<id>`. */
export const PLATFORM_ANNOUNCEMENT_VIEW_ENDPOINT = '/api/platform/v1/announcements';
/** Tham số trên Bảng điều khiển mở hộp xem thông báo (khớp `platformAnnouncementDeepLink` của contracts-integration). */
export const PLATFORM_ANNOUNCEMENT_QUERY = 'announcement';

export type PlatformAnnouncementKind = 'maintenance' | 'holiday' | 'other';
export const PLATFORM_ANNOUNCEMENT_KINDS: readonly PlatformAnnouncementKind[] = ['maintenance', 'holiday', 'other'];
export const PLATFORM_ANNOUNCEMENT_KIND_LABELS: Readonly<Record<PlatformAnnouncementKind, string>> = {
  maintenance: 'Bảo trì',
  holiday: 'Nghỉ lễ',
  other: 'Khác',
};

/** `all`: mọi doanh nghiệp đang hoạt động lúc gửi; `tenants`: chỉ các doanh nghiệp đã chọn. */
export type PlatformAnnouncementScope = 'all' | 'tenants';

export const PLATFORM_ANNOUNCEMENT_TITLE_MAX = 200;
export const PLATFORM_ANNOUNCEMENT_BODY_MAX = 4000;

/** Một doanh nghiệp có thể nhận thông báo; `activeUsers` null khi không đếm được (DB doanh nghiệp lỗi hoặc chậm). */
export interface PlatformAnnouncementTarget {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly activeUsers: number | null;
}

export interface PlatformAnnouncementTargets {
  readonly tenants: readonly PlatformAnnouncementTarget[];
}

export interface SendPlatformAnnouncementRequest {
  /** Mã do trình duyệt tạo (uuid) cho mỗi lần soạn: gửi lại cùng mã (bấm hai lần, mạng chập chờn) không phát trùng. */
  readonly id: string;
  readonly kind: PlatformAnnouncementKind;
  readonly title: string;
  readonly body: string;
  readonly scope: PlatformAnnouncementScope;
  /** Bắt buộc khi `scope = 'tenants'`. */
  readonly tenantIds?: readonly string[];
}

export interface PlatformAnnouncement {
  readonly id: string;
  readonly kind: PlatformAnnouncementKind;
  readonly title: string;
  readonly body: string;
  readonly scope: PlatformAnnouncementScope;
  /** Doanh nghiệp đã phát tới (doanh nghiệp đã xoá thì không còn tên). */
  readonly tenants: readonly { readonly id: string; readonly name: string }[];
  readonly tenantCount: number;
  /** Số người dùng đang hoạt động lúc gửi (ước tính); null khi không đếm được. */
  readonly recipientCount: number | null;
  readonly createdAt: string;
  readonly createdByName: string | null;
}

export interface PlatformAnnouncementList {
  readonly items: readonly PlatformAnnouncement[];
}

/** Phần người dùng của doanh nghiệp được xem. */
export interface PlatformAnnouncementView {
  readonly id: string;
  readonly kind: PlatformAnnouncementKind;
  readonly title: string;
  readonly body: string;
  readonly createdAt: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isPlatformAnnouncementId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

export type ParsedPlatformAnnouncement =
  | { readonly ok: true; readonly value: SendPlatformAnnouncementRequest }
  | { readonly ok: false; readonly message: string };

/** Kiểm dữ liệu gửi (dùng chung cho form web và API): cắt khoảng trắng, giới hạn độ dài, phạm vi hợp lệ. */
export function parseSendPlatformAnnouncement(value: unknown): ParsedPlatformAnnouncement {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { ok: false, message: 'Dữ liệu không hợp lệ.' };
  const input = value as Record<string, unknown>;
  if (!isPlatformAnnouncementId(input['id'])) return { ok: false, message: 'Mã thông báo không hợp lệ.' };
  const kind = input['kind'];
  if (typeof kind !== 'string' || !PLATFORM_ANNOUNCEMENT_KINDS.includes(kind as PlatformAnnouncementKind))
    return { ok: false, message: 'Loại thông báo không hợp lệ.' };
  const title = typeof input['title'] === 'string' ? input['title'].replace(/\s+/g, ' ').trim() : '';
  if (!title) return { ok: false, message: 'Nhập tiêu đề.' };
  if ([...title].length > PLATFORM_ANNOUNCEMENT_TITLE_MAX)
    return { ok: false, message: `Tiêu đề tối đa ${PLATFORM_ANNOUNCEMENT_TITLE_MAX} ký tự.` };
  const body = typeof input['body'] === 'string' ? input['body'].replace(/\r\n?/g, '\n').trim() : '';
  if (!body) return { ok: false, message: 'Nhập nội dung.' };
  if ([...body].length > PLATFORM_ANNOUNCEMENT_BODY_MAX)
    return { ok: false, message: `Nội dung tối đa ${PLATFORM_ANNOUNCEMENT_BODY_MAX} ký tự.` };
  const scope = input['scope'];
  if (scope !== 'all' && scope !== 'tenants') return { ok: false, message: 'Phạm vi gửi không hợp lệ.' };
  if (scope === 'all') return { ok: true, value: { id: input['id'] as string, kind: kind as PlatformAnnouncementKind, title, body, scope } };
  const raw = input['tenantIds'];
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, message: 'Chọn ít nhất một doanh nghiệp.' };
  if (!raw.every(isPlatformAnnouncementId)) return { ok: false, message: 'Doanh nghiệp không hợp lệ.' };
  const tenantIds = [...new Set(raw.map((item) => (item as string).toLowerCase()))];
  return { ok: true, value: { id: input['id'] as string, kind: kind as PlatformAnnouncementKind, title, body, scope, tenantIds } };
}
