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

/** Người được mời (không gồm người tạo), kèm chức danh và đơn vị nếu máy chủ có. */
export interface MeetingParticipant {
  readonly userId: string;
  readonly name: string;
  readonly positionName: string | null;
  readonly unitName: string | null;
}

/** Vai của người xem: chủ phòng (người tạo), người được mời, hay người cùng công ty mở bằng link. */
export type MeetingRole = 'owner' | 'invited' | 'link';

export interface Meeting {
  readonly id: string;
  readonly code: string;
  readonly url: string;
  readonly title: string;
  readonly description?: string;
  readonly createdBy: string;
  readonly scheduledAt?: string;
  /** Giờ kết thúc dự kiến (sau `scheduledAt`). */
  readonly endAt?: string;
  readonly createdAt?: string;
  /** Tên người tạo (người tổ chức). */
  readonly createdByName?: string;
  /** Người xem là người tạo; vắng thì so `createdBy` với người đang đăng nhập (máy chủ cũ). */
  readonly isOwner?: boolean;
  readonly role?: MeetingRole;
  readonly participants?: readonly MeetingParticipant[];
  /** Khách (người ngoài, không tài khoản) được vào bằng {@link Meeting.guestUrl}. */
  readonly allowGuests?: boolean;
  /** Link dành cho khách; máy chủ chỉ trả cho người tạo khi đang bật cho khách. */
  readonly guestUrl?: string;
}

export interface CreateMeetingRequest {
  readonly title: string;
  readonly scheduledAt?: string;
  /** Giờ kết thúc (cần `scheduledAt`, phải sau nó). */
  readonly endAt?: string;
  readonly description?: string;
  readonly allowGuests?: boolean;
  /** Người được mời (id người dùng); mỗi người nhận thông báo mời họp. Lịch biểu tạo phòng cho lịch thì không gửi (lịch tự thông báo). */
  readonly participantUserIds?: readonly string[];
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
  /** Bật/tắt cho khách vào họp (chỉ người tạo). */
  setGuests?(id: string, allowGuests: boolean): Promise<Meeting>;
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
  const endAt = str(item['endAt']);
  const createdAt = str(item['createdAt']);
  const createdByName = str(item['createdByName']);
  const guestUrl = str(item['guestUrl']);
  const role = item['role'] === 'owner' || item['role'] === 'invited' || item['role'] === 'link' ? item['role'] : undefined;
  const participants = Array.isArray(item['participants'])
    ? item['participants'].flatMap((raw): MeetingParticipant[] => {
        if (!raw || typeof raw !== 'object') return [];
        const entry = raw as Record<string, unknown>;
        const userId = str(entry['userId']);
        if (!userId) return [];
        return [{ userId, name: str(entry['name']) ?? 'Người dùng', positionName: str(entry['positionName']) ?? null, unitName: str(entry['unitName']) ?? null }];
      })
    : undefined;
  return {
    id,
    code,
    title,
    url: str(item['url']) ?? `${origin}/meet/${encodeURIComponent(code)}`,
    createdBy: str(item['createdBy']) ?? '',
    ...(description ? { description } : {}),
    ...(scheduledAt ? { scheduledAt } : {}),
    ...(endAt ? { endAt } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(createdByName ? { createdByName } : {}),
    ...(typeof item['isOwner'] === 'boolean' ? { isOwner: item['isOwner'] } : {}),
    ...(role ? { role } : {}),
    ...(participants ? { participants } : {}),
    ...(typeof item['allowGuests'] === 'boolean' ? { allowGuests: item['allowGuests'] } : {}),
    ...(guestUrl ? { guestUrl } : {}),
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
  async setGuests(id, allowGuests) {
    const meeting = asMeeting(await http(`${MEETINGS_API_ROOT}/${encodeURIComponent(id)}`, json('PATCH', { allowGuests })));
    if (!meeting) throw new MeetingApiError('Máy chủ trả về dữ liệu cuộc họp không hợp lệ.', 502);
    return meeting;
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

/* ------------------------------ Khách (người ngoài, không tài khoản) ------------------------------ */

/** Đường của realtime-api cho khách: xem trước, xin phiên (cookie `ep_meet_guest`), đọc phiên, rời phiên. */
export const MEETING_GUEST_API_ROOT = '/api/realtime/v1/meetings/guest';
/** Khách vào khi phòng chưa có người trong công ty: chờ rồi thử lại, mỗi lần cách nhau ngần này (tối đa {@link GUEST_WAIT_MAX_MS}). */
const GUEST_WAIT_RETRY_MS = 4_000;
const GUEST_WAIT_MAX_MS = 30 * 60_000;

export interface MeetingGuestSession {
  readonly guestId: string;
  readonly name: string;
  readonly code: string;
  readonly org: string;
}

/** Gọi đường của khách: KHÔNG dùng `authFetch` (khách không có phiên để làm mới), cookie khách vẫn đi kèm vì cùng gốc. */
async function guestHttp(path: string, init: RequestInit = {}): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(path, { cache: 'no-store', credentials: 'same-origin', ...init });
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
    throw new MeetingApiError(message, response.status);
  }
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function asGuestSession(value: unknown): MeetingGuestSession | null {
  if (!value || typeof value !== 'object') return null;
  const item = value as Record<string, unknown>;
  const guestId = str(item['guestId']);
  const name = str(item['name']);
  const code = str(item['code']);
  const org = str(item['org']);
  return guestId && name && code && org ? { guestId, name, code, org } : null;
}

export const meetingGuestApi = {
  /** Tên cuộc họp (để hiện trước khi khách nhập tên). Không có / không cho khách: 404. */
  async preview(org: string, code: string): Promise<{ readonly title: string; readonly code: string }> {
    const body = (await guestHttp(`${MEETING_GUEST_API_ROOT}/preview?${new URLSearchParams({ org, code })}`)) as Record<string, unknown> | undefined;
    const title = str(body?.['title']);
    if (!title) throw new MeetingApiError('Cuộc họp không tồn tại, đã đóng hoặc không cho khách tham gia.', 404);
    return { title, code: str(body?.['code']) ?? code };
  },
  /** Phiên khách đang có (tải lại trang), không có thì `null`. */
  async session(): Promise<MeetingGuestSession | null> {
    try {
      return asGuestSession(((await guestHttp(`${MEETING_GUEST_API_ROOT}/session`)) as { session?: unknown } | undefined)?.session);
    } catch {
      return null;
    }
  },
  /** Xin (hoặc đổi tên) phiên khách cho một cuộc họp. */
  async join(org: string, code: string, name: string): Promise<{ readonly session: MeetingGuestSession; readonly title: string }> {
    const body = (await guestHttp(MEETING_GUEST_API_ROOT, json('POST', { org, code, name }))) as Record<string, unknown> | undefined;
    const session = asGuestSession(body?.['session']);
    const title = str((body?.['meeting'] as Record<string, unknown> | undefined)?.['title']);
    if (!session || !title) throw new MeetingApiError('Máy chủ trả về dữ liệu không hợp lệ.', 502);
    return { session, title };
  },
  async leave(): Promise<void> {
    await guestHttp(MEETING_GUEST_API_ROOT, { method: 'DELETE' }).catch(() => undefined);
  },
};

/**
 * `MeetingApi` cho trang của KHÁCH: cuộc họp đã biết (tên lấy từ lúc xin phiên), vào phòng bằng cùng sự kiện socket `meeting.join` (máy chủ nhận ra
 * socket khách). Phòng chưa có người trong công ty (`not_started`) thì chờ và thử lại; `onWaiting` báo giao diện hiện "đang chờ người tổ chức".
 */
export function createGuestMeetingApi(
  meeting: Meeting,
  hooks: { readonly onWaiting?: (waiting: boolean) => void; readonly cancelled?: () => boolean; readonly wait?: (ms: number) => Promise<void> } = {},
): MeetingApi {
  const wait = hooks.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const unsupported = async (): Promise<never> => {
    throw new MeetingApiError('Khách không dùng được chức năng này.', 403);
  };
  return {
    create: unsupported,
    mine: async () => [],
    remove: unsupported,
    async byCode(code) {
      if (code.toLowerCase() !== meeting.code.toLowerCase()) throw new MeetingApiError('Cuộc họp không tồn tại hoặc bạn không có quyền.', 404);
      return meeting;
    },
    async join(code) {
      const started = Date.now();
      let ack = await sendJoin(code);
      try {
        for (let attempt = 0; !ack.ok; attempt += 1) {
          const waiting = ack.error === 'not_started';
          const offline = ack.error === 'unavailable' && attempt < JOIN_RETRIES;
          if ((!waiting && !offline) || hooks.cancelled?.() || Date.now() - started > GUEST_WAIT_MAX_MS) break;
          if (waiting) hooks.onWaiting?.(true);
          await wait(waiting ? GUEST_WAIT_RETRY_MS : JOIN_RETRY_MS);
          if (hooks.cancelled?.()) break;
          ack = await sendJoin(code);
        }
      } finally {
        hooks.onWaiting?.(false);
      }
      if (!ack.ok) {
        const message = hooks.cancelled?.() ? 'Đã huỷ vào cuộc họp.' : ack.message || 'Không vào được cuộc họp.';
        throw new MeetingApiError(message, STATUS_OF[ack.error] ?? 0);
      }
      const joined = asJoin({ call: ack.call });
      if (!joined) throw new MeetingApiError('Máy chủ trả về dữ liệu phòng họp không hợp lệ.', 502);
      return joined;
    },
  };
}
