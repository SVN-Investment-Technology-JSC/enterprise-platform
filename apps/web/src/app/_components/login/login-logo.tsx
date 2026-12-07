'use client';

import { useBrandSlot } from '@enterprise-platform/shared-ui';
import { useState } from 'react';

/** Logo trang đăng nhập: slot thương hiệu `brand.logo` nếu đã cấu hình, không thì logo mặc định của hệ thống (`/brand-logo.svg`). */
export function LoginLogo({ className, size }: { readonly className?: string; readonly size: number }) {
  const { item, hasCustom } = useBrandSlot('brand.logo');
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const key = item ? `${item.iconId}@${item.version}` : null;
  const custom = hasCustom && item && key && failedKey !== key ? `/api/platform/v1/brand/slots/brand.logo/svg?icon=${encodeURIComponent(item.iconId)}&v=${item.version}` : null;
  // eslint-disable-next-line @next/next/no-img-element
  return <img className={className} src={custom ?? '/brand-logo.svg'} alt="" width={size} height={size} onError={() => key && custom && setFailedKey(key)} />;
}
