'use client';

import type { CustomReportListItem } from '@enterprise-platform/contracts-workspace';
import { useEffect, useState } from 'react';
import * as api from '../workspace-api';
import { CustomReportView } from './custom-report-view';
import styles from './custom-report.module.scss';
import { ReportCenter } from './report-center/report-center';
import { ReportsView, type ReportsViewProps } from './reports-view';

const STANDARD = '';
/** Khoá của tab Trung tâm báo cáo (thư viện báo cáo dựng sẵn); mặc định mở tab này. */
const CENTER = '__center__';

/**
 * Màn Báo cáo: **Trung tâm báo cáo** (thư viện báo cáo dựng sẵn theo đối tượng, xem và xuất Excel / PDF), báo cáo chuẩn (màn tổng quan
 * theo kỳ) và các báo cáo RIÊNG mà công ty đã bật (xem `contracts-workspace/custom-reports.ts`).
 */
export function ReportsHub(props: ReportsViewProps) {
  const [custom, setCustom] = useState<readonly CustomReportListItem[]>([]);
  const [active, setActive] = useState(CENTER);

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

  // Báo cáo riêng đang xem bị tắt/ẩn (cài đặt đổi) thì về Trung tâm báo cáo.
  const current = active === CENTER || active === STANDARD || custom.some((item) => item.key === active) ? active : CENTER;

  return (
    <div>
      <div className={styles.strip} role="tablist" aria-label="Chọn báo cáo">
        {[{ key: CENTER, name: 'Trung tâm báo cáo' }, { key: STANDARD, name: 'Báo cáo chuẩn' }, ...custom].map((item) => (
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
      {current === CENTER ? (
        <ReportCenter />
      ) : current === STANDARD ? (
        <ReportsView {...props} />
      ) : (
        <CustomReportView
          key={current}
          reportKey={current}
          canExport={props.canExport}
          filters={custom.find((item) => item.key === current)?.filters ?? []}
          periodLabel={custom.find((item) => item.key === current)?.periodLabel}
          defaultStatus={custom.find((item) => item.key === current)?.defaultStatus}
        />
      )}
    </div>
  );
}
