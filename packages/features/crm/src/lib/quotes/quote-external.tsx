'use client';

/**
 * Liên kết của báo giá với phiếu khối lượng Testinghub: nhãn ở đầu màn báo giá (số phiếu, trạng thái phiếu bên đó) và
 * khung báo lỗi khi chưa tạo được phiếu (lý do do Testinghub trả về).
 */
import { TESTINGHUB_VOLUME_STATUS_LABELS, type CrmCapabilities, type QuoteExternalLink } from '@enterprise-platform/contracts-crm';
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
  return `${link.origin === 'EXTERNAL' ? 'Từ Testinghub' : 'Testinghub'} #${link.externalId}${status ? ` · ${status}` : ''}`;
}

/**
 * Báo giá tạo từ phiếu Testinghub: nội dung và trạng thái theo phiếu, nên tắt quyền sửa, trình, duyệt, chuyển trạng
 * thái báo giá (máy chủ vẫn chặn 409); giữ quyền lập hợp đồng, đơn từ báo giá đã chấp nhận.
 */
export function lockedByTestinghub(capabilities: CrmCapabilities): CrmCapabilities {
  return {
    ...capabilities,
    isTenantAdmin: false,
    canWriteQuote: false,
    canApproveQuote: false,
    canDeleteQuote: false,
    canWriteOrder: capabilities.isTenantAdmin || capabilities.canWriteOrder,
  };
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
  if (!link?.error) return null;
  const title = link.externalId ? 'Chưa cập nhật được phiếu khối lượng Testinghub' : 'Chưa tạo được phiếu khối lượng Testinghub';
  return (
    <Callout tone="warning" title={title} role="alert">
      {link.error}
      {link.errorAt ? ` (${formatDateTime(link.errorAt)})` : null}
    </Callout>
  );
}
