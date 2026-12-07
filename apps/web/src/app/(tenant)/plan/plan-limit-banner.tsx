'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { loadOwnLimits } from './plan-limits-client';
import { alertSummary, planAlerts } from './plan-limits-model';

/**
 * Dải cảnh báo nhỏ ở Trang chủ quản trị khi có tài nguyên từ 80% hoặc đã hết. Tải một lần sau khi trang hiện (cache ngắn
 * dùng chung với trang Gói & hạn mức); lỗi hoặc không có gì cảnh báo thì không hiện gì, không làm chậm trang chủ.
 */
export function PlanLimitBanner() {
  const [summary, setSummary] = useState<ReturnType<typeof alertSummary>>(null);

  useEffect(() => {
    let active = true;
    void loadOwnLimits().then((view) => {
      if (active && view) setSummary(alertSummary(planAlerts(view)));
    });
    return () => {
      active = false;
    };
  }, []);

  if (!summary) return null;
  return (
    <div
      role="status"
      data-testid="plan-limit-banner"
      data-severe={summary.severe}
      className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-4 py-2 text-[13px] ${summary.severe ? 'border-red-200 bg-red-50 text-red-800' : 'border-amber-200 bg-amber-50 text-amber-900'}`}
    >
      <span>{summary.text}</span>
      <Link href="/plan" className="ml-auto font-semibold underline underline-offset-2">
        Xem gói & hạn mức
      </Link>
    </div>
  );
}
