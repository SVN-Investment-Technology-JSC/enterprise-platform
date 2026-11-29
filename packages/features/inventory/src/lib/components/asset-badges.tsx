import type { Asset, AssetCriticality } from '@enterprise-platform/contracts-inventory';
import { ASSET_CRITICALITY_LABEL, ASSET_STATUS_LABEL } from '../inventory-labels';
import { STOCK_DOCUMENT_STATUS_BADGE } from '../stock-document.model';
import { Badge } from '../ui/badge';
import type { TreeKind } from '../ui/tree';

/**
 * Nhãn tình trạng và cấp trọng yếu của thiết bị: cùng kiểu với nhãn trạng thái chứng từ và hàng hóa (nền nhạt, viền,
 * chấm tròn) để mọi cây và bảng của Kho đọc như nhau.
 */
type BadgeTone = { readonly bg: string; readonly text: string; readonly border: string };

const STATUS_TONE: Readonly<Record<string, BadgeTone>> = {
  OPERATING: STOCK_DOCUMENT_STATUS_BADGE.POSTED,
  STOPPED: STOCK_DOCUMENT_STATUS_BADGE.REJECTED,
  MAINTENANCE: STOCK_DOCUMENT_STATUS_BADGE.PENDING,
  DISPOSED: STOCK_DOCUMENT_STATUS_BADGE.CANCELLED,
};

const CRITICALITY_TONE: Readonly<Record<AssetCriticality, BadgeTone>> = {
  CRITICAL: STOCK_DOCUMENT_STATUS_BADGE.REJECTED,
  HIGH: STOCK_DOCUMENT_STATUS_BADGE.PENDING,
  MEDIUM: STOCK_DOCUMENT_STATUS_BADGE.APPROVED,
  LOW: STOCK_DOCUMENT_STATUS_BADGE.CANCELLED,
};

function ToneBadge({ tone, children, dot = true }: { tone: BadgeTone; children: string; dot?: boolean }) {
  return (
    <Badge
      className="h-auto gap-[0.35rem] px-[0.55rem] py-[0.15rem] font-bold tracking-[0.02em]"
      style={{ background: tone.bg, color: tone.text, border: `1px solid ${tone.border}` }}
    >
      {dot ? <span className="inline-block size-1.5 rounded-full" style={{ background: tone.text }} /> : null}
      {children}
    </Badge>
  );
}

/** Tình trạng thiết bị: Đang vận hành (xanh), Đang bảo trì (vàng), Đang dừng (đỏ), Đã thanh lý (xám). */
export function AssetStatusBadge({ status }: { readonly status: string }) {
  return <ToneBadge tone={STATUS_TONE[status] ?? STOCK_DOCUMENT_STATUS_BADGE.CANCELLED}>{ASSET_STATUS_LABEL[status] ?? status}</ToneBadge>;
}

/** Cấp trọng yếu của thiết bị: Trọng yếu (đỏ), Cao (vàng), Trung bình (xanh dương), Thấp (xám). */
export function AssetCriticalityBadge({ criticality, prefix = false }: { readonly criticality: AssetCriticality; readonly prefix?: boolean }) {
  const label = ASSET_CRITICALITY_LABEL[criticality] ?? criticality;
  return <ToneBadge tone={CRITICALITY_TONE[criticality] ?? STOCK_DOCUMENT_STATUS_BADGE.CANCELLED} dot={false}>{prefix ? `Cấp ${label}` : label}</ToneBadge>;
}

/** Biểu tượng theo loại thiết bị: nhà máy, hệ thống/khu, thiết bị, chi tiết (vật tư). */
export function assetTreeKind(asset: Pick<Asset, 'type'>, depth = 0): TreeKind {
  switch (asset.type) {
    case 'PLANT':
      return 'plant';
    case 'SYSTEM':
      return 'area';
    case 'COMPONENT':
      return 'material';
    case 'EQUIPMENT':
      return 'equipment';
    default:
      // Loại tự khai ở Cài đặt: gốc coi như nhà máy, còn lại là thiết bị.
      return depth === 0 ? 'plant' : 'equipment';
  }
}
