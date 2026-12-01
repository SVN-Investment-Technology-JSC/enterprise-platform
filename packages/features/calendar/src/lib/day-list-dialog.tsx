'use client';

import { Plus } from 'lucide-react';
import type { DisplayItem } from './calendar-layout';
import { Dialog } from './dialog';
import { dayTitle } from './date-utils';
import { itemTarget, itemTimeLabel, itemTitle, safeColor, sourceLabel, subjectLabel } from './item-view';
import styles from './calendar-views.module.css';
import ui from './calendar-ui.module.css';

/** Danh sách mọi mục của một ngày (mở từ "+ N lịch khác" hoặc bấm số ngày). Chỉ xem nên bấm ra ngoài là đóng. */
export function DayListDialog({
  day,
  items,
  showSubject,
  canCreate,
  onOpenItem,
  onCreate,
  onClose,
}: {
  readonly day: Date;
  readonly items: readonly DisplayItem[];
  readonly showSubject: boolean;
  readonly canCreate: boolean;
  readonly onOpenItem: (item: DisplayItem) => void;
  readonly onCreate: () => void;
  readonly onClose: () => void;
}) {
  return (
    <Dialog
      title={dayTitle(day)}
      subtitle={items.length > 0 ? `${items.length} lịch` : 'Chưa có lịch nào'}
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
    </Dialog>
  );
}
