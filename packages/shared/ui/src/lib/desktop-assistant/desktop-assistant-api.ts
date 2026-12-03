import { authFetch } from '../auth-fetch';
import {
  DESKTOP_API_ROOT,
  type DesktopDevice,
  type DesktopLinkCode,
  type LinkApproveResult,
  type LinkRequestInfo,
} from './desktop-assistant-contract';

/** Lỗi gọi API thiết bị: `message` đã là tiếng Việt, hiện thẳng được cho người dùng. */
export class DesktopAssistantApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'DesktopAssistantApiError';
  }
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

/** Chuẩn hoá mã người dùng gõ: bỏ khoảng trắng, viết hoa, thêm dấu gạch giữa nếu thiếu (`wxyz2345` → `WXYZ-2345`). */
export function normalizeUserCode(raw: string): string {
  const cleaned = raw.replace(/[\s-]+/g, '').toUpperCase();
  return cleaned.length === 8 ? `${cleaned.slice(0, 4)}-${cleaned.slice(4)}` : cleaned;
}

/** Mã đủ dạng `XXXX-XXXX` (chữ hoa và số). */
export function isUserCode(value: string): boolean {
  return /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(value);
}

/** Đọc danh sách máy từ dữ liệu server; bỏ mục sai dạng thay vì làm hỏng cả trang. */
export function parseDevices(raw: unknown): DesktopDevice[] {
  if (!Array.isArray(raw)) return [];
  const devices: DesktopDevice[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue;
    const item = entry as Record<string, unknown>;
    const id = text(item['id']);
    const createdAt = text(item['createdAt']);
    if (!id || !createdAt) continue;
    devices.push({
      id,
      deviceName: text(item['deviceName']) ?? 'Máy không tên',
      appVersion: text(item['appVersion']),
      os: text(item['os']) ?? 'windows',
      createdAt,
      lastSeenAt: text(item['lastSeenAt']),
      online: item['online'] === true,
    });
  }
  return devices;
}

async function errorOf(response: Response, fallback: string): Promise<DesktopAssistantApiError> {
  let message: string | null = null;
  try {
    const body = (await response.json()) as { message?: unknown };
    message = Array.isArray(body.message) ? text(body.message[0]) : text(body.message);
  } catch {
    // Không đọc được nội dung lỗi: dùng câu mặc định theo mã trạng thái.
  }
  return new DesktopAssistantApiError(message ?? fallback, response.status);
}

/** Các máy đã liên kết của người đang đăng nhập. Ném `DesktopAssistantApiError` khi không lấy được. */
export async function listDesktopDevices(): Promise<DesktopDevice[]> {
  let response: Response;
  try {
    response = await authFetch(`${DESKTOP_API_ROOT}/devices`, { cache: 'no-store' });
  } catch {
    throw new DesktopAssistantApiError('Không kết nối được máy chủ. Vui lòng thử lại.', 0);
  }
  if (!response.ok) throw await errorOf(response, 'Không tải được danh sách máy đã liên kết.');
  return parseDevices(await response.json());
}

/** Gỡ một máy: máy chủ vô hiệu khoá ngay và ngắt kết nối đang mở. */
export async function revokeDesktopDevice(id: string): Promise<void> {
  let response: Response;
  try {
    response = await authFetch(`${DESKTOP_API_ROOT}/devices/${encodeURIComponent(id)}`, { method: 'DELETE' });
  } catch {
    throw new DesktopAssistantApiError('Không kết nối được máy chủ. Vui lòng thử lại.', 0);
  }
  if (!response.ok && response.status !== 404) throw await errorOf(response, 'Không gỡ được máy này.');
}

const APPROVE_FALLBACK: Readonly<Record<number, string>> = {
  400: 'Mã không hợp lệ. Mã gồm 8 ký tự, dạng WXYZ-2345.',
  404: 'Mã không đúng hoặc đã hết hạn. Hãy mở lại "Liên kết tài khoản" trong trợ lý để lấy mã mới.',
  409: 'Mã này đã được dùng. Hãy lấy mã mới trong trợ lý.',
  410: 'Mã đã hết hạn. Hãy lấy mã mới trong trợ lý.',
  429: 'Bạn thử quá nhiều lần. Vui lòng đợi một lúc rồi thử lại.',
};

/** Đồng ý hoặc từ chối yêu cầu liên kết có mã `userCode` (người dùng đã đăng nhập bằng cookie; CSRF do `authFetch` gắn). */
export async function approveLinkRequest(userCode: string, approve: boolean): Promise<LinkApproveResult> {
  const code = normalizeUserCode(userCode);
  if (!isUserCode(code)) throw new DesktopAssistantApiError(APPROVE_FALLBACK[400] as string, 400);
  let response: Response;
  try {
    response = await authFetch(`${DESKTOP_API_ROOT}/link-requests/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userCode: code, approve }),
    });
  } catch {
    throw new DesktopAssistantApiError('Không kết nối được máy chủ. Vui lòng thử lại.', 0);
  }
  if (!response.ok) throw await errorOf(response, APPROVE_FALLBACK[response.status] ?? 'Không xử lý được yêu cầu liên kết.');
  let deviceName: string | null = null;
  try {
    deviceName = text(((await response.json()) as { deviceName?: unknown }).deviceName);
  } catch {
    // Server trả 204 hoặc không có nội dung: không sao.
  }
  return { approved: approve, deviceName };
}

/**
 * Cài một chạm: tạo mã một lần cho đúng người đang đăng nhập (server tạo sẵn yêu cầu đã duyệt, sống 15 phút). Đây là lần
 * đồng ý duy nhất; app nhận mã qua đường dẫn `svnerp-assistant://link?code=` rồi đổi lấy khoá thiết bị.
 */
export async function createLinkCode(): Promise<DesktopLinkCode> {
  let response: Response;
  try {
    response = await authFetch(`${DESKTOP_API_ROOT}/link-codes`, { method: 'POST' });
  } catch {
    throw new DesktopAssistantApiError('Không kết nối được máy chủ. Vui lòng thử lại.', 0);
  }
  if (!response.ok) {
    throw await errorOf(
      response,
      response.status === 429
        ? 'Bạn thử quá nhiều lần. Vui lòng đợi một lúc rồi thử lại.'
        : 'Không tạo được mã cài đặt. Vui lòng thử lại.',
    );
  }
  let body: Record<string, unknown> = {};
  try {
    body = (await response.json()) as Record<string, unknown>;
  } catch {
    // Trả lời không đọc được: xử lý như thiếu mã ngay dưới.
  }
  const deviceCode = text(body['deviceCode']);
  const expiresIn = typeof body['expiresIn'] === 'number' && body['expiresIn'] > 0 ? body['expiresIn'] : 900;
  if (!deviceCode) throw new DesktopAssistantApiError('Máy chủ trả mã cài đặt không hợp lệ. Vui lòng thử lại.', response.status);
  return { deviceCode, expiresIn };
}

/**
 * Tra thông tin máy đang xin liên kết bằng mã để người dùng đối chiếu tên máy trước khi đồng ý. Không có (404, mã hết hạn, máy
 * chủ chưa hỗ trợ) thì trả `null`: trang vẫn dùng được, chỉ không hiện tên máy. Không bao giờ ném lỗi.
 */
export async function describeLinkRequest(userCode: string): Promise<LinkRequestInfo | null> {
  const code = normalizeUserCode(userCode);
  if (!isUserCode(code)) return null;
  try {
    const response = await authFetch(`${DESKTOP_API_ROOT}/link-requests/describe?code=${encodeURIComponent(code)}`, {
      cache: 'no-store',
    });
    if (!response.ok) return null;
    const body = (await response.json()) as Record<string, unknown>;
    const deviceName = text(body['deviceName']);
    if (!deviceName) return null;
    return {
      userCode: text(body['userCode']) ?? code,
      deviceName,
      appVersion: text(body['appVersion']),
      expiresAt: text(body['expiresAt']),
    };
  } catch {
    return null;
  }
}
