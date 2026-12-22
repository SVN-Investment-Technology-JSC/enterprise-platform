'use client';

/**
 * Liên kết của báo giá với phiếu khối lượng Testinghub: nhãn ở đầu màn báo giá (số phiếu, trạng thái phiếu bên đó) và
 * khung báo lỗi khi chưa tạo được phiếu (lý do do Testinghub trả về).
 */
import { TESTINGHUB_VOLUME_STATUS_LABELS, type QuoteExternalLink } from '@enterprise-platform/contracts-crm';
import { formatDateTime } from '@enterprise-platform/shared-ui';
import { StatusPill } from '../components/crm-ui';
import { Callout } from '../ui';

const STATUS_TONE: Readonly<Record<string, 'info' | 'success' | 'neutral'>> = {
  draft: 'info',
  confirmed: 'success',
  cancelled: 'neutral',
  deleted: 'neutral',
};

/** Chữ nhãn: "Testinghub #120 · Đã chốt"; chưa có phiếu thì rỗng. */
export function testinghubPillText(link: QuoteExternalLink): string {
  if (!link.externalId) return '';
  const status = link.externalStatus === 'deleted' ? 'Đã xoá' : link.externalStatus ? (TESTINGHUB_VOLUME_STATUS_LABELS[link.externalStatus] ?? link.externalStatus) : '';
  return `Testinghub #${link.externalId}${status ? ` · ${status}` : ''}`;
}

export function TestinghubPill({ link }: { link: QuoteExternalLink | null | undefined }) {
  if (!link) return null;
  if (link.externalId) {
    return (
      <span title={link.syncedAt ? `Cập nhật ${formatDateTime(link.syncedAt)}` : undefined}>
        <StatusPill tone={STATUS_TONE[link.externalStatus ?? 'draft'] ?? 'info'}>{testinghubPillText(link)}</StatusPill>
      </span>
    );
  }
  if (link.error) {
    return (
      <span title={link.error}>
        <StatusPill tone="warning">Chưa sang Testinghub</StatusPill>
      </span>
    );
  }
  return null;
}

export function TestinghubErrorCallout({ link }: { link: QuoteExternalLink | null | undefined }) {
  if (!link?.error || link.externalId) return null;
  return (
    <Callout tone="warning" title="Chưa tạo được phiếu khối lượng Testinghub" role="alert">
      {link.error}
      {link.errorAt ? ` (${formatDateTime(link.errorAt)})` : null}
    </Callout>
  );
}
