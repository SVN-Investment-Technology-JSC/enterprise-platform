'use client';

import { TransportField } from '@enterprise-platform/shared-ui';
import type { SourceTransportState } from './use-source-transport';

/**
 * Khối "Phương tiện di chuyển" của form công việc và lịch họp: chỉ ghi nhận phương tiện tự sắp xếp. Điều xe công ty làm
 * trong Lịch (tab Điều xe).
 */
export function TransportSection({ state, idPrefix }: { readonly state: SourceTransportState; readonly idPrefix: string }) {
  return <TransportField idPrefix={idPrefix} value={state.value} onChange={state.setValue} />;
}
