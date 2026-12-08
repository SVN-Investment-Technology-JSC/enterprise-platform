import type {
  ChatMessage,
  ProjectRole,
  SendChatMessageRequest,
  WorkspaceDocument,
} from '@enterprise-platform/contracts-workspace';
import {
  CHAT_FEED_PAGE_SIZES,
  CHAT_MENTION_ALL_ID,
  CHAT_MESSAGE_REACTIONS,
  CHAT_FEED_SEARCH_MAX_LENGTH,
  CHAT_FEED_THREAD_LIMIT,
  CHAT_INBOX_PAGE_SIZE,
  CHAT_JUMP_CONTEXT_MESSAGES,
  CHAT_JUMP_MAX_MESSAGES,
  CHAT_PAGE_SIZE,
  CHAT_TIMELINE_PAGE_SIZE,
  MAX_CHAT_ATTACHMENTS,
} from '@enterprise-platform/contracts-workspace';
import { ChatService } from './chat.service.js';
import { ProjectRoleService } from './project-role.service.js';
import { ProjectService } from './project.service.js';
import type { WorkspaceActor } from './workspace.application.js';
import type { WorkspaceStore } from './workspace-store.port.js';

/**
 * Store giả tối giản cho nhánh gửi tin. Chỉ dự án `p1` tồn tại; tài liệu và
 * tin nhắn cha được khai theo từng test.
 */
function makeStore(options: {
  roles: Record<string, ProjectRole>;
  documents?: Partial<WorkspaceDocument>[];
  messages?: Partial<ChatMessage>[];
  readers?: { userId: string; messageId?: string }[];
  /** `listMessagesFrom` có dùng được không (tin đích thuộc kênh và trong trần). */
  jump?: boolean;
  /** Liên kết của từng tài liệu (để thử tài liệu gắn Công việc khác); vắng là không gắn gì. */
  links?: Record<string, { entityType: string; entityId: string }[]>;
  /** Dòng hộp thư mà `findInboxItem` trả (vắng: người gọi không có liên quan nên là `undefined`). */
  inboxItem?: Record<string, unknown>;
  /** Mốc "xoá hội thoại" riêng của người xem (ISO) mà `channelClearedAt` trả. */
  clearedAt?: string;
  /** Tin ghim sẵn mà `listPins` trả. */
  pins?: { message: Partial<ChatMessage>; pinnedBy: string; pinnedAt: string }[];
  /** Kết quả của `pinMessage` (mặc định `pinned`). */
  pinOutcome?: 'pinned' | 'exists' | 'full';
}) {
  const jumped: { channelId: string; until: string; limit: number; context: number }[] = [];
  const sent: {
    attachmentDocumentId: string | null;
    attachmentDocumentIds?: readonly string[];
    mentions: string[];
    channelId?: string;
    parentId?: string | null;
    quotedMessageId?: string | null;
  }[] = [];
  const reacted: { actor: string; id: string; reaction: unknown }[] = [];
  const searched: { channelId: string; query: string; limit: number; before?: string; sinceAt?: string }[] = [];
  const pinned: { actor: string; id: string; max?: number; action: 'pin' | 'unpin' }[] = [];
  const timelineCalls: { limit: number; before?: string }[] = [];
  const timelineFilters: unknown[] = [];
  const edits: { mentions: readonly string[]; newlyMentioned: readonly string[] }[] = [];
  const listed: { limit: number; before?: string }[] = [];
  const recalled: { actor: string; id: string }[] = [];
  const inboxCalls: { userId: string; query: unknown }[] = [];
  const inboxUnreadCalls: { userId: string; options: unknown }[] = [];
  const marked: { channelId: string; upTo: string; announce?: boolean }[] = [];
  const prefsCalls: { userId: string; channelId: string; patch: unknown }[] = [];
  const clearCalls: { userId: string; channelId: string }[] = [];
  const sinceCalls: (string | undefined)[] = [];
  const store = {
    project: {
      findById: async (_tenant: string, id: string) =>
        id === 'p1' ? ({ id: 'p1', code: 'DA-1', name: 'Dự án' } as never) : undefined,
    },
    member: {
      roleOf: async (_tenant: string, _projectId: string, userId: string) =>
        options.roles[userId],
      list: async () =>
        Object.entries(options.roles).map(([userId, role]) => ({ userId, role })),
    },
    workItem: { findById: async () => undefined },
    document: {
      findById: async (_tenant: string, id: string) =>
        options.documents?.find((document) => document.id === id) as
          | WorkspaceDocument
          | undefined,
      listLinks: async (_tenant: string, id: string) => options.links?.[id] ?? [],
    },
    // Không có Công việc khác nào: liên kết tới việc coi như trỏ vào việc người gọi không xem được.
    standaloneTask: { findById: async () => undefined, isTreeMember: async () => false },
    chat: {
      findMessage: async (_tenant: string, id: string) =>
        options.messages?.find((message) => message.id === id) as ChatMessage | undefined,
      ensureChannel: async () => ({ id: 'c1', projectId: 'p1' }),
      sendMessage: async (
        _tenant: string,
        _actor: string,
        input: {
          attachmentDocumentId: string | null;
          attachmentDocumentIds?: readonly string[];
          mentions: string[];
          channelId: string;
          parentId?: string | null;
          quotedMessageId?: string | null;
        },
      ) => {
        sent.push({
          attachmentDocumentId: input.attachmentDocumentId,
          attachmentDocumentIds: input.attachmentDocumentIds,
          mentions: input.mentions,
          channelId: input.channelId,
          parentId: input.parentId,
          quotedMessageId: input.quotedMessageId,
        });
        return { id: 'm-new' } as ChatMessage;
      },
      listPins: async () => (options.pins ?? []) as never,
      setReaction: async (_tenant: string, actor: string, message: { id: string }, reaction: unknown) => {
        reacted.push({ actor, id: message.id, reaction });
        return { id: message.id, reactions: reaction ? [{ reaction, userIds: [actor] }] : [] } as unknown as ChatMessage;
      },
      searchMessages: async (_tenant: string, channelId: string, query: string, limit: number, before?: string, sinceAt?: string) => {
        searched.push({ channelId, query, limit, before, sinceAt });
        return { messages: [{ id: 'hit' }] as ChatMessage[], hasMore: false };
      },
      pinMessage: async (_tenant: string, actor: string, message: { id: string }, max: number) => {
        pinned.push({ actor, id: message.id, max, action: 'pin' });
        return options.pinOutcome ?? 'pinned';
      },
      unpinMessage: async (_tenant: string, actor: string, message: { id: string }) => {
        pinned.push({ actor, id: message.id, action: 'unpin' });
      },
      listProjectTimeline: async (_tenant: string, _project: string, limit: number, before?: string, filter?: unknown) => {
        timelineCalls.push({ limit, before });
        timelineFilters.push(filter);
        return { items: [], hasMore: false };
      },
      markRead: async (
        _tenant: string,
        channelId: string,
        _user: string,
        upTo: string,
        options?: { announce?: boolean },
      ) => {
        marked.push({ channelId, upTo, announce: options?.announce });
      },
      listInbox: async (_tenant: string, userId: string, query: unknown) => {
        inboxCalls.push({ userId, query });
        return { items: [], hasMore: false, nextBefore: null };
      },
      inboxUnread: async (_tenant: string, userId: string, opts: unknown) => {
        inboxUnreadCalls.push({ userId, options: opts });
        return { total: 3, mentions: 1, channels: 2 };
      },
      findInboxItem: async () => options.inboxItem,
      updateChannelPrefs: async (_tenant: string, userId: string, channelId: string, patch: unknown) => {
        prefsCalls.push({ userId, channelId, patch });
      },
      clearChannelForUser: async (_tenant: string, userId: string, channelId: string) => {
        clearCalls.push({ userId, channelId });
      },
      channelClearedAt: async () => options.clearedAt ?? null,
      listReaders: async () => options.readers ?? [{ userId: 'mate', messageId: 'm1' }],
      findChannel: async () => ({ id: 'c1', projectId: 'p1' }),
      findChannelById: async () => ({ id: 'c1', projectId: 'p1', entityType: 'project', entityId: 'p1' }),
      listMessagesFrom: async (
        _tenant: string,
        channelId: string,
        until: string,
        limit: number,
        context: number,
        sinceAt?: string,
      ) => {
        sinceCalls.push(sinceAt);
        jumped.push({ channelId, until, limit, context });
        return options.jump
          ? { messages: [{ id: until }, { id: 'm-newest' }] as ChatMessage[], hasMore: true }
          : undefined;
      },
      listMessages: async (_tenant: string, _channel: string, limit: number, before?: string, sinceAt?: string) => {
        sinceCalls.push(sinceAt);
        listed.push({ limit, before });
        return {
          messages: [{ id: 'm0' }, { id: 'm1' }] as ChatMessage[],
          hasMore: true,
        };
      },
      softDeleteMessage: async (_tenant: string, actor: string, id: string) => {
        recalled.push({ actor, id });
        return { id, isDeleted: true } as ChatMessage;
      },
      editMessage: async (
        _tenant: string,
        _actor: string,
        id: string,
        _body: string,
        mentions: readonly string[],
        newlyMentioned: readonly string[],
      ) => {
        edits.push({ mentions, newlyMentioned });
        return { id } as ChatMessage;
      },
    },
  };
  return { store: store as unknown as WorkspaceStore, reacted, searched, pinned, jumped, sent, edits, listed, marked, recalled, timelineCalls, timelineFilters, inboxCalls, inboxUnreadCalls, prefsCalls, clearCalls, sinceCalls };
}

const actorOf = (userId: string): WorkspaceActor => ({
  tenantId: 't1',
  userId,
  displayName: userId,
  isTenantAdmin: false,
  canManage: false,
  canWriteTasks: true,
  canWriteDocuments: true,
  canDeleteDocuments: true,
});

function serviceFor(store: WorkspaceStore) {
  return new ChatService(store, new ProjectService(store));
}

const toProject: SendChatMessageRequest = {
  entityType: 'project',
  entityId: 'p1',
  body: 'Chào cả nhóm',
};

describe('ChatService — gửi tin', () => {
  it('viewer không gửi được', async () => {
    const { store } = makeStore({ roles: { viewer: 'viewer' } });
    await expect(serviceFor(store).send(actorOf('viewer'), toProject)).rejects.toMatchObject({
      code: 'PROJECT_ROLE_FORBIDDEN',
    });
  });

  it('người ngoài dự án nhận 403', async () => {
    const { store } = makeStore({ roles: {} });
    await expect(serviceFor(store).send(actorOf('stranger'), toProject)).rejects.toMatchObject({
      code: 'PROJECT_FORBIDDEN',
    });
  });

  it('trả lời của một trả lời bị chặn — luồng tối đa hai cấp', async () => {
    const { store } = makeStore({
      roles: { me: 'member' },
      messages: [{ id: 'reply', parentId: 'root' }],
    });
    await expect(
      serviceFor(store).send(actorOf('me'), { ...toProject, parentId: 'reply' }),
    ).rejects.toMatchObject({ code: 'COMMENT_DEPTH_EXCEEDED' });
  });

  it('nhắc người ngoài dự án: tin vẫn gửi, người đó bị loại và báo lại', async () => {
    const { store, sent } = makeStore({ roles: { me: 'member', mate: 'member' } });
    const result = await serviceFor(store).send(actorOf('me'), {
      ...toProject,
      mentions: ['mate', 'outsider'],
    });
    expect(result.droppedMentions).toEqual(['outsider']);
    expect(sent[0]?.mentions).toEqual(['mate']);
  });

  it('thẻ @all: chỉ công nhận khi nội dung có chữ @all đứng riêng; không vào danh sách bị loại; id lạ khác vẫn bị loại', async () => {
    const { store, sent } = makeStore({ roles: { me: 'member', mate: 'member' } });
    const withAll = await serviceFor(store).send(actorOf('me'), {
      ...toProject,
      body: '@all họp lúc 9h',
      mentions: [CHAT_MENTION_ALL_ID, 'mate', 'outsider'],
    });
    expect(sent[0]?.mentions).toEqual(['mate', CHAT_MENTION_ALL_ID]);
    expect(withAll.droppedMentions).toEqual(['outsider']);

    const onlyAll = await serviceFor(store).send(actorOf('me'), { ...toProject, body: 'Chào @ALL!', mentions: [CHAT_MENTION_ALL_ID] });
    expect(sent[1]?.mentions).toEqual([CHAT_MENTION_ALL_ID]);
    expect(onlyAll.droppedMentions).toEqual([]);

    // Thiếu chữ @all (hoặc "email@allhands"): bỏ qua êm, tin vẫn gửi.
    const noToken = await serviceFor(store).send(actorOf('me'), { ...toProject, body: 'không có thẻ', mentions: [CHAT_MENTION_ALL_ID] });
    expect(sent[2]?.mentions).toEqual([]);
    expect(noToken.droppedMentions).toEqual([]);
    await serviceFor(store).send(actorOf('me'), { ...toProject, body: 'gửi email@allhands.vn', mentions: [CHAT_MENTION_ALL_ID] });
    expect(sent[3]?.mentions).toEqual([]);
  });
});

describe('ChatService — mở luồng từ tin được nhắc (until) và tra vị trí tin', () => {
  const TARGET = '22222222-2222-4222-8222-222222222222';

  it('until dùng được: một truy vấn từ tin đó tới mới nhất, báo focusFound, vẫn đánh dấu đã đọc tới tin mới nhất', async () => {
    const { store, jumped, listed, marked } = makeStore({ roles: { me: 'member' }, jump: true });
    const thread = await serviceFor(store).thread(actorOf('me'), 'project', 'p1', undefined, TARGET);
    expect(jumped).toEqual([
      { channelId: 'c1', until: TARGET, limit: CHAT_JUMP_MAX_MESSAGES, context: CHAT_JUMP_CONTEXT_MESSAGES },
    ]);
    expect(listed).toEqual([]);
    expect(thread.focusFound).toBe(true);
    expect(thread.messages.map((message) => message.id)).toEqual([TARGET, 'm-newest']);
    expect(thread.hasMore).toBe(true);
    expect(marked).toEqual([{ channelId: 'c1', upTo: 'm-newest', announce: true }]);
  });

  it('until không dùng được (khác kênh hoặc quá xa): rơi về trang mới nhất và báo focusFound=false', async () => {
    const { store, jumped, listed } = makeStore({ roles: { me: 'member' }, jump: false });
    const thread = await serviceFor(store).thread(actorOf('me'), 'project', 'p1', undefined, TARGET);
    expect(jumped).toHaveLength(1);
    expect(listed).toEqual([{ limit: CHAT_PAGE_SIZE, before: undefined }]);
    expect(thread.focusFound).toBe(false);
  });

  it('không có until thì không có trường focusFound và không gọi truy vấn nhảy', async () => {
    const { store, jumped } = makeStore({ roles: { me: 'member' } });
    const thread = await serviceFor(store).thread(actorOf('me'), 'project', 'p1');
    expect(jumped).toEqual([]);
    expect('focusFound' in thread).toBe(false);
  });

  it('kèm before thì bỏ qua until (đang cuộn lên xem tin cũ)', async () => {
    const { store, jumped, listed } = makeStore({ roles: { me: 'member' }, jump: true });
    await serviceFor(store).thread(actorOf('me'), 'project', 'p1', TARGET, TARGET);
    expect(jumped).toEqual([]);
    expect(listed).toEqual([{ limit: CHAT_PAGE_SIZE, before: TARGET }]);
  });

  it('until không phải id thì bị từ chối', async () => {
    const { store } = makeStore({ roles: { me: 'member' } });
    await expect(
      serviceFor(store).thread(actorOf('me'), 'project', 'p1', undefined, 'khong-phai-id'),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('locate trả node chứa tin cho thành viên dự án', async () => {
    const { store } = makeStore({ roles: { me: 'viewer' }, messages: [{ id: TARGET, channelId: 'c1' }] });
    await expect(serviceFor(store).locate(actorOf('me'), TARGET)).resolves.toEqual({
      messageId: TARGET,
      channelId: 'c1',
      entityType: 'project',
      entityId: 'p1',
      projectId: 'p1',
    });
  });

  it('locate: người ngoài dự án nhận 403, tin không có hoặc id sai nhận không-tìm-thấy', async () => {
    const { store } = makeStore({ roles: {}, messages: [{ id: TARGET, channelId: 'c1' }] });
    await expect(serviceFor(store).locate(actorOf('stranger'), TARGET)).rejects.toMatchObject({
      code: 'PROJECT_FORBIDDEN',
    });
    const other = makeStore({ roles: { me: 'member' } });
    await expect(serviceFor(other.store).locate(actorOf('me'), TARGET)).rejects.toMatchObject({
      code: 'CHAT_MESSAGE_NOT_FOUND',
    });
    await expect(serviceFor(other.store).locate(actorOf('me'), 'khong-phai-id')).rejects.toMatchObject({
      code: 'CHAT_MESSAGE_NOT_FOUND',
    });
  });
});

describe('ChatService — phân trang luồng tin', () => {
  const BEFORE = '11111111-1111-4111-8111-111111111111';

  it('mở luồng lấy trang mới nhất, báo còn tin cũ, và trả người đã đọc', async () => {
    const { store, listed } = makeStore({ roles: { me: 'member' } });
    const thread = await serviceFor(store).thread(actorOf('me'), 'project', 'p1');
    expect(thread.hasMore).toBe(true);
    expect(listed).toEqual([{ limit: CHAT_PAGE_SIZE, before: undefined }]);
    expect(thread.readers).toEqual([{ userId: 'mate', messageId: 'm1' }]);
  });

  it('đánh dấu đã đọc TỚI đúng tin mới nhất vừa trả về (không phải tới "bây giờ") và báo người khác', async () => {
    const { store, marked } = makeStore({ roles: { me: 'member' } });
    await serviceFor(store).thread(actorOf('me'), 'project', 'p1');
    expect(marked).toEqual([{ channelId: 'c1', upTo: 'm1', announce: true }]);
  });

  it('cuộn lên xem tin cũ: chuyển mốc cho store và KHÔNG đánh dấu đã đọc', async () => {
    const { store, listed, marked } = makeStore({ roles: { me: 'member' } });
    const thread = await serviceFor(store).thread(actorOf('me'), 'project', 'p1', BEFORE);
    expect(listed).toEqual([{ limit: CHAT_PAGE_SIZE, before: BEFORE }]);
    expect(marked).toEqual([]);
    expect(thread.readers).toBeUndefined();
  });

  it('từ chối mốc không phải id tin nhắn trước khi chạm CSDL', async () => {
    const { store, listed } = makeStore({ roles: { me: 'member' } });
    await expect(
      serviceFor(store).thread(actorOf('me'), 'project', 'p1', "x'; DROP TABLE"),
    ).rejects.toMatchObject({ code: expect.any(String) });
    expect(listed).toEqual([]);
  });

  it('người ngoài dự án không xin được trang cũ', async () => {
    const { store } = makeStore({ roles: {} });
    await expect(
      serviceFor(store).thread(actorOf('stranger'), 'project', 'p1', BEFORE),
    ).rejects.toMatchObject({ code: 'PROJECT_FORBIDDEN' });
  });
});

describe('ChatService — người gửi và "đang nhập"', () => {
  it('người gửi đánh dấu đã đọc tới chính tin mình vừa gửi, không phát tín hiệu đã xem', async () => {
    const { store, marked } = makeStore({ roles: { me: 'member' } });
    await serviceFor(store).send(actorOf('me'), toProject);
    expect(marked).toEqual([{ channelId: 'c1', upTo: 'm-new', announce: undefined }]);
  });

  it('người nhận "đang nhập" là thành viên dự án, trừ người hỏi', async () => {
    const { store } = makeStore({ roles: { me: 'member', mate: 'member', viewer: 'viewer' } });
    const result = await serviceFor(store).typingRecipients(actorOf('me'), 'project', 'p1');
    expect([...result.userIds].sort()).toEqual(['mate', 'viewer']);
  });

  it('người đã mở luồng chat nhưng không phải thành viên (quản trị tenant) vẫn nhận "đang nhập"', async () => {
    const { store } = makeStore({
      roles: { me: 'member', mate: 'member' },
      readers: [{ userId: 'admin' }, { userId: 'me' }, { userId: 'mate' }],
    });
    const result = await serviceFor(store).typingRecipients(actorOf('me'), 'project', 'p1');
    expect([...result.userIds].sort()).toEqual(['admin', 'mate']);
  });

  it('viewer không có ô nhập nên không hỏi được danh sách', async () => {
    const { store } = makeStore({ roles: { viewer: 'viewer' } });
    await expect(
      serviceFor(store).typingRecipients(actorOf('viewer'), 'project', 'p1'),
    ).rejects.toMatchObject({ code: 'PROJECT_ROLE_FORBIDDEN' });
  });

  it('người ngoài dự án nhận 403, không biết ai là thành viên', async () => {
    const { store } = makeStore({ roles: { mate: 'member' } });
    await expect(
      serviceFor(store).typingRecipients(actorOf('stranger'), 'project', 'p1'),
    ).rejects.toMatchObject({ code: 'PROJECT_FORBIDDEN' });
  });

  it('loại node không hỗ trợ bị từ chối', async () => {
    const { store } = makeStore({ roles: { me: 'member' } });
    await expect(
      serviceFor(store).typingRecipients(actorOf('me'), 'document', 'p1'),
    ).rejects.toBeDefined();
  });
});

describe('ChatService — xoá tin', () => {
  const mine = (userId = 'me') => [
    { id: 'm1', channelId: 'c1', createdBy: userId, isDeleted: false, createdAt: new Date().toISOString(), mentions: [] },
  ];

  it('người gửi xoá được tin của chính mình', async () => {
    const { store, recalled } = makeStore({ roles: { me: 'member' }, messages: mine('me') });
    await serviceFor(store).remove(actorOf('me'), 'm1');
    expect(recalled).toEqual([{ actor: 'me', id: 'm1' }]);
  });

  it.each([
    ['thành viên', 'member'],
    ['quản lý dự án', 'manager'],
    ['chủ dự án', 'owner'],
  ] as const)('%s KHÔNG xoá được tin của người khác', async (_label, role) => {
    const { store, recalled } = makeStore({
      roles: { author: 'member', other: role },
      messages: mine('author'),
    });
    await expect(serviceFor(store).remove(actorOf('other'), 'm1')).rejects.toMatchObject({
      message: 'Chỉ người gửi mới xoá được tin nhắn của mình.',
    });
    expect(recalled).toEqual([]);
  });

  it('quản trị viên tenant cũng không xoá hộ được', async () => {
    const { store, recalled } = makeStore({
      roles: { author: 'member', admin: 'owner' },
      messages: mine('author'),
    });
    const admin = { ...actorOf('admin'), isTenantAdmin: true, canManage: true };
    await expect(serviceFor(store).remove(admin, 'm1')).rejects.toMatchObject({
      message: 'Chỉ người gửi mới xoá được tin nhắn của mình.',
    });
    expect(recalled).toEqual([]);
  });

  it('người ngoài dự án nhận 403 trước, không biết tin có tồn tại', async () => {
    const { store, recalled } = makeStore({ roles: { author: 'member' }, messages: mine('author') });
    await expect(serviceFor(store).remove(actorOf('stranger'), 'm1')).rejects.toMatchObject({
      code: 'PROJECT_FORBIDDEN',
    });
    expect(recalled).toEqual([]);
  });
});

describe('ChatService — sửa tin và nhắc tên', () => {
  const stored = (mentions: string[]) =>
    [{ id: 'm1', channelId: 'c1', createdBy: 'me', isDeleted: false, createdAt: new Date().toISOString(), mentions }];

  it('chỉ người mới được nhắc mới được báo; người đã nhắc từ đầu không bị báo lại', async () => {
    const { store, edits } = makeStore({
      roles: { me: 'member', mate: 'member', boss: 'member' },
      messages: stored(['mate']),
    });
    await serviceFor(store).edit(actorOf('me'), 'm1', { body: 'Nhờ @mate @boss', mentions: ['mate', 'boss'] });
    expect(edits).toEqual([{ mentions: ['mate', 'boss'], newlyMentioned: ['boss'] }]);
  });

  it('sửa thêm @all thì báo một lần; sửa lại khi đã có @all thì không báo lại', async () => {
    const first = makeStore({ roles: { me: 'member' }, messages: stored([]) });
    await serviceFor(first.store).edit(actorOf('me'), 'm1', { body: '@all nhắc', mentions: [CHAT_MENTION_ALL_ID] });
    expect(first.edits).toEqual([{ mentions: [CHAT_MENTION_ALL_ID], newlyMentioned: [CHAT_MENTION_ALL_ID] }]);
    const again = makeStore({ roles: { me: 'member' }, messages: stored([CHAT_MENTION_ALL_ID]) });
    await serviceFor(again.store).edit(actorOf('me'), 'm1', { body: '@all nhắc lại', mentions: [CHAT_MENTION_ALL_ID] });
    expect(again.edits).toEqual([{ mentions: [CHAT_MENTION_ALL_ID], newlyMentioned: [] }]);
  });

  it('người ngoài dự án vẫn bị loại khi sửa', async () => {
    const { store, edits } = makeStore({ roles: { me: 'member' }, messages: stored([]) });
    await serviceFor(store).edit(actorOf('me'), 'm1', { body: 'Nhờ @x', mentions: ['outsider'] });
    expect(edits).toEqual([{ mentions: [], newlyMentioned: [] }]);
  });
});

describe('ChatService — tài liệu đính kèm', () => {
  it('nhận tài liệu của chính dự án', async () => {
    const { store, sent } = makeStore({
      roles: { me: 'member' },
      documents: [{ id: 'd1', projectId: 'p1' }],
    });
    await serviceFor(store).send(actorOf('me'), { ...toProject, attachmentDocumentId: 'd1' });
    expect(sent[0]?.attachmentDocumentId).toBe('d1');
  });

  it('nhận tài liệu ở kho dùng chung', async () => {
    const { store, sent } = makeStore({
      roles: { me: 'member' },
      documents: [{ id: 'shared', projectId: undefined }],
    });
    await serviceFor(store).send(actorOf('me'), { ...toProject, attachmentDocumentId: 'shared' });
    expect(sent[0]?.attachmentDocumentId).toBe('shared');
  });

  it('từ chối tài liệu của dự án khác', async () => {
    const { store, sent } = makeStore({
      roles: { me: 'member' },
      documents: [{ id: 'other', projectId: 'p2' }],
    });
    await expect(
      serviceFor(store).send(actorOf('me'), { ...toProject, attachmentDocumentId: 'other' }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(sent).toHaveLength(0);
  });

  it('nhận nhiều tài liệu: tài liệu đầu là tệp chính, bỏ id trùng', async () => {
    const { store, sent } = makeStore({
      roles: { me: 'member' },
      documents: [
        { id: 'd1', projectId: 'p1' },
        { id: 'd2', projectId: 'p1' },
        { id: 'shared', projectId: undefined },
      ],
    });
    await serviceFor(store).send(actorOf('me'), {
      ...toProject,
      attachmentDocumentIds: ['d2', 'shared', 'd2'],
      attachmentDocumentId: 'd1',
    });
    expect(sent[0]?.attachmentDocumentIds).toEqual(['d2', 'shared', 'd1']);
    expect(sent[0]?.attachmentDocumentId).toBe('d2');
  });

  it('từ chối cả lượt khi một trong các tài liệu thuộc dự án khác', async () => {
    const { store, sent } = makeStore({
      roles: { me: 'member' },
      documents: [
        { id: 'd1', projectId: 'p1' },
        { id: 'other', projectId: 'p2' },
      ],
    });
    await expect(
      serviceFor(store).send(actorOf('me'), { ...toProject, attachmentDocumentIds: ['d1', 'other'] }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(sent).toHaveLength(0);
  });

  it('từ chối tài liệu dùng chung gắn Công việc khác mà người gửi không xem được', async () => {
    const { store, sent } = makeStore({
      roles: { me: 'member' },
      documents: [{ id: 'task-doc', projectId: undefined }],
      links: { 'task-doc': [{ entityType: 'standalone_task', entityId: 't-other' }] },
    });
    await expect(
      serviceFor(store).send(actorOf('me'), { ...toProject, attachmentDocumentIds: ['task-doc'] }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(sent).toHaveLength(0);
  });

  it('từ chối khi vượt số tài liệu tối đa của một tin', async () => {
    const ids = Array.from({ length: MAX_CHAT_ATTACHMENTS + 1 }, (_, index) => `d${index}`);
    const { store, sent } = makeStore({
      roles: { me: 'member' },
      documents: ids.map((id) => ({ id, projectId: 'p1' })),
    });
    await expect(
      serviceFor(store).send(actorOf('me'), { ...toProject, attachmentDocumentIds: ids }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(sent).toHaveLength(0);
  });

  it('từ chối id tài liệu không tồn tại', async () => {
    const { store } = makeStore({ roles: { me: 'member' } });
    await expect(
      serviceFor(store).send(actorOf('me'), { ...toProject, attachmentDocumentId: 'ghost' }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });
});

describe('ChatService — trao đổi công việc theo trang', () => {
  type Call = {
    projectId: string;
    page: number;
    pageSize: number;
    query: { search?: string; onlyWithChat?: boolean };
  };
  const feedStore = (calls: Call[]) => {
    const made = makeStore({ roles: { me: 'viewer' } });
    const chat = (made.store as unknown as { chat: Record<string, unknown> }).chat;
    chat.listProjectFeedPage = async (
      _tenant: string,
      projectId: string,
      page: number,
      pageSize: number,
      query: Call['query'],
    ) => {
      calls.push({ projectId, page, pageSize, query });
      return { items: [], total: 0, page, pageSize };
    };
    return made;
  };

  it('thành viên chỉ-xem cũng đọc được, đúng trang và cỡ trang, không đánh dấu đã đọc', async () => {
    const calls: Call[] = [];
    const { store, marked } = feedStore(calls);
    await expect(serviceFor(store).projectFeed(actorOf('me'), 'p1', 2, 20)).resolves.toMatchObject({ page: 2 });
    expect(calls).toEqual([{ projectId: 'p1', page: 2, pageSize: 20, query: { search: undefined, onlyWithChat: false, viewerId: 'me' } }]);
    expect(marked).toHaveLength(0);
  });

  it.each(CHAT_FEED_PAGE_SIZES)('nhận cỡ trang %s', async (size) => {
    const calls: Call[] = [];
    const { store } = feedStore(calls);
    await serviceFor(store).projectFeed(actorOf('me'), 'p1', 1, size);
    expect(calls[0].pageSize).toBe(size);
  });

  it('người ngoài dự án và dự án không tồn tại đều bị từ chối trước khi đọc', async () => {
    const calls: Call[] = [];
    const { store } = feedStore(calls);
    await expect(serviceFor(store).projectFeed(actorOf('stranger'), 'p1', 1, 10)).rejects.toMatchObject({
      code: 'PROJECT_FORBIDDEN',
    });
    await expect(serviceFor(store).projectFeed(actorOf('me'), 'ghost', 1, 10)).rejects.toMatchObject({
      code: 'PROJECT_NOT_FOUND',
    });
    expect(calls).toHaveLength(0);
  });

  it('chuẩn hoá từ khoá (cắt khoảng trắng, rỗng thì bỏ) và chuyển bộ lọc xuống store', async () => {
    const calls: Call[] = [];
    const { store } = feedStore(calls);
    await serviceFor(store).projectFeed(actorOf('me'), 'p1', 1, 10, { search: '  báo giá  ', onlyWithChat: true });
    await serviceFor(store).projectFeed(actorOf('me'), 'p1', 1, 10, { search: '   ' });
    expect(calls[0].query).toEqual({ search: 'báo giá', onlyWithChat: true, viewerId: 'me' });
    expect(calls[1].query).toEqual({ search: undefined, onlyWithChat: false, viewerId: 'me' });
  });

  it('từ khoá quá dài bị từ chối trước khi đọc', async () => {
    const calls: Call[] = [];
    const { store } = feedStore(calls);
    await expect(
      serviceFor(store).projectFeed(actorOf('me'), 'p1', 1, 10, { search: 'x'.repeat(CHAT_FEED_SEARCH_MAX_LENGTH + 1) }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(calls).toHaveLength(0);
  });

  it('từ khoá chứa byte NUL bị từ chối trước khi tới Postgres', async () => {
    const calls: Call[] = [];
    const { store } = feedStore(calls);
    await expect(
      serviceFor(store).projectFeed(actorOf('me'), 'p1', 1, 10, { search: 'a\u0000b' }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(calls).toHaveLength(0);
  });

  it.each([0, -1, 1.5, Number.NaN, 1e18, Number.POSITIVE_INFINITY])('từ chối số trang không hợp lệ (%s)', async (page) => {
    const { store } = feedStore([]);
    await expect(serviceFor(store).projectFeed(actorOf('me'), 'p1', page, 10)).rejects.toMatchObject({
      code: 'VALIDATION',
    });
  });

  it.each([0, 5, 15, 100, Number.NaN])('từ chối cỡ trang ngoài danh sách cho phép (%s)', async (size) => {
    const { store } = feedStore([]);
    await expect(serviceFor(store).projectFeed(actorOf('me'), 'p1', 1, size)).rejects.toMatchObject({
      code: 'VALIDATION',
    });
  });
});

describe('ChatService — xem trao đổi một công việc (chỉ đọc)', () => {
  const threadStore = (item: { id: string; projectId: string } | undefined, channel: { id: string } | undefined) => {
    const made = makeStore({ roles: { me: 'viewer' } });
    const store = made.store as unknown as {
      workItem: Record<string, unknown>;
      chat: Record<string, unknown>;
    };
    store.workItem.findById = async () => item;
    store.chat.findChannel = async () => channel;
    return made;
  };

  it('trả tin mới nhất của công việc, đúng giới hạn, không đánh dấu đã đọc', async () => {
    const { store, listed, marked } = threadStore({ id: 'w1', projectId: 'p1' }, { id: 'c1' });
    const thread = await serviceFor(store).projectFeedThread(actorOf('me'), 'p1', 'w1');
    expect(thread.messages).toHaveLength(2);
    expect(listed).toEqual([{ limit: CHAT_FEED_THREAD_LIMIT, before: undefined }]);
    expect(marked).toHaveLength(0);
  });

  it('lấy trang cũ hơn bằng before, và từ chối before không phải id', async () => {
    const { store, listed } = threadStore({ id: 'w1', projectId: 'p1' }, { id: 'c1' });
    const before = '11111111-2222-3333-4444-555555555555';
    await serviceFor(store).projectFeedThread(actorOf('me'), 'p1', 'w1', before);
    expect(listed).toEqual([{ limit: CHAT_FEED_THREAD_LIMIT, before }]);
    await expect(
      serviceFor(store).projectFeedThread(actorOf('me'), 'p1', 'w1', 'không-phải-id'),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(listed).toHaveLength(1);
  });

  it('công việc chưa có kênh thì trả luồng rỗng', async () => {
    const { store, listed } = threadStore({ id: 'w1', projectId: 'p1' }, undefined);
    await expect(serviceFor(store).projectFeedThread(actorOf('me'), 'p1', 'w1')).resolves.toEqual({
      messages: [],
      hasMore: false,
    });
    expect(listed).toHaveLength(0);
  });

  it('không đọc xuyên dự án: việc của dự án khác hay không tồn tại bị từ chối', async () => {
    const other = threadStore({ id: 'w9', projectId: 'p2' }, { id: 'c9' });
    await expect(serviceFor(other.store).projectFeedThread(actorOf('me'), 'p1', 'w9')).rejects.toMatchObject({
      code: 'WORK_ITEM_NOT_FOUND',
    });
    const missing = threadStore(undefined, undefined);
    await expect(serviceFor(missing.store).projectFeedThread(actorOf('me'), 'p1', 'w0')).rejects.toMatchObject({
      code: 'WORK_ITEM_NOT_FOUND',
    });
    expect(other.listed).toHaveLength(0);
  });

  it('người ngoài dự án bị từ chối', async () => {
    const { store, listed } = threadStore({ id: 'w1', projectId: 'p1' }, { id: 'c1' });
    await expect(serviceFor(store).projectFeedThread(actorOf('stranger'), 'p1', 'w1')).rejects.toMatchObject({
      code: 'PROJECT_FORBIDDEN',
    });
    expect(listed).toHaveLength(0);
  });
});

describe('ChatService — dòng thời gian của dự án', () => {
  const BEFORE = '11111111-1111-4111-8111-111111111111';

  it('lấy trang mới nhất, không đánh dấu đã đọc', async () => {
    const { store, timelineCalls, marked } = makeStore({ roles: { me: 'viewer' } });
    await serviceFor(store).projectTimeline(actorOf('me'), 'p1');
    expect(timelineCalls).toEqual([{ limit: CHAT_TIMELINE_PAGE_SIZE, before: undefined }]);
    expect(marked).toEqual([]);
  });

  it('chuyển mốc cho store; mốc không phải id tin bị chặn trước khi chạm CSDL', async () => {
    const { store, timelineCalls } = makeStore({ roles: { me: 'member' } });
    await serviceFor(store).projectTimeline(actorOf('me'), 'p1', BEFORE);
    await expect(serviceFor(store).projectTimeline(actorOf('me'), 'p1', 'x')).rejects.toMatchObject({
      code: expect.any(String),
    });
    expect(timelineCalls).toEqual([{ limit: CHAT_TIMELINE_PAGE_SIZE, before: BEFORE }]);
  });

  it('chuyển bộ lọc cho store; "nhắc tôi" thành id người đang xem, giá trị rỗng coi như không lọc', async () => {
    const { store, timelineFilters } = makeStore({ roles: { me: 'member' } });
    const NODE = '22222222-2222-4222-8222-222222222222';
    const AUTHOR = '33333333-3333-4333-8333-333333333333';
    await serviceFor(store).projectTimeline(actorOf('me'), 'p1', undefined, {
      q: '  báo giá ',
      authors: [AUTHOR, AUTHOR, '44444444-4444-4444-8444-444444444444'],
      nodes: [NODE, 'project'],
      mentionsMe: true,
      hasAttachment: true,
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-11-03T00:00:00.000Z',
    });
    await serviceFor(store).projectTimeline(actorOf('me'), 'p1', undefined, { q: '   ', authors: [], nodes: [] });
    expect(timelineFilters[0]).toEqual({
      q: 'báo giá',
      authors: [AUTHOR, '44444444-4444-4444-8444-444444444444'],
      nodes: [NODE, 'project'],
      mentionUserId: 'me',
      hasAttachment: true,
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-11-03T00:00:00.000Z',
      viewerId: 'me',
    });
    // Chỉ còn `viewerId` (người xem, để áp mốc "xoá hội thoại" của riêng họ); không có bộ lọc nào khác.
    expect(Object.values(timelineFilters[1] as object).filter((value) => value !== undefined)).toEqual(['me']);
  });

  it('bộ lọc sai bị chặn trước khi chạm CSDL', async () => {
    const { store, timelineCalls } = makeStore({ roles: { me: 'member' } });
    const call = (filter: object) => serviceFor(store).projectTimeline(actorOf('me'), 'p1', undefined, filter);
    await expect(call({ authors: ['khong-phai-uuid'] })).rejects.toMatchObject({ code: expect.any(String) });
    await expect(call({ nodes: ['khong-phai-uuid'] })).rejects.toMatchObject({ code: expect.any(String) });
    await expect(call({ from: 'hôm qua' })).rejects.toMatchObject({ code: expect.any(String) });
    await expect(call({ nodes: Array.from({ length: 51 }, () => 'project') })).resolves.toBeDefined();
    await expect(
      call({ authors: Array.from({ length: 51 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`) }),
    ).rejects.toMatchObject({ code: expect.any(String) });
    await expect(call({ q: 'x'.repeat(201) })).rejects.toMatchObject({ code: expect.any(String) });
    await expect(call({ nodes: ['project'] })).resolves.toBeDefined();
    expect(timelineCalls).toHaveLength(2);
  });

  it('người ngoài dự án bị từ chối', async () => {
    const { store, timelineCalls } = makeStore({ roles: {} });
    await expect(serviceFor(store).projectTimeline(actorOf('stranger'), 'p1')).rejects.toMatchObject({
      code: 'PROJECT_FORBIDDEN',
    });
    expect(timelineCalls).toEqual([]);
  });
});

describe('ChatService — trả lời trên dòng thời gian', () => {
  it('câu trả lời đi vào ĐÚNG kênh của tin được trả lời và gắn làm trả lời của nó', async () => {
    const { store, sent, marked } = makeStore({
      roles: { me: 'member' },
      messages: [{ id: 'root', channelId: 'channel-of-A' }],
    });
    await serviceFor(store).reply(actorOf('me'), 'root', { body: 'Đã rõ' });
    expect(sent).toEqual([
      { attachmentDocumentId: null, mentions: [], channelId: 'channel-of-A', parentId: 'root' },
    ]);
    expect(marked[0]?.channelId).toBe('channel-of-A');
  });

  it('trả lời một câu trả lời thì gắn vào tin gốc của nó (luồng hai cấp)', async () => {
    const { store, sent } = makeStore({
      roles: { me: 'member' },
      messages: [{ id: 'reply', channelId: 'channel-of-A', parentId: 'root' }],
    });
    await serviceFor(store).reply(actorOf('me'), 'reply', { body: 'Ok' });
    expect(sent[0]).toMatchObject({ channelId: 'channel-of-A', parentId: 'root' });
  });

  it('tin đã xoá không trả lời được', async () => {
    const { store, sent } = makeStore({
      roles: { me: 'member' },
      messages: [{ id: 'gone', channelId: 'c1', isDeleted: true }],
    });
    await expect(serviceFor(store).reply(actorOf('me'), 'gone', { body: 'Ok' })).rejects.toMatchObject({
      code: expect.any(String),
    });
    expect(sent).toEqual([]);
  });

  it('viewer và người ngoài dự án không trả lời được', async () => {
    const viewer = makeStore({ roles: { v: 'viewer' }, messages: [{ id: 'm', channelId: 'c1' }] });
    await expect(serviceFor(viewer.store).reply(actorOf('v'), 'm', { body: 'Ok' })).rejects.toMatchObject({
      code: 'PROJECT_ROLE_FORBIDDEN',
    });
    const stranger = makeStore({ roles: {}, messages: [{ id: 'm', channelId: 'c1' }] });
    await expect(serviceFor(stranger.store).reply(actorOf('x'), 'm', { body: 'Ok' })).rejects.toMatchObject({
      code: 'PROJECT_FORBIDDEN',
    });
    expect(viewer.sent).toEqual([]);
    expect(stranger.sent).toEqual([]);
  });

  it('nội dung trống bị từ chối; nhắc người ngoài dự án thì bị loại và báo lại', async () => {
    const { store, sent } = makeStore({
      roles: { me: 'member', mate: 'member' },
      messages: [{ id: 'm', channelId: 'c1' }],
    });
    await expect(serviceFor(store).reply(actorOf('me'), 'm', { body: '  ' })).rejects.toMatchObject({
      code: expect.any(String),
    });
    const result = await serviceFor(store).reply(actorOf('me'), 'm', {
      body: 'Nhờ anh xem',
      mentions: ['mate', 'outsider'],
    });
    expect(result.droppedMentions).toEqual(['outsider']);
    expect(sent[0]?.mentions).toEqual(['mate']);
  });
});

describe('ChatService — tin đã xoá không còn hiện ra', () => {
  it('link tới tin đã xoá nhận 404 như tin không tồn tại (locate)', async () => {
    const { store } = makeStore({ roles: { me: 'member' }, messages: [{ id: 'gone', channelId: 'c1', isDeleted: true }] });
    await expect(serviceFor(store).locate(actorOf('me'), '11111111-1111-4111-8111-111111111111')).rejects.toMatchObject({
      statusCode: 404,
    });
    // Tin còn nguyên thì vẫn định vị được.
    const live = makeStore({ roles: { me: 'member' }, messages: [{ id: '22222222-2222-4222-8222-222222222222', channelId: 'c1', isDeleted: false }] });
    await expect(serviceFor(live.store).locate(actorOf('me'), '22222222-2222-4222-8222-222222222222')).resolves.toMatchObject({
      channelId: 'c1',
    });
  });

  it('không sửa được tin đã xoá, không gửi tin trả lời vào tin cha đã xoá', async () => {
    const { store, sent, edits } = makeStore({
      roles: { me: 'member' },
      messages: [{ id: 'gone', channelId: 'c1', createdBy: 'me', isDeleted: true, createdAt: new Date().toISOString(), mentions: [] }],
    });
    await expect(serviceFor(store).edit(actorOf('me'), 'gone', { body: 'sửa' })).rejects.toMatchObject({
      message: 'Tin nhắn đã bị xoá, không sửa lại được.',
    });
    await expect(serviceFor(store).send(actorOf('me'), { ...toProject, parentId: 'gone' })).rejects.toMatchObject({
      message: 'Tin nhắn đã bị xoá, không trả lời được.',
    });
    expect(sent).toEqual([]);
    expect(edits).toEqual([]);
  });
});

describe('ChatService — hộp thư trao đổi công việc', () => {
  it('mặc định CHAT_INBOX_PAGE_SIZE, tối đa 50, truyền đúng người và cờ thấy mọi dự án', async () => {
    const { store, inboxCalls } = makeStore({ roles: {} });
    const service = serviceFor(store);
    await service.inbox(actorOf('me'));
    await service.inbox(actorOf('me'), { limit: 500 });
    await service.inbox(actorOf('me'), { limit: 5 });
    expect(inboxCalls.map((call) => (call.query as { limit: number }).limit)).toEqual([CHAT_INBOX_PAGE_SIZE, 50, 5]);
    expect(inboxCalls.every((call) => call.userId === 'me')).toBe(true);
    expect(inboxCalls.map((call) => (call.query as { allProjects: boolean }).allProjects)).toEqual([false, false, false]);
  });

  it('quản trị tenant hoặc người xem toàn bộ dự án thấy kênh dự án mình chưa là thành viên (allProjects)', async () => {
    const { store, inboxCalls, inboxUnreadCalls } = makeStore({ roles: {} });
    const service = serviceFor(store);
    await service.inbox({ ...actorOf('admin'), isTenantAdmin: true });
    await service.inbox({ ...actorOf('pm'), canAdminProjects: true });
    await service.inboxUnread({ ...actorOf('admin'), isTenantAdmin: true });
    await service.inboxUnread(actorOf('me'));
    expect(inboxCalls.map((call) => (call.query as { allProjects: boolean }).allProjects)).toEqual([true, true]);
    expect(inboxUnreadCalls.map((call) => (call.options as { allProjects: boolean }).allProjects)).toEqual([true, false]);
  });

  it('limit không hợp lệ bị từ chối; before phải là mốc thời gian (có thể kèm id kênh)', async () => {
    const { store, inboxCalls } = makeStore({ roles: {} });
    const service = serviceFor(store);
    for (const limit of [0, -3, 1.5, Number.NaN]) {
      await expect(service.inbox(actorOf('me'), { limit })).rejects.toMatchObject({ statusCode: 400 });
    }
    for (const before of ['hôm qua', '2026-13-45T99:00:00Z', '2026-12-02', '2026-12-02T05:01:48.741123Z|không-phải-uuid']) {
      await expect(service.inbox(actorOf('me'), { before })).rejects.toMatchObject({ statusCode: 400 });
    }
    expect(inboxCalls).toEqual([]);
    const channel = '33333333-3333-4333-8333-333333333333';
    await service.inbox(actorOf('me'), { before: '2026-12-02T05:01:48.741Z' });
    await service.inbox(actorOf('me'), { before: `2026-12-02T05:01:48.741123Z|${channel}` });
    await service.inbox(actorOf('me'), { before: '' });
    expect(inboxCalls.map((call) => (call.query as { before?: string }).before)).toEqual([
      '2026-12-02T05:01:48.741Z',
      `2026-12-02T05:01:48.741123Z|${channel}`,
      undefined,
    ]);
  });

  it('inboxUnread trả nguyên tổng của store', async () => {
    const { store } = makeStore({ roles: {} });
    await expect(serviceFor(store).inboxUnread(actorOf('me'))).resolves.toEqual({ total: 3, mentions: 1, channels: 2 });
  });
});

describe('ChatService — tuỳ chọn riêng của hộp thư trao đổi công việc', () => {
  const workItemId = '44444444-4444-4444-8444-444444444444';
  const channelId = '55555555-5555-4555-8555-555555555555';
  const item = { channelId, workItemId, pinnedAt: null, muted: false, mutedUntil: null, markedUnread: false };
  const inFuture = (ms: number) => new Date(Date.now() + ms).toISOString();

  it('ghi tuỳ chọn cho đúng kênh của chính người gọi và trả lại dòng hộp thư', async () => {
    const { store, prefsCalls } = makeStore({ roles: {}, inboxItem: item });
    const until = inFuture(3_600_000);
    const result = await serviceFor(store).updateInboxPrefs(actorOf('me'), workItemId, {
      pinned: true,
      muted: true,
      mutedUntil: until,
      markedUnread: true,
      hidden: false,
    });
    expect(result).toBe(item);
    expect(prefsCalls).toEqual([
      { userId: 'me', channelId, patch: { pinned: true, muted: true, markedUnread: true, hidden: false, mutedUntil: until } },
    ]);
  });

  it('bật lại thông báo (muted:false) thì bỏ hạn; mutedUntil:null là tắt vô thời hạn', async () => {
    const { store, prefsCalls } = makeStore({ roles: {}, inboxItem: item });
    const service = serviceFor(store);
    await service.updateInboxPrefs(actorOf('me'), workItemId, { muted: false, mutedUntil: inFuture(1000) });
    await service.updateInboxPrefs(actorOf('me'), workItemId, { muted: true, mutedUntil: null });
    expect(prefsCalls.map((call) => call.patch)).toEqual([{ muted: false }, { muted: true, mutedUntil: null }]);
  });

  it('từ chối dữ liệu sai: kiểu, mốc quá khứ/quá một năm, không có gì để đổi, id không phải uuid', async () => {
    const { store, prefsCalls } = makeStore({ roles: {}, inboxItem: item });
    const service = serviceFor(store);
    const bad: Record<string, unknown>[] = [
      {},
      { pinned: 'có' },
      { muted: 1 },
      { hidden: null },
      { mutedUntil: 'ngày mai' },
      { mutedUntil: new Date(Date.now() - 1000).toISOString() },
      { mutedUntil: inFuture(400 * 24 * 3_600_000) },
    ];
    for (const body of bad) {
      await expect(service.updateInboxPrefs(actorOf('me'), workItemId, body as never)).rejects.toMatchObject({ statusCode: 400 });
    }
    await expect(service.updateInboxPrefs(actorOf('me'), 'không-phải-uuid', { pinned: true })).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(prefsCalls).toEqual([]);
  });

  it('người không liên quan tới kênh nhận 404 và không ghi gì (cũng với xoá hội thoại)', async () => {
    const { store, prefsCalls, clearCalls } = makeStore({ roles: {} });
    const service = serviceFor(store);
    await expect(service.updateInboxPrefs(actorOf('me'), workItemId, { pinned: true })).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.deleteInboxConversation(actorOf('me'), workItemId)).rejects.toMatchObject({ statusCode: 404 });
    expect(prefsCalls).toEqual([]);
    expect(clearCalls).toEqual([]);
  });

  it('xoá hội thoại phía mình ghi mốc xoá cho đúng kênh và người gọi', async () => {
    const { store, clearCalls } = makeStore({ roles: {}, inboxItem: item });
    await serviceFor(store).deleteInboxConversation(actorOf('me'), workItemId);
    expect(clearCalls).toEqual([{ userId: 'me', channelId }]);
  });

  it('mở luồng chỉ trả tin sau mốc xoá của người xem (trang mới nhất và nhảy tới tin)', async () => {
    const cleared = '2026-12-01T00:00:00.000000Z';
    const { store, sinceCalls } = makeStore({ roles: { me: 'member' }, clearedAt: cleared, jump: true });
    const service = serviceFor(store);
    await service.thread(actorOf('me'), 'project', 'p1');
    await service.thread(actorOf('me'), 'project', 'p1', undefined, '66666666-6666-4666-8666-666666666666');
    expect(sinceCalls).toEqual([cleared, cleared]);
    const none = makeStore({ roles: { me: 'member' } });
    await serviceFor(none.store).thread(actorOf('me'), 'project', 'p1');
    expect(none.sinceCalls).toEqual([undefined]);
  });
});

describe('ChatService — trả lời (trích dẫn) kiểu Zalo', () => {
  const QUOTED = '77777777-7777-4777-8777-777777777777';
  const ROOT = '88888888-8888-4888-8888-888888888888';
  const toProjectReply: SendChatMessageRequest = { ...toProject, replyToId: QUOTED };

  it('trích một tin gốc: tin mới gắn vào tin đó và nhớ tin được trích', async () => {
    const { store, sent } = makeStore({ roles: { me: 'member' }, messages: [{ id: QUOTED, channelId: 'c1' }] });
    await serviceFor(store).send(actorOf('me'), toProjectReply);
    expect(sent[0]).toMatchObject({ parentId: QUOTED, quotedMessageId: QUOTED });
  });

  it('trích một câu trả lời: gắn vào tin gốc của nó (luồng hai cấp) nhưng dòng trích trỏ đúng tin được bấm', async () => {
    const { store, sent } = makeStore({ roles: { me: 'member' }, messages: [{ id: QUOTED, channelId: 'c1', parentId: ROOT }] });
    await serviceFor(store).send(actorOf('me'), toProjectReply);
    expect(sent[0]).toMatchObject({ parentId: ROOT, quotedMessageId: QUOTED });
  });

  it('replyToId thắng parentId và không bị chặn bởi luật hai cấp', async () => {
    const { store, sent } = makeStore({
      roles: { me: 'member' },
      messages: [
        { id: QUOTED, channelId: 'c1', parentId: ROOT },
        { id: 'reply', channelId: 'c1', parentId: ROOT },
      ],
    });
    await serviceFor(store).send(actorOf('me'), { ...toProjectReply, parentId: 'reply' });
    expect(sent[0]).toMatchObject({ parentId: ROOT, quotedMessageId: QUOTED });
  });

  it('không trích được tin đã xoá, tin của luồng khác hoặc id sai', async () => {
    const deleted = makeStore({ roles: { me: 'member' }, messages: [{ id: QUOTED, channelId: 'c1', isDeleted: true }] });
    await expect(serviceFor(deleted.store).send(actorOf('me'), toProjectReply)).rejects.toMatchObject({ code: 'VALIDATION' });
    const foreign = makeStore({ roles: { me: 'member' }, messages: [{ id: QUOTED, channelId: 'khac' }] });
    await expect(serviceFor(foreign.store).send(actorOf('me'), toProjectReply)).rejects.toMatchObject({ code: 'VALIDATION' });
    const missing = makeStore({ roles: { me: 'member' } });
    await expect(serviceFor(missing.store).send(actorOf('me'), toProjectReply)).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(serviceFor(missing.store).send(actorOf('me'), { ...toProject, replyToId: 'khong-phai-id' })).rejects.toMatchObject({
      code: 'VALIDATION',
    });
    expect(deleted.sent).toEqual([]);
    expect(foreign.sent).toEqual([]);
  });

  it('không có replyToId thì không có tin được trích', async () => {
    const { store, sent } = makeStore({ roles: { me: 'member' } });
    await serviceFor(store).send(actorOf('me'), toProject);
    expect(sent[0]?.quotedMessageId).toBeNull();
  });
});

describe('ChatService — cảm xúc', () => {
  const MESSAGE = '99999999-9999-4999-8999-999999999999';
  const message = { id: MESSAGE, channelId: 'c1', createdBy: 'mate', isDeleted: false };

  it('thành viên dự án thả cảm xúc; chọn lại null là bỏ', async () => {
    const { store, reacted } = makeStore({ roles: { me: 'member' }, messages: [message] });
    const service = serviceFor(store);
    const result = await service.react(actorOf('me'), MESSAGE, 'love');
    expect(result.reactions).toEqual([{ reaction: 'love', userIds: ['me'] }]);
    await service.react(actorOf('me'), MESSAGE, null);
    expect(reacted.map((entry) => entry.reaction)).toEqual(['love', null]);
  });

  it('cảm xúc lạ, viewer, người ngoài dự án và tin đã xoá đều bị từ chối, không ghi gì', async () => {
    const strange = makeStore({ roles: { me: 'member' }, messages: [message] });
    await expect(serviceFor(strange.store).react(actorOf('me'), MESSAGE, 'poop')).rejects.toMatchObject({ code: 'VALIDATION' });
    const viewer = makeStore({ roles: { me: 'viewer' }, messages: [message] });
    await expect(serviceFor(viewer.store).react(actorOf('me'), MESSAGE, 'like')).rejects.toMatchObject({ code: 'PROJECT_ROLE_FORBIDDEN' });
    const outsider = makeStore({ roles: {}, messages: [message] });
    await expect(serviceFor(outsider.store).react(actorOf('x'), MESSAGE, 'like')).rejects.toMatchObject({ code: 'PROJECT_FORBIDDEN' });
    const gone = makeStore({ roles: { me: 'member' }, messages: [{ ...message, isDeleted: true }] });
    await expect(serviceFor(gone.store).react(actorOf('me'), MESSAGE, 'like')).rejects.toMatchObject({ code: 'VALIDATION' });
    for (const entry of [strange, viewer, outsider, gone]) expect(entry.reacted).toEqual([]);
  });

  it('bộ cảm xúc của Workspace khớp bộ của chat nội bộ (hợp đồng chat: like, love, haha, wow, sad, angry)', () => {
    expect([...CHAT_MESSAGE_REACTIONS]).toEqual(['like', 'love', 'haha', 'wow', 'sad', 'angry']);
  });
});

describe('ChatService — tìm tin trong luồng', () => {
  it('trả kết quả của kênh, cắt khoảng trắng, chuyển mốc trang kế và mốc xoá hội thoại', async () => {
    const BEFORE = '11111111-1111-4111-8111-111111111111';
    const cleared = '2026-12-01T00:00:00.000000Z';
    const { store, searched } = makeStore({ roles: { me: 'viewer' }, clearedAt: cleared });
    const page = await serviceFor(store).search(actorOf('me'), 'project', 'p1', '  báo cáo  ', BEFORE);
    expect(page.messages.map((entry) => entry.id)).toEqual(['hit']);
    expect(searched).toEqual([{ channelId: 'c1', query: 'báo cáo', limit: 20, before: BEFORE, sinceAt: cleared }]);
  });

  it('từ khoá rỗng, quá dài, có byte NUL hay mốc sai bị từ chối; người ngoài dự án nhận 403', async () => {
    const { store, searched } = makeStore({ roles: { me: 'viewer' } });
    const service = serviceFor(store);
    await expect(service.search(actorOf('me'), 'project', 'p1', '   ')).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(service.search(actorOf('me'), 'project', 'p1', undefined)).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(service.search(actorOf('me'), 'project', 'p1', 'x'.repeat(101))).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(service.search(actorOf('me'), 'project', 'p1', 'a\u0000b')).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(service.search(actorOf('me'), 'project', 'p1', 'a', 'khong-phai-id')).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(searched).toEqual([]);
    const outsider = makeStore({ roles: {} });
    await expect(serviceFor(outsider.store).search(actorOf('x'), 'project', 'p1', 'a')).rejects.toMatchObject({ code: 'PROJECT_FORBIDDEN' });
  });
});

describe('ChatService — ghim tin', () => {
  const MESSAGE = '99999999-9999-4999-8999-999999999999';
  const message = { id: MESSAGE, channelId: 'c1', createdBy: 'mate', isDeleted: false };
  const pin = { message: { id: MESSAGE, createdAt: '2026-12-02T01:00:00.000000Z' }, pinnedBy: 'me', pinnedAt: '2026-12-02T02:00:00.000000Z' };

  it('thành viên ghim và bỏ ghim; trả danh sách tin ghim', async () => {
    const { store, pinned } = makeStore({ roles: { me: 'member' }, messages: [message], pins: [pin] });
    const service = serviceFor(store);
    expect((await service.pin(actorOf('me'), MESSAGE)).pins).toHaveLength(1);
    expect((await service.unpin(actorOf('me'), MESSAGE)).pins).toHaveLength(1);
    expect(pinned).toEqual([
      { actor: 'me', id: MESSAGE, max: 5, action: 'pin' },
      { actor: 'me', id: MESSAGE, action: 'unpin' },
    ]);
  });

  it('đủ số tin ghim thì báo lỗi dễ hiểu; ghim lại tin đã ghim thì không lỗi', async () => {
    const full = makeStore({ roles: { me: 'member' }, messages: [message], pinOutcome: 'full' });
    await expect(serviceFor(full.store).pin(actorOf('me'), MESSAGE)).rejects.toMatchObject({ code: 'VALIDATION' });
    const exists = makeStore({ roles: { me: 'member' }, messages: [message], pinOutcome: 'exists' });
    await expect(serviceFor(exists.store).pin(actorOf('me'), MESSAGE)).resolves.toEqual({ pins: [] });
  });

  it('viewer, người ngoài dự án, tin đã xoá: không ghim được', async () => {
    const viewer = makeStore({ roles: { me: 'viewer' }, messages: [message] });
    await expect(serviceFor(viewer.store).pin(actorOf('me'), MESSAGE)).rejects.toMatchObject({ code: 'PROJECT_ROLE_FORBIDDEN' });
    await expect(serviceFor(viewer.store).unpin(actorOf('me'), MESSAGE)).rejects.toMatchObject({ code: 'PROJECT_ROLE_FORBIDDEN' });
    const outsider = makeStore({ roles: {}, messages: [message] });
    await expect(serviceFor(outsider.store).pin(actorOf('x'), MESSAGE)).rejects.toMatchObject({ code: 'PROJECT_FORBIDDEN' });
    const gone = makeStore({ roles: { me: 'member' }, messages: [{ ...message, isDeleted: true }] });
    await expect(serviceFor(gone.store).pin(actorOf('me'), MESSAGE)).rejects.toMatchObject({ code: 'VALIDATION' });
    for (const entry of [viewer, outsider, gone]) expect(entry.pinned).toEqual([]);
  });

  it('mở luồng trả kèm tin ghim, bỏ tin ghim trước mốc xoá hội thoại của người xem', async () => {
    const cleared = '2026-12-02T01:30:00.000000Z';
    const older = { ...pin, message: { id: 'old', createdAt: '2026-12-02T01:00:00.000000Z' } };
    const newer = { ...pin, message: { id: 'new', createdAt: '2026-12-02T02:00:00.000000Z' } };
    const { store } = makeStore({ roles: { me: 'member' }, clearedAt: cleared, pins: [newer, older] });
    const thread = await serviceFor(store).thread(actorOf('me'), 'project', 'p1');
    expect(thread.pins?.map((entry) => entry.message.id)).toEqual(['new']);
    const plain = makeStore({ roles: { me: 'member' }, pins: [newer, older] });
    expect((await serviceFor(plain.store).thread(actorOf('me'), 'project', 'p1')).pins).toHaveLength(2);
  });
});

describe('ChatService — hộp thư gom theo dự án', () => {
  const P1 = '11111111-1111-4111-8111-111111111111';
  const P2 = '22222222-2222-4222-8222-222222222222';
  function channel(id: string, projectId: string, at: string, over: Record<string, unknown> = {}) {
    return {
      channelId: id,
      kind: 'work_item',
      workItemId: `w-${id}`,
      workItemCode: id.toUpperCase(),
      workItemTitle: `Việc ${id}`,
      projectId,
      projectCode: projectId === P1 ? 'DA1' : 'DA2',
      projectName: projectId === P1 ? 'Dự án 1' : 'Dự án 2',
      lastMessage: null,
      lastMessageAt: at,
      unread: 1,
      unreadMentions: 0,
      muted: false,
      mutedUntil: null,
      pinnedAt: null,
      markedUnread: false,
      ...over,
    };
  }
  function groupedService(all: ReturnType<typeof channel>[]) {
    const calls: { page: number; limit: number; filter: string; search: string; projectId?: string }[] = [];
    const base = makeStore({ roles: {} }).store as unknown as { chat: Record<string, unknown> };
    // Giả lập SQL gom theo dự án: dự án mới nhất trước, phân trang theo DỰ ÁN, trả mọi kênh của các dự án trong trang.
    const store = {
      ...base,
      chat: {
        ...base.chat,
        listInboxGroupsPage: async (_t: string, _u: string, query: { page: number; limit: number; filter: string; search: string; projectId?: string }) => {
          calls.push({ page: query.page, limit: query.limit, filter: query.filter, search: query.search, projectId: query.projectId });
          const projects = [...new Set([...all].sort((a, b) => (a.lastMessageAt < b.lastMessageAt ? 1 : -1)).map((item) => item.projectId))];
          const inPage = new Set(projects.slice((query.page - 1) * query.limit, query.page * query.limit));
          return { items: all.filter((item) => inPage.has(item.projectId)), totalProjects: projects.length, totalChannels: all.length };
        },
      },
    } as unknown as WorkspaceStore;
    return { service: serviceFor(store), calls };
  }

  it('gom đúng theo dự án, cộng dồn chưa đọc; chỉ MỘT lần gọi store cho cả hộp thư', async () => {
    const all = Array.from({ length: 120 }, (_, index) => channel(`c${index}`, index % 2 === 0 ? P1 : P2, `2026-12-01T00:${String(index % 60).padStart(2, '0')}:00.000Z`));
    const { service, calls } = groupedService(all);
    const page = await service.inboxGroups(actorOf('me'), {});
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ page: 1, limit: 20, filter: 'all' });
    expect(page.total).toBe(2);
    expect(page.channelTotal).toBe(120);
    expect(page.groups.map((group) => group.channelCount)).toEqual([60, 60]);
    expect(page.groups.every((group) => group.unread === 60)).toBe(true);
    expect(page.hasMore).toBe(false);
  });

  it('phân trang theo dự án, xin quá trang cuối thì lùi về trang cuối', async () => {
    const { service } = groupedService([channel('a', P1, '2026-12-03T00:00:00.000Z'), channel('b', P2, '2026-12-02T00:00:00.000Z')]);
    const first = await service.inboxGroups(actorOf('me'), { limit: 1, page: 1 });
    expect(first.groups.map((group) => group.projectId)).toEqual([P1]);
    expect(first.hasMore).toBe(true);
    const past = await service.inboxGroups(actorOf('me'), { limit: 1, page: 9 });
    // Trang quá cuối: một lần hỏi trang 9 (trống) rồi lùi về trang cuối.
    expect(past.groups.map((group) => group.projectId)).toEqual([P2]);
    expect(past.page).toBe(2);
  });

  it('truyền bộ lọc, từ khoá, dự án xuống store và từ chối tham số sai', async () => {
    const { service, calls } = groupedService([channel('a', P1, '2026-12-03T00:00:00.000Z')]);
    await service.inboxGroups(actorOf('me'), { filter: 'unread', q: ' nghiem thu ', projectId: P1 });
    expect(calls[0]).toMatchObject({ filter: 'unread', search: 'nghiem thu', projectId: P1 });
    await expect(service.inboxGroups(actorOf('me'), { filter: 'x' })).rejects.toMatchObject({ statusCode: 400 });
    await expect(service.inboxGroups(actorOf('me'), { projectId: 'không-phải-uuid' })).rejects.toMatchObject({ statusCode: 400 });
    await expect(service.inboxGroups(actorOf('me'), { page: 0 })).rejects.toMatchObject({ statusCode: 400 });
    await expect(service.inboxGroups(actorOf('me'), { limit: 0 })).rejects.toMatchObject({ statusCode: 400 });
  });
});


describe('ChatService — quyền "xem tất cả công việc của dự án" (work_item.view_all_items)', () => {
  /** Vai tuỳ chỉnh "Giám sát" chỉ xem (không có quyền cập nhật), có hoặc không có quyền tuỳ chọn; dự án p1, việc con w1. */
  function withSupervisor(extra: boolean) {
    const base = makeStore({ roles: { gs: 'custom_giamsat' as ProjectRole, viewer: 'viewer', stranger: undefined as never } });
    const store = {
      ...base.store,
      workItem: { findById: async (_t: string, id: string) => (id === 'w1' ? { id: 'w1', projectId: 'p1' } : undefined) },
      roleDefinition: {
        list: async () => [
          {
            key: 'custom_giamsat',
            name: 'Giám sát',
            permissions: extra ? ['project.view_related', 'work_item.view_all_items'] : ['project.view_related'],
            isSystem: false,
            sortOrder: 9,
            memberCount: 1,
          },
        ],
      },
    } as unknown as WorkspaceStore;
    const service = new ChatService(store, new ProjectService(store, undefined, new ProjectRoleService(store)));
    return { service, base };
  }
  const toItem: SendChatMessageRequest = { entityType: 'work_item', entityId: 'w1', body: 'Cho tôi hỏi một chút' };

  it('có quyền: ĐỌC lịch sử và GỬI tin vào kênh việc con dù không được giao việc đó', async () => {
    const { service, base } = withSupervisor(true);
    const thread = await service.thread(actorOf('gs'), 'work_item', 'w1');
    expect(thread.messages.length).toBeGreaterThan(0);
    await service.send(actorOf('gs'), toItem);
    expect(base.sent).toHaveLength(1);
  });

  it('không có quyền: vai chỉ xem vẫn đọc được (là thành viên) nhưng KHÔNG gửi được (không đổi hành vi hiện có)', async () => {
    const { service } = withSupervisor(false);
    await expect(service.thread(actorOf('gs'), 'work_item', 'w1')).resolves.toBeDefined();
    await expect(service.send(actorOf('gs'), toItem)).rejects.toMatchObject({ code: 'PROJECT_ROLE_FORBIDDEN' });
  });

  it('người ngoài dự án vẫn bị chặn cả đọc lẫn gửi, và viewer thuần xem vẫn không gửi được', async () => {
    const { service } = withSupervisor(true);
    await expect(service.thread(actorOf('stranger'), 'work_item', 'w1')).rejects.toMatchObject({ code: 'PROJECT_FORBIDDEN' });
    await expect(service.send(actorOf('stranger'), toItem)).rejects.toMatchObject({ code: 'PROJECT_FORBIDDEN' });
    await expect(service.send(actorOf('viewer'), toItem)).rejects.toMatchObject({ code: 'PROJECT_ROLE_FORBIDDEN' });
  });
});
