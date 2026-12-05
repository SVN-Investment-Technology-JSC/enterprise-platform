import { CALL_MEETING_JOIN_CLIENT_EVENT, type CallAck, type CallErrorCode, type CallState, type CallTokenResponse } from '@enterprise-platform/contracts-realtime';
import { authFetch, requestRealtime } from '@enterprise-platform/shared-ui';

/**
 * Họp bằng link: lớp truy cập dữ liệu MỎNG. Mọi tên đường dẫn và dạng dữ liệu của máy chủ nằm ở tệp này (và `meeting-link.ts`), để khi
 * máy chủ chốt API (`docs/meeting-link-api.md`) chỉ phải sửa ở đây. Dữ liệu từ máy chủ được chuẩn hoá (`asMeeting`, `asJoin`) nên sai dạng
 * thì báo lỗi gọn, không làm hỏng giao diện.
 */

/** Core API (có DB công ty): tạo / liệt kê / tra theo mã / thu hồi cuộc họp (`docs/meeting-link-api.md` mục 1). */
export const MEETINGS_API_ROOT = '/api/platform/v1/meetings';
/** Sự kiện socket vào phòng họp (`docs/meeting-link-api.md` mục 2; hằng `CALL_MEETING_JOIN_CLIENT_EVENT` của máy chủ). Trả `CallAck`; thẻ LiveKit xin ở `POST calls/:id/token` như cuộc gọi. */
export const MEETING_JOIN_EVENT = CALL_MEETING_JOIN_CLIENT_EVENT;
/** Cửa sổ họp là trang mới nên socket realtime thường chưa nối lúc bấm Tham gia: thử lại ngần này lần (mỗi 400 ms) trước khi báo mất mạng. */
const JOIN_RETRIES = 30;
const JOIN_RETRY_MS = 400;

export interface Meeting {
  readonly id: string;
  readonly code: string;
  readonly url: string;
  readonly title: string;
  readonly description?: string;
  readonly createdBy: string;
  readonly scheduledAt?: string;
  readonly createdAt?: string;
}

export interface CreateMeetingRequest {
  readonly title: string;
  readonly scheduledAt?: string;
  readonly description?: string;
}

export interface MeetingJoin {
  readonly call: CallState;
  /** Thẻ vào phòng nếu máy chủ trả kèm; vắng thì dùng `POST calls/:id/token` như cuộc gọi. */
  readonly token?: CallTokenResponse;
  readonly meeting?: Meeting;
}

/** Lỗi từ máy chủ kèm mã HTTP: giao diện phân biệt chưa đăng nhập (401), không có / không quyền (403, 404), đầy phòng (409/429). */
export class MeetingApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'MeetingApiError';
  }
}

export interface MeetingApi {
  create(input: CreateMeetingRequest): Promise<Meeting>;
  mine(): Promise<readonly Meeting[]>;
  byCode(code: string): Promise<Meeting>;
  remove(id: string): Promise<void>;
  join(code: string): Promise<MeetingJoin>;
}

const str = (value: unknown): string | undefined => (typeof value === 'string' && value.length > 0 ? value : undefined);

/** Chỉ nhận cuộc họp có đủ id, mã, tên; địa chỉ `url` thiếu thì tự dựng từ mã. */
export function asMeeting(value: unknown, origin = typeof window === 'undefined' ? '' : window.location.origin): Meeting | null {
  if (!value || typeof value !== 'object') return null;
  const item = value as Record<string, unknown>;
  const id = str(item['id']);
  const code = str(item['code']);
  const title = str(item['title']);
  if (!id || !code || !title) return null;
  const description = str(item['description']);
  const scheduledAt = str(item['scheduledAt']);
  const createdAt = str(item['createdAt']);
  return {
    id,
    code,
    title,
    url: str(item['url']) ?? `${origin}/meet/${encodeURIComponent(code)}`,
    createdBy: str(item['createdBy']) ?? '',
    ...(description ? { description } : {}),
    ...(scheduledAt ? { scheduledAt } : {}),
    ...(createdAt ? { createdAt } : {}),
  };
}

function asToken(value: unknown, fallbackUrl?: string): CallTokenResponse | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const item = value as Record<string, unknown>;
  const url = str(item['url']) ?? fallbackUrl;
  const token = str(item['token']);
  if (!url || !token) return undefined;
  return { url, token, roomName: str(item['roomName']) ?? '', identity: str(item['identity']) ?? '', isHost: item['isHost'] === true };
}

/** Thân trả về của `join`: `{ call, token? , meeting? }`, thẻ có thể là đối tượng `{url, token}` hoặc `token` + `url` ở ngoài. */
export function asJoin(value: unknown): MeetingJoin | null {
  if (!value || typeof value !== 'object') return null;
  const body = value as Record<string, unknown>;
  const call = body['call'] as { callId?: unknown; participants?: unknown } | undefined;
  if (!call || typeof call.callId !== 'string' || !Array.isArray(call.participants)) return null;
  const rawToken = body['token'];
  const token =
    typeof rawToken === 'string' ? asToken({ ...body, token: rawToken }) : asToken(rawToken, str(body['url'])) ?? asToken(body['livekit'], str(body['url']));
  const meeting = asMeeting(body['meeting']);
  return { call: call as unknown as CallState, ...(token ? { token } : {}), ...(meeting ? { meeting } : {}) };
}

async function http(path: string, init: RequestInit = {}): Promise<unknown> {
  let response: Response;
  try {
    response = await authFetch(path, { cache: 'no-store', ...init });
  } catch {
    throw new MeetingApiError('Chưa kết nối được máy chủ, vui lòng kiểm tra mạng rồi thử lại.', 0);
  }
  if (!response.ok) {
    let message = 'Không thực hiện được, vui lòng thử lại.';
    try {
      const body = (await response.json()) as { message?: unknown };
      const text = Array.isArray(body.message) ? body.message[0] : body.message;
      if (typeof text === 'string' && text) message = text;
    } catch {
      // Giữ câu mặc định.
    }
    if (response.status === 401) message = 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.';
    throw new MeetingApiError(message, response.status);
  }
  if (response.status === 204) return undefined;
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/** Mã lỗi `CallAck` -> mã kiểu HTTP để giao diện xử lý chung: không có 404, bị mời ra 403, đủ người / đang bận 409, quá nhanh 429, mất mạng / tắt tính năng 0. */
const STATUS_OF: Partial<Record<CallErrorCode, number>> = { not_found: 404, forbidden: 403, too_many: 409, busy: 409, rate_limited: 429, invalid: 404, ended: 404 };

async function sendJoin(code: string): Promise<CallAck> {
  try {
    const ack = await requestRealtime<CallAck | undefined>(MEETING_JOIN_EVENT, { code });
    if (ack && typeof ack === 'object' && 'ok' in ack) return ack;
  } catch {
    // rơi xuống lời báo mất kết nối
  }
  return { ok: false, error: 'unavailable', message: 'Chưa kết nối máy chủ, vui lòng kiểm tra mạng rồi thử lại.' };
}

const json = (method: string, body: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export const meetingApi: MeetingApi = {
  async create(input) {
    const meeting = asMeeting(await http(MEETINGS_API_ROOT, json('POST', input)));
    if (!meeting) throw new MeetingApiError('Máy chủ trả về dữ liệu cuộc họp không hợp lệ.', 502);
    return meeting;
  },
  async mine() {
    const body = await http(`${MEETINGS_API_ROOT}/mine`);
    const list = Array.isArray(body) ? body : (body as { items?: unknown } | undefined)?.items;
    return Array.isArray(list) ? list.map((item) => asMeeting(item)).filter((item): item is Meeting => item !== null) : [];
  },
  async byCode(code) {
    const meeting = asMeeting(await http(`${MEETINGS_API_ROOT}/by-code/${encodeURIComponent(code)}`));
    if (!meeting) throw new MeetingApiError('Cuộc họp không tồn tại hoặc bạn không có quyền.', 404);
    return meeting;
  },
  async remove(id) {
    await http(`${MEETINGS_API_ROOT}/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  async join(code) {
    let ack = await sendJoin(code);
    for (let attempt = 0; attempt < JOIN_RETRIES && !ack.ok && ack.error === 'unavailable'; attempt += 1) {
      await new Promise<void>((resolve) => setTimeout(resolve, JOIN_RETRY_MS));
      ack = await sendJoin(code);
    }
    if (!ack.ok) throw new MeetingApiError(ack.message || 'Không vào được cuộc họp.', STATUS_OF[ack.error] ?? 0);
    const joined = asJoin({ call: ack.call });
    if (!joined) throw new MeetingApiError('Máy chủ trả về dữ liệu phòng họp không hợp lệ.', 502);
    return joined;
  },
};
