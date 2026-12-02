'use client';

import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { AtSign, BellOff, Briefcase, CheckCheck, ChevronLeft, ChevronRight, FolderOpen, Pin, Search } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { shortTime } from './chat-model';
import { useChat } from './chat-context';
import styles from './chat.module.scss';
import { AliasDialog } from './alias-dialog';
import { DeleteConversationDialog } from './conversation-dialogs';
import { applyPrefs, conversationMenuItems, isMutedNow, muteNote, showsUnread, type PrefsPatch } from './conversation-prefs';
import { ConversationRow } from './conversation-row';
import { usePeople } from './people-directory';
import { workChatApi } from './work-chat-api';
import { pageSizeFor, useWorkInboxPager, WORK_FALLBACK_PAGE_SIZE } from './work-inbox-pager';
import { workItemLabel, type WorkInboxFilter, type WorkInboxItem, type WorkInboxProject } from './work-chat-types';

const FILTERS: readonly { readonly id: WorkInboxFilter; readonly label: string; readonly title: string }[] = [
  { id: 'all', label: 'Tất cả', title: 'Mọi trao đổi' },
  { id: 'unread', label: 'Chưa đọc', title: 'Chỉ trao đổi còn tin chưa đọc hoặc bạn đã đánh dấu chưa đọc' },
  { id: 'mentions', label: 'Có @', title: 'Chỉ trao đổi có người nhắc đến bạn mà bạn chưa đọc' },
];

/**
 * Số dòng vừa khít vùng danh sách: đo chiều cao khung (ResizeObserver) rồi chia cho chiều cao dòng cố định, nên mỗi trang là đúng
 * chừng đó dòng và không cần thanh cuộn. Chưa đo được (null) thì danh sách chưa tải; môi trường không có ResizeObserver dùng cỡ tạm.
 */
function useBoxPageSize(box: { readonly current: HTMLElement | null }): number | null {
  const [size, setSize] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return undefined;
    const measure = () => {
      const height = element.clientHeight;
      if (height > 0) setSize(pageSizeFor(height));
      else if (typeof ResizeObserver === 'undefined') setSize(WORK_FALLBACK_PAGE_SIZE);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [box]);
  return size;
}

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
 * Danh sách PHÂN TRANG theo chiều cao khung (mỗi trang vừa khít, không có thanh cuộn), thanh phân trang ghim ở đáy cột; có ô tìm (không dấu),
 * lọc nhanh Tất cả / Chưa đọc / Có @ và lọc theo dự án. Mỗi dòng ghi đủ công việc và dự án, kèm số tin chưa đọc.
 */
export function WorkInboxList() {
  const { me, work, activeWorkId, setActiveWorkId } = useChat();
  const [deleting, setDeleting] = useState<WorkInboxItem | null>(null);
  const [renaming, setRenaming] = useState<WorkInboxItem | null>(null);
  const [confirmingReadAll, setConfirmingReadAll] = useState(false);
  const [projects, setProjects] = useState<readonly WorkInboxProject[]>([]);
  const { byId } = usePeople();
  const box = useRef<HTMLDivElement>(null);
  const pageSize = useBoxPageSize(box);
  const pager = useWorkInboxPager({ pageSize, refreshTick: work.refreshTick });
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
      onRename: () => setRenaming(item),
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

  const onPagerKey = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'ArrowLeft' && pager.page > 1) {
      event.preventDefault();
      pager.goTo(pager.page - 1);
    } else if (event.key === 'ArrowRight' && pager.page < pager.pageCount) {
      event.preventDefault();
      pager.goTo(pager.page + 1);
    }
  };

  const empty = !pager.loading && pager.total === 0;
  return (
    <aside className={styles.sidebar} aria-label="Trao đổi dự án và công việc">
      <div className={styles.sidebarTools}>
        <label className={styles.search}>
          <Search aria-hidden="true" />
          <input
            value={pager.query}
            onChange={(event) => pager.setQuery(event.target.value)}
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
      <div ref={box} className={styles.workListBox} role="list" aria-busy={pager.fetching || undefined}>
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
          return (
            <ConversationRow
              key={item.channelId}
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
                  <span
                    className={styles.itemName}
                    title={item.alias ? `${item.alias}\n${workItemLabel(item)}\n${item.projectName}` : `${workItemLabel(item)}\n${item.projectName}`}
                  >
                    {item.alias || workItemLabel(item)}
                  </span>
                  <span className={styles.itemTime}>{shortTime(item.lastMessageAt)}</span>
                </span>
                <span className={styles.itemTop}>
                  {/* Có tên gợi nhớ thì tên công việc thật xuống dòng phụ, kèm dự án. */}
                  <span className={styles.itemSub} title={item.alias ? `${workItemLabel(item)} · ${item.projectName}` : item.projectName}>
                    {item.alias ? `${workItemLabel(item)} · ${item.projectName}` : item.projectName}
                  </span>
                </span>
                <span className={styles.itemTop}>
                  <span className={styles.itemSub}>{previewOf(item, nameOf, me.userId)}</span>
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
      </div>
      <nav className={styles.workPager} aria-label="Phân trang trao đổi" onKeyDown={onPagerKey}>
        <button
          type="button"
          className={styles.workPagerButton}
          disabled={pager.page <= 1}
          aria-label="Trang trước"
          title="Trang trước (←)"
          onClick={() => pager.goTo(pager.page - 1)}
        >
          <ChevronLeft aria-hidden="true" />
        </button>
        <span className={styles.workPagerInfo} aria-live="polite">
          {pager.loading ? '' : pager.total === 0 ? 'Không có kênh nào' : `Trang ${pager.page}/${pager.pageCount} · ${pager.total} kênh`}
        </span>
        <button
          type="button"
          className={styles.workPagerButton}
          disabled={pager.page >= pager.pageCount}
          aria-label="Trang sau"
          title="Trang sau (→)"
          onClick={() => pager.goTo(pager.page + 1)}
        >
          <ChevronRight aria-hidden="true" />
        </button>
      </nav>
      {renaming ? (
        <AliasDialog
          realName={workItemLabel(renaming)}
          initial={renaming.alias ?? ''}
          maxLength={100}
          description="Chỉ mình bạn thấy tên này trong hộp thư công việc. Tên và mã công việc thật không thay đổi."
          onSave={async (alias) => {
            await work.setAlias(renaming.workItemId, alias);
            pager.patchItem(renaming.workItemId, (current) => ({ ...current, alias }));
          }}
          onClose={() => setRenaming(null)}
        />
      ) : null}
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
