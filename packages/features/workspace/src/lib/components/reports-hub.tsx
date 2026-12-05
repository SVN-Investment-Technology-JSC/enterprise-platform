'use client';

import type { CustomReportListItem } from '@enterprise-platform/contracts-workspace';
import { useEffect, useState } from 'react';
import * as api from '../workspace-api';
import { CustomReportView } from './custom-report-view';
import styles from './custom-report.module.scss';
import { ReportsView, type ReportsViewProps } from './reports-view';

const STANDARD = '';

/**
 * Màn Báo cáo: báo cáo chuẩn, cộng các báo cáo RIÊNG mà công ty đã bật (xem `contracts-workspace/custom-reports.ts`).
 * Công ty chưa bật báo cáo riêng nào (hoặc không tải được danh sách) thì thấy đúng màn Báo cáo chuẩn như trước, không có dải chọn.
 */
export function ReportsHub(props: ReportsViewProps) {
  const [custom, setCustom] = useState<readonly CustomReportListItem[]>([]);
  const [active, setActive] = useState(STANDARD);

  useEffect(() => {
    let alive = true;
    api
      .loadCustomReports()
      .then((items) => alive && setCustom(items))
      .catch(() => alive && setCustom([]));
    return () => {
      alive = false;
    };
  }, []);

  // Báo cáo đang xem bị tắt/ẩn (cài đặt đổi) thì về báo cáo chuẩn.
  const current = custom.some((item) => item.key === active) ? active : STANDARD;

  if (custom.length === 0) return <ReportsView {...props} />;
  return (
    <div>
      <div className={styles.strip} role="tablist" aria-label="Chọn báo cáo">
        {[{ key: STANDARD, name: 'Báo cáo chuẩn' }, ...custom].map((item) => (
          <button
            key={item.key || 'standard'}
            type="button"
            role="tab"
            aria-selected={current === item.key}
            className={current === item.key ? `${styles.stripButton} ${styles.stripActive}` : styles.stripButton}
            onClick={() => setActive(item.key)}
          >
            {item.name}
          </button>
        ))}
      </div>
      {current === STANDARD ? (
        <ReportsView {...props} />
      ) : (
        <CustomReportView
          key={current}
          reportKey={current}
          filters={custom.find((item) => item.key === current)?.filters ?? []}
          periodLabel={custom.find((item) => item.key === current)?.periodLabel}
          defaultStatus={custom.find((item) => item.key === current)?.defaultStatus}
        />
      )}
    </div>
  );
}
