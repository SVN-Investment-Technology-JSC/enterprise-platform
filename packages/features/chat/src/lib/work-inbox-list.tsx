'use client';

import { AtSign, BellOff, Briefcase, Pin, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { fold, shortTime } from './chat-model';
import { useChat } from './chat-context';
import styles from './chat.module.scss';
import { AliasDialog } from './alias-dialog';
import { DeleteConversationDialog } from './conversation-dialogs';
import { comparePinned, conversationMenuItems, isMutedNow, muteNote, showsUnread } from './conversation-prefs';
import { ConversationRow } from './conversation-row';
import { usePeople } from './people-directory';
import type { WorkInboxItem } from './work-chat-types';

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
 * Cột trái của tab "Công việc": các công việc thuộc dự án mình tham gia đã có trao đổi, mới nhất trước. Mỗi dòng ghi đủ công việc
 * và dự án (không cần vào dự án để biết tin của việc nào), kèm số tin chưa đọc.
 */
export function WorkInboxList() {
  const { me, work, activeWorkId, setActiveWorkId } = useChat();
  const [deleting, setDeleting] = useState<WorkInboxItem | null>(null);
  const [renaming, setRenaming] = useState<WorkInboxItem | null>(null);
  const { byId } = usePeople();
  const [query, setQuery] = useState('');
  const [loadingMore, setLoadingMore] = useState(false);
  const nameOf = (userId: string) => byId.get(userId.toLowerCase())?.fullName ?? 'Người dùng';
  const visible = useMemo(() => {
    const needle = fold(query.trim());
    // Ghim đứng trên (sắp xếp ổn định: các dòng cùng nhóm ghim giữ thứ tự mới nhất trước của máy chủ).
    const pinnedFirst = [...work.items].sort(comparePinned);
    if (!needle) return pinnedFirst;
    return pinnedFirst.filter((item) =>
      fold(`${item.alias ?? ''} ${item.workItemCode} ${item.workItemTitle} ${item.projectCode} ${item.projectName}`).includes(needle),
    );
  }, [query, work.items]);

  const buildMenu = (item: WorkInboxItem) =>
    conversationMenuItems({
      pinned: Boolean(item.pinnedAt),
      unread: showsUnread({ unread: item.unread, markedUnread: item.markedUnread }),
      muted: isMutedNow(item),
      muteNote: muteNote(item),
      canAddToGroup: false,
      onRename: () => setRenaming(item),
      canDelete: true,
      onPin: (pinned) => void work.setPrefs(item.workItemId, { pinned }),
      onMarkUnread: (unread) => void (unread ? work.setPrefs(item.workItemId, { markedUnread: true }) : work.markAsRead(item.workItemId)),
      onAddToGroup: () => undefined,
      onMute: (mutedUntil) => void work.setPrefs(item.workItemId, { muted: true, mutedUntil }),
      onUnmute: () => void work.setPrefs(item.workItemId, { muted: false }),
      onHide: () => void work.setPrefs(item.workItemId, { hidden: true }),
      onDelete: () => setDeleting(item),
    });

  return (
    <aside className={styles.sidebar} aria-label="Trao đổi công việc">
      <div className={styles.sidebarTools}>
        <label className={styles.search}>
          <Search aria-hidden="true" />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Tìm công việc hoặc dự án..." aria-label="Tìm công việc hoặc dự án" />
        </label>
      </div>
      <div className={styles.list} role="list">
        {!work.loaded ? <p className={styles.emptyList}>Đang tải…</p> : null}
        {work.loaded && work.items.length === 0 ? (
          <p className={styles.emptyList}>Chưa có trao đổi nào ở các công việc trong dự án bạn tham gia.</p>
        ) : null}
        {visible.map((item) => {
          const active = item.workItemId === activeWorkId;
          const unread = showsUnread({ unread: item.unread, markedUnread: item.markedUnread });
          const muted = isMutedNow(item);
          return (
            <ConversationRow
              key={item.channelId}
              label={`${item.workItemCode} ${item.workItemTitle}`}
              active={active}
              className={[styles.item, active ? styles.itemActive : '', unread ? styles.itemUnread : ''].filter(Boolean).join(' ')}
              onOpen={() => setActiveWorkId(item.workItemId)}
              buildMenu={() => buildMenu(item)}
            >
              <span className={styles.workAvatar} aria-hidden="true">
                <Briefcase />
              </span>
              <span className={styles.itemText}>
                <span className={styles.itemTop}>
                  <span
                    className={styles.itemName}
                    title={item.alias ? `${item.alias}\n${item.workItemCode} · ${item.workItemTitle}\n${item.projectName}` : `${item.workItemCode} · ${item.workItemTitle}\n${item.projectName}`}
                  >
                    {item.alias || `${item.workItemCode} · ${item.workItemTitle}`}
                  </span>
                  <span className={styles.itemTime}>{shortTime(item.lastMessageAt)}</span>
                </span>
                <span className={styles.itemTop}>
                  {/* Có tên gợi nhớ thì tên công việc thật xuống dòng phụ, kèm dự án. */}
                  <span className={styles.itemSub} title={item.alias ? `${item.workItemCode} · ${item.workItemTitle} · ${item.projectName}` : item.projectName}>
                    {item.alias ? `${item.workItemCode} · ${item.workItemTitle} · ${item.projectName}` : item.projectName}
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
        {work.hasMore && !query.trim() ? (
          <button
            type="button"
            className={styles.linkButton}
            disabled={loadingMore}
            onClick={() => {
              setLoadingMore(true);
              void work.loadMore().finally(() => setLoadingMore(false));
            }}
          >
            {loadingMore ? 'Đang tải…' : 'Xem thêm'}
          </button>
        ) : null}
        {work.loaded && work.items.length > 0 && visible.length === 0 ? <p className={styles.emptyList}>Không tìm thấy công việc phù hợp.</p> : null}
      </div>
      {renaming ? (
        <AliasDialog
          realName={`${renaming.workItemCode} · ${renaming.workItemTitle}`}
          initial={renaming.alias ?? ''}
          maxLength={100}
          description="Chỉ mình bạn thấy tên này trong hộp thư công việc. Tên và mã công việc thật không thay đổi."
          onSave={(alias) => work.setAlias(renaming.workItemId, alias)}
          onClose={() => setRenaming(null)}
        />
      ) : null}
      {deleting ? (
        <DeleteConversationDialog
          name={`${deleting.workItemCode} · ${deleting.workItemTitle}`}
          description="Toàn bộ tin nhắn của công việc này sẽ bị xoá khỏi hộp thư của bạn và công việc biến khỏi danh sách. Những người khác vẫn thấy đủ trao đổi; công việc và dự án không bị ảnh hưởng. Hành động này không hoàn tác được."
          onConfirm={() => work.deleteConversation(deleting.workItemId)}
          onClose={() => setDeleting(null)}
        />
      ) : null}
    </aside>
  );
}
