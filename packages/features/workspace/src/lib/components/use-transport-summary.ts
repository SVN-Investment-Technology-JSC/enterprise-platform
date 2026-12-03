'use client';

import type { SourceTransport, TransportSourceType } from '@enterprise-platform/contracts-workspace';
import { useEffect, useState } from 'react';
import { getSourceTransport } from '../workspace-api';

export interface TransportSummary {
  readonly transport: SourceTransport;
}

/**
 * Phương tiện tự sắp xếp của một công việc hoặc lịch họp để hiện ở phần chi tiết. Xe công ty đã đặt từ trước không còn
 * hiện ở đây (điều xe nằm trong Lịch). Đọc lại khi `version` đổi (vd công việc vừa được sửa).
 */
export function useTransportSummary(
  sourceType: TransportSourceType,
  sourceId: string | undefined,
  version?: string,
): TransportSummary | null {
  const [summary, setSummary] = useState<TransportSummary | null>(null);

  useEffect(() => {
    setSummary(null);
    if (!sourceId) return;
    let cancelled = false;
    getSourceTransport(sourceType, sourceId)
      .then(({ data }) => {
        if (!cancelled && data && data.mode === 'EXTERNAL') setSummary({ transport: data });
      })
      .catch(() => {
        if (!cancelled) setSummary(null);
      });
    return () => {
      cancelled = true;
    };
  }, [sourceType, sourceId, version]);

  return summary;
}
