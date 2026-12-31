import {
  CHAT_API_ROOT,
  PEOPLE_API_ROOT,
  PEOPLE_ORGANIZATION_API_PATH,
  PROFILE_API_ROOT,
  type ChatAttachmentPreview,
  type ChatAttachmentUrl,
  type ChatAttachmentView,
  type ChatConversationList,
  type ChatConversationView,
  type ChatGroupInfo,
  type ChatJoinPreview,
  type ChatJoinResult,
  type ChatNoteView,
  type ChatPollView,
  type CreateChatPollRequest,
  type SaveChatNoteRequest,
  type UpdateChatGroupSettingsRequest,
  type ChatLocationTrailResponse,
  type ChatMarkUnreadResponse,
  type ChatMessagePage,
  type ChatMessageSearchPage,
  type ChatMessageView,
  type ChatPinList,
  type ChatReadAllResponse,
  type ChatSaveMessageResponse,
  type ChatGlobalFileSearchPage,
  type ChatGlobalMessageSearchPage,
  type ChatMyGroupsResponse,
  type ChatSavedMessagePage,
  type ChatSavedMessagesQuery,
  type ChatSettings,
  type UpdateChatSettingsRequest,
  type ChatReaction,
  type ChatSharedKind,
  type ChatSharedPage,
  type ChatUnreadSummary,
  type ForwardChatMessageResponse,
  type InitiateChatAttachmentResponse,
  type MyProfile,
  type PeopleDirectory,
  type PeopleOrganization,
  type SendChatMessageRequest,
  type UpdateChatLocationRequest,
  type SetChatGroupAvatarRequest,
  type SendChatMessageResponse,
  type UpdateChatConversationRequest,
  type UpdateChatMessageRequest,
} from '@enterprise-platform/contracts-chat';
import type { PresenceSnapshot } from '@enterprise-platform/contracts-realtime';
import { authFetch } from '@enterprise-platform/shared-ui';
import { chatFileContentType } from './chat-file-type';

export class ChatApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ChatApiError';
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await authFetch(path, { cache: 'no-store', ...init });
  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as { message?: string | string[] };
    const message = Array.isArray(payload.message) ? payload.message[0] : payload.message;
    if (response.status === 401) throw new ChatApiError('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.', 401);
    throw new ChatApiError(message || `Máy chủ trả về lỗi (HTTP ${response.status}).`, response.status);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

const conversation = (id: string) => `${CHAT_API_ROOT}/conversations/${encodeURIComponent(id)}`;
const message = (id: string) => `${CHAT_API_ROOT}/messages/${encodeURIComponent(id)}`;

/** Gọi API chat nội bộ, danh bạ và hồ sơ của core (luôn có, không phụ thuộc phân hệ nào). */
export const chatApi = {
  conversations: () => request<ChatConversationList>(`${CHAT_API_ROOT}/conversations`),
  unread: () => request<ChatUnreadSummary>(`${CHAT_API_ROOT}/unread`),
  conversation: (id: string) => request<ChatConversationView>(conversation(id)),
  company: () => request<ChatConversationView>(`${CHAT_API_ROOT}/conversations/company`),
  direct: (userId: string) => request<ChatConversationView>(`${CHAT_API_ROOT}/conversations/direct`, json('POST', { userId })),
  group: (title: string, memberIds: readonly string[]) =>
    request<ChatConversationView>(`${CHAT_API_ROOT}/conversations/group`, json('POST', { title, memberIds })),
  update: (id: string, patch: UpdateChatConversationRequest) => request<ChatConversationView>(conversation(id), json('PATCH', patch)),
  addMembers: (id: string, userIds: readonly string[]) =>
    request<ChatConversationView>(`${conversation(id)}/members`, json('POST', { userIds })),
  removeMember: (id: string, userId: string) =>
    request<ChatConversationView>(`${conversation(id)}/members/${encodeURIComponent(userId)}`, { method: 'DELETE' }),
  /** Rời nhóm; `silent` = rời trong im lặng (chỉ trưởng/phó nhóm biết). */
  leave: (id: string, options: { readonly silent?: boolean } = {}) =>
    request<void>(`${conversation(id)}/leave`, options.silent ? json('POST', { silent: true }) : { method: 'POST' }),
  /** Xoá hội thoại phía mình: xoá lịch sử phía mình rồi ẩn cuộc khỏi danh sách (không rời nhóm); người khác vẫn thấy đủ. */
  deleteConversation: (id: string) => request<void>(`${conversation(id)}/delete`, { method: 'POST' }),
  /** Xoá lịch sử trò chuyện phía mình (người khác vẫn thấy đủ). */
  clearHistory: (id: string) => request<void>(`${conversation(id)}/clear`, { method: 'POST' }),
  /* ---- Quản lý nhóm kiểu Zalo (migration 0056) ---- */
  /** Vai trò từng thành viên, thiết lập nhóm, liên kết mời và yêu cầu chờ duyệt (chỉ trưởng/phó nhóm thấy). */
  groupInfo: (id: string) => request<ChatGroupInfo>(`${conversation(id)}/group-info`),
  updateGroupSettings: (id: string, patch: UpdateChatGroupSettingsRequest) =>
    request<ChatGroupInfo>(`${conversation(id)}/group-settings`, json('PATCH', patch)),
  setMemberRole: (id: string, userId: string, role: 'deputy' | 'member') =>
    request<ChatGroupInfo>(`${conversation(id)}/members/${encodeURIComponent(userId)}/role`, json('PUT', { role })),
  transferOwner: (id: string, userId: string) => request<ChatGroupInfo>(`${conversation(id)}/transfer-owner`, json('POST', { userId })),
  dissolveGroup: (id: string) => request<void>(`${conversation(id)}/dissolve`, { method: 'POST' }),
  createInvite: (id: string) => request<ChatGroupInfo>(`${conversation(id)}/invite`, { method: 'POST' }),
  revokeInvite: (id: string) => request<ChatGroupInfo>(`${conversation(id)}/invite`, { method: 'DELETE' }),
  approveJoin: (id: string, userId: string) =>
    request<ChatGroupInfo>(`${conversation(id)}/join-requests/${encodeURIComponent(userId)}/approve`, { method: 'POST' }),
  rejectJoin: (id: string, userId: string) =>
    request<ChatGroupInfo>(`${conversation(id)}/join-requests/${encodeURIComponent(userId)}`, { method: 'DELETE' }),
  joinPreview: (token: string) => request<ChatJoinPreview>(`${CHAT_API_ROOT}/conversations/join/${encodeURIComponent(token)}`),
  joinByLink: (token: string) => request<ChatJoinResult>(`${CHAT_API_ROOT}/conversations/join/${encodeURIComponent(token)}`, { method: 'POST' }),
  notes: (id: string) => request<{ notes: readonly ChatNoteView[] }>(`${conversation(id)}/notes`),
  createNote: (id: string, body: SaveChatNoteRequest) => request<ChatNoteView>(`${conversation(id)}/notes`, json('POST', body)),
  updateNote: (id: string, noteId: string, body: SaveChatNoteRequest) =>
    request<ChatNoteView>(`${conversation(id)}/notes/${encodeURIComponent(noteId)}`, json('PATCH', body)),
  deleteNote: (id: string, noteId: string) => request<void>(`${conversation(id)}/notes/${encodeURIComponent(noteId)}`, { method: 'DELETE' }),
  polls: (id: string) => request<{ polls: readonly ChatPollView[] }>(`${conversation(id)}/polls`),
  createPoll: (id: string, body: CreateChatPollRequest) => request<ChatPollView>(`${conversation(id)}/polls`, json('POST', body)),
  votePoll: (id: string, pollId: string, optionIds: readonly string[]) =>
    request<ChatPollView>(`${conversation(id)}/polls/${encodeURIComponent(pollId)}/votes`, json('PUT', { optionIds })),
  addPollOption: (id: string, pollId: string, label: string) =>
    request<ChatPollView>(`${conversation(id)}/polls/${encodeURIComponent(pollId)}/options`, json('POST', { label })),
  closePoll: (id: string, pollId: string) => request<ChatPollView>(`${conversation(id)}/polls/${encodeURIComponent(pollId)}/close`, { method: 'POST' }),
  deletePoll: (id: string, pollId: string) => request<void>(`${conversation(id)}/polls/${encodeURIComponent(pollId)}`, { method: 'DELETE' }),
  /** Ảnh/video, tệp, liên kết đã gửi trong cuộc (mới đến cũ); `before` là `nextBefore` của trang trước; `after` lấy mục mới hơn mốc (cũ đến mới, `nextAfter`). */
  shared: (id: string, kind: ChatSharedKind, options: { readonly before?: string | null; readonly after?: string | null; readonly limit?: number } = {}) => {
    const query = new URLSearchParams({ kind });
    if (options.before) query.set('before', options.before);
    if (options.after) query.set('after', options.after);
    if (options.limit) query.set('limit', String(options.limit));
    return request<ChatSharedPage>(`${conversation(id)}/shared?${query.toString()}`);
  },
  /** Đặt ảnh nhóm từ một ảnh đã gửi trong chính nhóm đó. */
  setGroupAvatar: (id: string, attachmentId: string) =>
    request<ChatConversationView>(`${conversation(id)}/avatar`, json('PUT', { attachmentId } satisfies SetChatGroupAvatarRequest)),
  removeGroupAvatar: (id: string) => request<ChatConversationView>(`${conversation(id)}/avatar`, { method: 'DELETE' }),
  messages: (id: string, before?: string) =>
    request<ChatMessagePage>(`${conversation(id)}/messages${before ? `?before=${encodeURIComponent(before)}` : ''}`),
  send: (id: string, body: SendChatMessageRequest) => request<SendChatMessageResponse>(`${conversation(id)}/messages`, json('POST', body)),
  /** Bản đồ dùng cho thẻ vị trí: `google` (ảnh kiểu Google Maps lấy qua máy chủ) hoặc `osm` (client tự vẽ ô OpenStreetMap). */
  mapConfig: () => request<{ provider: 'google' | 'osm' }>(`${CHAT_API_ROOT}/map-config`),
  /** Chia sẻ vị trí trực tiếp: người gửi báo vị trí mới (máy chủ bỏ qua lần đến dưới 5 giây). `live: false` = đã hết hạn hoặc đã dừng. */
  updateLocation: (conversationId: string, messageId: string, body: UpdateChatLocationRequest) =>
    request<{ live: boolean }>(`${conversation(conversationId)}/messages/${encodeURIComponent(messageId)}/location`, json('POST', body)),
  stopLocation: (conversationId: string, messageId: string) =>
    request<{ message: ChatMessageView }>(`${conversation(conversationId)}/messages/${encodeURIComponent(messageId)}/location/stop`, { method: 'POST' }),
  /** Hành trình (các điểm theo thứ tự) và vị trí hiện tại của một lần chia sẻ trực tiếp. */
  locationTrail: (conversationId: string, messageId: string) =>
    request<ChatLocationTrailResponse>(`${conversation(conversationId)}/messages/${encodeURIComponent(messageId)}/location/trail`),
  /** Cài đặt chat của chính mình (ví dụ "Ẩn trạng thái đã xem"). */
  settings: () => request<ChatSettings>(`${CHAT_API_ROOT}/settings`),
  updateSettings: (settings: UpdateChatSettingsRequest) => request<ChatSettings>(`${CHAT_API_ROOT}/settings`, json('PUT', settings)),
  /** "Đánh dấu đã đọc tất cả": mọi cuộc của mình trong một lệnh; trả số cuộc vừa chuyển sang đã đọc (0 nếu bấm lặp trong vài giây). */
  readAll: () => request<ChatReadAllResponse>(`${CHAT_API_ROOT}/conversations/read-all`, { method: 'POST' }),
  markRead: (id: string, messageId: string) => request<ChatConversationView>(`${conversation(id)}/read`, json('POST', { messageId })),
  edit: (id: string, body: UpdateChatMessageRequest) => request<ChatMessageView>(message(id), json('PATCH', body)),
  recall: (id: string) => request<ChatMessageView>(message(id), { method: 'DELETE' }),
  react: (id: string, reaction: ChatReaction | null) => request<ChatMessageView>(`${message(id)}/reaction`, json('PUT', { reaction })),
  /** Tìm tin chữ trong cuộc (mới → cũ); trang kế bằng `before` = id tin cuối danh sách. */
  search: (id: string, query: string, before?: string | null) => {
    const params = new URLSearchParams({ q: query });
    if (before) params.set('before', before);
    return request<ChatMessageSearchPage>(`${conversation(id)}/messages/search?${params.toString()}`);
  },
  /** Ghim / bỏ ghim một tin ở đầu cuộc (cả cuộc đều thấy); trả danh sách tin ghim. */
  pin: (id: string) => request<ChatPinList>(`${message(id)}/pin`, { method: 'PUT' }),
  unpin: (id: string) => request<ChatPinList>(`${message(id)}/pin`, { method: 'DELETE' }),
  /* ---- Thao tác tin theo từng người (migration 0095): chỉ phía mình, người khác không biết ---- */
  /** "Xoá chỉ ở phía tôi": tin biến mất với mình trên mọi thiết bị (tin đã lưu thì bỏ lưu luôn); người khác vẫn thấy. */
  hideMessage: (id: string) => request<void>(`${message(id)}/hide`, { method: 'POST' }),
  /** Lưu (`saved: true`) / bỏ lưu một tin; vượt `CHAT_SAVED_MESSAGES_MAX` hoặc tin đã thu hồi thì máy chủ trả 409 kèm lời báo. */
  saveMessage: (id: string, saved: boolean) => request<ChatSaveMessageResponse>(`${message(id)}/save`, { method: saved ? 'PUT' : 'DELETE' }),
  /** "Tin nhắn đã lưu", mới lưu trước; trang kế bằng `before` = `nextBefore`. */
  savedMessages: (params: ChatSavedMessagesQuery = {}) => {
    const query = new URLSearchParams();
    if (params.conversationId) query.set('conversationId', params.conversationId);
    if (params.before) query.set('before', params.before);
    if (params.limit) query.set('limit', String(params.limit));
    const suffix = query.toString();
    return request<ChatSavedMessagePage>(`${CHAT_API_ROOT}/saved-messages${suffix ? `?${suffix}` : ''}`);
  },
  /** Ô tìm của danh sách chat (như Zalo): tin chữ trên mọi cuộc mình tham gia, không phân biệt dấu; trang kế `before` = `nextBefore`. */
  searchAllMessages: (q: string, options: { readonly before?: string | null; readonly limit?: number } = {}) => {
    const query = new URLSearchParams({ q });
    if (options.before) query.set('before', options.before);
    if (options.limit) query.set('limit', String(options.limit));
    return request<ChatGlobalMessageSearchPage>(`${CHAT_API_ROOT}/search/messages?${query.toString()}`);
  },
  /** Ô tìm của danh sách chat, phần "File": tệp đã gửi theo tên, không phân biệt dấu. */
  searchAllFiles: (q: string, options: { readonly limit?: number } = {}) => {
    const query = new URLSearchParams({ q });
    if (options.limit) query.set('limit', String(options.limit));
    return request<ChatGlobalFileSearchPage>(`${CHAT_API_ROOT}/search/files?${query.toString()}`);
  },
  /** "Nhóm của tôi (N)": mọi nhóm mình đang tham gia, kể cả nhóm đã ẩn. */
  myGroups: () => request<ChatMyGroupsResponse>(`${CHAT_API_ROOT}/groups`),
  /** "Đánh dấu chưa đọc từ tin này": trả số chưa đọc mới của cuộc (mở/đọc lại cuộc là hết). */
  markUnreadFrom: (id: string) => request<ChatMarkUnreadResponse>(`${message(id)}/unread`, { method: 'POST' }),
  /** Chuyển tiếp tin (chữ và tệp) sang các cuộc khác của mình. */
  forward: (id: string, conversationIds: readonly string[]) =>
    request<ForwardChatMessageResponse>(`${message(id)}/forward`, json('POST', { conversationIds })),
  /** `download` = bấm tải về: máy chủ ký URL buộc tải xuống (không mở trang kho). */
  attachmentUrl: (id: string, download = false) =>
    request<ChatAttachmentUrl>(`${CHAT_API_ROOT}/attachments/${encodeURIComponent(id)}/url${download ? '?download=1' : ''}`),
  /** Bản PDF do máy chủ chuyển từ tệp Office đời cũ (.doc, .xls, .ppt...) để xem trước; chưa bật/chuyển lỗi thì máy chủ trả lỗi tiếng Việt. */
  attachmentPreview: (id: string) =>
    request<ChatAttachmentPreview>(`${CHAT_API_ROOT}/attachments/${encodeURIComponent(id)}/preview`),

  /** Tải một tệp lên: xin URL ký sẵn, gửi thẳng tới kho đối tượng, rồi xác nhận để máy chủ đối chiếu dung lượng. */
  async upload(conversationId: string, file: File, signal?: AbortSignal): Promise<ChatAttachmentView> {
    const started = await request<InitiateChatAttachmentResponse>(
      `${CHAT_API_ROOT}/attachments/uploads`,
      json('POST', { conversationId, fileName: file.name || 'tep-dinh-kem', contentType: chatFileContentType(file) || 'application/octet-stream', sizeBytes: file.size }),
    );
    const put = await fetch(started.uploadUrl, { method: 'PUT', headers: { ...started.uploadHeaders }, body: file, signal });
    if (!put.ok) throw new ChatApiError('Không tải tệp lên được. Vui lòng thử lại.', put.status);
    await request<{ id: string }>(`${CHAT_API_ROOT}/attachments/${encodeURIComponent(started.attachment.id)}/complete`, { method: 'POST' });
    return started.attachment;
  },

  people: () => request<PeopleDirectory>(PEOPLE_API_ROOT),
  /** Đơn vị và chức danh của từng người, cho bộ chọn thành viên theo phòng ban (tải khi mở tab đó). */
  organization: () => request<PeopleOrganization>(PEOPLE_ORGANIZATION_API_PATH),
  profile: () => request<MyProfile>(PROFILE_API_ROOT),
  async setAvatar(image: Blob): Promise<MyProfile> {
    const form = new FormData();
    form.append('file', image, image.type === 'image/png' ? 'avatar.png' : image.type === 'image/webp' ? 'avatar.webp' : 'avatar.jpg');
    return request<MyProfile>(`${PROFILE_API_ROOT}/avatar`, { method: 'PUT', body: form });
  },
  removeAvatar: () => request<MyProfile>(`${PROFILE_API_ROOT}/avatar`, { method: 'DELETE' }),
  presence: () => request<PresenceSnapshot>('/api/realtime/v1/presence'),
};
