'use client';

import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { AtSign, BellOff, Briefcase, CheckCheck, ExternalLink, FolderOpen, Pin, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { shortTime } from './chat-model';
import { useChat } from './chat-context';
import styles from './chat.module.scss';
import { DeleteConversationDialog } from './conversation-dialogs';
import { applyPrefs, conversationMenuItems, isMutedNow, muteNote, showsUnread, type PrefsPatch } from './conversation-prefs';
import { DRAFT_LABEL, draftPreviewText } from './chat-draft';
import { useDraftTexts } from './chat-draft-react';
import { ConversationRow } from './conversation-row';
import { usePeople } from './people-directory';
import { workChatApi } from './work-chat-api';
import { useWorkInboxPager } from './work-inbox-pager';
import { workItemLabel, workItemUrl, type WorkInboxFilter, type WorkInboxItem, type WorkInboxProject } from './work-chat-types';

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
  const pager = useWorkInboxPager({ refreshTick: work.refreshTick });
  // Danh sách này phân trang/lọc riêng: báo cho hộp thư biết kênh nào đang hiện để khung chat tra đúng loại kênh khi bấm mở.
  const { remember } = work;
  useEffect(() => remember(pager.items), [pager.items, remember]);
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
  }, [hasMore, loadMore, pager.items.length]);

  const patch = (item: WorkInboxItem, change: PrefsPatch & { readonly hidden?: boolean }) => {
    if (change.hidden) pager.removeItem(item.workItemId);
    else pager.patchItem(item.workItemId, (current) => applyPrefs(current, change));
    void work.setPrefs(item.workItemId, change);
  };

  // "Đánh dấu đã đọc tất cả": MỌI kênh của người dùng (không phụ thuộc trang, bộ lọc hay ô tìm đang xem). Số kênh lấy từ tổng của máy chủ.
  const unreadChannels = work.unread.channels;
  const hasUnread = work.unread.total > 0 || unreadChannels > 0 || work.items.some((item) => item.unread > 0 || item.markedUnread);
  const readAll = async () => {
    for (const item of pager.items) {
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
      onOpenDetail: () => window.open(workItemUrl(item), '_blank', 'noopener,noreferrer'),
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

  const empty = !pager.loading && pager.total === 0;
  return (
    <aside className={styles.sidebar} aria-label="Trao đổi dự án và công việc">
      <div className={styles.sidebarTools}>
        <label className={styles.search} data-chat-search="">
          <Search aria-hidden="true" />
          <input
            value={pager.query}
            onChange={(event) => pager.setQuery(event.target.value)}
            onKeyDown={(event) => {
              // Esc xoá ô tìm (cùng quy ước với ô tìm của trợ lý máy tính); ô trống thì để Esc đi tiếp.
              if (event.key === 'Escape' && pager.query) {
                event.preventDefault();
                event.stopPropagation();
                pager.setQuery('');
              }
            }}
            placeholder="Tìm công việc hoặc dự án..."
            aria-label="Tìm công việc hoặc dự án"
          />
        </label>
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
        {pager.items.map((item) => {
          const active = item.workItemId === activeWorkId;
          const unread = showsUnread({ unread: item.unread, markedUnread: item.markedUnread });
          const muted = isMutedNow(item);
          const draft = active ? undefined : drafts.get(item.workItemId);
          return (
            <ConversationRow
              key={item.channelId}
              rowClassName={detail && item.kind !== 'project' ? styles.itemRowDetail : undefined}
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
              label={item.kind === 'project' ? workItemLabel(item) : `${item.workItemCode} ${item.workItemTitle}`}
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
                    {workItemLabel(item)}
                  </span>
                  {draft !== undefined ? (
                    <span className={styles.itemDraft}>{DRAFT_LABEL}</span>
                  ) : (
                    <span className={styles.itemTime}>{shortTime(item.lastMessageAt)}</span>
                  )}
                </span>
                <span className={styles.itemTop}>
                  <span className={styles.itemSub} title={item.projectName}>
                    {item.projectName}
                  </span>
                </span>
                <span className={styles.itemTop}>
                  <span className={styles.itemSub}>{draft !== undefined ? draftPreviewText(draft) : previewOf(item, nameOf, me.userId)}</span>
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
