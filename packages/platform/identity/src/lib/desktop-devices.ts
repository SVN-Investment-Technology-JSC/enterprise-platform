import { createHash, randomBytes, randomInt } from 'node:crypto';

/**
 * Liên kết máy tính với tài khoản cho trợ lý SVN ERP (Windows), theo luồng "device authorization grant":
 * app xin mã (chưa đăng nhập) → người dùng đã đăng nhập duyệt bằng mã ngắn → app đổi mã bí mật lấy khoá thiết bị.
 * Khoá thiết bị chỉ cho phép nhận thông báo của chính người dùng; server chỉ giữ băm SHA-256 của nó.
 */

/** Phần của pool/client Postgres mà dịch vụ cần (pool thật hay client giả trong test đều thoả). */
export interface DesktopDb {
  query<Row = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: Row[]; rowCount: number | null }>;
}

export const LINK_REQUEST_TTL_SECONDS = 600;
export const LINK_POLL_INTERVAL_SECONDS = 3;
/** Mỗi người tối đa chừng này máy; liên kết thêm thì máy cũ nhất bị gỡ. */
export const MAX_DEVICES_PER_USER = 5;
/** Mã cài một chạm từ web sống lâu hơn mã thường vì còn phải tải và chạy bộ cài. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PREAPPROVED_TTL_SECONDS = 900;
/** Số mã cài dựng sẵn còn hiệu lực tối đa mỗi người (cài, chuyển tài khoản, tải lại bộ cài trong 15 phút). */
export const MAX_PREPARED_CODES = 5;
/** Mã đổi lấy phiên web cho cửa sổ chat của trợ lý (mục 5b): chỉ đủ để WebView mở một đường dẫn. */
export const WEB_HANDOFF_TTL_SECONDS = 60;
export const DESKTOP_CHAT_PATH = '/desktop/chat';
/**
 * Liên kết Kho NAS (`/modules/shared/nas?share=…&path=…`): tên thư mục, tệp tiếng Việt mã hoá % dài hơn hẳn 300 ký tự của các trang khác nên có
 * trần riêng; chỉ nhận ký tự ASCII in được (đường này được đưa nguyên vào tiêu đề chuyển hướng).
 */
const NAS_LINK_PAGE = /^\/modules\/shared\/nas\?/;
const NAS_LINK_ASCII = /^[\x21-\x7e]+$/;
const NAS_LINK_NEXT_MAX = 1500;

/**
 * Chỉ cho về trang của trợ lý: đường dẫn cùng nguồn, bắt đầu bằng /desktop/chat, /modules/procedure/desktop/xu-ly/<mã>,
 * /modules/workspace/desktop/cong-viec/<mã công việc>, hoặc trang phân hệ/lịch/ứng dụng có `desktop=1` (khung xử lý chung),
 * không `//`, không ký tự điều khiển.
 */
export function safeDesktopNext(value: unknown): string {
  if (typeof value !== 'string' || value.length > (NAS_LINK_PAGE.test(value) ? NAS_LINK_NEXT_MAX : 300)) return DESKTOP_CHAT_PATH;
  if (NAS_LINK_PAGE.test(value) && !NAS_LINK_ASCII.test(value)) return DESKTOP_CHAT_PATH;
  if (value.includes('//') || value.includes('\\') || [...value].some((char) => char.charCodeAt(0) < 32)) return DESKTOP_CHAT_PATH;
  if (value.startsWith(DESKTOP_CHAT_PATH)) {
    const rest = value.slice(DESKTOP_CHAT_PATH.length);
    return rest === '' || rest.startsWith('?') || rest.startsWith('#') ? value : DESKTOP_CHAT_PATH;
  }
  // Màn xử lý hồ sơ quy trình nằm ở app của module Quy trình (basePath /modules/procedure).
  if (/^\/modules\/procedure\/desktop\/xu-ly\/[A-Za-z0-9-]{8,64}(?:[?#].*)?$/.test(value)) return value;
  // Trang chi tiết công việc (khung bên trái của cửa sổ chat) nằm ở app của module Dự án & Công việc (basePath /modules/workspace).
  if (/^\/modules\/workspace\/desktop\/cong-viec\/[A-Za-z0-9-]{8,64}(?:[?#].*)?$/.test(value)) return value;
  // Trang xử lý chung của khung trợ lý (mục 6): đúng trang của web (phân hệ, lịch, ứng dụng) mở ở chế độ nhúng, đánh dấu bằng `desktop=1`.
  if (isDesktopEmbedPage(value)) return value;
  return DESKTOP_CHAT_PATH;
}

const DESKTOP_EMBED_PAGE = /^\/(?:modules\/[a-z][a-z0-9-]*(?:\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)*\/?|calendar|reports|customers|applications)\?([^#]*)(?:#.*)?$/;

/** Trang của web mở nhúng trong khung xử lý của trợ lý: đường dẫn phân hệ/lịch/báo cáo/khách hàng/ứng dụng (không `..`), truy vấn có `desktop=1`. */
function isDesktopEmbedPage(value: string): boolean {
  const match = DESKTOP_EMBED_PAGE.exec(value);
  return !!match && match[1].split('&').includes('desktop=1');
}
/** Tên tạm của yêu cầu tạo sẵn; app điền tên máy thật khi đổi. */
const PREPARED_DEVICE_NAME = 'Máy chưa đặt tên';
/** Yêu cầu còn chờ tối đa toàn hệ thống: chặn bơm rác vào bảng bằng điểm cuối không đăng nhập. */
const MAX_PENDING_REQUESTS = 2_000;
/** Máy coi là trực tuyến nếu kết nối được xác thực trong chừng này giây gần đây (realtime xác thực lại mỗi ~1 phút). */
const ONLINE_WINDOW_SECONDS = 150;
/** Bỏ chữ dễ nhầm (0/O, 1/I/L) cho mã người dùng gõ tay. */
const USER_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export class DesktopLinkError extends Error {
  constructor(
    readonly code: 'INVALID' | 'NOT_FOUND' | 'EXPIRED' | 'BUSY' | 'FORBIDDEN',
    message: string,
  ) {
    super(message);
  }
}

export interface LinkRequestInput {
  readonly deviceName?: unknown;
  readonly appVersion?: unknown;
  readonly os?: unknown;
}

export interface LinkRequestCreated {
  readonly deviceCode: string;
  readonly userCode: string;
  /** Đường dẫn tương đối của trang duyệt; app ghép với địa chỉ ERP của nó. */
  readonly verifyPath: string;
  readonly expiresIn: number;
  readonly interval: number;
}

export type LinkTokenResult =
  | { readonly status: 'pending' }
  | { readonly status: 'denied' }
  | { readonly status: 'expired' }
  | { readonly status: 'approved'; readonly deviceToken: string; readonly deviceId: string; readonly userId: string };

export interface DesktopDevice {
  readonly id: string;
  readonly deviceName: string;
  readonly appVersion: string | null;
  readonly os: string | null;
  readonly createdAt: string;
  readonly lastSeenAt: string | null;
  readonly online: boolean;
}

/** Người dùng đã xác thực bằng khoá thiết bị. */
export interface DeviceIdentity {
  readonly deviceId: string;
  readonly tenantId: string;
  readonly userId: string;
}

export const hashSecret = (value: string): string => createHash('sha256').update(value).digest('hex');

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  // Bỏ ký tự điều khiển (tên máy hiện trên trang quản lý: không cho chèn xuống dòng hay mã lạ).
  const printable = [...value].map((char) => (char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 ? ' ' : char)).join('');
  const cleaned = printable.replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, max) : undefined;
}

export function normalizeUserCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const compact = value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (compact.length !== 8 || [...compact].some((char) => !USER_CODE_ALPHABET.includes(char))) return null;
  return `${compact.slice(0, 4)}-${compact.slice(4)}`;
}

function newUserCode(): string {
  const chars = Array.from({ length: 8 }, () => USER_CODE_ALPHABET[randomInt(USER_CODE_ALPHABET.length)]);
  return `${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`;
}

function newSecret(): string {
  return randomBytes(32).toString('base64url');
}

const isUniqueViolation = (error: unknown): boolean => (error as { code?: string } | null)?.code === '23505';

export class DesktopDevicesService {
  constructor(
    private readonly db: DesktopDb,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** App xin mã liên kết (không đăng nhập). */
  async createLinkRequest(input: LinkRequestInput): Promise<LinkRequestCreated> {
    const deviceName = text(input?.deviceName, 120);
    if (!deviceName) throw new DesktopLinkError('INVALID', 'Thiếu tên máy.');
    const appVersion = text(input?.appVersion, 32);
    const os = text(input?.os, 32);
    const now = this.now();

    // Dọn yêu cầu đã hết hạn lâu rồi, rồi chặn khi đang có quá nhiều yêu cầu chờ.
    await this.db.query(`DELETE FROM identity_schema.desktop_link_requests WHERE expires_at < $1::timestamptz - interval '1 hour'`, [now.toISOString()]);
    const pending = await this.db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM identity_schema.desktop_link_requests WHERE status = 'pending' AND expires_at > $1::timestamptz`,
      [now.toISOString()],
    );
    if (Number(pending.rows[0]?.n ?? 0) >= MAX_PENDING_REQUESTS) throw new DesktopLinkError('BUSY', 'Hệ thống đang bận, thử lại sau ít phút.');

    const deviceCode = newSecret();
    const expiresAt = new Date(now.getTime() + LINK_REQUEST_TTL_SECONDS * 1000);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const userCode = newUserCode();
      try {
        await this.db.query(
          `INSERT INTO identity_schema.desktop_link_requests (device_code_hash, user_code, device_name, app_version, os, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6::timestamptz)`,
          [hashSecret(deviceCode), userCode, deviceName, appVersion ?? null, os ?? null, expiresAt.toISOString()],
        );
        return {
          deviceCode,
          userCode,
          verifyPath: `/account/desktop-assistant?code=${userCode}`,
          expiresIn: LINK_REQUEST_TTL_SECONDS,
          interval: LINK_POLL_INTERVAL_SECONDS,
        };
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
    }
    throw new DesktopLinkError('BUSY', 'Không tạo được mã liên kết, thử lại.');
  }

  /**
   * Cài một chạm từ web: người dùng đã đăng nhập bấm "Đồng ý cài trợ lý" thì tạo sẵn một yêu cầu ĐÃ DUYỆT (hết hạn sau 15 phút).
   * Mã bí mật trả cho trình duyệt rồi trao cho app qua đường dẫn `svnerp-assistant://link?code=`; app đổi lấy khoá thiết bị như
   * luồng thường. Tên máy sẽ do app điền lúc đổi.
   */
  async createPreapprovedLink(tenantId: string, userId: string): Promise<{ deviceCode: string; expiresIn: number }> {
    const now = this.now();
    const deviceCode = newSecret();
    const expiresAt = new Date(now.getTime() + PREAPPROVED_TTL_SECONDS * 1000);
    // Mỗi người giữ tối đa vài mã chờ cùng lúc (bấm nhiều lần không tích rác), nhưng KHÔNG xoá mã vừa cấp cho việc khác: trang web
    // có thể vừa xin mã để tải bộ cài vừa xin mã cho nút "Chuyển sang tài khoản này"; xoá mã cũ ngay thì bộ cài vừa tải thành vô dụng.
    await this.db.query(
      `DELETE FROM identity_schema.desktop_link_requests
        WHERE tenant_id = $1 AND core_user_id = $2 AND status = 'approved' AND device_name = $3
          AND (expires_at <= $4::timestamptz OR id IN (
            SELECT id FROM identity_schema.desktop_link_requests
             WHERE tenant_id = $1 AND core_user_id = $2 AND status = 'approved' AND device_name = $3
             ORDER BY created_at DESC OFFSET $5))`,
      [tenantId, userId, PREPARED_DEVICE_NAME, now.toISOString(), MAX_PREPARED_CODES - 1],
    );
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await this.db.query(
          `INSERT INTO identity_schema.desktop_link_requests (device_code_hash, user_code, device_name, status, tenant_id, core_user_id, approved_at, expires_at)
           VALUES ($1, $2, $3, 'approved', $4, $5, $6::timestamptz, $7::timestamptz)`,
          [hashSecret(deviceCode), newUserCode(), PREPARED_DEVICE_NAME, tenantId, userId, now.toISOString(), expiresAt.toISOString()],
        );
        return { deviceCode, expiresIn: PREAPPROVED_TTL_SECONDS };
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
    }
    throw new DesktopLinkError('BUSY', 'Không tạo được mã liên kết, thử lại.');
  }

  /** Thông tin yêu cầu cho trang duyệt: tên máy để người dùng đối chiếu trước khi đồng ý. */
  async describeLinkRequest(userCodeInput: unknown): Promise<{ userCode: string; deviceName: string; appVersion: string | null; expiresAt: string }> {
    const userCode = normalizeUserCode(userCodeInput);
    if (!userCode) throw new DesktopLinkError('INVALID', 'Mã liên kết không đúng định dạng.');
    const result = await this.db.query<{ user_code: string; device_name: string; app_version: string | null; expires_at: Date }>(
      `SELECT user_code, device_name, app_version, expires_at FROM identity_schema.desktop_link_requests
        WHERE user_code = $1 AND status = 'pending' AND expires_at > $2::timestamptz`,
      [userCode, this.now().toISOString()],
    );
    const row = result.rows[0];
    if (!row) throw new DesktopLinkError('NOT_FOUND', 'Mã liên kết không đúng hoặc đã hết hạn.');
    return { userCode: row.user_code, deviceName: row.device_name, appVersion: row.app_version, expiresAt: new Date(row.expires_at).toISOString() };
  }

  /** Người dùng đã đăng nhập duyệt hoặc từ chối yêu cầu. */
  async decide(tenantId: string, userId: string, userCodeInput: unknown, approve: boolean): Promise<void> {
    const userCode = normalizeUserCode(userCodeInput);
    if (!userCode) throw new DesktopLinkError('INVALID', 'Mã liên kết không đúng định dạng.');
    const result = approve
      ? await this.db.query(
          `UPDATE identity_schema.desktop_link_requests SET status = 'approved', tenant_id = $2, core_user_id = $3, approved_at = $4::timestamptz
            WHERE user_code = $1 AND status = 'pending' AND expires_at > $4::timestamptz`,
          [userCode, tenantId, userId, this.now().toISOString()],
        )
      : await this.db.query(
          `UPDATE identity_schema.desktop_link_requests SET status = 'denied'
            WHERE user_code = $1 AND status = 'pending' AND expires_at > $2::timestamptz`,
          [userCode, this.now().toISOString()],
        );
    if (!result.rowCount) throw new DesktopLinkError('NOT_FOUND', 'Mã liên kết không đúng hoặc đã hết hạn.');
  }

  /** Mã cài tự động còn dùng được (đã duyệt sẵn, chưa đổi, chưa hết hạn)? Không tiêu thụ mã. */
  async isInstallCodeLive(deviceCode: unknown): Promise<boolean> {
    if (typeof deviceCode !== 'string' || !/^[A-Za-z0-9_-]{20,200}$/.test(deviceCode)) return false;
    const found = await this.db.query(
      `SELECT 1 FROM identity_schema.desktop_link_requests
        WHERE device_code_hash = $1 AND status = 'approved' AND expires_at > $2::timestamptz`,
      [hashSecret(deviceCode), this.now().toISOString()],
    );
    return (found.rowCount ?? 0) > 0;
  }

  /** Mã cài đã duyệt sẵn thuộc ai (tenant, người dùng), KHÔNG tiêu thụ mã. App dùng để hỏi trước khi chuyển tài khoản. */
  async describeInstallCode(deviceCode: unknown): Promise<{ tenantId: string; userId: string } | null> {
    if (typeof deviceCode !== 'string' || !/^[A-Za-z0-9_-]{20,200}$/.test(deviceCode)) return null;
    const found = await this.db.query<{ tenant_id: string; core_user_id: string }>(
      `SELECT tenant_id, core_user_id FROM identity_schema.desktop_link_requests
        WHERE device_code_hash = $1 AND status = 'approved' AND expires_at > $2::timestamptz
          AND tenant_id IS NOT NULL AND core_user_id IS NOT NULL`,
      [hashSecret(deviceCode), this.now().toISOString()],
    );
    const row = found.rows[0];
    return row ? { tenantId: row.tenant_id, userId: row.core_user_id } : null;
  }

  /**
   * App hỏi kết quả bằng mã bí mật. Đã duyệt thì tạo máy và trả khoá MỘT lần (yêu cầu chuyển sang `consumed`; hỏi lại sau đó
   * coi như hết hạn). Dùng khoá hàng để hai lần hỏi cùng lúc không tạo hai máy.
   */
  async exchange(deviceCode: unknown, info: LinkRequestInput = {}): Promise<LinkTokenResult> {
    if (typeof deviceCode !== 'string' || deviceCode.length < 20 || deviceCode.length > 200) throw new DesktopLinkError('INVALID', 'Mã thiết bị không hợp lệ.');
    const hash = hashSecret(deviceCode);
    const now = this.now().toISOString();
    const found = await this.db.query<{
      id: string;
      status: string;
      expired: boolean;
      tenant_id: string | null;
      core_user_id: string | null;
      device_name: string;
      app_version: string | null;
      os: string | null;
    }>(
      `SELECT id, status, expires_at <= $2::timestamptz AS expired, tenant_id, core_user_id, device_name, app_version, os
         FROM identity_schema.desktop_link_requests WHERE device_code_hash = $1`,
      [hash, now],
    );
    const request = found.rows[0];
    if (!request) return { status: 'expired' };
    if (request.status === 'denied') return { status: 'denied' };
    if (request.status === 'consumed') return { status: 'expired' };
    if (request.status === 'pending') return request.expired ? { status: 'expired' } : { status: 'pending' };
    if (request.expired) return { status: 'expired' };
    if (!request.tenant_id || !request.core_user_id) return { status: 'expired' };

    // Chiếm yêu cầu (chỉ một lần hỏi thắng).
    const claimed = await this.db.query(
      `UPDATE identity_schema.desktop_link_requests SET status = 'consumed' WHERE id = $1 AND status = 'approved'`,
      [request.id],
    );
    if (!claimed.rowCount) return { status: 'expired' };

    const deviceToken = newSecret();
    const deviceName = text(info?.deviceName, 120) ?? request.device_name;
    // Cài lại hay liên kết lại trên cùng một máy: gỡ khoá cũ của chính người này cùng tên máy, để danh sách không có máy trùng.
    await this.db.query(
      `UPDATE identity_schema.desktop_devices SET revoked_at = $4::timestamptz
        WHERE tenant_id = $1 AND core_user_id = $2 AND device_name = $3 AND revoked_at IS NULL`,
      [request.tenant_id, request.core_user_id, deviceName, now],
    );
    const created = await this.db.query<{ id: string }>(
      `INSERT INTO identity_schema.desktop_devices (tenant_id, core_user_id, token_hash, device_name, app_version, os, last_seen_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz) RETURNING id`,
      [
        request.tenant_id,
        request.core_user_id,
        hashSecret(deviceToken),
        deviceName,
        text(info?.appVersion, 32) ?? request.app_version,
        text(info?.os, 32) ?? request.os,
        now,
      ],
    );
    // Quá số máy cho phép thì gỡ máy cũ nhất.
    await this.db.query(
      `UPDATE identity_schema.desktop_devices SET revoked_at = $4::timestamptz
        WHERE id IN (
          SELECT id FROM identity_schema.desktop_devices
           WHERE tenant_id = $1 AND core_user_id = $2 AND revoked_at IS NULL
           ORDER BY created_at DESC OFFSET $3)`,
      [request.tenant_id, request.core_user_id, MAX_DEVICES_PER_USER, now],
    );
    return { status: 'approved', deviceToken, deviceId: created.rows[0].id, userId: request.core_user_id };
  }

  /**
   * Mục 5b: app (khoá thiết bị) xin mã dùng một lần để WebView của nó đổi lấy cookie phiên web. `null` khi khoá không còn hiệu lực.
   */
  async createWebHandoff(token: unknown, next: unknown): Promise<{ code: string; next: string } | null> {
    const device = await this.verifyDevice(typeof token === 'string' ? token : undefined);
    if (!device) return null;
    const code = newSecret();
    const path = safeDesktopNext(next);
    const now = this.now();
    await this.db.query(`DELETE FROM identity_schema.desktop_web_handoffs WHERE expires_at < $1::timestamptz`, [now.toISOString()]);
    await this.db.query(
      `INSERT INTO identity_schema.desktop_web_handoffs (code_hash, device_id, next_path, expires_at) VALUES ($1, $2, $3, $4::timestamptz)`,
      [hashSecret(code), device.deviceId, path, new Date(now.getTime() + WEB_HANDOFF_TTL_SECONDS * 1000).toISOString()],
    );
    return { code, next: path };
  }

  /** Đổi mã dùng một lần (chỉ MỘT lần, còn hạn, máy còn liên kết, công ty còn hoạt động) → người và máy để tạo phiên web. */
  async redeemWebHandoff(code: unknown): Promise<{ deviceId: string; tenantId: string; userId: string; next: string } | null> {
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{20,200}$/.test(code)) return null;
    const result = await this.db.query<{ device_id: string; tenant_id: string; core_user_id: string; next_path: string }>(
      `WITH used AS (
         UPDATE identity_schema.desktop_web_handoffs SET used_at = $2::timestamptz
          WHERE code_hash = $1 AND used_at IS NULL AND expires_at > $2::timestamptz
          RETURNING device_id, next_path)
       SELECT used.device_id, used.next_path, d.tenant_id, d.core_user_id
         FROM used
         JOIN identity_schema.desktop_devices d ON d.id = used.device_id AND d.revoked_at IS NULL
         JOIN tenancy_schema.tenants t ON t.id = d.tenant_id AND t.status = 'active'`,
      [hashSecret(code), this.now().toISOString()],
    );
    const row = result.rows[0];
    return row ? { deviceId: row.device_id, tenantId: row.tenant_id, userId: row.core_user_id, next: safeDesktopNext(row.next_path) } : null;
  }

  /**
   * Trình duyệt nhớ máy trợ lý đã liên kết TRÊN chính máy này (mã máy); hỏi lại máy đó giờ thuộc ai, để web biết nhắc cài, nhắc chuyển
   * tài khoản hay thôi. Chỉ trả trạng thái, không lộ người khác: `mine` (máy của người đang đăng nhập), `other` (đang dùng tài khoản
   * khác cùng công ty), `gone` (đã gỡ, không có, hoặc thuộc công ty khác).
   */
  async deviceStatus(tenantId: string, userId: string, deviceId: unknown): Promise<'mine' | 'other' | 'gone'> {
    if (typeof deviceId !== 'string' || !UUID_PATTERN.test(deviceId)) return 'gone';
    const found = await this.db.query<{ tenant_id: string; core_user_id: string }>(
      `SELECT tenant_id, core_user_id FROM identity_schema.desktop_devices WHERE id = $1::uuid AND revoked_at IS NULL`,
      [deviceId],
    );
    const row = found.rows[0];
    if (!row || row.tenant_id !== tenantId) return 'gone';
    return row.core_user_id === userId ? 'mine' : 'other';
  }

  /** Máy tự gỡ liên kết của chính nó (app gọi bằng khoá thiết bị). `false` nếu khoá không còn hiệu lực. */
  async revokeSelf(token: unknown): Promise<boolean> {
    if (typeof token !== 'string' || token.length < 20 || token.length > 200) return false;
    const result = await this.db.query(
      `UPDATE identity_schema.desktop_devices SET revoked_at = $2::timestamptz WHERE token_hash = $1 AND revoked_at IS NULL`,
      [hashSecret(token), this.now().toISOString()],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async listDevices(tenantId: string, userId: string): Promise<DesktopDevice[]> {
    const result = await this.db.query<{
      id: string;
      device_name: string;
      app_version: string | null;
      os: string | null;
      created_at: Date;
      last_seen_at: Date | null;
    }>(
      `SELECT id, device_name, app_version, os, created_at, last_seen_at FROM identity_schema.desktop_devices
        WHERE tenant_id = $1 AND core_user_id = $2 AND revoked_at IS NULL ORDER BY created_at DESC`,
      [tenantId, userId],
    );
    const cutoff = this.now().getTime() - ONLINE_WINDOW_SECONDS * 1000;
    return result.rows.map((row) => ({
      id: row.id,
      deviceName: row.device_name,
      appVersion: row.app_version,
      os: row.os,
      createdAt: new Date(row.created_at).toISOString(),
      lastSeenAt: row.last_seen_at ? new Date(row.last_seen_at).toISOString() : null,
      online: Boolean(row.last_seen_at && new Date(row.last_seen_at).getTime() >= cutoff),
    }));
  }

  /** Gỡ máy của chính người dùng; trả `false` khi không có máy đó. */
  async revoke(tenantId: string, userId: string, deviceId: string): Promise<boolean> {
    if (!/^[0-9a-f-]{36}$/i.test(deviceId)) return false;
    const result = await this.db.query(
      `UPDATE identity_schema.desktop_devices SET revoked_at = $4::timestamptz
        WHERE id = $1 AND tenant_id = $2 AND core_user_id = $3 AND revoked_at IS NULL`,
      [deviceId, tenantId, userId, this.now().toISOString()],
    );
    return Boolean(result.rowCount);
  }

  /**
   * Xác thực khoá thiết bị (realtime gọi lúc nối và định kỳ). Máy bị gỡ, tenant bị khoá hay DB tenant ngừng hoạt động đều bị từ
   * chối. Ghi `last_seen_at` (tối đa mỗi 30 giây một lần) để trang quản lý biết máy nào đang trực tuyến.
   */
  async verifyDevice(token: unknown): Promise<DeviceIdentity | null> {
    if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;
    const result = await this.db.query<{ id: string; tenant_id: string; core_user_id: string }>(
      `UPDATE identity_schema.desktop_devices d
          SET last_seen_at = CASE WHEN d.last_seen_at IS NULL OR d.last_seen_at < $2::timestamptz - interval '30 seconds' THEN $2::timestamptz ELSE d.last_seen_at END
         FROM tenancy_schema.tenants t, tenancy_schema.tenant_db_configs c
        WHERE d.token_hash = $1 AND d.revoked_at IS NULL
          AND t.id = d.tenant_id AND t.status = 'active'
          AND c.tenant_id = t.id AND c.status = 'active'
        RETURNING d.id, d.tenant_id, d.core_user_id`,
      [hashSecret(token), this.now().toISOString()],
    );
    const row = result.rows[0];
    return row ? { deviceId: row.id, tenantId: row.tenant_id, userId: row.core_user_id } : null;
  }

  /** Người dùng có máy nào đang liên kết không (realtime dùng để quyết định có lưu thông báo vào hộp trợ lý). */
  async usersWithDevices(tenantId: string, userIds: readonly string[]): Promise<string[]> {
    if (userIds.length === 0) return [];
    const result = await this.db.query<{ core_user_id: string }>(
      `SELECT DISTINCT core_user_id FROM identity_schema.desktop_devices
        WHERE tenant_id = $1 AND core_user_id = ANY($2::uuid[]) AND revoked_at IS NULL`,
      [tenantId, userIds],
    );
    return result.rows.map((row) => row.core_user_id);
  }
}
