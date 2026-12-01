'use client';

import type { ProcedureHistoryPage, ProcedureInstance } from '@enterprise-platform/contracts-procedure-engine';
import { formatDate } from '@enterprise-platform/shared-ui';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { instanceStatusLabel } from './workspace-board-options';
import styles from './workspace-board.module.scss';

/** Số dòng mỗi trang của phần lịch sử 1Office; trang do server cắt (`GET /v1/history`). */
export const HISTORY_PAGE_SIZE = 20;

/** Người mở hồ sơ trên 1Office: mục "start" của nhật ký. */
function initiatorName(instance: ProcedureInstance): string {
  return instance.activity.find((entry) => entry.action === 'start')?.actorName ?? '';
}

/**
 * Hồ sơ lịch sử chuyển từ 1Office ở các tab Hoàn thành / Đã huỷ / Tất cả. Server lọc theo người xem và cắt trang,
 * nên danh sách hồ sơ của máy chạy quy trình (`/workspace`) không phải mang hàng nghìn hồ sơ cũ. Bấm một dòng mở cùng
 * khung chi tiết, chỉ đọc.
 */
export function HistorySection({
  page,
  loading,
  error,
  offset,
  onOffset,
  onOpen,
  openId,
}: {
  page?: ProcedureHistoryPage;
  loading: boolean;
  error?: string;
  offset: number;
  onOffset: (offset: number) => void;
  onOpen: (instance: ProcedureInstance) => void;
  openId?: string;
}) {
  const total = page?.total ?? 0;
  if (!error && !loading && total === 0) return null;
  const limit = page?.limit ?? HISTORY_PAGE_SIZE;
  const from = total === 0 ? 0 : offset + 1;
  const to = Math.min(offset + limit, total);
  return (
    <section className={styles.historySection} aria-label="Lịch sử 1Office" aria-busy={loading}>
      <div className={styles.listHead}>
        <span>
          <strong>{total}</strong> hồ sơ lịch sử 1Office
        </span>
      </div>
      {error ? <p className={styles.panelHint}>{error}</p> : null}
      {page && page.items.length > 0 ? (
        <table className={styles.masterTable}>
          <thead>
            <tr>
              <th>Mã hồ sơ</th>
              <th>Tiêu đề</th>
              <th>Quy trình</th>
              <th>Người tạo</th>
              <th>Ngày mở</th>
              <th>Trạng thái</th>
            </tr>
          </thead>
          <tbody>
            {page.items.map((instance) => (
              <tr
                key={instance.id}
                onClick={() => onOpen(instance)}
                className={`${styles.masterTableRow} ${instance.id === openId ? styles.masterTableRowActive : ''}`}
              >
                <td className={styles.code}>{instance.code}</td>
                <td className={styles.tdTitle} title={instance.title}>
                  <span className={styles.clamp2}>{instance.title}</span>
                </td>
                <td className={styles.tdMuted} title={instance.definitionName}>
                  {instance.definitionName}
                </td>
                <td className={styles.tdMuted}>{initiatorName(instance)}</td>
                <td className={styles.tdMuted}>{formatDate(instance.startedAt)}</td>
                <td>
                  <span className={`${styles.badge} ${styles[instance.status]}`}>{instanceStatusLabel(instance)}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {total > limit ? (
        <div className={styles.pager}>
          <span className={styles.pagerInfo}>
            {from}–{to} / {total}
          </span>
          <button
            type="button"
            className={styles.pagerBtn}
            aria-label="Trang trước"
            disabled={loading || offset <= 0}
            onClick={() => onOffset(Math.max(0, offset - limit))}
          >
            <ChevronLeft size={15} aria-hidden />
          </button>
          <span className={styles.pagerPage}>
            {Math.floor(offset / limit) + 1}/{Math.max(1, Math.ceil(total / limit))}
          </span>
          <button
            type="button"
            className={styles.pagerBtn}
            aria-label="Trang sau"
            disabled={loading || offset + limit >= total}
            onClick={() => onOffset(offset + limit)}
          >
            <ChevronRight size={15} aria-hidden />
          </button>
        </div>
      ) : null}
    </section>
  );
}
