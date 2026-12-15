'use client';

import type { CalendarPendingItem } from '@enterprise-platform/contracts-calendar';
import { Plus } from 'lucide-react';
import type { DisplayItem } from './calendar-layout';
import { Dialog } from './dialog';
import { dayTitle } from './date-utils';
import { PendingRow } from './pending-panel';
import { itemTarget, itemTimeLabel, itemTitle, safeColor, sourceLabel, subjectLabel } from './item-view';
import styles from './calendar-views.module.css';
import ui from './calendar-ui.module.css';
import pendingStyles from './pending-panel.module.css';

/** Danh sách mọi mục của một ngày (mở từ "+ N lịch khác" hoặc bấm số ngày). Chỉ xem nên bấm ra ngoài là đóng. */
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
  return (
    <Dialog
      title={dayTitle(day)}
      subtitle={[items.length > 0 ? `${items.length} lịch` : pending.length > 0 ? '' : 'Chưa có lịch nào', pending.length > 0 ? `${pending.length} chờ duyệt` : ''].filter(Boolean).join(', ')}
      size="sm"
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
      {items.length > 0 && pending.length > 0 ? <h3 className={pendingStyles.daySectionTitle}>Đã duyệt ({items.length})</h3> : null}
      <ul className={styles.agendaList}>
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
      {pending.length > 0 ? (
        <section className={pendingStyles.daySection} aria-label="Đơn chờ duyệt trong ngày">
          <h3 className={pendingStyles.daySectionTitle}>Chờ duyệt ({pending.length})</h3>
          <ul className={pendingStyles.list}>
            {pending.map((item) => (
              <li key={item.key}>
                <PendingRow item={item} onOpen={(href) => onOpenPending?.(href)} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </Dialog>
  );
}
