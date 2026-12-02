'use client';

import type { ProcedureHistoryPage, ProcedureInstance } from '@enterprise-platform/contracts-procedure-engine';
import { formatDate } from '@enterprise-platform/shared-ui';
import { Avatar, CasePager } from './case-table/case-table';
import tableStyles from './case-table/case-table.module.scss';
import { instanceStatusLabel } from './workspace-board-options';
import styles from './workspace-board.module.scss';

/** Cỡ trang mặc định của phần lịch sử 1Office; trang do server cắt (`GET /v1/history`). */
export const HISTORY_PAGE_SIZE = 20;

/** Các cỡ trang chọn được: lịch sử có hàng nghìn hồ sơ nên cho chọn cỡ lớn để lướt nhanh. */
export const HISTORY_PAGE_SIZE_OPTIONS = [20, 50, 100].map((size) => ({ value: String(size), label: `${size} / trang` }));

/** Người mở hồ sơ trên 1Office: mục "start" của nhật ký. */
function initiatorName(instance: ProcedureInstance): string {
  return instance.activity.find((entry) => entry.action === 'start')?.actorName ?? '';
}

/**
 * Hồ sơ lịch sử chuyển từ 1Office ở các tab Hoàn thành / Đã huỷ / Tất cả. Server lọc theo người xem và cắt trang,
 * nên danh sách hồ sơ của máy chạy quy trình (`/workspace`) không phải mang hàng nghìn hồ sơ cũ. Bấm một dòng mở cùng
 * khung chi tiết, chỉ đọc. Bảng dùng cùng kiểu với bảng hồ sơ phía trên; phân trang có số trang, nhảy tới trang và
 * chọn cỡ trang. Trang cũ vẫn hiện (mờ đi) trong lúc nạp trang mới để bảng không nháy.
 */
export function HistorySection({
  page,
  loading,
  error,
  offset,
  onOffset,
  pageSize = HISTORY_PAGE_SIZE,
  onPageSize,
  onOpen,
  openId,
}: {
  page?: ProcedureHistoryPage;
  loading: boolean;
  error?: string;
  offset: number;
  onOffset: (offset: number) => void;
  pageSize?: number;
  onPageSize?: (size: number) => void;
  onOpen: (instance: ProcedureInstance) => void;
  openId?: string;
}) {
  const total = page?.total ?? 0;
  if (!error && !loading && total === 0) return null;
  const limit = page?.limit ?? pageSize;
  const pageCount = Math.max(1, Math.ceil(total / limit));
  const current = Math.min(pageCount, Math.floor(offset / limit) + 1);
  const from = total === 0 ? 0 : offset + 1;
  const to = Math.min(offset + limit, total);
  return (
    <section className={styles.historySection} aria-label="Lịch sử 1Office" aria-busy={loading}>
      <div className={tableStyles.historyHead}>
        <span>
          <strong>{total.toLocaleString('vi-VN')}</strong> hồ sơ lịch sử 1Office
        </span>
      </div>
      {error ? <p className={styles.panelHint}>{error}</p> : null}
      {page && page.items.length > 0 ? (
        <div className={`${tableStyles.tableWrap} ${loading ? tableStyles.historyBusy : ''}`}>
          <table className={`${tableStyles.table} ${tableStyles.historyTable}`} style={{ minWidth: 860 }}>
            <colgroup>
              <col style={{ width: 104 }} />
              <col />
              <col style={{ width: 230 }} />
              <col style={{ width: 190 }} />
              <col style={{ width: 104 }} />
              <col style={{ width: 112 }} />
            </colgroup>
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
                  className={`${tableStyles.rowOpenable} ${instance.id === openId ? tableStyles.rowOpen : ''}`}
                >
                  <td className={tableStyles.historyCode}>{instance.code}</td>
                  <td className={tableStyles.historyTitle} title={instance.title}>
                    <span>{instance.title}</span>
                  </td>
                  <td className={tableStyles.historyCell} title={instance.definitionName}>
                    {instance.definitionName}
                  </td>
                  <td className={tableStyles.ownerCell}>
                    <Avatar name={initiatorName(instance)} />
                  </td>
                  <td className={tableStyles.historyCell}>{formatDate(instance.startedAt)}</td>
                  <td className={tableStyles.statusCell}>
                    <span className={`${styles.badge} ${styles[instance.status]}`}>{instanceStatusLabel(instance)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {total > 0 ? (
        <CasePager
          numbered
          disabled={loading}
          page={current}
          pageCount={pageCount}
          onPage={(target) => onOffset((target - 1) * limit)}
          range={`${from.toLocaleString('vi-VN')}–${to.toLocaleString('vi-VN')} / ${total.toLocaleString('vi-VN')} hồ sơ`}
          pageSize={pageSize}
          pageSizeOptions={HISTORY_PAGE_SIZE_OPTIONS}
          onPageSize={onPageSize ? (value) => onPageSize(Number(value)) : undefined}
        />
      ) : null}
    </section>
  );
}
