'use client';

import type { CalendarPendingItem } from '@enterprise-platform/contracts-calendar';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import type { DisplayItem } from './calendar-layout';
import { Dialog } from './dialog';
import { dayTitle } from './date-utils';
import { itemTarget, itemTimeLabel, itemTitle, safeColor, sourceLabel, subjectLabel } from './item-view';
import { PendingAgendaRow } from './pending-panel';
import styles from './calendar-views.module.css';
import ui from './calendar-ui.module.css';
import pendingStyles from './pending-panel.module.css';

/**
 * Danh sách mọi mục của một ngày (mở từ "+ N lịch khác" hoặc bấm số ngày). Chỉ xem nên bấm ra ngoài là đóng.
 * Ngày có đơn chờ duyệt: hộp rộng, hai cột song song cùng dòng (trái "Đã duyệt", phải "Chờ duyệt"), mỗi cột tự cuộn; hộp hẹp
 * thì thành hai tab. Chỉ một loại thì hộp một cột như cũ.
 */
export function DayListDialog({
  day,
  items,
  pending = [],
  showSubject,
  canCreate,
  onOpenItem,
  onOpenPending,
  onCreate,
  onClose,
}: {
  readonly day: Date;
  readonly items: readonly DisplayItem[];
  /** Đơn nghỉ/công tác CHƯA duyệt có giao với ngày này (lấy từ dữ liệu cột Chờ duyệt đã tải, không gọi thêm API). */
  readonly pending?: readonly CalendarPendingItem[];
  readonly showSubject: boolean;
  readonly canCreate: boolean;
  readonly onOpenItem: (item: DisplayItem) => void;
  readonly onOpenPending?: (href: string) => void;
  readonly onCreate: () => void;
  readonly onClose: () => void;
}) {
  const both = items.length > 0 && pending.length > 0;
  // Hẹp: tab đang chọn. Mặc định "Đã duyệt"; ngày chỉ có đơn chờ thì không có hai cột nên không dùng đến.
  const [tab, setTab] = useState<'approved' | 'pending'>('approved');

  const approvedList = (
    <ul className={`${styles.agendaList} ${styles.agendaListCompact}`}>
      {items.map((item) => {
        const interactive = itemTarget(item) !== null;
        const subject = showSubject ? subjectLabel(item) : '';
        return (
          <li key={item.key}>
            <button type="button" className={styles.agendaRow} aria-disabled={!interactive} onClick={() => interactive && onOpenItem(item)}>
              <span className={styles.agendaBar} style={{ background: safeColor(item.color) }} aria-hidden />
              <span className={styles.agendaTime}>{itemTimeLabel(item)}</span>
              <span className={styles.agendaMain}>
                <strong>{itemTitle(item)}</strong>
                <span className={styles.agendaMeta}>{[sourceLabel(item), item.roomName, subject].filter(Boolean).join(' - ')}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
  const pendingList = (
    <ul className={`${styles.agendaList} ${styles.agendaListCompact}`}>
      {pending.map((item) => (
        <li key={item.key}>
          <PendingAgendaRow item={item} onOpen={(href) => onOpenPending?.(href)} />
        </li>
      ))}
    </ul>
  );

  return (
    <Dialog
      title={dayTitle(day)}
      subtitle={[items.length > 0 ? `${items.length} lịch` : pending.length > 0 ? '' : 'Chưa có lịch nào', pending.length > 0 ? `${pending.length} chờ duyệt` : ''].filter(Boolean).join(', ')}
      size={both ? 'xl' : 'sm'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className={ui.btnGhost} onClick={onClose}>
            Đóng
          </button>
          {canCreate ? (
            <button type="button" className={ui.btnPrimary} onClick={onCreate}>
              <Plus size={16} aria-hidden /> Tạo lịch
            </button>
          ) : null}
        </>
      }
    >
      {both ? (
        <div className={pendingStyles.dayHost}>
          <div className={pendingStyles.dayCols}>
            <div className={pendingStyles.dayCol}>
              <button type="button" className={pendingStyles.dayColHead} aria-pressed={tab === 'approved'} onClick={() => setTab('approved')}>
                Đã duyệt ({items.length})
              </button>
              <div className={pendingStyles.dayColList} data-active={tab === 'approved' ? 'true' : 'false'}>
                {approvedList}
              </div>
            </div>
            <div className={pendingStyles.dayCol}>
              <button type="button" className={`${pendingStyles.dayColHead} ${pendingStyles.dayColHeadPending}`} aria-pressed={tab === 'pending'} onClick={() => setTab('pending')}>
                Chờ duyệt ({pending.length})
              </button>
              <section className={pendingStyles.dayColList} data-active={tab === 'pending' ? 'true' : 'false'} aria-label="Đơn chờ duyệt trong ngày">
                {pendingList}
              </section>
            </div>
          </div>
        </div>
      ) : pending.length > 0 ? (
        <section aria-label="Đơn chờ duyệt trong ngày">
          <h3 className={pendingStyles.daySectionTitle}>Chờ duyệt ({pending.length})</h3>
          {pendingList}
        </section>
      ) : (
        approvedList
      )}
    </Dialog>
  );
}
