'use client';

import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { AtSign, BellOff, Briefcase, CheckCheck, ChevronDown, ChevronRight, ExternalLink, FolderOpen, Pin } from 'lucide-react';
import { ChatSearchBox } from './chat-search-box';
import { useEffect, useMemo, useRef, useState } from 'react';
import { shortTime } from './chat-model';
import { useChat } from './chat-context';
import styles from './chat.module.scss';
import { DeleteConversationDialog } from './conversation-dialogs';
import { applyPrefs, conversationMenuItems, isMutedNow, MUTE_CHOICES, muteNote, muteUntil, showsUnread, type MenuItemSpec, type PrefsPatch } from './conversation-prefs';
import { DRAFT_LABEL, draftPreviewText } from './chat-draft';
import { useDraftTexts } from './chat-draft-react';
import { ConversationRow } from './conversation-row';
import { usePeople } from './people-directory';
import { workChatApi } from './work-chat-api';
import { useWorkInboxGroupPager } from './work-inbox-group-pager';
import { channelsOf, flattenGroups, GROUP_CHILD_STEP, groupPreview, projectOfChannel, visibleChildren } from './work-inbox-groups';
import { workItemLabel, workItemUrl, type WorkInboxFilter, type WorkInboxGroup, type WorkInboxItem, type WorkInboxProject } from './work-chat-types';

const FILTERS: readonly { readonly id: WorkInboxFilter; readonly label: string; readonly title: string }[] = [
  { id: 'all', label: 'Tất cả', title: 'Mọi trao đổi' },
  { id: 'unread', label: 'Chưa đọc', title: 'Chỉ trao đổi còn tin chưa đọc hoặc bạn đã đánh dấu chưa đọc' },
  { id: 'mentions', label: 'Có @', title: 'Chỉ trao đổi có người nhắc đến bạn mà bạn chưa đọc' },
];

function badge(count: number): string {
  return count > 99 ? '99+' : String(count);
}

function previewOf(item: WorkInboxItem, nameOf: (userId: string) => string, me: string): string {
  const last = item.lastMessage;
  if (!last) return 'Chưa có tin nhắn';
  const sender = last.senderId.toLowerCase() === me.toLowerCase() ? 'Bạn' : nameOf(last.senderId);
  const text = last.body.trim() || (last.hasAttachment ? 'Đã gửi tệp đính kèm' : 'Tin nhắn');
  return `${sender}: ${text}`;
}

/**
 * Cột trái của tab "Dự án & Công việc": chat của các công việc và trao đổi chung của dự án mình tham gia, ghim trước rồi mới nhất trước.
 * Danh sách CUỘN và tự tải thêm khi tới cuối (cả ba tab Tất cả / Chưa đọc / Có @); có ô tìm (không dấu) và lọc theo dự án. Mỗi dòng ghi đủ
 * công việc và dự án, kèm số tin chưa đọc, và mục "Xem chi tiết" trong menu chuột phải mở công việc/dự án ở tab mới. Không có tên gợi nhớ cho trao đổi công việc.
 */
export function WorkInboxList() {
  const { me, work, activeWorkId, setActiveWorkId, workDetail: detail } = useChat();
  const drafts = useDraftTexts(me.userId, 'work');
  const [deleting, setDeleting] = useState<WorkInboxItem | null>(null);
  const [confirmingReadAll, setConfirmingReadAll] = useState(false);
  const [projects, setProjects] = useState<readonly WorkInboxProject[]>([]);
  const { byId } = usePeople();
  const box = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const pager = useWorkInboxGroupPager({ refreshTick: work.refreshTick });
  // Dự án đang bung (id) và số công việc con đang hiện của từng dự án; kênh đang mở luôn được bung.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [shownChildren, setShownChildren] = useState<ReadonlyMap<string, number>>(new Map());
  const allChannels = useMemo(() => flattenGroups(pager.groups), [pager.groups]);
  const activeProject = projectOfChannel(pager.groups, activeWorkId);
  // Mở một kênh (từ danh sách, thông báo, liên kết) thì dự án chứa nó tự bung để thấy đang ở đâu.
  useEffect(() => {
    if (activeProject) setExpanded((current) => (current.has(activeProject) ? current : new Set(current).add(activeProject)));
  }, [activeProject]);
  // Danh sách này phân trang/lọc riêng: báo cho hộp thư biết kênh nào đang hiện để khung chat tra đúng loại kênh khi bấm mở.
  const { remember } = work;
  useEffect(() => remember(allChannels), [allChannels, remember]);
  const nameOf = (userId: string) => byId.get(userId.toLowerCase())?.fullName ?? 'Người dùng';

  // Dự án có trao đổi (ô lọc): tải một lần khi mở tab, và tải lại khi chưa có dự án nào mà hộp thư vừa có dữ liệu.
  useEffect(() => {
    let alive = true;
    void workChatApi
      .inboxProjects()
      .then((list) => alive && setProjects(list))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  // Cuộn gần cuối thì tải trang kế. Quan sát một "mốc" ở đáy danh sách; môi trường không có IntersectionObserver thì tải theo sự kiện cuộn.
  const { hasMore, loadMore } = pager;
  const searching = pager.query.trim() !== '';
  useEffect(() => {
    const root = box.current;
    const mark = sentinel.current;
    if (!root || !mark || !hasMore) return undefined;
    if (typeof IntersectionObserver === 'undefined') {
      const onScroll = () => {
        if (root.scrollHeight - root.scrollTop - root.clientHeight < 160) loadMore();
      };
      root.addEventListener('scroll', onScroll);
      return () => root.removeEventListener('scroll', onScroll);
    }
    const observer = new IntersectionObserver((entries) => entries.some((entry) => entry.isIntersecting) && loadMore(), { root, rootMargin: '0px 0px 240px 0px' });
    observer.observe(mark);
    return () => observer.disconnect();
  }, [hasMore, loadMore, pager.groups.length]);

  const patch = (item: WorkInboxItem, change: PrefsPatch & { readonly hidden?: boolean }) => {
    if (change.hidden) pager.removeItem(item.workItemId);
    else pager.patchItem(item.workItemId, (current) => applyPrefs(current, change));
    void work.setPrefs(item.workItemId, change);
  };

  // "Đánh dấu đã đọc tất cả": MỌI kênh của người dùng (không phụ thuộc trang, bộ lọc hay ô tìm đang xem). Số kênh lấy từ tổng của máy chủ.
  const unreadChannels = work.unread.channels;
  const hasUnread = work.unread.total > 0 || unreadChannels > 0 || work.items.some((item) => item.unread > 0 || item.markedUnread);
  const readAll = async () => {
    for (const item of allChannels) {
      if (item.unread > 0 || item.unreadMentions > 0 || item.markedUnread) {
        pager.patchItem(item.workItemId, (current) => ({ ...current, unread: 0, unreadMentions: 0, markedUnread: false }));
      }
    }
    const count = await work.markAllAsRead();
    if (count > 0) toast.success(`Đã đánh dấu đã đọc ${count} cuộc trò chuyện.`);
  };

  const buildMenu = (item: WorkInboxItem) =>
    conversationMenuItems({
      pinned: Boolean(item.pinnedAt),
      unread: showsUnread({ unread: item.unread, markedUnread: item.markedUnread }),
      muted: isMutedNow(item),
      muteNote: muteNote(item),
      canAddToGroup: false,
      // Công việc con: trong trợ lý mở cửa sổ chi tiết (cùng cơ chế nút ↗); trên web mở trang ở tab mới. Kênh chung: trang dự án.
      detailLabel: item.kind === 'project' ? 'Xem chi tiết dự án' : 'Xem chi tiết công việc',
      onOpenDetail: () => (detail && item.kind !== 'project' ? detail.open(item.workItemId) : window.open(workItemUrl(item), '_blank', 'noopener,noreferrer')),
      canDelete: true,
      onPin: (pinned) => patch(item, { pinned }),
      onMarkUnread: (unread) => {
        if (unread) patch(item, { markedUnread: true });
        else {
          pager.patchItem(item.workItemId, (current) => ({ ...current, unread: 0, unreadMentions: 0, markedUnread: false }));
          void work.markAsRead(item.workItemId);
        }
      },
      onAddToGroup: () => undefined,
      onMute: (mutedUntil) => patch(item, { muted: true, mutedUntil }),
      onUnmute: () => patch(item, { muted: false }),
      onHide: () => patch(item, { hidden: true }),
      onDelete: () => setDeleting(item),
    });

  const isOpen = (group: WorkInboxGroup) => searching || expanded.has(group.projectId);
  const toggle = (projectId: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(projectId)) next.add(projectId);
      return next;
    });
  const readProject = (group: WorkInboxGroup) => {
    for (const channel of channelsOf(group)) {
      if (channel.unread > 0 || channel.unreadMentions > 0 || channel.markedUnread) {
        pager.patchItem(channel.workItemId, (current) => ({ ...current, unread: 0, unreadMentions: 0, markedUnread: false }));
        void work.markAsRead(channel.workItemId);
      }
    }
  };
  /** Menu của DỰ ÁN (chỉ dòng dự án): tuỳ chọn áp lên mọi kênh trong dự án; menu của công việc là `buildMenu`. */
  const buildGroupMenu = (group: WorkInboxGroup): MenuItemSpec[] => {
    const channels = channelsOf(group);
    const pinned = channels.some((channel) => channel.pinnedAt);
    const hasUnreadChannel = group.unread > 0 || group.unreadMentions > 0 || group.markedUnread;
    const items: MenuItemSpec[] = [
      {
        id: 'open-detail',
        label: 'Xem chi tiết dự án',
        onSelect: () => window.open(workItemUrl({ kind: 'project', projectId: group.projectId, workItemId: group.projectId }), '_blank', 'noopener,noreferrer'),
      },
      { id: 'pin', label: pinned ? 'Bỏ ghim dự án' : 'Ghim dự án', onSelect: () => channels.filter((channel) => Boolean(channel.pinnedAt) === pinned).forEach((channel) => patch(channel, { pinned: !pinned })) },
    ];
    if (hasUnreadChannel) items.push({ id: 'read-project', label: 'Đánh dấu đã đọc cả dự án', onSelect: () => readProject(group) });
    items.push(
      group.muted
        ? { id: 'unmute', label: 'Bật thông báo dự án', onSelect: () => channels.filter((channel) => channel.muted).forEach((channel) => patch(channel, { muted: false })) }
        : {
            id: 'mute',
            label: 'Tắt thông báo dự án',
            children: MUTE_CHOICES.map((choice) => ({
              id: `mute-${choice.id}`,
              label: choice.label,
              onSelect: () => channels.filter((channel) => !channel.muted).forEach((channel) => patch(channel, { muted: true, mutedUntil: muteUntil(choice.id) })),
            })),
          },
    );
    return items;
  };

  const renderChannel = (item: WorkInboxItem, nested: boolean) => {
    const active = item.workItemId === activeWorkId;
    const unread = showsUnread({ unread: item.unread, markedUnread: item.markedUnread });
    const muted = isMutedNow(item);
    const draft = active ? undefined : drafts.get(item.workItemId);
    return (
      <ConversationRow
        key={item.channelId}
        rowClassName={[detail && item.kind !== 'project' ? styles.itemRowDetail : '', nested ? styles.workChild : ''].filter(Boolean).join(' ') || undefined}
        trailing={
          // Chỉ trong trợ lý, và chỉ kênh của một công việc (chat chung của dự án không có công việc để xem).
          detail && item.kind !== 'project' ? (
            <button
              type="button"
              className={detail.openIds.has(item.workItemId) ? `${styles.itemDetail} ${styles.itemDetailActive}` : styles.itemDetail}
              aria-label="Xem chi tiết công việc"
              aria-pressed={detail.openIds.has(item.workItemId)}
              title="Xem chi tiết công việc"
              data-work-item-id={item.workItemId}
              onClick={(event) => {
                // Không mở cuộc chat: nút này chỉ mở (hoặc đưa lên) cửa sổ chi tiết của công việc.
                event.stopPropagation();
                detail.open(item.workItemId);
              }}
            >
              <ExternalLink aria-hidden="true" />
            </button>
          ) : undefined
        }
        label={item.kind === 'project' ? 'Trao đổi chung' : `${item.workItemCode} ${item.workItemTitle}`}
        active={active}
        className={[styles.item, active ? styles.itemActive : '', unread ? styles.itemUnread : ''].filter(Boolean).join(' ')}
        onOpen={() => setActiveWorkId(item.workItemId)}
        buildMenu={() => buildMenu(item)}
      >
        <span className={styles.workAvatar} aria-hidden="true">
          {item.kind === 'project' ? <FolderOpen /> : <Briefcase />}
        </span>
        <span className={styles.itemText}>
          <span className={styles.itemTop}>
            <span className={styles.itemName} title={`${workItemLabel(item)}\n${item.projectName}`}>
              {item.kind === 'project' ? 'Trao đổi chung' : workItemLabel(item)}
            </span>
            {draft !== undefined ? (
              <span className={styles.itemDraft}>{DRAFT_LABEL}</span>
            ) : (
              <span className={styles.itemTime}>{shortTime(item.lastMessageAt)}</span>
            )}
          </span>
          <span className={styles.itemTop}>
            <span className={styles.itemSub} title={draft !== undefined ? draftPreviewText(draft) : previewOf(item, nameOf, me.userId)}>
              {draft !== undefined ? draftPreviewText(draft) : previewOf(item, nameOf, me.userId)}
            </span>
            <span className={styles.itemBadges}>
              {item.unreadMentions > 0 ? (
                <span className={styles.mentionBadge} aria-label="Có người nhắc đến bạn">
                  <AtSign aria-hidden="true" />
                </span>
              ) : null}
              {item.pinnedAt ? <Pin className={styles.pinIcon} aria-label="Đã ghim" /> : null}
              {muted ? <BellOff className={styles.mutedIcon} aria-label="Đã tắt thông báo" /> : null}
              {item.unread > 0 ? (
                <span className={muted ? `${styles.unreadBadge} ${styles.unreadBadgeMuted}` : styles.unreadBadge} aria-label={`${item.unread} tin chưa đọc`}>
                  {badge(item.unread)}
                </span>
              ) : item.markedUnread ? (
                <span className={styles.unreadDot} role="img" aria-label="Đã đánh dấu chưa đọc" />
              ) : null}
            </span>
          </span>
        </span>
      </ConversationRow>
    );
  };

  const empty = !pager.loading && pager.total === 0;
  return (
    <aside className={styles.sidebar} aria-label="Trao đổi dự án và công việc">
      <div className={styles.sidebarTools}>
        <ChatSearchBox value={pager.query} onChange={pager.setQuery} placeholder="Tìm công việc hoặc dự án..." label="Tìm công việc hoặc dự án" />
        <button
          type="button"
          className={styles.iconButton}
          aria-label="Đánh dấu đã đọc tất cả"
          title="Đánh dấu đã đọc tất cả"
          disabled={!hasUnread}
          // Nhiều kênh thì hỏi lại cho chắc; chỉ một kênh thì làm luôn.
          onClick={() => (unreadChannels > 1 ? setConfirmingReadAll(true) : void readAll())}
          style={{ width: 36, height: 36 }}
        >
          <CheckCheck aria-hidden="true" />
        </button>
      </div>
      <div className={styles.workFilters}>
        <div className={styles.workFilterTabs} role="group" aria-label="Lọc trao đổi">
          {FILTERS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className={pager.filter === entry.id ? `${styles.workFilterTab} ${styles.workFilterTabActive}` : styles.workFilterTab}
              aria-pressed={pager.filter === entry.id}
              title={entry.title}
              onClick={() => pager.setFilter(entry.id)}
            >
              {entry.label}
            </button>
          ))}
        </div>
        {projects.length > 1 ? (
          <div className={styles.workProjectFilter}>
            <SearchableSelect
              options={projects.map((project) => ({ value: project.id, label: `${project.code} · ${project.name}` }))}
              value={pager.projectId}
              placeholder="Tất cả dự án"
              searchPlaceholder="Tìm dự án..."
              emptyText="Không có dự án phù hợp"
              height={32}
              searchInDropdown
              dropdownMinWidth={260}
              onChange={(value) => pager.setProjectId(value)}
            />
          </div>
        ) : null}
      </div>
      <div ref={box} className={styles.workListBox} role="list" aria-busy={pager.fetching || undefined} tabIndex={-1}>
        {pager.loading ? <p className={styles.emptyList}>Đang tải…</p> : null}
        {empty && !pager.filtered ? <p className={styles.emptyList}>Chưa có trao đổi nào ở các dự án và công việc bạn tham gia.</p> : null}
        {empty && pager.filtered ? (
          <p className={styles.emptyList}>
            Không tìm thấy trao đổi phù hợp.{' '}
            <button type="button" className={styles.linkButton} onClick={pager.clearFilters}>
              Xoá bộ lọc
            </button>
          </p>
        ) : null}
        {pager.groups.map((group) => {
          const open = isOpen(group);
          const channels = channelsOf(group);
          const groupUnread = group.unread > 0 || group.markedUnread;
          const preview = groupPreview(group, nameOf, me.userId);
          const shown = shownChildren.get(group.projectId) ?? GROUP_CHILD_STEP;
          const children = open ? visibleChildren(group.items, shown, activeWorkId) : [];
          return (
            <div key={group.projectId} className={styles.workGroup} data-project-id={group.projectId} data-open={open ? 'true' : undefined}>
              <ConversationRow
                label={`${group.projectCode} ${group.projectName}`}
                active={false}
                className={[styles.item, styles.workGroupHead, groupUnread ? styles.itemUnread : ''].filter(Boolean).join(' ')}
                // Bấm dòng dự án: bung danh sách công việc con và mở luôn "Trao đổi chung"; thu lại bằng mũi tên bên phải.
                onOpen={() => {
                  setExpanded((current) => (current.has(group.projectId) ? current : new Set(current).add(group.projectId)));
                  if (group.general) setActiveWorkId(group.general.workItemId);
                }}
                rowClassName={styles.itemRowDetail}
                trailing={
                  <button
                    type="button"
                    className={styles.itemDetail}
                    aria-label={open ? 'Thu gọn dự án' : 'Bung dự án'}
                    aria-expanded={open}
                    title={open ? 'Thu gọn' : 'Bung'}
                    onClick={(event) => {
                      event.stopPropagation();
                      toggle(group.projectId);
                    }}
                  >
                    {open ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
                  </button>
                }
                buildMenu={() => buildGroupMenu(group)}
              >
                <span className={styles.workAvatar} aria-hidden="true">
                  <FolderOpen />
                </span>
                <span className={styles.itemText}>
                  <span className={styles.itemTop}>
                    <span className={styles.itemName} title={`${group.projectCode} · ${group.projectName}`}>
                      {group.projectCode} · {group.projectName}
                    </span>
                    <span className={styles.itemTime}>{shortTime(group.lastMessageAt)}</span>
                  </span>
                  <span className={styles.itemTop}>
                    <span className={styles.itemSub} title={`${group.channelCount} trao đổi · ${preview.from}: ${preview.text}`}>
                      {group.channelCount} trao đổi · {preview.from}: {preview.text}
                    </span>
                    <span className={styles.itemBadges}>
                      {group.unreadMentions > 0 ? (
                        <span className={styles.mentionBadge} aria-label="Có người nhắc đến bạn">
                          <AtSign aria-hidden="true" />
                        </span>
                      ) : null}
                      {group.pinnedAt ? <Pin className={styles.pinIcon} aria-label="Đã ghim" /> : null}
                      {group.muted && group.unread === 0 ? <BellOff className={styles.mutedIcon} aria-label="Đã tắt thông báo" /> : null}
                      {group.unread > 0 ? (
                        <span className={group.muted ? `${styles.unreadBadge} ${styles.unreadBadgeMuted}` : styles.unreadBadge} aria-label={`${group.unread} tin chưa đọc trong dự án`}>
                          {badge(group.unread)}
                        </span>
                      ) : group.markedUnread ? (
                        <span className={styles.unreadDot} role="img" aria-label="Đã đánh dấu chưa đọc" />
                      ) : null}
                    </span>
                  </span>
                </span>
              </ConversationRow>
              {open ? (
                <div className={styles.workGroupBody} role="group" aria-label={`Trao đổi của dự án ${group.projectName}`}>
                  {group.general ? renderChannel(group.general, true) : null}
                  {children.map((item) => renderChannel(item, true))}
                  {children.length < group.items.length ? (
                    <button type="button" className={styles.workGroupMore} onClick={() => setShownChildren((current) => new Map(current).set(group.projectId, shown + GROUP_CHILD_STEP))}>
                      Xem thêm {group.items.length - children.length} công việc
                    </button>
                  ) : null}
                  {channels.length === 0 ? <p className={styles.emptyList}>Chưa có trao đổi.</p> : null}
                </div>
              ) : null}
            </div>
          );
        })}
        <div ref={sentinel} aria-hidden="true" style={{ height: 1, flex: 'none' }} />
        {pager.hasMore || (pager.fetching && !pager.loading) ? <p className={styles.emptyList}>Đang tải thêm…</p> : null}
      </div>
      {confirmingReadAll ? (
        <DeleteConversationDialog
          title="Đánh dấu đã đọc tất cả?"
          name={`${unreadChannels} cuộc trò chuyện`}
          description="Mọi trao đổi chưa đọc của các dự án và công việc bạn tham gia (không phụ thuộc trang, ô tìm hay bộ lọc đang xem), kể cả kênh đã tắt thông báo và kênh bạn đánh dấu chưa đọc, sẽ chuyển sang đã đọc."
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
          name={workItemLabel(deleting)}
          description="Toàn bộ tin nhắn của công việc này sẽ bị xoá khỏi hộp thư của bạn và công việc biến khỏi danh sách. Những người khác vẫn thấy đủ trao đổi; công việc và dự án không bị ảnh hưởng. Hành động này không hoàn tác được."
          onConfirm={async () => {
            await work.deleteConversation(deleting.workItemId);
            pager.removeItem(deleting.workItemId);
          }}
          onClose={() => setDeleting(null)}
        />
      ) : null}
    </aside>
  );
}
