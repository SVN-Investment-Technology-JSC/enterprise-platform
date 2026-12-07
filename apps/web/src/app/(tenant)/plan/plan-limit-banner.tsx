'use client';

import { openSupportContactDialog } from '@enterprise-platform/shared-ui';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { loadOwnLimits } from './plan-limits-client';
import { planBannerItems, type PlanBannerItem } from './plan-limits-model';
import type { TenantOwnLimitsView } from '@enterprise-platform/contracts-tenancy';

/**
 * Dải cảnh báo nhỏ ở Trang chủ quản trị: hết hạn dùng thử, hoặc có tài nguyên từ 80% / đã hết. Tải một lần sau khi trang
 * hiện (cache ngắn dùng chung với trang Gói & hạn mức); lỗi hoặc không có gì cảnh báo thì không hiện gì, không làm chậm
 * trang chủ và không chặn thao tác.
 */
export function PlanLimitBanner() {
  const [view, setView] = useState<TenantOwnLimitsView | null>(null);

  useEffect(() => {
    let active = true;
    void loadOwnLimits().then((value) => {
      if (active) setView(value);
    });
    return () => {
      active = false;
    };
  }, []);

  const items = view ? planBannerItems(view) : [];
  if (!view || items.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {items.map((item) => (
        <BannerRow key={item.id} item={item} view={view} />
      ))}
    </div>
  );
}

function BannerRow({ item, view }: { item: PlanBannerItem; view: TenantOwnLimitsView }) {
  return (
    <div
      role="status"
      data-testid={`plan-banner-${item.id}`}
      data-severe={item.severe}
      className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-4 py-2 text-[13px] ${item.severe ? 'border-red-200 bg-red-50 text-red-800' : 'border-amber-200 bg-amber-50 text-amber-900'}`}
    >
      <span>{item.text}</span>
      <span className="ml-auto flex items-center gap-3 font-semibold">
        <button
          type="button"
          className="underline underline-offset-2"
          onClick={() =>
            openSupportContactDialog({
              context: item.id === 'trial_expired' ? 'trial_expired' : 'limit',
              message: item.text,
              contact: view.contact,
            })
          }
        >
          Liên hệ quản trị
        </button>
        <Link href="/plan" className="underline underline-offset-2">
          Xem gói & hạn mức
        </Link>
      </span>
    </div>
  );
}
