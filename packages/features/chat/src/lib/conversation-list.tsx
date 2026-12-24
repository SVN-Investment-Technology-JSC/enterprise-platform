'use client';

import { CHAT_COMPANY_GROUP_LABEL, CHAT_COMPANY_TITLE, CHAT_MAX_TITLE_LENGTH, isChatCompanyWide, type ChatConversationView, type ChatPerson } from '@enterprise-platform/contracts-chat';
import { AtSign, BellOff, CheckCheck, Pin, Settings, UsersRound } from 'lucide-react';
import { toast } from '@enterprise-platform/shared-ui';
import { useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { ChatListSegment } from './chat-list-segment';
import { mergeChatRows, type ChatListItem } from './chat-list-source';
import { chatApi } from './chat-api';
import { useChat } from './chat-context';
import { fold, matchesPerson, previewText, shortTime, type NameOf } from './chat-model';
import styles from './chat.module.scss';
import { ConversationAvatar } from './conversation-avatar';
import { AddToGroupDialog, DeleteConversationDialog } from './conversation-dialogs';
import { conversationMenuItems, isMutedNow, muteNote, showsUnread } from './conversation-prefs';
import { DRAFT_LABEL, draftPreviewText } from './chat-draft';
import { useDraftTexts } from './chat-draft-react';
import { ConversationRow } from './conversation-row';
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

/**
 * Cột trái: tìm người hoặc nhóm, nút tạo nhóm, danh sách cuộc trò chuyện (cuộc chung đứng đầu, rồi theo tin mới
 * nhất) và những người chưa từng nhắn (kèm trạng thái trực tuyến) để bắt đầu chat 1-1.
 *
 * Có nguồn ngoài (`external`) kèm `segments`: đầu cột có tab con "Nội bộ | Khách hàng"; mỗi tab chỉ hiện hội thoại của nó, ô tìm DÙNG CHUNG (chữ đang gõ
 * giữ nguyên khi đổi tab) nhưng chỉ lọc tab đang chọn. Có `external` mà không có `segments`: hội thoại ngoài chen chung danh sách (cách cũ).
 */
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
  /** Hội thoại ngoài chen vào danh sách (SVN Connect: khách của mình, nhãn "Khách") và nút của nguồn đó trên thanh công cụ. Vắng = danh sách như cũ. */
  external?: {
    readonly items: readonly ChatListItem[];
    readonly activeId: string | null;
    readonly onOpen: (id: string) => void;
    readonly toolbar?: ReactNode;
  };
  /** Tab con Nội bộ / Khách hàng (chỉ có nghĩa khi có `external`): tab đang chọn, đổi tab, số chưa đọc của từng tab. */
  segments?: {
    readonly active: ChatListSegment;
    readonly onChange: (segment: ChatListSegment) => void;
    readonly unread: Readonly<Record<ChatListSegment, number>>;
  };
}) {
  const { me, conversations, activeId, setActiveId, openDirect, loaded, error, upsert, setConversationPrefs, markConversationRead, markAllRead, deleteConversation } = useChat();
  const drafts = useDraftTexts(me.userId, 'chat');
  const presence = usePresence();
  const [query, setQuery] = useState('');
  const [opening, setOpening] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<ChatConversationView | null>(null);
  const [confirmingReadAll, setConfirmingReadAll] = useState(false);
  const [addingToGroup, setAddingToGroup] = useState<ChatConversationView | null>(null);
  const [newGroupWith, setNewGroupWith] = useState<readonly ChatPerson[] | null>(null);
  const [renaming, setRenaming] = useState<{ userId: string; realName: string } | null>(null);
  const [renamingGroup, setRenamingGroup] = useState<ChatConversationView | null>(null);
  const { byId: aliases } = useContactAliases();
  const myId = me.userId.toLowerCase();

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
  // Hội thoại ngoài (khách): khớp tên khi tìm, xếp theo thời gian (không có tab con thì xếp chung với hội thoại nội bộ; đang tìm thì nối sau kết quả nội bộ).
  const externalNeedle = fold(query.trim());
  const rows = mergeChatRows(
    customersOnly ? [] : visibleConversations,
    segment === 'internal' ? [] : (external?.items ?? []).filter((item) => !externalNeedle || fold(item.title).includes(externalNeedle)),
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
    });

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
    <aside className={styles.sidebar} aria-label="Cuộc trò chuyện">
      {segment && segments ? <SegmentBar active={segment} onChange={segments.onChange} unread={segments.unread} /> : null}
      <div className={styles.sidebarTools}>
        <ChatSearchBox
          value={query}
          onChange={setQuery}
          placeholder={customersOnly ? 'Tìm khách hàng...' : 'Tìm người hoặc nhóm...'}
          label={customersOnly ? 'Tìm khách hàng' : 'Tìm người hoặc nhóm'}
        />
        {customersOnly ? null : (
          <>
            <button
              type="button"
              className={styles.iconButton}
              aria-label="Đánh dấu đã đọc tất cả"
              title="Đánh dấu đã đọc tất cả"
              disabled={unreadConversations === 0}
              // Nhiều cuộc thì hỏi lại cho chắc; chỉ một cuộc thì làm luôn.
              onClick={() => (unreadConversations > 1 ? setConfirmingReadAll(true) : void readAll())}
              style={{ width: 36, height: 36 }}
            >
              <CheckCheck aria-hidden="true" />
            </button>
            <MeetingButton className={styles.iconButton} style={{ width: 36, height: 36 }} />
          </>
        )}
        {/* Nút của nguồn ngoài (Mời khách) chỉ ở tab Khách hàng; không có tab con thì như cũ. */}
        {segment === 'internal' ? null : (external?.toolbar ?? null)}
        {customersOnly ? null : (
          <button type="button" className={styles.iconButton} aria-label="Tạo nhóm chat" title="Tạo nhóm chat" onClick={onCreateGroup} style={{ width: 36, height: 36 }}>
            <UsersRound aria-hidden="true" />
          </button>
        )}
        {onOpenSettings ? (
          <button type="button" className={styles.iconButton} aria-label="Cài đặt chat" title="Cài đặt chat" onClick={onOpenSettings} style={{ width: 36, height: 36 }}>
            <Settings aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <div className={styles.list} role="list">
        {!loaded && !customersOnly ? <p className={styles.emptyList}>Đang tải…</p> : null}
        {loaded && error && conversations.length === 0 && !customersOnly ? <p className={styles.emptyList}>{error}</p> : null}
        {rows.map((row) => {
          if (row.type === 'external') {
            const item = row.item;
            const activeExternal = item.id === external?.activeId;
            const unreadExternal = item.unreadCount > 0;
            return (
              <ConversationRow
                key={`external:${item.id}`}
                label={item.title}
                active={activeExternal}
                className={[styles.item, activeExternal ? styles.itemActive : '', unreadExternal ? styles.itemUnread : ''].filter(Boolean).join(' ')}
                onOpen={() => external?.onOpen(item.id)}
                buildMenu={() => [{ id: 'open', label: 'Mở trò chuyện', onSelect: () => external?.onOpen(item.id) }]}
              >
                <UserAvatar name={item.title} avatarVersion={null} size={38} />
                <span className={styles.itemText}>
                  <span className={styles.itemTop}>
                    <span className={styles.itemName} title={item.title}>
                      {item.title}
                    </span>
                    {/* Tab Khách hàng: mọi dòng đều là khách, bỏ nhãn cho gọn. */}
                    {customersOnly ? null : (
                      <span className={styles.itemTag} title={item.tagTitle}>
                        {item.tag}
                      </span>
                    )}
                    <span className={styles.itemTime}>{shortTime(item.lastMessageAt ?? item.createdAt)}</span>
                  </span>
                  <span className={styles.itemTop}>
                    <span className={styles.itemSub}>{item.preview}</span>
                    <span className={styles.itemBadges}>
                      {item.pinnedAt ? <Pin className={styles.pinIcon} aria-label="Đã ghim" /> : null}
                      {item.muted ? <BellOff className={styles.mutedIcon} aria-label="Đã tắt thông báo" /> : null}
                      {unreadExternal ? (
                        <span className={item.muted ? `${styles.unreadBadge} ${styles.unreadBadgeMuted}` : styles.unreadBadge} aria-label={`${item.unreadCount} tin chưa đọc`}>
                          {badge(item.unreadCount)}
                        </span>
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

        {others.length > 0 ? <div className={styles.listSection}>Mọi người</div> : null}
        {others.map((person) => {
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
        {customersOnly ? (
          rows.length === 0 ? (
            <p className={styles.emptyList}>{externalNeedle ? 'Không tìm thấy khách hàng phù hợp.' : 'Chưa có hội thoại nào với khách hàng.'}</p>
          ) : null
        ) : loaded && rows.length === 0 && others.length === 0 ? (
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
