'use client';

import { AtSign, Briefcase, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { fold, shortTime } from './chat-model';
import { useChat } from './chat-context';
import styles from './chat.module.scss';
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
 * Cột trái của tab "Công việc": các công việc có liên quan tới mình đã có trao đổi, mới nhất trước. Mỗi dòng ghi đủ công việc
 * và dự án (không cần vào dự án để biết tin của việc nào), kèm số tin chưa đọc.
 */
export function WorkInboxList() {
  const { me, work, activeWorkId, setActiveWorkId } = useChat();
  const { byId } = usePeople();
  const [query, setQuery] = useState('');
  const [loadingMore, setLoadingMore] = useState(false);
  const nameOf = (userId: string) => byId.get(userId.toLowerCase())?.fullName ?? 'Người dùng';
  const visible = useMemo(() => {
    const needle = fold(query.trim());
    if (!needle) return work.items;
    return work.items.filter((item) => fold(`${item.workItemCode} ${item.workItemTitle} ${item.projectCode} ${item.projectName}`).includes(needle));
  }, [query, work.items]);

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
          <p className={styles.emptyList}>Chưa có trao đổi nào ở các công việc bạn tham gia hoặc phụ trách.</p>
        ) : null}
        {visible.map((item) => {
          const active = item.workItemId === activeWorkId;
          const unread = item.unread > 0;
          return (
            <button
              key={item.channelId}
              type="button"
              role="listitem"
              aria-current={active ? 'true' : undefined}
              className={[styles.item, active ? styles.itemActive : '', unread ? styles.itemUnread : ''].filter(Boolean).join(' ')}
              onClick={() => setActiveWorkId(item.workItemId)}
            >
              <span className={styles.workAvatar} aria-hidden="true">
                <Briefcase />
              </span>
              <span className={styles.itemText}>
                <span className={styles.itemTop}>
                  <span className={styles.itemName}>{`${item.workItemCode} · ${item.workItemTitle}`}</span>
                  <span className={styles.itemTime}>{shortTime(item.lastMessageAt)}</span>
                </span>
                <span className={styles.itemTop}>
                  <span className={styles.itemSub}>{item.projectName}</span>
                </span>
                <span className={styles.itemTop}>
                  <span className={styles.itemSub}>{previewOf(item, nameOf, me.userId)}</span>
                  <span className={styles.itemBadges}>
                    {item.unreadMentions > 0 ? (
                      <span className={styles.mentionBadge} aria-label="Có người nhắc đến bạn">
                        <AtSign aria-hidden="true" />
                      </span>
                    ) : null}
                    {unread ? (
                      <span className={styles.unreadBadge} aria-label={`${item.unread} tin chưa đọc`}>
                        {badge(item.unread)}
                      </span>
                    ) : null}
                  </span>
                </span>
              </span>
            </button>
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
    </aside>
  );
}
