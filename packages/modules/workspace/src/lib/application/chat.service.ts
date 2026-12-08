import {
  CHAT_EDIT_WINDOW_MINUTES,
  CHAT_MENTION_ALL_ID,
  CHAT_MENTION_ALL_PATTERN,
  CHAT_ENTITY_TYPES,
  CHAT_FEED_PAGE_SIZES,
  CHAT_FEED_SEARCH_MAX_LENGTH,
  CHAT_FEED_THREAD_LIMIT,
  CHAT_INBOX_FILTERS,
  CHAT_INBOX_PAGE_SIZE,
  CHAT_INBOX_SEARCH_MAX_LENGTH,
  CHAT_JUMP_CONTEXT_MESSAGES,
  CHAT_JUMP_MAX_MESSAGES,
  CHAT_PAGE_SIZE,
  CHAT_TIMELINE_MAX_FILTER_VALUES,
  CHAT_TIMELINE_MAX_QUERY_LENGTH,
  CHAT_TIMELINE_PAGE_SIZE,
  CHAT_TIMELINE_PROJECT_NODE,
  CHAT_MESSAGE_REACTIONS,
  CHAT_THREAD_SEARCH_MAX_LENGTH,
  CHAT_THREAD_SEARCH_PAGE_SIZE,
  MAX_CHAT_ATTACHMENTS,
  MAX_CHAT_PINS,
  MAX_CHAT_BODY_LENGTH,
  type ChatEntityType,
  type ChatInboxItem,
  type ChatInboxFilter,
  type ChatInboxGroupPage,
  type ChatInboxPage,
  type ChatInboxProject,
  type ChatInboxReadAll,
  type ChatInboxUnread,
  type ChatMessage,
  type ChatMessageLocation,
  type ChatMessageReaction,
  type ChatMessageSearchPage,
  type ChatPinList,
  type ChatTimelineFilter,
  type ChatThread,
  type ChatTypingRecipients,
  type ProjectChatFeedPage,
  type ProjectChatFeedQuery,
  type ProjectChatThread,
  type ProjectChatTimeline,
  type ReplyChatMessageRequest,
  type SendChatMessageRequest,
  type SendChatMessageResponse,
  type UnreadSummary,
  type UpdateChatInboxPrefsRequest,
  type UpdateChatMessageRequest,
} from '@enterprise-platform/contracts-workspace';
import {
  ChatDepthExceededError,
  ChatEditForbiddenError,
  ChatMessageNotFoundError,
  WorkItemNotFoundError,
  WorkspaceValidationError,
} from '../domain/workspace.error.js';
import { groupInboxByProject } from './chat-inbox-groups.js';
import { requireProjectRole, seesAllProjects, type ProjectService } from './project.service.js';
import { canSeeTaskDocument } from './standalone-task-access.js';
import type { WorkspaceActor } from './workspace.application.js';
import type { ChatChannelPrefsPatch, ProjectTimelineQuery, WorkspaceStore } from './workspace-store.port.js';

/** Số trang tối đa của màn "Trao đổi công việc"; chặn số quá lớn làm OFFSET vượt giới hạn của Postgres. */
const MAX_FEED_PAGE = 100_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Số kênh tối đa một trang hộp thư trao đổi công việc. */
const MAX_INBOX_PAGE_SIZE = 50;
/** Hộp thư gom theo dự án: số dự án mỗi trang, và trần số kênh đọc để gom (tránh kéo cả hộp thư của tenant rất lớn). */
const GROUPS_DEFAULT_PAGE_SIZE = 20;
const MAX_GROUPS_PAGE_SIZE = 50;
const MAX_GROUPED_CHANNELS = 3000;

/** Mốc phân trang hộp thư: ISO, có thể kèm `|id kênh` (xem `nextBefore` của `ChatInboxPage`). */
const INBOX_CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2}))(?:\|([0-9a-f-]{36}))?$/i;

/** Tắt thông báo xa nhất cho phép: một năm (tắt lâu hơn thì dùng tắt vô thời hạn, `mutedUntil: null`). */
const MAX_MUTE_MS = 366 * 24 * 60 * 60 * 1000;

/** Kiểm tra và chuẩn hoá tuỳ chọn kênh từ client; trường lạ bị bỏ, kiểu sai hoặc không có gì để đổi thì báo lỗi. */
function parseInboxPrefs(input: UpdateChatInboxPrefsRequest, now: number = Date.now()): ChatChannelPrefsPatch {
  const raw = (input ?? {}) as Record<string, unknown>;
  const patch: { -readonly [K in keyof ChatChannelPrefsPatch]: ChatChannelPrefsPatch[K] } = {};
  for (const key of ['pinned', 'muted', 'markedUnread', 'hidden'] as const) {
    const value = raw[key];
    if (value === undefined) continue;
    if (typeof value !== 'boolean') throw new WorkspaceValidationError(`Trường "${key}" phải là true hoặc false.`);
    patch[key] = value;
  }
  if (raw['mutedUntil'] !== undefined) {
    const value = raw['mutedUntil'];
    if (value === null) patch.mutedUntil = null;
    else {
      const time = typeof value === 'string' ? Date.parse(value) : Number.NaN;
      if (Number.isNaN(time)) throw new WorkspaceValidationError('"mutedUntil" phải là thời điểm hợp lệ hoặc null.');
      if (time <= now) throw new WorkspaceValidationError('"mutedUntil" phải ở tương lai.');
      if (time - now > MAX_MUTE_MS) throw new WorkspaceValidationError('Không tắt thông báo quá một năm; hãy tắt vô thời hạn.');
      patch.mutedUntil = new Date(time).toISOString();
    }
  }
  if (raw['alias'] !== undefined) {
    const value = raw['alias'];
    if (value === null) patch.alias = null;
    else if (typeof value !== 'string') throw new WorkspaceValidationError('Tên gợi nhớ không hợp lệ.');
    else {
      const alias = value.replace(/\s+/g, ' ').trim();
      if (alias.length > 100) throw new WorkspaceValidationError('Tên gợi nhớ tối đa 100 ký tự.');
      patch.alias = alias === '' ? null : alias;
    }
  }
  if (Object.keys(patch).length === 0) throw new WorkspaceValidationError('Không có tuỳ chọn nào để đổi.');
  // Bật lại thông báo thì không còn hạn nào để giữ.
  if (patch.muted === false) delete patch.mutedUntil;
  return patch;
}

/** Khoảng cách tối thiểu giữa hai lần "Đánh dấu đã đọc tất cả" của cùng một người, và số người nhớ tối đa trong bộ nhớ. */
const READ_ALL_MIN_INTERVAL_MS = 2_000;
const READ_ALL_MAX_ENTRIES = 5_000;

export class ChatService {
  /** Lần "Đánh dấu đã đọc tất cả" gần nhất của từng người trong tiến trình này. */
  private readonly readAllAt = new Map<string, number>();

  constructor(
    private readonly store: WorkspaceStore,
    private readonly projects: ProjectService,
  ) {}

  /**
   * Luồng tin của một node.
   *
   * Node chưa từng có ai nhắn vẫn mở được: trả kênh rỗng thay vì `404`. Kênh
   * chỉ sinh khi có người gửi tin đầu tiên.
   */
  async thread(
    actor: WorkspaceActor,
    entityType: string,
    entityId: string,
    before?: string,
    until?: string,
  ): Promise<ChatThread> {
    if (before !== undefined && !UUID.test(before)) {
      throw new WorkspaceValidationError('Mốc phân trang "before" phải là id tin nhắn.');
    }
    if (until !== undefined && !UUID.test(until)) {
      throw new WorkspaceValidationError('Mốc "until" phải là id tin nhắn.');
    }
    const target = await this.resolve(actor, entityType, entityId);
    const channel = await this.store.chat.findChannel(
      actor.tenantId,
      target.entityType,
      target.entityId,
    );
    if (!channel) return { messages: [], hasMore: false };

    // Người đã "xoá hội thoại" (phía mình) chỉ thấy tin sau mốc xoá; người khác vẫn thấy đủ.
    const sinceAt = (await this.store.chat.channelClearedAt(actor.tenantId, channel.id, actor.userId)) ?? undefined;

    // `until` (đi từ thông báo nhắc tên): lấy một lượt từ tin đó tới tin mới nhất để giao diện cuộn tới nó, thay vì
    // tải từng trang cũ. Chỉ khi không kèm `before`; không dùng được thì rơi về trang mới nhất như thường.
    const jump =
      until && !before
        ? await this.store.chat.listMessagesFrom(
            actor.tenantId,
            channel.id,
            until,
            CHAT_JUMP_MAX_MESSAGES,
            CHAT_JUMP_CONTEXT_MESSAGES,
            sinceAt,
          )
        : undefined;
    const page =
      jump ?? (await this.store.chat.listMessages(actor.tenantId, channel.id, CHAT_PAGE_SIZE, before, sinceAt));
    const focusFound = until && !before ? { focusFound: jump !== undefined } : {};
    // Xin trang cũ hơn chỉ là cuộn lại quá khứ, không phải xem thêm tin mới.
    if (before) return { channel, messages: page.messages, hasMore: page.hasMore };

    // Mở luồng ra là đã đọc, nhưng chỉ TỚI tin mới nhất vừa trả về: tin đến sau
    // lúc truy vấn trên chưa được hiển thị nên vẫn phải là chưa đọc.
    const newest = page.messages[page.messages.length - 1];
    if (newest) {
      await this.store.chat.markRead(actor.tenantId, channel.id, actor.userId, newest.id, {
        announce: true,
      });
    }
    const readers = await this.store.chat.listReaders(actor.tenantId, channel.id);
    const pins = (await this.store.chat.listPins(actor.tenantId, channel.id)).filter(
      (pin) => !sinceAt || pin.message.createdAt > sinceAt,
    );
    return { channel, messages: page.messages, hasMore: page.hasMore, readers, pins, ...focusFound };
  }

  /**
   * Tìm tin trong luồng của MỘT node theo nội dung, mới → cũ (không phân biệt hoa thường). Chỉ cần xem được node; không
   * đánh dấu đã đọc. Người đã "xoá hội thoại" chỉ tìm được tin sau mốc xoá. Chưa có kênh thì kết quả rỗng.
   */
  async search(
    actor: WorkspaceActor,
    entityType: string,
    entityId: string,
    query: string | undefined,
    before?: string,
  ): Promise<ChatMessageSearchPage> {
    const text = String(query ?? '').trim();
    if (!text) throw new WorkspaceValidationError('Nhập từ khoá cần tìm.');
    if (text.length > CHAT_THREAD_SEARCH_MAX_LENGTH) {
      throw new WorkspaceValidationError(`Từ khoá tìm kiếm tối đa ${CHAT_THREAD_SEARCH_MAX_LENGTH} ký tự.`);
    }
    // Postgres không nhận byte NUL trong chuỗi, nên chặn ở đây thay vì để thành lỗi 500.
    if (text.includes('\u0000')) throw new WorkspaceValidationError('Từ khoá tìm kiếm chứa ký tự không hợp lệ.');
    if (before !== undefined && !UUID.test(before)) {
      throw new WorkspaceValidationError('Mốc phân trang "before" phải là id tin nhắn.');
    }
    const target = await this.resolve(actor, entityType, entityId);
    const channel = await this.store.chat.findChannel(actor.tenantId, target.entityType, target.entityId);
    if (!channel) return { messages: [], hasMore: false };
    const sinceAt = (await this.store.chat.channelClearedAt(actor.tenantId, channel.id, actor.userId)) ?? undefined;
    return this.store.chat.searchMessages(
      actor.tenantId,
      channel.id,
      text,
      CHAT_THREAD_SEARCH_PAGE_SIZE,
      before || undefined,
      sinceAt,
    );
  }

  /**
   * Thả (hoặc bỏ, `null`) cảm xúc của người gọi cho một tin. Cùng quyền với nhắn tin: từ thành viên dự án trở lên, và dự án
   * đã lưu trữ theo cấu hình chặn/cho nhắn. Tin đã xoá không thả được.
   */
  async react(actor: WorkspaceActor, messageId: string, reaction: unknown): Promise<ChatMessage> {
    if (reaction !== null && !(CHAT_MESSAGE_REACTIONS as readonly unknown[]).includes(reaction)) {
      throw new WorkspaceValidationError('Cảm xúc không hợp lệ.');
    }
    const { message, access } = await this.loadMessage(actor, messageId);
    requireProjectRole(access, 'member');
    await this.projects.requireChatOpen(actor.tenantId, access.project);
    if (message.isDeleted) throw new WorkspaceValidationError('Tin nhắn đã bị xoá, không thả cảm xúc được.');
    return this.store.chat.setReaction(actor.tenantId, actor.userId, message, reaction as ChatMessageReaction | null);
  }

  /** Ghim một tin vào đầu luồng (tối đa `MAX_CHAT_PINS`); ghim lại tin đã ghim là không đổi gì. Trả danh sách tin ghim. */
  async pin(actor: WorkspaceActor, messageId: string): Promise<ChatPinList> {
    const { message, access } = await this.loadMessage(actor, messageId);
    requireProjectRole(access, 'member');
    await this.projects.requireChatOpen(actor.tenantId, access.project);
    if (message.isDeleted) throw new WorkspaceValidationError('Tin nhắn đã bị xoá, không ghim được.');
    const outcome = await this.store.chat.pinMessage(actor.tenantId, actor.userId, message, MAX_CHAT_PINS);
    if (outcome === 'full') {
      throw new WorkspaceValidationError(`Chỉ ghim được tối đa ${MAX_CHAT_PINS} tin. Hãy bỏ ghim bớt một tin rồi thử lại.`);
    }
    return { pins: await this.store.chat.listPins(actor.tenantId, message.channelId) };
  }

  /** Bỏ ghim một tin; cùng quyền với ghim. Trả danh sách tin ghim còn lại. */
  async unpin(actor: WorkspaceActor, messageId: string): Promise<ChatPinList> {
    const { message, access } = await this.loadMessage(actor, messageId);
    requireProjectRole(access, 'member');
    await this.projects.requireChatOpen(actor.tenantId, access.project);
    await this.store.chat.unpinMessage(actor.tenantId, actor.userId, message);
    return { pins: await this.store.chat.listPins(actor.tenantId, message.channelId) };
  }

  /**
   * Hộp thư trao đổi công việc của người gọi: các trao đổi của MỌI công việc trong các dự án họ là thành viên (không chỉ việc họ phụ trách),
   * mới nhất trước, kèm đủ thông tin dự án và công việc, số chưa đọc. Chỉ đọc: không đánh dấu đã đọc (mở luồng mới đánh dấu).
   * Người chưa vào dự án chứa kênh không thấy kênh đó (trừ người thấy mọi dự án), như quyền đọc luồng. Mỗi trang một truy vấn.
   */
  async inbox(
    actor: WorkspaceActor,
    query: { before?: string; limit?: number; page?: number; q?: string; filter?: string; projectId?: string } = {},
  ): Promise<ChatInboxPage> {
    if (query.page !== undefined) return this.inboxByPage(actor, query as typeof query & { page: number });
    let limit = CHAT_INBOX_PAGE_SIZE;
    if (query.limit !== undefined) {
      if (!Number.isInteger(query.limit) || query.limit < 1) {
        throw new WorkspaceValidationError('Số kênh mỗi trang phải là số nguyên dương.');
      }
      limit = Math.min(query.limit, MAX_INBOX_PAGE_SIZE);
    }
    let before: string | undefined;
    if (query.before !== undefined && query.before !== '') {
      const match = INBOX_CURSOR.exec(query.before);
      if (!match || Number.isNaN(Date.parse(match[1] as string)) || (match[2] !== undefined && !UUID.test(match[2]))) {
        throw new WorkspaceValidationError('Mốc phân trang "before" phải là mốc thời gian của trang trước.');
      }
      before = query.before;
    }
    return this.store.chat.listInbox(actor.tenantId, actor.userId, {
      before,
      limit,
      allProjects: seesAllProjects(actor),
    });
  }

  /** Dự án có trao đổi trong hộp thư của người gọi, cho ô lọc theo dự án (chỉ dự án mình là thành viên, trừ người thấy mọi dự án). */
  async inboxProjects(actor: WorkspaceActor): Promise<readonly ChatInboxProject[]> {
    const projects = await this.store.chat.listInboxProjects(actor.tenantId, actor.userId, { allProjects: seesAllProjects(actor) });
    // Xếp theo tiếng Việt ở đây (không phụ thuộc collation của cơ sở dữ liệu: Đ phải đứng sau D).
    return [...projects].sort((a, b) => a.name.localeCompare(b.name, 'vi') || a.code.localeCompare(b.code, 'vi'));
  }

  /**
   * Hộp thư theo SỐ TRANG (giao diện đo số dòng vừa khung rồi xin đúng chừng đó): kênh ghim trước rồi mới nhất trước, có tìm kiếm không dấu
   * (`q`), lọc nhanh (`filter`: all, unread, mentions) và lọc theo dự án (`projectId`). Trả thêm `total`, `page`, `pageCount`; xin trang
   * quá cuối thì trả trang cuối. Cùng phạm vi thành viên dự án và cùng luật ẩn/xoá phía mình với trang theo mốc.
   */
  private async inboxByPage(actor: WorkspaceActor, query: { page: number; limit?: number; q?: string; filter?: string; projectId?: string }): Promise<ChatInboxPage> {
    if (!Number.isInteger(query.page) || query.page < 1 || query.page > MAX_FEED_PAGE) {
      throw new WorkspaceValidationError('Số trang phải là số nguyên dương.');
    }
    let limit = CHAT_INBOX_PAGE_SIZE;
    if (query.limit !== undefined) {
      if (!Number.isInteger(query.limit) || query.limit < 1) {
        throw new WorkspaceValidationError('Số kênh mỗi trang phải là số nguyên dương.');
      }
      limit = Math.min(query.limit, MAX_INBOX_PAGE_SIZE);
    }
    const filter = query.filter === undefined || query.filter === '' ? 'all' : query.filter;
    if (!(CHAT_INBOX_FILTERS as readonly string[]).includes(filter)) {
      throw new WorkspaceValidationError('Bộ lọc hộp thư phải là all, unread hoặc mentions.');
    }
    const search = (query.q ?? '').trim();
    if (search.length > CHAT_INBOX_SEARCH_MAX_LENGTH) {
      throw new WorkspaceValidationError(`Từ khoá tìm kiếm tối đa ${CHAT_INBOX_SEARCH_MAX_LENGTH} ký tự.`);
    }
    const projectId = query.projectId === undefined || query.projectId === '' ? undefined : query.projectId;
    if (projectId !== undefined && !UUID.test(projectId)) throw new WorkspaceValidationError('Mã dự án không hợp lệ.');
    const base = {
      limit,
      allProjects: seesAllProjects(actor),
      search,
      filter: filter as ChatInboxFilter,
      projectId,
    };
    let page = query.page;
    let result = await this.store.chat.listInboxPage(actor.tenantId, actor.userId, { ...base, page });
    const pageCount = Math.max(1, Math.ceil(result.total / limit));
    if (page > pageCount) {
      page = pageCount;
      result = await this.store.chat.listInboxPage(actor.tenantId, actor.userId, { ...base, page });
    }
    return {
      items: result.items,
      hasMore: page < pageCount,
      nextBefore: null,
      total: result.total,
      page,
      pageCount,
      pageSize: limit,
    };
  }

  /**
   * Hộp thư GOM THEO DỰ ÁN (`chat-inbox/groups`): cùng tập kênh, cùng tìm kiếm/lọc/ẩn-xoá phía mình với `inboxByPage`, nhưng trả MỘT nhóm cho mỗi
   * dự án và phân trang theo dự án. Đọc tuần tự từng trang kênh ngay trong tiến trình (mỗi trang một truy vấn) tới trần `MAX_GROUPED_CHANNELS`
   * rồi gom; chỉ THÊM, không đổi `inbox`.
   */
  async inboxGroups(
    actor: WorkspaceActor,
    query: { page?: number; limit?: number; q?: string; filter?: string; projectId?: string } = {},
  ): Promise<ChatInboxGroupPage> {
    const page = query.page ?? 1;
    if (!Number.isInteger(page) || page < 1 || page > MAX_FEED_PAGE) throw new WorkspaceValidationError('Số trang phải là số nguyên dương.');
    let limit = GROUPS_DEFAULT_PAGE_SIZE;
    if (query.limit !== undefined) {
      if (!Number.isInteger(query.limit) || query.limit < 1) throw new WorkspaceValidationError('Số dự án mỗi trang phải là số nguyên dương.');
      limit = Math.min(query.limit, MAX_GROUPS_PAGE_SIZE);
    }
    const filter = query.filter === undefined || query.filter === '' ? 'all' : query.filter;
    if (!(CHAT_INBOX_FILTERS as readonly string[]).includes(filter)) {
      throw new WorkspaceValidationError('Bộ lọc hộp thư phải là all, unread hoặc mentions.');
    }
    const search = (query.q ?? '').trim();
    if (search.length > CHAT_INBOX_SEARCH_MAX_LENGTH) {
      throw new WorkspaceValidationError(`Từ khoá tìm kiếm tối đa ${CHAT_INBOX_SEARCH_MAX_LENGTH} ký tự.`);
    }
    const projectId = query.projectId === undefined || query.projectId === '' ? undefined : query.projectId;
    if (projectId !== undefined && !UUID.test(projectId)) throw new WorkspaceValidationError('Mã dự án không hợp lệ.');
    const base = { limit: MAX_INBOX_PAGE_SIZE, allProjects: seesAllProjects(actor), search, filter: filter as ChatInboxFilter, projectId };
    const channels: ChatInboxItem[] = [];
    const seen = new Set<string>();
    for (let current = 1; channels.length < MAX_GROUPED_CHANNELS; current += 1) {
      const result = await this.store.chat.listInboxPage(actor.tenantId, actor.userId, { ...base, page: current });
      for (const item of result.items) {
        if (!seen.has(item.channelId)) {
          seen.add(item.channelId);
          channels.push(item);
        }
      }
      if (result.items.length === 0 || current * MAX_INBOX_PAGE_SIZE >= result.total) break;
    }
    const groups = groupInboxByProject(channels);
    const pageCount = Math.max(1, Math.ceil(groups.length / limit));
    const shown = Math.min(page, pageCount);
    return {
      groups: groups.slice((shown - 1) * limit, shown * limit),
      hasMore: shown < pageCount,
      total: groups.length,
      channelTotal: channels.length,
      page: shown,
      pageCount,
      pageSize: limit,
    };
  }

  /**
   * Đổi tuỳ chọn riêng của người gọi cho kênh trao đổi của một công việc: ghim, tắt thông báo (có thể có hạn), đánh dấu chưa đọc, ẩn.
   * Chỉ ghi phía mình. Người không có liên quan tới kênh (hoặc kênh chưa có tin nào còn hiện với họ) nhận 404 như không thấy kênh.
   * Trả lại dòng hộp thư sau khi đổi (kể cả khi vừa ẩn) để giao diện cập nhật ngay.
   */
  async updateInboxPrefs(
    actor: WorkspaceActor,
    workItemId: string,
    input: UpdateChatInboxPrefsRequest,
  ): Promise<ChatInboxItem> {
    const patch = parseInboxPrefs(input);
    const options = { allProjects: seesAllProjects(actor) };
    const current = await this.requireInboxItem(actor, workItemId, options);
    await this.store.chat.updateChannelPrefs(actor.tenantId, actor.userId, current.channelId, patch);
    await this.announcePrefs(actor, current.channelId);
    const updated = await this.store.chat.findInboxItem(actor.tenantId, actor.userId, workItemId, options);
    if (!updated) throw new WorkItemNotFoundError(workItemId);
    return updated;
  }

  /**
   * Xoá hội thoại công việc phía mình: các tin cũ không còn hiện với riêng người gọi (người khác vẫn thấy đủ), kênh bị ẩn và hiện lại
   * khi có tin mới (chỉ gồm tin sau mốc xoá). Bỏ ghim và dấu chưa đọc.
   */
  async deleteInboxConversation(actor: WorkspaceActor, workItemId: string): Promise<void> {
    const current = await this.requireInboxItem(actor, workItemId, { allProjects: seesAllProjects(actor) });
    await this.store.chat.clearChannelForUser(actor.tenantId, actor.userId, current.channelId);
    await this.announcePrefs(actor, current.channelId);
  }

  /**
   * Báo cho các tab/thiết bị khác của CHÍNH người gọi tải lại hộp thư sau khi họ đổi tuỳ chọn riêng. Chỉ là đồng bộ phụ: lỗi ghi tín
   * hiệu không làm hỏng thao tác đã lưu (các thiết bị khác vẫn tự cập nhật ở lần làm mới kế tiếp).
   */
  private async announcePrefs(actor: WorkspaceActor, channelId: string): Promise<void> {
    try {
      await this.store.chat.announcePrefsChanged(actor.tenantId, actor.userId, channelId);
    } catch {
      /* đồng bộ phụ */
    }
  }

  /**
   * "Đánh dấu đã đọc" từ danh sách hộp thư, không cần tải luồng: đọc tới tin mới nhất còn hiện với người gọi (sau mốc xoá phía mình)
   * và gỡ dấu "chưa đọc" đánh tay. Cùng quyền với đọc kênh (người không liên quan nhận 404). Kênh không còn tin nào hiện với họ thì
   * chỉ gỡ dấu chưa đọc.
   */
  async markInboxRead(actor: WorkspaceActor, workItemId: string): Promise<void> {
    const current = await this.requireInboxItem(actor, workItemId, { allProjects: seesAllProjects(actor) });
    const sinceAt = (await this.store.chat.channelClearedAt(actor.tenantId, current.channelId, actor.userId)) ?? undefined;
    const page = await this.store.chat.listMessages(actor.tenantId, current.channelId, 1, undefined, sinceAt);
    const newest = page.messages[page.messages.length - 1];
    if (newest) {
      await this.store.chat.markRead(actor.tenantId, current.channelId, actor.userId, newest.id, { announce: true });
    } else {
      await this.store.chat.updateChannelPrefs(actor.tenantId, actor.userId, current.channelId, { markedUnread: false });
    }
    await this.announcePrefs(actor, current.channelId);
  }

  private async requireInboxItem(
    actor: WorkspaceActor,
    workItemId: string,
    options: { readonly allProjects: boolean },
  ): Promise<ChatInboxItem> {
    if (!UUID.test(workItemId)) throw new WorkItemNotFoundError(workItemId);
    const item = await this.store.chat.findInboxItem(actor.tenantId, actor.userId, workItemId, options);
    if (!item) throw new WorkItemNotFoundError(workItemId);
    return item;
  }

  /** Tổng chưa đọc của hộp thư trao đổi công việc (cùng tập kênh với `inbox`): gộp vào chấm đỏ của biểu tượng chat. */
  async inboxUnread(actor: WorkspaceActor): Promise<ChatInboxUnread> {
    return this.store.chat.inboxUnread(actor.tenantId, actor.userId, { allProjects: seesAllProjects(actor) });
  }

  /**
   * "Đánh dấu đã đọc tất cả" của hộp thư: MỌI kênh công việc và kênh chung của dự án trong phạm vi người gọi (không phụ thuộc trang hay bộ lọc
   * đang xem). Chỉ ghi phía mình, userId lấy từ phiên. Bấm lại trong vài giây thì trả 0 (chống bấm đúp, không tốn truy vấn).
   */
  async markAllInboxRead(actor: WorkspaceActor): Promise<ChatInboxReadAll> {
    const key = `${actor.tenantId}:${actor.userId.toLowerCase()}`;
    const nowMs = Date.now();
    const last = this.readAllAt.get(key);
    if (last !== undefined && nowMs - last < READ_ALL_MIN_INTERVAL_MS) return { count: 0 };
    if (this.readAllAt.size >= READ_ALL_MAX_ENTRIES) {
      for (const [entryKey, at] of this.readAllAt) if (nowMs - at >= READ_ALL_MIN_INTERVAL_MS) this.readAllAt.delete(entryKey);
    }
    this.readAllAt.set(key, nowMs);
    const count = await this.store.chat.markAllRead(actor.tenantId, actor.userId, { allProjects: seesAllProjects(actor) });
    return { count };
  }

  /**
   * Tin nhắn nằm ở node nào, để link thông báo mở đúng việc hoặc dự án rồi cuộn tới tin.
   *
   * Hai truy vấn theo khoá chính, không phụ thuộc danh sách nhắc tên (vốn chỉ giữ ít tin mới nhất). Quyền
   * suy từ dự án chứa kênh, như `loadMessage`: người ngoài dự án nhận 403 mà không biết tin có tồn tại.
   */
  async locate(actor: WorkspaceActor, messageId: string): Promise<ChatMessageLocation> {
    if (!UUID.test(messageId)) throw new ChatMessageNotFoundError(messageId);
    const message = await this.store.chat.findMessage(actor.tenantId, messageId);
    // Tin đã xoá coi như không còn: link thông báo cũ tới nó nhận 404 như tin không tồn tại.
    if (!message || message.isDeleted) throw new ChatMessageNotFoundError(messageId);
    const channel = await this.store.chat.findChannelById(actor.tenantId, message.channelId);
    if (!channel) throw new ChatMessageNotFoundError(messageId);
    await this.projects.access(actor, channel.projectId);
    return {
      messageId: message.id,
      channelId: channel.id,
      entityType: channel.entityType,
      entityId: channel.entityId,
      projectId: channel.projectId,
    };
  }

  /**
   * Một trang danh sách công việc của dự án kèm tóm tắt trao đổi (10, 20 hoặc 50 công việc mỗi trang).
   *
   * Chỉ cần quyền xem dự án (không có quyền xem riêng từng công việc), và dự án đã lưu trữ vẫn đọc
   * được. KHÔNG đánh dấu đã đọc: xem tổng hợp không được làm mất số chưa đọc ở từng công việc.
   */
  async projectFeed(
    actor: WorkspaceActor,
    projectId: string,
    page: number,
    pageSize: number,
    query: ProjectChatFeedQuery = {},
  ): Promise<ProjectChatFeedPage> {
    if (!Number.isInteger(page) || page < 1 || page > MAX_FEED_PAGE) {
      throw new WorkspaceValidationError(`Số trang phải là số nguyên từ 1 đến ${MAX_FEED_PAGE}.`);
    }
    if (!(CHAT_FEED_PAGE_SIZES as readonly number[]).includes(pageSize)) {
      throw new WorkspaceValidationError(`Cỡ trang phải là một trong: ${CHAT_FEED_PAGE_SIZES.join(', ')}.`);
    }
    const search = query.search?.trim() || undefined;
    if (search && search.length > CHAT_FEED_SEARCH_MAX_LENGTH) {
      throw new WorkspaceValidationError(`Từ khoá tìm kiếm tối đa ${CHAT_FEED_SEARCH_MAX_LENGTH} ký tự.`);
    }
    // Postgres không nhận byte NUL trong chuỗi, nên chặn ở đây thay vì để thành lỗi 500.
    if (search?.includes('\u0000')) throw new WorkspaceValidationError('Từ khoá tìm kiếm chứa ký tự không hợp lệ.');
    await this.projects.access(actor, projectId);
    return this.store.chat.listProjectFeedPage(actor.tenantId, projectId, page, pageSize, {
      search,
      onlyWithChat: query.onlyWithChat === true,
      viewerId: actor.userId,
    });
  }

  /**
   * Trao đổi của một công việc trong dự án, chỉ để đọc: `CHAT_FEED_THREAD_LIMIT` tin mới nhất, hoặc trang liền
   * trước tin `before`; KHÔNG đánh dấu đã đọc. Công việc phải thuộc đúng dự án trên đường dẫn, để không đọc xuyên dự án.
   */
  async projectFeedThread(
    actor: WorkspaceActor,
    projectId: string,
    workItemId: string,
    before?: string,
  ): Promise<ProjectChatThread> {
    if (before !== undefined && !UUID.test(before)) {
      throw new WorkspaceValidationError('Mốc phân trang "before" phải là id tin nhắn.');
    }
    await this.projects.access(actor, projectId);
    const item = await this.store.workItem.findById(actor.tenantId, workItemId);
    if (!item || item.projectId !== projectId) throw new WorkItemNotFoundError(workItemId);
    const channel = await this.store.chat.findChannel(actor.tenantId, 'work_item', workItemId);
    if (!channel) return { messages: [], hasMore: false };
    // Người đã "xoá hội thoại" (phía mình) chỉ thấy tin sau mốc xoá, như khi mở luồng.
    const sinceAt = (await this.store.chat.channelClearedAt(actor.tenantId, channel.id, actor.userId)) ?? undefined;
    return this.store.chat.listMessages(actor.tenantId, channel.id, CHAT_FEED_THREAD_LIMIT, before, sinceAt);
  }

  /**
   * Dòng thời gian của dự án: tin của mọi công việc (và chat chung) xếp chung theo giờ, chỉ để đọc.
   *
   * Cùng quyền với `projectFeed` (chỉ cần xem được dự án) và cũng KHÔNG đánh dấu đã đọc.
   */
  async projectTimeline(
    actor: WorkspaceActor,
    projectId: string,
    before?: string,
    filter: ChatTimelineFilter = {},
  ): Promise<ProjectChatTimeline> {
    if (before !== undefined && !UUID.test(before)) {
      throw new WorkspaceValidationError('Mốc phân trang "before" phải là id tin nhắn.');
    }
    const query = this.timelineQuery(actor, filter);
    await this.projects.access(actor, projectId);
    return this.store.chat.listProjectTimeline(actor.tenantId, projectId, CHAT_TIMELINE_PAGE_SIZE, before, query);
  }

  /** Kiểm và chuẩn hoá bộ lọc từ client; giá trị rỗng coi như không lọc. "Nhắc tôi" gắn với người đang gọi. */
  private timelineQuery(actor: WorkspaceActor, filter: ChatTimelineFilter): ProjectTimelineQuery {
    const q = filter.q?.trim();
    if (q && q.length > CHAT_TIMELINE_MAX_QUERY_LENGTH) {
      throw new WorkspaceValidationError(`Từ khoá tìm kiếm tối đa ${CHAT_TIMELINE_MAX_QUERY_LENGTH} ký tự.`);
    }
    const authors = [...new Set(filter.authors ?? [])];
    const nodes = [...new Set(filter.nodes ?? [])];
    if (authors.length > CHAT_TIMELINE_MAX_FILTER_VALUES || nodes.length > CHAT_TIMELINE_MAX_FILTER_VALUES) {
      throw new WorkspaceValidationError(`Mỗi bộ lọc chọn tối đa ${CHAT_TIMELINE_MAX_FILTER_VALUES} mục.`);
    }
    if (authors.some((author) => !UUID.test(author))) {
      throw new WorkspaceValidationError('Bộ lọc người gửi phải là id người dùng.');
    }
    if (nodes.some((node) => node !== CHAT_TIMELINE_PROJECT_NODE && !UUID.test(node))) {
      throw new WorkspaceValidationError('Bộ lọc công việc phải là id công việc hoặc "project".');
    }
    for (const [label, value] of [['từ ngày', filter.from], ['đến ngày', filter.to]] as const) {
      if (value && Number.isNaN(Date.parse(value))) {
        throw new WorkspaceValidationError(`Bộ lọc ${label} không phải thời điểm hợp lệ.`);
      }
    }
    return {
      q: q || undefined,
      authors: authors.length > 0 ? authors : undefined,
      nodes: nodes.length > 0 ? nodes : undefined,
      mentionUserId: filter.mentionsMe ? actor.userId : undefined,
      hasAttachment: filter.hasAttachment || undefined,
      from: filter.from || undefined,
      to: filter.to || undefined,
      viewerId: actor.userId,
    };
  }

  /**
   * Trả lời một tin từ dòng thời gian.
   *
   * Câu trả lời đi vào ĐÚNG kênh của tin được trả lời (không nhận kênh từ client), nên mở trao đổi của công
   * việc đó vẫn thấy nó. Luồng chỉ sâu hai cấp: trả lời một câu trả lời thì gắn vào tin gốc của nó.
   */
  async reply(
    actor: WorkspaceActor,
    messageId: string,
    input: ReplyChatMessageRequest,
  ): Promise<SendChatMessageResponse> {
    const { message: target, projectId, access } = await this.loadMessage(actor, messageId);
    requireProjectRole(access, 'member');
    await this.projects.requireChatOpen(actor.tenantId, access.project);
    if (target.isDeleted) throw new WorkspaceValidationError('Tin nhắn đã bị xoá, không trả lời được.');

    const body = requireBody(input.body);
    const { mentions, dropped } = await this.filterMentions(actor, projectId, input.mentions, body);
    const message = await this.store.chat.sendMessage(actor.tenantId, actor.userId, {
      channelId: target.channelId,
      parentId: target.parentId ?? target.id,
      body,
      mentions,
      attachmentDocumentId: null,
    });
    await this.store.chat.markRead(actor.tenantId, target.channelId, actor.userId, message.id);
    return { message, droppedMentions: dropped };
  }

  /**
   * Những người cần biết "có người đang nhập" ở một node: thành viên dự án và những người đã
   * mở luồng chat này (quản trị tenant xem được dự án mà không phải thành viên), trừ chính người hỏi.
   *
   * Chỉ người được phép nhắn (`member` trở lên) mới hỏi được, vì viewer không
   * có ô nhập. Dịch vụ realtime gọi hàm này bằng chính cookie của người đang gõ,
   * nên quyền vẫn do module này quyết định, không phải dịch vụ realtime.
   */
  async typingRecipients(
    actor: WorkspaceActor,
    entityType: string,
    entityId: string,
  ): Promise<ChatTypingRecipients> {
    const target = await this.resolve(actor, entityType, entityId);
    requireProjectRole(target.access, 'member');
    const members = await this.store.member.list(actor.tenantId, target.projectId);
    const channel = await this.store.chat.findChannel(actor.tenantId, target.entityType, target.entityId);
    const readers = channel ? await this.store.chat.listReaders(actor.tenantId, channel.id) : [];
    const userIds = new Set([...members.map((member) => member.userId), ...readers.map((reader) => reader.userId)]);
    userIds.delete(actor.userId);
    return { userIds: [...userIds] };
  }

  async send(
    actor: WorkspaceActor,
    input: SendChatMessageRequest,
  ): Promise<SendChatMessageResponse> {
    const target = await this.resolve(actor, input.entityType, input.entityId);
    // Nhắn tin là ghi; `viewer` chỉ đọc.
    requireProjectRole(target.access, 'member');
    // Dự án đã lưu trữ: tenant chọn chặn hay vẫn cho nhắn (Cấu hình chung).
    await this.projects.requireChatOpen(actor.tenantId, target.access.project);

    // Tin chỉ có tệp (ảnh, tài liệu) không cần chữ; tin không có tệp thì bắt buộc có chữ.
    const sendsAttachments =
      (input.attachmentDocumentIds?.length ?? 0) > 0 || Boolean(input.attachmentDocumentId);
    const body = sendsAttachments && !String(input.body ?? '').trim() ? '' : requireBody(input.body);
    // Trả lời kiểu Zalo (`replyToId`) thắng `parentId`: gắn vào luồng trả lời của tin gốc, nhớ riêng tin được trích.
    const quote = await this.resolveQuote(actor, target, input.replyToId);
    const parentId = quote ? quote.parentId : await this.resolveParent(actor, input.parentId);
    const { mentions, dropped } = await this.filterMentions(
      actor,
      target.projectId,
      input.mentions,
      body,
    );

    const attachmentDocumentIds = await this.resolveAttachments(actor, target.projectId, [
      ...(input.attachmentDocumentIds ?? []),
      ...(input.attachmentDocumentId ? [input.attachmentDocumentId] : []),
    ]);
    if (!body && attachmentDocumentIds.length === 0) requireBody(body);

    const channel = await this.store.chat.ensureChannel(actor.tenantId, actor.userId, {
      entityType: target.entityType,
      entityId: target.entityId,
      projectId: target.projectId,
    });

    const message = await this.store.chat.sendMessage(actor.tenantId, actor.userId, {
      channelId: channel.id,
      parentId,
      body,
      mentions,
      attachmentDocumentId: attachmentDocumentIds[0] ?? null,
      attachmentDocumentIds,
      quotedMessageId: quote?.quotedMessageId ?? null,
    });

    // Người gửi coi như đã đọc chính tin của mình. Không cần báo cho người khác
    // (tin vừa gửi đã có tín hiệu `created`).
    await this.store.chat.markRead(actor.tenantId, channel.id, actor.userId, message.id);
    return { message, droppedMentions: dropped };
  }

  /**
   * Sửa tin trong cửa sổ 15 phút.
   *
   * Sửa được mãi mãi nghĩa là người khác đã đọc và phản hồi dựa trên một nội
   * dung có thể bị viết lại sau lưng họ. Quản trị viên tenant cũng không được
   * miễn — đây là chuyện toàn vẹn của cuộc trao đổi, không phải phân quyền.
   */
  async edit(
    actor: WorkspaceActor,
    messageId: string,
    input: UpdateChatMessageRequest,
  ): Promise<ChatMessage> {
    const { message, projectId, access } = await this.loadMessage(actor, messageId);
    await this.projects.requireChatOpen(actor.tenantId, access.project);
    if (message.createdBy !== actor.userId) {
      throw new ChatEditForbiddenError('Chỉ người gửi mới sửa được tin nhắn của mình.');
    }
    if (message.isDeleted) {
      throw new ChatEditForbiddenError('Tin nhắn đã bị xoá, không sửa lại được.');
    }
    const ageMinutes = (Date.now() - new Date(message.createdAt).getTime()) / 60_000;
    if (ageMinutes > CHAT_EDIT_WINDOW_MINUTES) {
      throw new ChatEditForbiddenError(
        `Chỉ sửa được tin nhắn trong ${CHAT_EDIT_WINDOW_MINUTES} phút đầu.`,
      );
    }

    // Tin chỉ có tệp được sửa thành rỗng chữ; tin chữ thì vẫn không được xoá sạch nội dung.
    const hasAttachments = Boolean(message.attachmentDocumentIds?.length || message.attachmentDocumentId);
    const body = hasAttachments && !String(input.body ?? '').trim() ? '' : requireBody(input.body);
    const { mentions } = await this.filterMentions(actor, projectId, input.mentions, body);
    const alreadyMentioned = new Set(message.mentions);
    return this.store.chat.editMessage(
      actor.tenantId,
      actor.userId,
      messageId,
      body,
      mentions,
      mentions.filter((userId) => !alreadyMentioned.has(userId)),
    );
  }

  /**
   * Xoá tin nhắn.
   *
   * Xoá mềm trong CSDL (dòng ở lại để các trả lời bên dưới không bị xoá theo) nhưng tin KHÔNG còn xuất hiện ở bất kỳ
   * API đọc nào: luồng, dòng thời gian, danh sách công việc, hộp thư, số chưa đọc. Tin trả lời vẫn hiện, bỏ dòng trích tin cha.
   *
   * CHỈ người gửi mới xoá được tin của chính mình. Không ai khác được xoá
   * hộ — kể cả chủ dự án, quản lý hay quản trị viên tenant: tin nhắn là lời của
   * người gửi, và người khác đã đọc, trả lời dựa trên nó. Cũng giống việc sửa tin,
   * đây là chuyện toàn vẹn của cuộc trao đổi chứ không phải phân quyền.
   */
  async remove(actor: WorkspaceActor, messageId: string): Promise<ChatMessage> {
    // Vẫn đi qua `loadMessage` để người ngoài dự án nhận 403 trước, không biết tin có tồn tại.
    const { message, access } = await this.loadMessage(actor, messageId);
    await this.projects.requireChatOpen(actor.tenantId, access.project);
    if (message.createdBy !== actor.userId) {
      throw new ChatEditForbiddenError('Chỉ người gửi mới xoá được tin nhắn của mình.');
    }
    return this.store.chat.softDeleteMessage(actor.tenantId, actor.userId, messageId);
  }

  /**
   * Số tin chưa đọc của cả cây, trong một lời gọi.
   *
   * `rolledUp` cộng dồn lên nhánh cha: một tin nhắn ở node sâu vẫn phải nhìn
   * thấy được khi nhánh đang thu gọn, nếu không người dùng sẽ không bao giờ
   * biết là có.
   */
  async unread(actor: WorkspaceActor, projectId: string): Promise<UnreadSummary> {
    await this.projects.access(actor, projectId);

    const rows = await this.store.chat.unreadByProject(actor.tenantId, projectId, actor.userId);
    const byNode: Record<string, number> = {};
    for (const row of rows) byNode[row.entityId] = row.unread;

    const items = await this.store.workItem.listByProject(actor.tenantId, projectId);
    const parentOf = new Map(items.map((item) => [item.id, item.parentId]));

    const rolledUp: Record<string, number> = { ...byNode };
    for (const [nodeId, count] of Object.entries(byNode)) {
      if (count === 0) continue;
      // Đi ngược lên gốc, cộng dồn. `seen` chặn vòng lặp phòng khi dữ liệu
      // cây bị hỏng — thà cộng thiếu còn hơn treo cả request.
      const seen = new Set<string>([nodeId]);
      let cursor = parentOf.get(nodeId) ?? undefined;
      while (cursor && !seen.has(cursor)) {
        seen.add(cursor);
        rolledUp[cursor] = (rolledUp[cursor] ?? 0) + count;
        cursor = parentOf.get(cursor) ?? undefined;
      }
      // Node gốc của cây vẫn thuộc về dự án, nên dự án luôn nhận phần cộng dồn.
      if (nodeId !== projectId) {
        rolledUp[projectId] = (rolledUp[projectId] ?? 0) + count;
      }
    }

    return {
      byNode,
      rolledUp,
      total: Object.values(byNode).reduce((sum, count) => sum + count, 0),
    };
  }

  /* ------------------------------------------------------------ nội bộ */

  /**
   * Phân giải node được nhắn tới và quyền truy cập dự án chứa nó.
   *
   * Không dùng `project_id` do client gửi lên: nó là thứ người gọi tự khai,
   * nên phải suy ra từ chính node để không ai nhắn xuyên dự án.
   */
  private async resolve(actor: WorkspaceActor, entityType: string, entityId: string) {
    if (!(CHAT_ENTITY_TYPES as readonly string[]).includes(entityType)) {
      throw new WorkspaceValidationError(`Loại node "${entityType}" không hỗ trợ chat.`);
    }
    const kind = entityType as ChatEntityType;

    if (kind === 'project') {
      const access = await this.projects.access(actor, entityId);
      return { entityType: kind, entityId, projectId: access.project.id, access };
    }

    const item = await this.store.workItem.findById(actor.tenantId, entityId);
    if (!item) throw new WorkItemNotFoundError(entityId);
    const access = await this.projects.access(actor, item.projectId);
    return { entityType: kind, entityId, projectId: item.projectId, access };
  }

  private async loadMessage(actor: WorkspaceActor, messageId: string) {
    const message = await this.store.chat.findMessage(actor.tenantId, messageId);
    if (!message) throw new ChatMessageNotFoundError(messageId);

    // Kênh mang sẵn `project_id`, nên quyền suy ra được mà không cần biết
    // node nào đang chứa luồng này.
    const channel = await this.store.chat.findChannelById(actor.tenantId, message.channelId);
    if (!channel) throw new ChatMessageNotFoundError(messageId);

    const access = await this.projects.access(actor, channel.projectId);
    return { message, projectId: channel.projectId, access };
  }

  /**
   * Tin được trích dẫn khi "Trả lời": phải còn, chưa xoá và thuộc ĐÚNG kênh của node đang nhắn tới (không trích tin của
   * luồng khác). Trích một câu trả lời thì tin mới vẫn gắn vào tin gốc của nó (luồng chỉ sâu hai cấp) nhưng dòng trích trỏ
   * đúng tin được bấm.
   */
  private async resolveQuote(
    actor: WorkspaceActor,
    target: { readonly entityType: ChatEntityType; readonly entityId: string },
    replyToId: string | undefined,
  ): Promise<{ readonly quotedMessageId: string; readonly parentId: string } | null> {
    if (!replyToId) return null;
    const gone = () => new WorkspaceValidationError('Tin được trả lời không còn trong luồng này.');
    if (!UUID.test(replyToId)) throw gone();
    const quoted = await this.store.chat.findMessage(actor.tenantId, replyToId);
    const channel = await this.store.chat.findChannel(actor.tenantId, target.entityType, target.entityId);
    if (!quoted || quoted.isDeleted || !channel || quoted.channelId !== channel.id) throw gone();
    return { quotedMessageId: quoted.id, parentId: quoted.parentId ?? quoted.id };
  }

  /** Trả lời của trả lời bị chặn: luồng chỉ sâu tối đa hai cấp. */
  private async resolveParent(
    actor: WorkspaceActor,
    parentId: string | undefined,
  ): Promise<string | null> {
    if (!parentId) return null;
    const parent = await this.store.chat.findMessage(actor.tenantId, parentId);
    if (!parent) throw new ChatMessageNotFoundError(parentId);
    if (parent.isDeleted) throw new WorkspaceValidationError('Tin nhắn đã bị xoá, không trả lời được.');
    if (parent.parentId) throw new ChatDepthExceededError();
    return parent.id;
  }

  /**
   * Tài liệu đính kèm phải thuộc chính dự án này hoặc kho dùng chung.
   *
   * Cột `attachment_document_id` không có khoá ngoại (đa hình), nên không
   * kiểm ở đây thì một id bất kỳ — của dự án khác, hoặc không tồn tại — sẽ
   * được lưu nguyên và hiện ra như một tệp đính kèm hỏng.
   */
  private async resolveAttachments(
    actor: WorkspaceActor,
    projectId: string,
    documentIds: readonly (string | null | undefined)[],
  ): Promise<string[]> {
    // Bỏ id rỗng và trùng; giữ thứ tự gửi lên (tài liệu đầu tiên là "tệp chính" của tin).
    const unique = [...new Set(documentIds.filter((id): id is string => Boolean(id)))];
    if (unique.length > MAX_CHAT_ATTACHMENTS) {
      throw new WorkspaceValidationError(`Một tin đính kèm tối đa ${MAX_CHAT_ATTACHMENTS} tài liệu.`);
    }
    const resolved: string[] = [];
    for (const documentId of unique) {
      const document = await this.store.document.findById(actor.tenantId, documentId);
      // Tài liệu gắn Công việc khác nằm trong kho dùng chung nhưng chỉ người xem được việc mới đính kèm được.
      if (
        !document ||
        (document.projectId && document.projectId !== projectId) ||
        !(await canSeeTaskDocument(this.store, actor, document.id))
      ) {
        throw new WorkspaceValidationError(
          'Tài liệu đính kèm phải thuộc dự án này hoặc kho tài liệu dùng chung.',
        );
      }
      resolved.push(document.id);
    }
    return resolved;
  }

  /**
   * Giữ lại những lượt nhắc trỏ tới thành viên thật của dự án.
   *
   * Id lạ bị loại nhưng tin vẫn gửi đi — chặn cả tin chỉ vì gõ nhầm một cái
   * tên là quá tay. Danh sách bị loại trả về để giao diện nói rõ ai sẽ không
   * nhận được thông báo.
   */
  private async filterMentions(
    actor: WorkspaceActor,
    projectId: string,
    mentions: readonly string[] | undefined,
    body = '',
  ): Promise<{ mentions: string[]; dropped: string[] }> {
    const requested = [...new Set(mentions ?? [])].filter(Boolean);
    if (requested.length === 0) return { mentions: [], dropped: [] };

    // Thẻ @all (id đặc biệt): chỉ công nhận khi nội dung thật sự có chữ `@all`; ngược lại bỏ qua êm (không lỗi, không vào `dropped`).
    // Người nhận được tính ở phía lưu trữ: mọi thành viên dự án chứa kênh, trừ người gửi và người tắt thông báo.
    const wantsAll = requested.includes(CHAT_MENTION_ALL_ID) && CHAT_MENTION_ALL_PATTERN.test(body);
    const named = requested.filter((userId) => userId !== CHAT_MENTION_ALL_ID);
    if (named.length === 0) return { mentions: wantsAll ? [CHAT_MENTION_ALL_ID] : [], dropped: [] };
    const members = await this.store.member.list(actor.tenantId, projectId);
    const allowed = new Set(members.map((member) => member.userId));
    return {
      mentions: [...named.filter((userId) => allowed.has(userId)), ...(wantsAll ? [CHAT_MENTION_ALL_ID] : [])],
      dropped: named.filter((userId) => !allowed.has(userId)),
    };
  }
}

function requireBody(value: unknown): string {
  const text = String(value ?? '').trim();
  if (!text) throw new WorkspaceValidationError('Nội dung tin nhắn không được để trống.');
  if (text.length > MAX_CHAT_BODY_LENGTH) {
    throw new WorkspaceValidationError(
      `Tin nhắn không được dài quá ${MAX_CHAT_BODY_LENGTH} ký tự.`,
    );
  }
  return text;
}
