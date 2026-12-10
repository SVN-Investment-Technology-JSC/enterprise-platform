import {
  MEETING_DESCRIPTION_MAX_LENGTH,
  MEETING_EXPIRY_DAYS,
  MEETING_TITLE_MAX_LENGTH,
  meetingGuestPath,
  meetingPath,
  normalizeMeetingCode,
  type MeetingGuestLookup,
  type MeetingListResponse,
  type MeetingView,
} from '@enterprise-platform/contracts-chat';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { BadRequestException, HttpException, HttpStatus, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { ChatDatabases } from './chat.service.js';
import * as store from './meeting.store.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
/** Câu 404 CHUNG: không phân biệt không tồn tại / hết hạn / thu hồi / khác công ty, để không lộ gì cho người ngoài. */
export const MEETING_NOT_FOUND_MESSAGE = 'Cuộc họp không tồn tại hoặc bạn không có quyền.';
const DEFAULT_BASE_URL = 'https://erp.svndts.com';
const MAX_CODE_ATTEMPTS = 6;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Giới hạn tần suất theo người dùng (trong một replica): `limit` lần mỗi `windowMs`. */
class RateLimiter {
  private readonly log = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number,
  ) {}

  allow(key: string): boolean {
    const at = this.now();
    const recent = (this.log.get(key) ?? []).filter((time) => at - time < this.windowMs);
    if (recent.length >= this.limit) {
      this.log.set(key, recent);
      return false;
    }
    recent.push(at);
    if (this.log.size > 5_000) this.log.clear();
    this.log.set(key, recent);
    return true;
  }
}

function tooMany(message: string): HttpException {
  return new HttpException(message, HttpStatus.TOO_MANY_REQUESTS);
}

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException('Tính năng họp bằng link chưa sẵn sàng cho doanh nghiệp của bạn, vui lòng thử lại sau khi hệ thống được cập nhật.');
}

/** Tên cuộc họp: gọn khoảng trắng, bắt buộc, không ký tự điều khiển. */
export function cleanMeetingTitle(value: unknown): string {
  if (typeof value !== 'string') throw new BadRequestException('Tên cuộc họp là bắt buộc.');
  const title = value.replace(/\s+/g, ' ').trim();
  if (!title) throw new BadRequestException('Tên cuộc họp là bắt buộc.');
  if (CONTROL_CHARS.test(title)) throw new BadRequestException('Tên cuộc họp không hợp lệ.');
  if (title.length > MEETING_TITLE_MAX_LENGTH) throw new BadRequestException(`Tên cuộc họp tối đa ${MEETING_TITLE_MAX_LENGTH} ký tự.`);
  return title;
}

export function cleanMeetingDescription(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new BadRequestException('Mô tả không hợp lệ.');
  const description = value.replace(/\r\n/g, '\n').trim();
  if (!description) return null;
  // Giữ xuống dòng, bỏ các ký tự điều khiển khác.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(description)) throw new BadRequestException('Mô tả không hợp lệ.');
  if (description.length > MEETING_DESCRIPTION_MAX_LENGTH) throw new BadRequestException(`Mô tả tối đa ${MEETING_DESCRIPTION_MAX_LENGTH} ký tự.`);
  return description;
}

/** Cờ cho khách: chỉ nhận đúng `true`/`false`; vắng thì `undefined` (giữ mặc định). */
export function cleanAllowGuests(value: unknown): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') throw new BadRequestException('Tuỳ chọn cho khách tham gia không hợp lệ.');
  return value;
}

export function cleanScheduledAt(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new BadRequestException('Giờ dự kiến không hợp lệ.');
  const time = Date.parse(value);
  if (!Number.isFinite(time)) throw new BadRequestException('Giờ dự kiến không hợp lệ.');
  const year = new Date(time).getUTCFullYear();
  if (year < 2000 || year > 2100) throw new BadRequestException('Giờ dự kiến không hợp lệ.');
  return new Date(time).toISOString();
}

/**
 * Cuộc họp bằng link của chat nội bộ (bền, trong DB công ty). Mọi người dùng doanh nghiệp tạo được; chỉ người tạo thu hồi; ai cùng công ty biết mã
 * đều đọc được (đó là cách vào họp). Công ty khác không bao giờ thấy: mỗi công ty một DB, tra theo công ty của phiên. Mã chỉ là bí mật chia sẻ
 * (60 bit ngẫu nhiên) nên tra mã bị giới hạn tần suất.
 */
export class MeetingService {
  private readonly createLimit: RateLimiter;
  private readonly lookupLimit: RateLimiter;
  /** Tra cuộc họp cho khách (đường nội bộ của realtime-api): theo công ty, để một công ty bị dò mã không làm nghẽn công ty khác. */
  private readonly guestLookupLimit: RateLimiter;

  constructor(
    private readonly databases: ChatDatabases,
    now: () => number = Date.now,
    private readonly newCode: () => string = () => store.generateMeetingCode(),
    private readonly baseUrl: string = (process.env['MEETING_PUBLIC_BASE_URL'] ?? DEFAULT_BASE_URL).replace(/\/+$/, ''),
  ) {
    // 10 cuộc họp mới mỗi phút; 60 lần tra/vào mỗi phút cho mỗi người (người dùng thật mở vài link; dò mã bị chặn).
    this.createLimit = new RateLimiter(10, 60_000, now);
    this.lookupLimit = new RateLimiter(60, 60_000, now);
    this.guestLookupLimit = new RateLimiter(300, 60_000, now);
  }

  async create(principal: TenantUserPrincipal, input: unknown): Promise<MeetingView> {
    const body = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
    const title = cleanMeetingTitle(body['title']);
    const description = cleanMeetingDescription(body['description']);
    const scheduledAt = cleanScheduledAt(body['scheduledAt']);
    const allowGuests = cleanAllowGuests(body['allowGuests']) === true;
    if (!this.createLimit.allow(principal.userId)) throw tooMany('Bạn tạo cuộc họp quá nhanh, vui lòng thử lại sau ít phút.');
    const pool = await this.databases.pool(principal.tenantId);
    try {
      void store.sweepMeetings(pool).catch(() => undefined);
      for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt += 1) {
        try {
          const record = await store.insertMeeting(pool, { code: this.newCode(), title, description, scheduledAt, createdBy: principal.userId, allowGuests });
          return this.view(record, principal.userId, principal.tenantId);
        } catch (error) {
          if (!store.isUniqueViolation(error)) throw error;
        }
      }
      throw new ServiceUnavailableException('Chưa tạo được mã cuộc họp, vui lòng thử lại.');
    } catch (error) {
      if (store.isMissingMeetingTable(error)) throw unavailable();
      throw error;
    }
  }

  /** Cuộc họp còn hiệu lực do chính người gọi tạo. */
  async mine(principal: TenantUserPrincipal): Promise<MeetingListResponse> {
    const pool = await this.databases.pool(principal.tenantId);
    try {
      const records = await store.liveMeetingsOf(pool, principal.userId);
      return { items: records.map((record) => this.view(record, principal.userId, principal.tenantId)) };
    } catch (error) {
      if (store.isMissingMeetingTable(error)) return { items: [] };
      throw error;
    }
  }

  /**
   * Đọc cuộc họp theo mã (người dùng cùng công ty). Mở link cũng là "dùng" nên gia hạn 30 ngày. Mã sai dạng, không có, hết hạn, thu hồi đều
   * trả CÙNG một 404.
   */
  async byCode(principal: TenantUserPrincipal, rawCode: unknown): Promise<MeetingView> {
    if (!this.lookupLimit.allow(principal.userId)) throw tooMany('Bạn thao tác quá nhanh, vui lòng thử lại sau ít phút.');
    const code = normalizeMeetingCode(rawCode);
    if (!code) throw new NotFoundException(MEETING_NOT_FOUND_MESSAGE);
    const pool = await this.databases.pool(principal.tenantId);
    try {
      const record = await store.liveMeetingByCode(pool, code);
      if (!record) throw new NotFoundException(MEETING_NOT_FOUND_MESSAGE);
      const touched = await store.touchMeeting(pool, record.id).catch(() => null);
      return this.view(touched ? { ...record, lastUsedAt: touched } : record, principal.userId, principal.tenantId);
    } catch (error) {
      if (store.isMissingMeetingTable(error)) throw new NotFoundException(MEETING_NOT_FOUND_MESSAGE);
      throw error;
    }
  }

  /** Thu hồi link (chỉ người tạo). Người khác, cuộc họp không có hoặc đã thu hồi: cùng một 404. */
  async revoke(principal: TenantUserPrincipal, id: unknown): Promise<{ readonly id: string; readonly revoked: true }> {
    if (typeof id !== 'string' || !UUID.test(id)) throw new NotFoundException(MEETING_NOT_FOUND_MESSAGE);
    const pool = await this.databases.pool(principal.tenantId);
    try {
      if (!(await store.revokeMeeting(pool, id.toLowerCase(), principal.userId))) throw new NotFoundException(MEETING_NOT_FOUND_MESSAGE);
      return { id: id.toLowerCase(), revoked: true };
    } catch (error) {
      if (store.isMissingMeetingTable(error)) throw new NotFoundException(MEETING_NOT_FOUND_MESSAGE);
      throw error;
    }
  }

  /** Bật/tắt cho khách vào họp (chỉ người tạo). Người khác, không có, hết hạn: cùng một 404. Tắt thì khách mới không vào được nữa. */
  async update(principal: TenantUserPrincipal, id: unknown, input: unknown): Promise<MeetingView> {
    if (typeof id !== 'string' || !UUID.test(id)) throw new NotFoundException(MEETING_NOT_FOUND_MESSAGE);
    const body = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
    const allowGuests = cleanAllowGuests(body['allowGuests']);
    if (allowGuests === undefined) throw new BadRequestException('Thiếu tuỳ chọn cho khách tham gia.');
    const pool = await this.databases.pool(principal.tenantId);
    try {
      const record = await store.setMeetingGuests(pool, id.toLowerCase(), principal.userId, allowGuests);
      if (!record) throw new NotFoundException(MEETING_NOT_FOUND_MESSAGE);
      return this.view(record, principal.userId, principal.tenantId);
    } catch (error) {
      if (store.isMissingMeetingTable(error)) throw unavailable();
      throw error;
    }
  }

  /**
   * Cuộc họp khách được vào (đường NỘI BỘ, realtime-api gọi bằng `x-service-token`): còn hạn VÀ đang cho khách. Mọi lý do khác (công ty không có,
   * mã sai, tắt khách, hết hạn, thu hồi, DB chưa chạy migration) đều là 404 chung. Khách vào cũng là "dùng" nên gia hạn 30 ngày.
   */
  async guestLookup(rawTenantId: unknown, rawCode: unknown): Promise<MeetingGuestLookup> {
    const code = normalizeMeetingCode(rawCode);
    if (typeof rawTenantId !== 'string' || !UUID.test(rawTenantId) || !code) throw new NotFoundException(MEETING_NOT_FOUND_MESSAGE);
    const tenantId = rawTenantId.toLowerCase();
    if (!this.guestLookupLimit.allow(tenantId)) throw tooMany('Có quá nhiều lượt vào họp, vui lòng thử lại sau ít phút.');
    let pool: Awaited<ReturnType<ChatDatabases['pool']>>;
    try {
      pool = await this.databases.pool(tenantId);
    } catch {
      throw new NotFoundException(MEETING_NOT_FOUND_MESSAGE);
    }
    try {
      const record = await store.liveGuestMeetingByCode(pool, code);
      if (!record) throw new NotFoundException(MEETING_NOT_FOUND_MESSAGE);
      void store.touchMeeting(pool, record.id).catch(() => null);
      return { id: record.id, code: record.code, title: record.title, createdBy: record.createdBy, tenantId };
    } catch (error) {
      if (store.isMissingMeetingTable(error)) throw new NotFoundException(MEETING_NOT_FOUND_MESSAGE);
      throw error;
    }
  }

  private view(record: store.MeetingRecord, viewerId: string, tenantId: string): MeetingView {
    const isOwner = record.createdBy.toLowerCase() === viewerId.toLowerCase();
    return {
      id: record.id,
      code: record.code,
      url: `${this.baseUrl}${meetingPath(record.code)}`,
      path: meetingPath(record.code),
      title: record.title,
      description: record.description,
      scheduledAt: record.scheduledAt,
      createdBy: record.createdBy,
      createdByName: record.createdByName,
      createdAt: record.createdAt,
      lastUsedAt: record.lastUsedAt,
      expiresAt: new Date(Date.parse(record.lastUsedAt) + MEETING_EXPIRY_DAYS * DAY_MS).toISOString(),
      isOwner,
      allowGuests: record.allowGuests,
      // Link khách chỉ đưa cho người tạo: người khác cùng công ty mở link thường vẫn vào được nhưng không tự phát tán link cho người ngoài.
      ...(record.allowGuests && isOwner ? { guestUrl: `${this.baseUrl}${meetingGuestPath(record.code, tenantId)}` } : {}),
    };
  }
}
