'use client';

/**
 * Phiếu lập bên Testinghub chưa thành báo giá (đang chờ hoặc lỗi, ví dụ mã dịch vụ chưa có ở Kho): khung báo trên trang
 * Báo giá cho người lập báo giá. Không có phiếu nào thì không hiện.
 */
import type { QuoteExternalInboundItem } from '@enterprise-platform/contracts-crm';
import { formatDateTime } from '@enterprise-platform/shared-ui';
import { useEffect, useState } from 'react';
import { loadTestinghubInbound } from '../crm-api';
import { Callout } from '../ui';
import local from './quote-workspace.module.scss';

export function testinghubInboundTitle(items: readonly QuoteExternalInboundItem[]): string {
  return `${items.length} phiếu Testinghub chưa sang báo giá`;
}

export function TestinghubInboundBlock({ load = loadTestinghubInbound }: { load?: () => Promise<QuoteExternalInboundItem[]> }) {
  const [items, setItems] = useState<QuoteExternalInboundItem[]>([]);
  useEffect(() => {
    let active = true;
    load()
      .then((next) => active && setItems(next))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [load]);
  if (!items.length) return null;
  return (
    <Callout tone="warning" title={testinghubInboundTitle(items)} aria-label="Phiếu Testinghub chưa sang báo giá">
      <ul className={local.inboundList}>
        {items.map((item) => (
          <li key={item.externalId}>
            <strong>{item.title ?? `Phiếu #${item.externalId}`}</strong>
            {item.versionNo > 1 ? ` (bản ${item.versionNo})` : null}: {item.error ?? 'Đang chờ đồng bộ'}
            <span className={local.inboundMeta}> · {formatDateTime(item.updatedAt)}</span>
          </li>
        ))}
      </ul>
    </Callout>
  );
}
