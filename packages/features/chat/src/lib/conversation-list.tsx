'use client';

import { CHAT_COMPANY_GROUP_LABEL, CHAT_COMPANY_TITLE, CHAT_MAX_TITLE_LENGTH, isChatCompanyWide, type ChatConversationView, type ChatPerson } from '@enterprise-platform/contracts-chat';
import { AtSign, BellOff, Bookmark, CheckCheck, MoreHorizontal, Pin, Settings, UsersRound } from 'lucide-react';
import { AppIcon, toast } from '@enterprise-platform/shared-ui';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { ChatListSegment } from './chat-list-segment';
import { mergeChatRows, type ChatListActions, type ChatListItem, type ChatListSearch, type ChatListViewer } from './chat-list-source';
import { chatApi } from './chat-api';
import { useChat } from './chat-context';
import { fold, matchesPerson, previewText, shortTime, type NameOf } from './chat-model';
import styles from './chat.module.scss';
import { ConversationAvatar } from './conversation-avatar';
import { AddToGroupDialog, DeleteConversationDialog } from './conversation-dialogs';
import { LeaveSilentOption } from './leave-silent-option';
import { conversationMenuItems, isMutedNow, muteNote, showsUnread } from './conversation-prefs';
import { DRAFT_LABEL, draftPreviewText } from './chat-draft';
import { useDraftTexts } from './chat-draft-react';
import { ConversationMenu } from './conversation-menu';
import type { MenuItemSpec } from './conversation-prefs';
import { ConversationRow } from './conversation-row';
import { requestMessageJump } from './message-jump';
import { ChatSavedMessagesDialog } from './saved-messages';
import { ChatGlobalSearchResults, ChatMyGroupsDialog, ChatSearchSectionHead, ChatSearchTabs, isGlobalSearchQuery, type ChatSearchProvider, type ChatSearchTab } from './global-search';
import { ChatSearchBox } from './chat-search-box';
import { rankByName } from './name-rank';
import { AliasDialog } from './alias-dialog';
import { MeetingButton } from './call/meeting-dialog';
import { directDisplayName, matchesAlias, saveAlias, useContactAliases } from './contact-aliases';
import { CreateGroupDialog } from './group-dialog';
import { lastSeenLabel, usePresence } from './presence';
import { UserAvatar } from './user-avatar';

function badge(count: number): string {
  return count > 99 ? '99+' : String(count);
}

const SEGMENTS: readonly { readonly key: ChatListSegment; readonly label: string }[] = [
  { key: 'internal', label: 'Nội bộ' },
  { key: 'customers', label: 'Khách hàng' },
];

/** Thanh tab con "Nội bộ | Khách hàng" đầu cột danh sách; mũi tên trái/phải đổi tab như thanh tab thường. */
function SegmentBar({ active, onChange, unread }: { readonly active: ChatListSegment; readonly onChange: (segment: ChatListSegment) => void; readonly unread: Readonly<Record<ChatListSegment, number>> }) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next = active === 'internal' ? 'customers' : 'internal';
    onChange(next);
    event.currentTarget.querySelector<HTMLButtonElement>(`[data-segment="${next}"]`)?.focus();
  };
  return (
    <div className={styles.segments} role="tablist" aria-label="Nhóm hội thoại" onKeyDown={onKeyDown}>
      {SEGMENTS.map((segment) => {
        const selected = segment.key === active;
        const count = unread[segment.key];
        return (
          <button
            key={segment.key}
            type="button"
            role="tab"
            data-segment={segment.key}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            className={selected ? `${styles.segment} ${styles.segmentActive}` : styles.segment}
            onClick={() => onChange(segment.key)}
          >
            <span className={styles.segmentLabel}>{segment.label}</span>
            {count > 0 ? (
              <span className={styles.segmentBadge} aria-label={`${count} chưa đọc`}>
                {badge(count)}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

/** Cột danh sách hẹp hơn mức này (px) thì gom bớt nút của hàng công cụ vào menu ⋯ (ô tìm còn ≥ ~140px). */
export const NARROW_SIDEBAR = 340;

/**
 * Cột trái: tìm người hoặc nhóm, nút tạo nhóm, danh sách cuộc trò chuyện (cuộc chung đứng đầu, rồi theo tin mới
 * nhất) và những người chưa từng nhắn (kèm trạng thái trực tuyến) để bắt đầu chat 1-1.
 *
 * Có nguồn ngoài (`external`) kèm `segments`: đầu cột có tab con "Nội bộ | Khách hàng"; mỗi tab chỉ hiện hội thoại của nó, ô tìm DÙNG CHUNG (chữ đang gõ
 * giữ nguyên khi đổi tab) nhưng chỉ lọc tab đang chọn. Có `external` mà không có `segments`: hội thoại ngoài chen chung danh sách (cách cũ).
 */
/** Tab Tất cả của ô tìm: số liên hệ hiện trước khi bấm "Xem tất cả liên hệ". */
const ALL_TAB_CONTACTS = 5;

export function ConversationList({
  people,
  nameOf,
  onCreateGroup,
  onOpenSettings,
  external,
  segments,
}: {
  people: readonly ChatPerson[];
  nameOf: NameOf;
  onCreateGroup: () => void;
  /** Có thì hiện nút bánh răng "Cài đặt chat" (trang chat riêng và trợ lý không có tiêu đề nổi chứa nút này). */
  onOpenSettings?: () => void;
  /** Hội thoại ngoài chen vào danh sách (ERP Connect: khách của mình, nhãn "Khách") và nút của nguồn đó trên thanh công cụ. Vắng = danh sách như cũ. */
  external?: {
    readonly items: readonly ChatListItem[];
    readonly activeId: string | null;
    readonly onOpen: (id: string) => void;
    readonly toolbar?: ReactNode;
    /**
     * Nút của nguồn dựng theo các mục chung của khung chat (Đánh dấu đã đọc tất cả, Cài đặt chat): nguồn gộp chúng vào MỘT menu "⋯" của nó, khỏi hai nút ⋯
     * cạnh nhau. Có thì dùng thay `toolbar`.
     */
    readonly renderToolbar?: (menuItems: readonly MenuItemSpec[]) => ReactNode;
    /** Bộ lọc gọn của nguồn, hiện dưới ô tìm ở tab Khách hàng (vd. Của tôi | Chờ nhận | Tất cả | Đã xong). */
    readonly filter?: ReactNode;
    /** Thao tác của nguồn: có thì menu của dòng giống hội thoại nội bộ và tab Khách hàng có "Đánh dấu đã đọc tất cả"; vắng thì menu chỉ "Mở trò chuyện". */
    readonly actions?: ChatListActions;
    /** Sửa tạm một mục trước khi nguồn tải lại (`null` = bỏ khỏi danh sách). */
    readonly update?: (id: string, patch: Partial<ChatListItem> | null) => void;
    /** Xin nguồn tải lại sau một thao tác. */
    readonly onChanged?: () => void;
    readonly viewer?: ChatListViewer;
    /** Ảnh ở dòng do nguồn vẽ (ảnh nhóm khách thật); `null` thì ảnh mặc định. */
    readonly renderAvatar?: (item: ChatListItem, size: number) => ReactNode;
    /** Tìm tin / tệp của nguồn: có thì ô tìm của tab Khách hàng y như tab Nội bộ (Tất cả · Liên hệ · Tin nhắn · File). */
    readonly search?: ChatListSearch;
  };
  /** Tab con Nội bộ / Khách hàng (chỉ có nghĩa khi có `external`): tab đang chọn, đổi tab, số chưa đọc của từng tab. */
  segments?: {
    readonly active: ChatListSegment;
    readonly onChange: (segment: ChatListSegment) => void;
    readonly unread: Readonly<Record<ChatListSegment, number>>;
  };
}) {
  const { me, conversations, activeId, setActiveId, openDirect, loaded, error, upsert, remove, setConversationPrefs, markConversationRead, markAllRead, deleteConversation } = useChat();
  const drafts = useDraftTexts(me.userId, 'chat');
  const presence = usePresence();
  const [query, setQuery] = useState('');
  // Ô tìm như Zalo: gõ từ 2 ký tự thì có tab Tất cả · Liên hệ · Tin nhắn · File (tin và tệp tìm trên máy chủ, không phân biệt dấu).
  const [searchTab, setSearchTab] = useState<ChatSearchTab>('all');
  const [groupsOpen, setGroupsOpen] = useState(false);
  /** Số nhóm mình đang tham gia (kể cả nhóm ẩn): tải khi mở menu ⋯ lần đầu, hiện ở mục "Nhóm của tôi (N)". */
  const [myGroupCount, setMyGroupCount] = useState<number | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<ChatConversationView | null>(null);
  const [leaving, setLeaving] = useState<ChatConversationView | null>(null);
  const [leaveSilently, setLeaveSilently] = useState(false);
  const [dissolving, setDissolving] = useState<ChatConversationView | null>(null);
  const [confirmingReadAll, setConfirmingReadAll] = useState(false);
  const [addingToGroup, setAddingToGroup] = useState<ChatConversationView | null>(null);
  const [newGroupWith, setNewGroupWith] = useState<readonly ChatPerson[] | null>(null);
  const [renaming, setRenaming] = useState<{ userId: string; realName: string } | null>(null);
  const [renamingGroup, setRenamingGroup] = useState<ChatConversationView | null>(null);
  // Hội thoại ngoài (khách): nháp chưa gửi, hộp thoại của menu, xác nhận "Đánh dấu đã đọc tất cả".
  const externalDrafts = useDraftTexts(me.userId, 'connect');
  const [externalDialog, setExternalDialog] = useState<{ readonly type: ExternalDialogType; readonly item: ChatListItem } | null>(null);
  const [confirmingExternalReadAll, setConfirmingExternalReadAll] = useState(false);
  const { byId: aliases } = useContactAliases();
  const myId = me.userId.toLowerCase();
  // Bề rộng CỘT danh sách (không theo cửa sổ: cột hẹp lại khi mở một hội thoại ở trang chat/trợ lý): cột hẹp thì "Đánh dấu đã đọc tất cả" vào menu ⋯ để ô tìm
  // luôn đủ rộng đọc được chữ gợi ý.
  const sidebarRef = useRef<HTMLElement>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const node = sidebarRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver((entries) => setNarrow((entries[0]?.contentRect.width ?? 400) < NARROW_SIDEBAR));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const [toolsMenu, setToolsMenu] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (!toolsMenu || myGroupCount !== null) return;
    let live = true;
    chatApi.myGroups().then(
      (result) => live && setMyGroupCount(result.groups.length),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [toolsMenu, myGroupCount]);
  // Xoá câu tìm (hoặc ngắn lại dưới 2 ký tự): về tab Tất cả cho lần tìm sau.
  useEffect(() => {
    if (!isGlobalSearchQuery(query)) setSearchTab('all');
  }, [query]);
  const [savedOpen, setSavedOpen] = useState(false);

  // Chat 1-1 hiện tên gợi nhớ của mình nếu có; nhóm và cuộc chung luôn là tên nhóm.
  const titleOf = (conversation: ChatConversationView) =>
    conversation.kind === 'direct'
      ? directDisplayName(aliases.get((conversation.peerUserId ?? '').toLowerCase()), nameOf(conversation.peerUserId ?? ''))
      : (conversation.title ?? CHAT_COMPANY_TITLE);

  // Tìm theo cả tên gợi nhớ lẫn tên thật.
  const matchedConversations = conversations.filter((conversation) => {
    const needle = fold(query.trim());
    if (!needle) return true;
    if (fold(titleOf(conversation)).includes(needle)) return true;
    return conversation.kind === 'direct' && fold(nameOf(conversation.peerUserId ?? '')).includes(needle);
  });
  // Khi tìm: TÊN GỌI (từ cuối của họ tên) lên trước; cùng hạng giữ thứ tự tin mới nhất.
  const visibleConversations = rankByName(matchedConversations, query, (conversation) => [
    titleOf(conversation),
    conversation.kind === 'direct' ? nameOf(conversation.peerUserId ?? '') : null,
  ]);

  // Tab con: chỉ khi có nguồn ngoài. Tab Khách hàng: chỉ hội thoại khách; tab Nội bộ: không còn khách chen vào.
  const segment: ChatListSegment | null = external && segments ? segments.active : null;
  const customersOnly = segment === 'customers';
  const searching = (!customersOnly || Boolean(external?.search)) && isGlobalSearchQuery(query);
  // Hội thoại ngoài (khách): khớp tên khi tìm, xếp theo thời gian (không có tab con thì xếp chung với hội thoại nội bộ; đang tìm thì nối sau kết quả nội bộ).
  const externalNeedle = fold(query.trim());
  const rows = mergeChatRows(
    customersOnly ? [] : visibleConversations,
    segment === 'internal'
      ? []
      : (external?.items ?? []).filter((item) => !externalNeedle || fold(item.title).includes(externalNeedle) || fold(item.realTitle ?? '').includes(externalNeedle)),
    !externalNeedle,
  );

  // Người chưa có chat 1-1 với mình: theo tên (chưa có lượt chat nào để xếp; trực tuyến không làm đổi thứ tự).
  const others = useMemo(() => {
    if (customersOnly) return [];
    const withDirect = new Set(
      conversations.filter((conversation) => conversation.kind === 'direct' && conversation.peerUserId).map((c) => (c.peerUserId as string).toLowerCase()),
    );
    const found = people
      .filter(
        (person) =>
          person.id.toLowerCase() !== myId &&
          !withDirect.has(person.id.toLowerCase()) &&
          (matchesPerson(person, query) || matchesAlias(aliases.get(person.id.toLowerCase()), fold(query.trim()), fold)),
      )
      .sort((a, b) =>
        directDisplayName(aliases.get(a.id.toLowerCase()), a.fullName).localeCompare(directDisplayName(aliases.get(b.id.toLowerCase()), b.fullName), 'vi'),
      );
    return rankByName(found, query, (person) => [directDisplayName(aliases.get(person.id.toLowerCase()), person.fullName), person.fullName]);
  }, [aliases, conversations, customersOnly, myId, people, query]);

  // Cuộc còn tin chưa đọc, tin nhắc tên chưa đọc, hoặc đang bị "đánh dấu chưa đọc" (kể cả cuộc tắt thông báo): đối tượng của "Đánh dấu đã đọc tất cả".
  const unreadConversations = useMemo(
    () => conversations.filter((item) => item.unreadCount > 0 || item.unreadMentionCount > 0 || item.markedUnread).length,
    [conversations],
  );
  const readAll = async () => {
    const count = await markAllRead();
    if (count > 0) toast.success(`Đã đánh dấu đã đọc ${count} cuộc trò chuyện.`);
  };

  // Hội thoại ngoài: thao tác của nguồn (menu như hội thoại nội bộ). Đổi tại chỗ trước (như chat nội bộ) rồi nguồn tải lại; lỗi thì báo và tải lại.
  const externalActions = external?.actions;
  const externalUnreadItems = useMemo(
    () => (external?.items ?? []).filter((item) => item.unreadCount > 0 || (item.mentionCount ?? 0) > 0 || item.markedUnread),
    [external?.items],
  );
  const changeExternal = (id: string, patch: Partial<ChatListItem> | null, work: () => Promise<unknown>, fallback: string) => {
    external?.update?.(id, patch);
    void work().then(
      () => external?.onChanged?.(),
      (cause: unknown) => {
        toast.error(cause instanceof Error && cause.message ? cause.message : fallback);
        external?.onChanged?.();
      },
    );
  };
  const readAllExternal = async () => {
    if (!externalActions?.readAll) return;
    const count = await externalActions.readAll();
    for (const item of externalUnreadItems) external?.update?.(item.id, { unreadCount: 0, mentionCount: 0, markedUnread: false });
    external?.onChanged?.();
    if (count > 0) toast.success(`Đã đánh dấu đã đọc ${count} cuộc trò chuyện.`);
  };
  const buildExternalMenu = (item: ChatListItem) => {
    if (!externalActions) return [{ id: 'open', label: 'Mở trò chuyện', onSelect: () => external?.onOpen(item.id) }];
    const actions = externalActions;
    const group = item.kind === 'group';
    const muteState = { muted: Boolean(item.muted), mutedUntil: item.mutedUntil ?? null };
    const notifyFailed = 'Không đổi được cài đặt thông báo.';
    return conversationMenuItems({
      pinned: Boolean(item.pinnedAt),
      unread: showsUnread({ unread: item.unreadCount, markedUnread: item.markedUnread }),
      muted: isMutedNow(muteState),
      muteNote: muteNote(muteState),
      canAddToGroup: !group && Boolean(item.canAddToGroup && actions.AddToGroup),
      onRename: group ? undefined : () => setExternalDialog({ type: 'alias', item }),
      onRenameGroup: group && actions.renameGroup && !item.dissolved ? () => setExternalDialog({ type: 'rename-group', item }) : undefined,
      canDelete: Boolean(actions.remove),
      onPin: (pinned) =>
        changeExternal(item.id, { pinnedAt: pinned ? new Date().toISOString() : null }, () => actions.setPrefs(item.id, { pinned }), pinned ? 'Không ghim được hội thoại.' : 'Không bỏ ghim được hội thoại.'),
      onMarkUnread: (unread) =>
        unread
          ? changeExternal(item.id, { markedUnread: true }, () => actions.setPrefs(item.id, { markedUnread: true }), 'Không đánh dấu chưa đọc được.')
          : changeExternal(item.id, { markedUnread: false, unreadCount: 0, mentionCount: 0 }, () => actions.markRead(item.id), 'Không đánh dấu đã đọc được.'),
      onAddToGroup: () => setExternalDialog({ type: 'add-to-group', item }),
      onMute: (mutedUntil) => changeExternal(item.id, { muted: true, mutedUntil }, () => actions.setPrefs(item.id, { muted: true, mutedUntil }), notifyFailed),
      onUnmute: () => changeExternal(item.id, { muted: false, mutedUntil: null }, () => actions.setPrefs(item.id, { muted: false }), notifyFailed),
      onHide: () => changeExternal(item.id, null, () => actions.setPrefs(item.id, { hidden: true }), 'Không ẩn được trò chuyện.'),
      onDelete: () => setExternalDialog({ type: 'delete', item }),
      onClearHistory: actions.clearHistory ? () => setExternalDialog({ type: 'clear', item }) : undefined,
      onLeave: group && !item.dissolved && actions.leave ? () => setExternalDialog({ type: 'leave', item }) : undefined,
      onDissolve: group && !item.dissolved && item.myRole === 'owner' && actions.dissolve ? () => setExternalDialog({ type: 'dissolve', item }) : undefined,
      ...(actions.menuExtras ? { extraItems: actions.menuExtras(item) } : {}),
    });
  };
  // Xong một thao tác qua hộp thoại: sửa tạm mục rồi xin nguồn tải lại.
  const settleExternal = (id: string, patch: Partial<ChatListItem> | null) => {
    external?.update?.(id, patch);
    external?.onChanged?.();
  };

  const buildMenu = (conversation: ChatConversationView) =>
    conversationMenuItems({
      pinned: Boolean(conversation.pinnedAt),
      // Cuộc chung (cũ hoặc nhóm chung công ty) luôn đứng đầu danh sách nên không cần ghim.
      canPin: !isChatCompanyWide(conversation),
      unread: showsUnread({ unread: conversation.unreadCount, markedUnread: conversation.markedUnread }),
      muted: isMutedNow(conversation),
      muteNote: muteNote(conversation),
      canAddToGroup: conversation.kind === 'direct',
      onRename:
        conversation.kind === 'direct' && conversation.peerUserId
          ? () => setRenaming({ userId: conversation.peerUserId as string, realName: nameOf(conversation.peerUserId as string) })
          : undefined,
      onRenameGroup: conversation.kind === 'group' && (!conversation.companyWide || conversation.canManage === true) ? () => setRenamingGroup(conversation) : undefined,
      canDelete: conversation.kind !== 'company',
      onPin: (pinned) => void setConversationPrefs(conversation.id, { pinned }),
      onMarkUnread: (unread) =>
        void (unread ? setConversationPrefs(conversation.id, { markedUnread: true }) : markConversationRead(conversation.id)),
      onAddToGroup: () => setAddingToGroup(conversation),
      onMute: (mutedUntil) => void setConversationPrefs(conversation.id, { muted: true, mutedUntil }),
      onUnmute: () => void setConversationPrefs(conversation.id, { muted: false }),
      onHide: () => void setConversationPrefs(conversation.id, { hidden: true }),
      onDelete: () => setDeleting(conversation),
      // Nhóm thường (không phải nhóm chung công ty): Rời nhóm; trưởng nhóm thêm Giải tán nhóm (như khung thông tin nhóm).
      onLeave:
        conversation.kind === 'group' && !conversation.companyWide && conversation.myRole !== null
          ? () => {
              setLeaveSilently(false);
              setLeaving(conversation);
            }
          : undefined,
      onDissolve: conversation.kind === 'group' && !conversation.companyWide && conversation.myRole === 'owner' ? () => setDissolving(conversation) : undefined,
    });

  // Đánh dấu đã đọc tất cả của tab đang xem (Khách hàng: của nguồn; Nội bộ: chat nội bộ). Nhiều cuộc thì hỏi lại cho chắc; một cuộc thì làm luôn.
  const readAllAction: { readonly disabled: boolean; readonly run: () => void } | null = customersOnly
    ? externalActions?.readAll
      ? {
          disabled: externalUnreadItems.length === 0,
          run: () =>
            externalUnreadItems.length > 1
              ? setConfirmingExternalReadAll(true)
              : void readAllExternal().catch((cause: unknown) => toast.error(cause instanceof Error && cause.message ? cause.message : 'Không đánh dấu đã đọc tất cả được.')),
        }
      : null
    : { disabled: unreadConversations === 0, run: () => (unreadConversations > 1 ? setConfirmingReadAll(true) : void readAll()) };
  // Mục chung của menu ⋯: Đánh dấu đã đọc tất cả (khi cột hẹp) và Cài đặt chat (trang chat riêng). Tab Khách hàng gộp vào ⋯ của nguồn nếu nguồn nhận.
  const commonMenuItems: MenuItemSpec[] = [];
  if (readAllAction && narrow)
    commonMenuItems.push({
      id: 'read-all',
      label: 'Đánh dấu đã đọc tất cả',
      icon: <AppIcon slot="chat.list.mark-all-read" fallback={CheckCheck} size={16} />,
      disabled: readAllAction.disabled,
      onSelect: readAllAction.run,
    });
  if (onOpenSettings) commonMenuItems.push({ id: 'settings', label: 'Cài đặt chat', icon: <AppIcon slot="chat.list.settings" fallback={Settings} size={16} />, onSelect: onOpenSettings });
  const sourceTakesMenu = segment !== 'internal' && Boolean(external?.renderToolbar);
  const sourceMenuItems = sourceTakesMenu ? commonMenuItems : [];
  // Tab Nội bộ: "Tin nhắn đã lưu" của chat nội bộ đứng đầu menu ⋯ (tab Khách hàng có mục cùng tên của nguồn).
  const ownMenuItems: MenuItemSpec[] = sourceTakesMenu
    ? []
    : [
        ...(customersOnly
          ? []
          : [
              { id: 'saved-messages', label: 'Tin nhắn đã lưu', icon: <Bookmark aria-hidden="true" size={16} />, onSelect: () => setSavedOpen(true) },
              // "Nhóm của tôi (N)": mọi nhóm mình đang tham gia, kể cả nhóm đã ẩn.
              {
                id: 'my-groups',
                label: myGroupCount !== null ? `Nhóm của tôi (${myGroupCount})` : 'Nhóm của tôi',
                icon: <AppIcon slot="chat.list.my-groups" fallback={UsersRound} size={16} />,
                onSelect: () => setGroupsOpen(true),
              },
            ]),
        ...commonMenuItems,
      ];

  // Tab của ô tìm: Tất cả = vài liên hệ đầu + phần Tin nhắn + phần File; Tin nhắn / File = chỉ phần đó; Liên hệ = danh sách như cũ.
  const contactCount = rows.length + others.length;
  const contactsLimited = searching && searchTab === 'all';
  const hideContacts = searching && (searchTab === 'messages' || searchTab === 'files');
  const listedRows = hideContacts ? [] : contactsLimited ? rows.slice(0, ALL_TAB_CONTACTS) : rows;
  const listedOthers = hideContacts ? [] : contactsLimited ? others.slice(0, Math.max(0, ALL_TAB_CONTACTS - listedRows.length)) : others;
  const searchSource = { conversations, titleOf, nameOf, me: me.userId };
  /** Bấm một tin / tệp tìm được: mở đúng cuộc (tab Nội bộ) và cuộn tới tin. */
  const openFound = (conversationId: string, messageId: string) => {
    segments?.onChange('internal');
    setActiveId(conversationId);
    requestMessageJump(conversationId, messageId);
  };
  // Tab Khách hàng: kết quả của nguồn, tên và ảnh theo dòng của danh sách (tên gợi nhớ của khách); bấm thì xin khung khách cuộn tới tin rồi mở cuộc.
  const externalRef = useRef(external);
  externalRef.current = external;
  const externalSearch = external?.search;
  const externalProvider = useMemo<ChatSearchProvider | undefined>(() => {
    if (!externalSearch) return undefined;
    const decorate = <T extends { readonly conversationId: string; readonly title: string }>(row: T): T & { readonly avatar?: ReactNode } => {
      const source = externalRef.current;
      const item = source?.items.find((candidate) => candidate.id === row.conversationId);
      if (!item) return row;
      const avatar =
        source?.renderAvatar?.(item, 34) ??
        (item.kind === 'group' ? (
          <ConversationAvatar conversation={{ id: item.id, kind: 'group', peerUserId: null, avatarVersion: null }} size={34} />
        ) : (
          <UserAvatar name={item.realTitle ?? item.title} avatarVersion={null} size={34} />
        ));
      return { ...row, title: item.title, avatar };
    };
    return {
      messages: async (q, before) => {
        const page = await externalSearch.messages(q, before);
        return { ...page, rows: page.rows.map(decorate) };
      },
      files: async (q) => {
        const page = await externalSearch.files(q);
        return { ...page, rows: page.rows.map((row) => ({ ...row, title: decorate(row).title })) };
      },
    };
  }, [externalSearch]);
  const openExternalFound = (conversationId: string, messageId: string) => {
    externalSearch?.focus(conversationId, messageId);
    external?.onOpen(conversationId);
  };
  const foundProvider = customersOnly ? externalProvider : undefined;
  const onFound = customersOnly ? openExternalFound : openFound;

  const peerOf = (conversation: ChatConversationView) =>
    people.find((person) => person.id.toLowerCase() === conversation.peerUserId?.toLowerCase());

  const start = async (person: ChatPerson) => {
    setOpening(person.id);
    try {
      await openDirect(person.id);
      setQuery('');
    } finally {
      setOpening(null);
    }
  };

  return (
    <aside ref={sidebarRef} className={styles.sidebar} aria-label="Cuộc trò chuyện">
      {segment && segments ? <SegmentBar active={segment} onChange={segments.onChange} unread={segments.unread} /> : null}
      <div className={styles.sidebarTools}>
        <ChatSearchBox
          value={query}
          onChange={setQuery}
          placeholder={customersOnly ? 'Tìm khách hàng...' : 'Tìm người hoặc nhóm...'}
          label={customersOnly ? 'Tìm khách hàng' : 'Tìm người hoặc nhóm'}
        />
        {readAllAction && !narrow ? (
          <button type="button" className={styles.iconButton} aria-label="Đánh dấu đã đọc tất cả" title="Đánh dấu đã đọc tất cả" disabled={readAllAction.disabled} onClick={readAllAction.run} style={{ width: 36, height: 36 }}>
            <CheckCheck aria-hidden="true" />
          </button>
        ) : null}
        {customersOnly ? null : <MeetingButton className={styles.iconButton} style={{ width: 36, height: 36 }} />}
        {customersOnly ? null : (
          <button type="button" className={styles.iconButton} aria-label="Tạo nhóm chat" title="Tạo nhóm chat" onClick={onCreateGroup} style={{ width: 36, height: 36 }}>
            <UsersRound aria-hidden="true" />
          </button>
        )}
        {/* Nút của nguồn ngoài (Mời khách, ⋯) chỉ ở tab Khách hàng: nhận luôn các mục chung để chỉ có MỘT nút ⋯. */}
        {segment === 'internal' ? null : external?.renderToolbar ? external.renderToolbar(sourceMenuItems) : (external?.toolbar ?? null)}
        {ownMenuItems.length > 0 ? (
          <button
            type="button"
            className={styles.iconButton}
            aria-label="Thêm thao tác"
            title="Thêm"
            aria-haspopup="menu"
            aria-expanded={Boolean(toolsMenu)}
            onClick={(event) => { const box = event.currentTarget.getBoundingClientRect(); setToolsMenu({ x: box.right - 4, y: box.bottom + 2 }); }}
            style={{ width: 36, height: 36 }}
          >
            <MoreHorizontal aria-hidden="true" />
          </button>
        ) : null}
        {toolsMenu ? <ConversationMenu x={toolsMenu.x} y={toolsMenu.y} label="Thêm thao tác" items={ownMenuItems} onClose={() => setToolsMenu(null)} /> : null}
      </div>
      {searching ? <ChatSearchTabs value={searchTab} onChange={setSearchTab} /> : null}
      {customersOnly && external?.filter ? external.filter : null}
      <div className={styles.list} role="list">
        {!loaded && !customersOnly ? <p className={styles.emptyList}>Đang tải…</p> : null}
        {loaded && error && conversations.length === 0 && !customersOnly ? <p className={styles.emptyList}>{error}</p> : null}
        {contactsLimited && contactCount > 0 ? <ChatSearchSectionHead>Liên hệ ({contactCount})</ChatSearchSectionHead> : null}
        {listedRows.map((row) => {
          if (row.type === 'external') {
            const item = row.item;
            const activeExternal = item.id === external?.activeId;
            const unreadExternal = showsUnread({ unread: item.unreadCount, markedUnread: item.markedUnread });
            const mutedExternal = isMutedNow({ muted: Boolean(item.muted), mutedUntil: item.mutedUntil ?? null });
            // Nháp chưa gửi (không tính hội thoại đang mở): nhãn đỏ thay giờ, dòng dưới là nội dung nháp (như hội thoại nội bộ).
            const draftExternal = activeExternal ? undefined : externalDrafts.get(item.id);
            const fullTitle = item.alias && item.realTitle ? `${item.title} (${item.realTitle})` : item.title;
            return (
              <ConversationRow
                key={`external:${item.id}`}
                label={item.title}
                active={activeExternal}
                className={[styles.item, activeExternal ? styles.itemActive : '', unreadExternal ? styles.itemUnread : ''].filter(Boolean).join(' ')}
                onOpen={() => external?.onOpen(item.id)}
                buildMenu={() => buildExternalMenu(item)}
              >
                {/* Nhóm khách: biểu tượng nhóm (như hội thoại nhóm nội bộ); 1-1: ảnh người. */}
                {external?.renderAvatar?.(item, 38) ?? (item.kind === 'group' ? (
                  <ConversationAvatar conversation={{ id: item.id, kind: 'group', peerUserId: null, avatarVersion: null }} size={38} />
                ) : (
                  <UserAvatar name={item.realTitle ?? item.title} avatarVersion={null} size={38} />
                ))}
                <span className={styles.itemText}>
                  <span className={styles.itemTop}>
                    <span className={styles.itemName} title={fullTitle}>
                      {item.title}
                    </span>
                    {/* Tab Khách hàng: mọi dòng đều là khách, bỏ nhãn "Khách" cho gọn. */}
                    {customersOnly ? null : (
                      <span className={styles.itemTag} title={item.tagTitle}>
                        {item.tag}
                      </span>
                    )}
                    {/* Nhóm khách: luôn có dấu "Nhóm" để phân biệt với hội thoại 1-1, kể cả ở tab Khách hàng. */}
                    {item.kind === 'group' ? (
                      <span className={styles.itemTag} title="Nhóm khách">
                        Nhóm
                      </span>
                    ) : null}
                    {draftExternal !== undefined ? (
                      <span className={styles.itemDraft}>{DRAFT_LABEL}</span>
                    ) : (
                      <span className={styles.itemTime}>{shortTime(item.lastMessageAt ?? item.createdAt)}</span>
                    )}
                  </span>
                  <span className={styles.itemTop}>
                    <span className={styles.itemSub}>{draftExternal !== undefined ? draftPreviewText(draftExternal) : item.preview}</span>
                    <span className={styles.itemBadges}>
                      {item.pinnedAt ? <Pin className={styles.pinIcon} aria-label="Đã ghim" /> : null}
                      {mutedExternal ? <BellOff className={styles.mutedIcon} aria-label="Đã tắt thông báo" /> : null}
                      {(item.mentionCount ?? 0) > 0 ? (
                        <span className={styles.mentionBadge} aria-label="Có người nhắc đến bạn">
                          <AtSign aria-hidden="true" />
                        </span>
                      ) : null}
                      {item.unreadCount > 0 ? (
                        <span className={mutedExternal ? `${styles.unreadBadge} ${styles.unreadBadgeMuted}` : styles.unreadBadge} aria-label={`${item.unreadCount} tin chưa đọc`}>
                          {badge(item.unreadCount)}
                        </span>
                      ) : item.markedUnread ? (
                        <span className={styles.unreadDot} role="img" aria-label="Đã đánh dấu chưa đọc" />
                      ) : null}
                    </span>
                  </span>
                </span>
              </ConversationRow>
            );
          }
          const conversation = row.conversation;
          const active = conversation.id === activeId;
          const peer = conversation.peerUserId?.toLowerCase();
          const online = peer ? presence.online.has(peer) : false;
          const unread = showsUnread({ unread: conversation.unreadCount, markedUnread: conversation.markedUnread });
          const muted = isMutedNow(conversation);
          // Nháp chưa gửi (không tính cuộc đang mở): nhãn đỏ thay giờ, dòng dưới là nội dung nháp.
          const draft = active ? undefined : drafts.get(conversation.id);
          const sub =
            draft !== undefined
              ? draftPreviewText(draft)
              : conversation.lastMessage || conversation.kind !== 'direct'
              ? previewText(conversation.lastMessage, { me: me.userId, kind: conversation.kind, nameOf })
              : online
                ? 'Đang trực tuyến'
                : lastSeenLabel(peer ? presence.lastSeen.get(peer) : undefined);
          return (
            <ConversationRow
              key={conversation.id}
              label={titleOf(conversation)}
              active={active}
              className={[styles.item, active ? styles.itemActive : '', unread ? styles.itemUnread : ''].filter(Boolean).join(' ')}
              onOpen={() => setActiveId(conversation.id)}
              buildMenu={() => buildMenu(conversation)}
            >
              <ConversationAvatar conversation={conversation} size={38} presence={online ? 'online' : 'offline'} />
              <span className={styles.itemText}>
                <span className={styles.itemTop}>
                  <span
                    className={styles.itemName}
                    title={
                      conversation.kind === 'direct' && aliases.has((conversation.peerUserId ?? '').toLowerCase())
                        ? `${titleOf(conversation)} (${nameOf(conversation.peerUserId ?? '')})`
                        : titleOf(conversation)
                    }
                  >
                    {titleOf(conversation)}
                  </span>
                  {draft !== undefined ? (
                    <span className={styles.itemDraft}>{DRAFT_LABEL}</span>
                  ) : (
                    <span className={styles.itemTime}>{shortTime(conversation.lastMessage?.createdAt)}</span>
                  )}
                </span>
                <span className={styles.itemTop}>
                  <span className={styles.itemSub}>
                    {draft === undefined && isChatCompanyWide(conversation) && !conversation.lastMessage
                      ? conversation.companyWide
                        ? CHAT_COMPANY_GROUP_LABEL
                        : 'Gửi cho toàn bộ nhân viên'
                      : sub}
                  </span>
                  <span className={styles.itemBadges}>
                    {conversation.pinnedAt ? <Pin className={styles.pinIcon} aria-label="Đã ghim" /> : null}
                    {muted ? <BellOff className={styles.mutedIcon} aria-label="Đã tắt thông báo" /> : null}
                    {conversation.unreadMentionCount > 0 ? (
                      <span className={styles.mentionBadge} aria-label="Có người nhắc đến bạn">
                        <AtSign aria-hidden="true" />
                      </span>
                    ) : null}
                    {conversation.unreadCount > 0 ? (
                      <span className={muted ? `${styles.unreadBadge} ${styles.unreadBadgeMuted}` : styles.unreadBadge} aria-label={`${conversation.unreadCount} tin chưa đọc`}>
                        {badge(conversation.unreadCount)}
                      </span>
                    ) : conversation.markedUnread ? (
                      <span className={styles.unreadDot} role="img" aria-label="Đã đánh dấu chưa đọc" />
                    ) : null}
                  </span>
                </span>
              </span>
            </ConversationRow>
          );
        })}

        {listedOthers.length > 0 && !contactsLimited ? <div className={styles.listSection}>Mọi người</div> : null}
        {listedOthers.map((person) => {
          const online = presence.online.has(person.id.toLowerCase());
          const alias = aliases.get(person.id.toLowerCase());
          const shown = directDisplayName(alias, person.fullName);
          return (
            <ConversationRow
              key={person.id}
              label={shown}
              active={false}
              className={styles.item}
              onOpen={() => {
                if (opening !== person.id) void start(person);
              }}
              buildMenu={() => [
                { id: 'rename-alias', label: 'Đổi tên gợi nhớ', onSelect: () => setRenaming({ userId: person.id, realName: person.fullName }) },
              ]}
            >
              <UserAvatar userId={person.id} name={person.fullName} size={38} presence={online ? 'online' : 'offline'} />
              <span className={styles.itemText}>
                <span className={styles.itemName} title={alias ? `${alias} (${person.fullName})` : person.fullName}>
                  {shown}
                </span>
                <span className={online ? `${styles.itemSub} ${styles.itemSubOnline}` : styles.itemSub}>
                  {online ? 'Đang trực tuyến' : lastSeenLabel(presence.lastSeen.get(person.id.toLowerCase()))}
                </span>
              </span>
            </ConversationRow>
          );
        })}
        {contactsLimited && contactCount > ALL_TAB_CONTACTS ? (
          <ChatSearchSectionHead onMore={() => setSearchTab('contacts')} moreLabel="Xem tất cả liên hệ">
            {null}
          </ChatSearchSectionHead>
        ) : null}
        {searching && (searchTab === 'all' || searchTab === 'messages') ? (
          <ChatGlobalSearchResults key={`messages:${segment ?? ''}`} kind="messages" query={query} preview={searchTab === 'all'} onMore={() => setSearchTab('messages')} onOpen={onFound} source={searchSource} provider={foundProvider} />
        ) : null}
        {searching && (searchTab === 'all' || searchTab === 'files') ? (
          <ChatGlobalSearchResults key={`files:${segment ?? ''}`} kind="files" query={query} preview={searchTab === 'all'} onMore={() => setSearchTab('files')} onOpen={onFound} source={searchSource} provider={foundProvider} />
        ) : null}
        {customersOnly ? (
          rows.length === 0 && (!searching || searchTab === 'contacts') ? (
            <p className={styles.emptyList}>{externalNeedle ? 'Không tìm thấy' : 'Chưa có khách'}</p>
          ) : null
        ) : loaded && rows.length === 0 && others.length === 0 && (!searching || searchTab === 'contacts') ? (
          <p className={styles.emptyList}>Không tìm thấy người hoặc nhóm phù hợp.</p>
        ) : null}
      </div>
      {renaming ? (
        <AliasDialog
          realName={renaming.realName}
          initial={aliases.get(renaming.userId.toLowerCase()) ?? ''}
          description="Chỉ mình bạn thấy tên này, trong danh sách trò chuyện 1-1. Tên thật và tên trong nhóm không thay đổi."
          onSave={(alias) => saveAlias(renaming.userId, alias)}
          onClose={() => setRenaming(null)}
        />
      ) : null}
      {groupsOpen ? (
        <ChatMyGroupsDialog
          onOpen={(group) => {
            setGroupsOpen(false);
            segments?.onChange('internal');
            // Nhóm đang ẩn không có trong danh sách: thêm vào để mở được (vẫn giữ trạng thái ẩn tới khi có tin mới).
            upsert(group);
            setActiveId(group.id);
          }}
          onClose={() => setGroupsOpen(false)}
        />
      ) : null}
      {savedOpen ? (
        <ChatSavedMessagesDialog
          me={me.userId}
          nameOf={nameOf}
          onOpen={(conversationId, messageId) => {
            segments?.onChange('internal');
            setActiveId(conversationId);
            requestMessageJump(conversationId, messageId);
          }}
          onClose={() => setSavedOpen(false)}
        />
      ) : null}
      {renamingGroup ? (
        <AliasDialog
          realName={renamingGroup.title ?? ''}
          initial={renamingGroup.title ?? ''}
          title="Đổi tên nhóm"
          description="Mọi thành viên trong nhóm đều thấy tên mới."
          fieldLabel="Tên nhóm"
          clearLabel={null}
          showRealName={false}
          maxLength={CHAT_MAX_TITLE_LENGTH}
          onSave={async (name) => {
            const title = name?.trim();
            if (!title) throw new Error('Tên nhóm không được để trống.');
            upsert(await chatApi.update(renamingGroup.id, { title }));
          }}
          onClose={() => setRenamingGroup(null)}
        />
      ) : null}
      {confirmingReadAll ? (
        <DeleteConversationDialog
          title="Đánh dấu đã đọc tất cả?"
          name={`${unreadConversations} cuộc trò chuyện`}
          description="Mọi cuộc trò chuyện chưa đọc, kể cả cuộc đã tắt thông báo và cuộc bạn đánh dấu chưa đọc, sẽ chuyển sang đã đọc. Người gửi sẽ thấy tin đã được xem ở các cuộc nhỏ."
          confirmLabel="Đánh dấu đã đọc"
          busyLabel="Đang đánh dấu…"
          errorFallback="Không đánh dấu đã đọc tất cả được."
          danger={false}
          onConfirm={readAll}
          onClose={() => setConfirmingReadAll(false)}
        />
      ) : null}
      {deleting ? (
        <DeleteConversationDialog
          name={titleOf(deleting)}
          description="Toàn bộ tin nhắn của cuộc trò chuyện này sẽ bị xoá khỏi tài khoản của bạn và cuộc trò chuyện biến khỏi danh sách. Những người khác vẫn thấy đủ tin nhắn. Hành động này không hoàn tác được."
          onConfirm={() => deleteConversation(deleting.id)}
          onClose={() => setDeleting(null)}
        />
      ) : null}
      {leaving ? (
        <DeleteConversationDialog
          title="Rời nhóm?"
          name={titleOf(leaving)}
          description={
            leaving.myRole === 'owner'
              ? 'Bạn là trưởng nhóm: quyền trưởng nhóm sẽ chuyển cho phó nhóm (hoặc người vào nhóm sớm nhất). Người trong nhóm có thể thêm bạn lại.'
              : 'Bạn sẽ không còn nhận tin của nhóm này. Người trong nhóm có thể thêm bạn lại.'
          }
          extra={<LeaveSilentOption checked={leaveSilently} onChange={setLeaveSilently} />}
          confirmLabel="Rời nhóm"
          busyLabel="Đang rời…"
          errorFallback="Không rời nhóm được."
          onConfirm={async () => {
            await chatApi.leave(leaving.id, { silent: leaveSilently });
            remove(leaving.id);
          }}
          onClose={() => setLeaving(null)}
        />
      ) : null}
      {dissolving ? (
        <DeleteConversationDialog
          title="Giải tán nhóm?"
          name={titleOf(dissolving)}
          description="Mọi thành viên sẽ rời nhóm và không mở lại được. Hành động này không hoàn tác được."
          confirmLabel="Giải tán nhóm"
          busyLabel="Đang giải tán…"
          errorFallback="Không giải tán được nhóm."
          onConfirm={async () => {
            await chatApi.dissolveGroup(dissolving.id);
            remove(dissolving.id);
          }}
          onClose={() => setDissolving(null)}
        />
      ) : null}
      {addingToGroup ? (
        <AddToGroupDialog
          personName={titleOf(addingToGroup)}
          groups={conversations.filter(
            (candidate) => candidate.kind === 'group' && !candidate.memberIds.some((id) => id.toLowerCase() === addingToGroup.peerUserId?.toLowerCase()),
          )}
          onPick={async (group) => {
            const updated = await chatApi.addMembers(group.id, [addingToGroup.peerUserId as string]);
            upsert(updated);
            toast.success(`Đã thêm ${titleOf(addingToGroup)} vào nhóm ${group.title ?? ''}`.trim());
          }}
          onCreateNew={() => {
            const peer = peerOf(addingToGroup);
            setNewGroupWith(peer ? [peer] : []);
            setAddingToGroup(null);
          }}
          onClose={() => setAddingToGroup(null)}
        />
      ) : null}
      {confirmingExternalReadAll ? (
        <DeleteConversationDialog
          title="Đánh dấu đã đọc tất cả?"
          name={`${externalUnreadItems.length} cuộc trò chuyện`}
          description="Mọi cuộc trò chuyện với khách chưa đọc, kể cả cuộc đã tắt thông báo và cuộc bạn đánh dấu chưa đọc, sẽ chuyển sang đã đọc. Khách sẽ thấy tin đã được xem."
          confirmLabel="Đánh dấu đã đọc"
          busyLabel="Đang đánh dấu…"
          errorFallback="Không đánh dấu đã đọc tất cả được."
          danger={false}
          onConfirm={readAllExternal}
          onClose={() => setConfirmingExternalReadAll(false)}
        />
      ) : null}
      {externalDialog && externalActions ? (
        <ExternalDialogs
          dialog={externalDialog}
          actions={externalActions}
          viewer={external?.viewer ?? { userId: me.userId, name: '' }}
          onOpen={(id) => external?.onOpen(id)}
          onSettled={settleExternal}
          onChanged={() => external?.onChanged?.()}
          onClose={() => setExternalDialog(null)}
        />
      ) : null}
      {newGroupWith ? (
        <CreateGroupDialog
          floating
          me={me.userId}
          people={people}
          initialMembers={newGroupWith}
          onClose={() => setNewGroupWith(null)}
          onCreated={(conversation) => {
            setNewGroupWith(null);
            upsert(conversation);
            setActiveId(conversation.id);
          }}
        />
      ) : null}
    </aside>
  );
}

type ExternalDialogType = 'alias' | 'rename-group' | 'add-to-group' | 'clear' | 'leave' | 'dissolve' | 'delete';

/**
 * Hộp thoại của menu một hội thoại ngoài (khách), cùng hộp và cùng câu với hội thoại nội bộ: đổi tên gợi nhớ / tên nhóm, xác nhận xoá lịch sử, xoá hội thoại,
 * rời và giải tán nhóm, "Thêm vào nhóm" của nguồn. Lỗi của máy chủ hiện ngay trong hộp.
 */
function ExternalDialogs({
  dialog,
  actions,
  viewer,
  onOpen,
  onSettled,
  onChanged,
  onClose,
}: {
  readonly dialog: { readonly type: ExternalDialogType; readonly item: ChatListItem };
  readonly actions: ChatListActions;
  readonly viewer: ChatListViewer;
  readonly onOpen: (id: string) => void;
  /** Xong: sửa tạm mục (`null` = bỏ khỏi danh sách) rồi nguồn tải lại. */
  readonly onSettled: (id: string, patch: Partial<ChatListItem> | null) => void;
  readonly onChanged: () => void;
  readonly onClose: () => void;
}) {
  const { type, item } = dialog;
  const realName = item.realTitle ?? item.title;
  if (type === 'alias') {
    return (
      <AliasDialog
        realName={realName}
        initial={item.alias ?? ''}
        description="Chỉ mình bạn thấy tên này, trong danh sách trò chuyện và đầu khung chat. Tên thật của khách không thay đổi."
        onSave={async (alias) => {
          await actions.setPrefs(item.id, { alias });
          onSettled(item.id, alias ? { title: alias, alias, realTitle: realName } : { title: realName, alias: null, realTitle: null });
        }}
        onClose={onClose}
      />
    );
  }
  if (type === 'rename-group' && actions.renameGroup) {
    const rename = actions.renameGroup;
    return (
      <AliasDialog
        realName={item.title}
        initial={item.title}
        title="Đổi tên nhóm"
        description="Mọi thành viên trong nhóm đều thấy tên mới."
        fieldLabel="Tên nhóm"
        clearLabel={null}
        showRealName={false}
        maxLength={CHAT_MAX_TITLE_LENGTH}
        onSave={async (name) => {
          const title = name?.trim();
          if (!title) throw new Error('Tên nhóm không được để trống.');
          await rename(item.id, title);
          onSettled(item.id, { title });
        }}
        onClose={onClose}
      />
    );
  }
  if (type === 'add-to-group' && actions.AddToGroup) {
    const AddToGroup = actions.AddToGroup;
    return <AddToGroup item={item} me={viewer} onOpen={onOpen} onChanged={onChanged} onClose={onClose} />;
  }
  if (type === 'clear' && actions.clearHistory) {
    const clear = actions.clearHistory;
    return (
      <DeleteConversationDialog
        title="Xoá lịch sử trò chuyện?"
        name={item.title}
        description="Chỉ xoá ở phía bạn: toàn bộ tin nhắn cũ sẽ biến mất khỏi máy của bạn, người khác trong cuộc trò chuyện vẫn thấy đầy đủ. Không thể khôi phục."
        confirmLabel="Xoá lịch sử"
        errorFallback="Không xoá được lịch sử trò chuyện."
        onConfirm={async () => {
          await clear(item.id);
          onSettled(item.id, { preview: '', unreadCount: 0, mentionCount: 0, markedUnread: false });
        }}
        onClose={onClose}
      />
    );
  }
  if (type === 'leave' && actions.leave) {
    const leave = actions.leave;
    return (
      <DeleteConversationDialog
        title="Rời nhóm?"
        name={item.title}
        description={
          item.myRole === 'owner'
            ? 'Bạn là trưởng nhóm: hãy nhường quyền trưởng nhóm cho thành viên khác (trong Thông tin nhóm) trước khi rời nhóm.'
            : 'Bạn sẽ không còn nhận tin của nhóm này. Người trong nhóm có thể thêm bạn lại.'
        }
        confirmLabel="Rời nhóm"
        busyLabel="Đang rời…"
        errorFallback="Không rời nhóm được."
        onConfirm={async () => {
          await leave(item.id);
          onSettled(item.id, null);
        }}
        onClose={onClose}
      />
    );
  }
  if (type === 'dissolve' && actions.dissolve) {
    const dissolve = actions.dissolve;
    return (
      <DeleteConversationDialog
        title="Giải tán nhóm?"
        name={item.title}
        description="Không ai gửi tin vào nhóm được nữa; mọi thành viên vẫn xem lại được lịch sử. Hành động này không hoàn tác được."
        confirmLabel="Giải tán nhóm"
        busyLabel="Đang giải tán…"
        errorFallback="Không giải tán được nhóm."
        onConfirm={async () => {
          await dissolve(item.id);
          onSettled(item.id, { dissolved: true });
        }}
        onClose={onClose}
      />
    );
  }
  if (type === 'delete' && actions.remove) {
    const remove = actions.remove;
    return (
      <DeleteConversationDialog
        name={item.title}
        description="Toàn bộ tin nhắn của cuộc trò chuyện này sẽ bị xoá khỏi tài khoản của bạn và cuộc trò chuyện biến khỏi danh sách. Những người khác vẫn thấy đủ tin nhắn. Hành động này không hoàn tác được."
        onConfirm={async () => {
          await remove(item.id);
          onSettled(item.id, null);
        }}
        onClose={onClose}
      />
    );
  }
  return null;
}
