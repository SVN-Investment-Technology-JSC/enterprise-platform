import type {
  AcceptPersonalInviteBody,
  AcceptPersonalInviteResponse,
  AddFriendResponse,
  ConnectConversationView,
  ConnectDiaryComment,
  ConnectDiaryPage,
  ConnectDiaryPost,
  ConnectDiaryVisibility,
  ConnectFriendInviteLink,
  ConnectPersonalEventItem,
  ConnectPersonalFriendsResponse,
  ConnectPersonalHome,
  ConnectPersonalInvitePreview,
  ConnectPersonalSessionResponse,
  ConnectPersonalSpaceAdmin,
  ConnectPersonalSpaceSettings,
  CreatePersonalGroupBody,
  InitiateDiaryMediaResponse,
} from '@enterprise-platform/contracts-connect';
import { authFetch } from '@enterprise-platform/shared-ui';
import { ConnectApiError, CUSTOMER_API_ROOT, customerFetch } from '../connect-api';

/**
 * Gọi API của VÙNG CÁ NHÂN (phần W7). Thẻ cá nhân (Bearer `cx1`) lấy bằng phiên TÀI KHOẢN (`POST personal/session`, cookie `ep_connect_id`) và chỉ giữ trong bộ nhớ:
 * không ghi cookie để không đè phiên doanh nghiệp đang mở trên cùng trình duyệt. Thẻ sắp hết hạn thì tự xin lại (máy chủ dùng lại đúng phiên, chỉ ký thẻ mới).
 */
type Session = ConnectPersonalSessionResponse;

let current: Session | null = null;
let pending: Promise<Session> | null = null;
const listeners = new Set<(session: Session | null) => void>();

async function read<T>(response: Response): Promise<T> {
  if (response.status === 204) return undefined as T;
  const payload = (await response.json().catch(() => ({}))) as { message?: string | string[]; code?: string };
  if (!response.ok) {
    const message = Array.isArray(payload.message) ? payload.message[0] : payload.message;
    throw Object.assign(new ConnectApiError(message ?? 'Có lỗi xảy ra. Vui lòng thử lại.', response.status), { code: payload.code });
  }
  return payload as T;
}

const fresh = (session: Session | null) => Boolean(session && Date.parse(session.accessExpiresAt) - Date.now() > 60_000);

/** Phiên cá nhân hiện tại (xin mới khi chưa có / sắp hết hạn). Chưa đăng nhập tài khoản → lỗi 401. */
export async function personalSession(force = false): Promise<Session> {
  if (!force && fresh(current)) return current as Session;
  pending ??= customerFetch(`${CUSTOMER_API_ROOT}/personal/session`, { method: 'POST' })
    .then((r) => read<Session>(r))
    .then((session) => {
      current = session;
      for (const listener of listeners) listener(session);
      return session;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

/** Thẻ đang có (đồng bộ, cho `setCustomerChatBearer`); hết hạn thì xin lại ngầm và tạm trả thẻ cũ. */
export function personalBearer(): string | null {
  if (current && !fresh(current)) void personalSession().catch(() => undefined);
  return current?.accessToken ?? null;
}

export function onPersonalSession(listener: (session: Session | null) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Đăng xuất tài khoản: quên thẻ cá nhân. */
export function forgetPersonalSession(): void {
  current = null;
  for (const listener of listeners) listener(null);
}

async function personalCall<T>(path: string, method = 'GET', body?: unknown, retry = true): Promise<T> {
  const session = await personalSession();
  const response = await fetch(`${CUSTOMER_API_ROOT}/personal${path}`, {
    method, cache: 'no-store', credentials: 'omit',
    headers: { authorization: `Bearer ${session.accessToken}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (response.status === 401 && retry) {
    await personalSession(true);
    return personalCall<T>(path, method, body, false);
  }
  return read<T>(response);
}

/** Lõi chat với thẻ cá nhân (cùng `chat/*` như doanh nghiệp). */
async function chatCall<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const session = await personalSession();
  const response = await fetch(`${CUSTOMER_API_ROOT}/chat${path}`, {
    method, cache: 'no-store', credentials: 'omit',
    headers: { authorization: `Bearer ${session.accessToken}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return read<T>(response);
}

const query = (params: Record<string, string | undefined>) => {
  const entries = Object.entries(params).filter((entry): entry is [string, string] => Boolean(entry[1]));
  return entries.length ? `?${new URLSearchParams(entries)}` : '';
};

export const personalApi = {
  home: () => personalCall<ConnectPersonalHome>('/home'),
  conversation: (id: string) => chatCall<ConnectConversationView>(`/conversations/${id}`),
  friends: () => personalCall<ConnectPersonalFriendsResponse>('/friends'),
  addByPhone: (phone: string, message?: string) => personalCall<AddFriendResponse>('/friends/requests', 'POST', { phone, ...(message ? { message } : {}) }),
  respond: (id: string, accept: boolean) => personalCall<ConnectPersonalFriendsResponse>(`/friends/requests/${id}/${accept ? 'accept' : 'decline'}`, 'POST'),
  cancelRequest: (id: string) => personalCall<void>(`/friends/requests/${id}`, 'DELETE'),
  friendLink: (body: { expiresInHours?: number; maxUses?: number } = {}) => personalCall<ConnectFriendInviteLink>('/friends/invite-link', 'POST', body),
  friendChat: (id: string) => personalCall<{ conversationId: string }>(`/friends/${id}/chat`, 'POST'),
  unfriend: (id: string) => personalCall<void>(`/friends/${id}`, 'DELETE'),
  block: (id: string) => personalCall<void>(`/blocks/${id}`, 'POST'),
  unblock: (id: string) => personalCall<void>(`/blocks/${id}`, 'DELETE'),
  createGroup: (body: CreatePersonalGroupBody) => personalCall<ConnectConversationView>('/groups', 'POST', body),
  events: (upcoming = true) => personalCall<ConnectPersonalEventItem[]>(`/events${upcoming ? '?upcoming=1' : ''}`),
  diary: (params: { scope?: 'mine' | 'feed'; author?: string; before?: string } = {}) => personalCall<ConnectDiaryPage>(`/diary${query(params)}`),
  createPost: (body: { body: string; visibility?: ConnectDiaryVisibility; mediaIds?: string[] }) => personalCall<ConnectDiaryPost>('/diary', 'POST', body),
  updatePost: (id: string, body: { body?: string; visibility?: ConnectDiaryVisibility }) => personalCall<ConnectDiaryPost>(`/diary/${id}`, 'PATCH', body),
  deletePost: (id: string) => personalCall<void>(`/diary/${id}`, 'DELETE'),
  like: (id: string, liked: boolean) => personalCall<ConnectDiaryPost>(`/diary/${id}/like`, 'PUT', { liked }),
  comments: (id: string) => personalCall<ConnectDiaryComment[]>(`/diary/${id}/comments`),
  addComment: (id: string, body: string) => personalCall<ConnectDiaryComment[]>(`/diary/${id}/comments`, 'POST', { body }),
  deleteComment: (id: string, commentId: string) => personalCall<void>(`/diary/${id}/comments/${commentId}`, 'DELETE'),
  uploadImage: async (file: File): Promise<string> => {
    const init = await personalCall<InitiateDiaryMediaResponse>('/diary/media/uploads', 'POST', { fileName: file.name, contentType: file.type || 'application/octet-stream', sizeBytes: file.size });
    const put = await fetch(init.uploadUrl, { method: 'PUT', headers: init.uploadHeaders, body: file });
    if (!put.ok) throw new ConnectApiError('Không tải được ảnh lên. Vui lòng thử lại.', put.status);
    await personalCall(`/diary/media/${init.id}/complete`, 'POST');
    return init.id;
  },
  /** Công khai: xem trước lời mời kết bạn / nhóm cá nhân. */
  invitePreview: (code: string) => fetch(`${CUSTOMER_API_ROOT}/personal/invite-preview?code=${encodeURIComponent(code)}`, { cache: 'no-store', credentials: 'omit' }).then((r) => read<ConnectPersonalInvitePreview>(r)),
  /** Thẻ TÀI KHOẢN (cookie): nhận lời mời của vùng cá nhân. */
  accept: (body: AcceptPersonalInviteBody) => customerFetch(`${CUSTOMER_API_ROOT}/personal/invites/accept`, { method: 'POST', body: JSON.stringify(body) }).then((r) => read<AcceptPersonalInviteResponse>(r)),
};

/** Super admin › SVN Connect › "Vùng Cá nhân". */
export const personalAdminApi = {
  get: () => authFetch('/api/platform/v1/connect-admin/personal-space', { cache: 'no-store' }).then((r) => read<ConnectPersonalSpaceAdmin>(r)),
  save: (patch: Partial<ConnectPersonalSpaceSettings>) =>
    authFetch('/api/platform/v1/connect-admin/personal-space', { method: 'PUT', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) }).then((r) => read<ConnectPersonalSpaceAdmin>(r)),
};
