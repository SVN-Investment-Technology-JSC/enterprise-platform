import { STOCK_DOCUMENT_STATUS_BADGE } from '../stock-document.model';
import { Badge } from '../ui/badge';

/**
 * Nhãn trạng thái của mặt hàng: đang dùng (xanh) hay ngừng dùng (đỏ). Cùng kiểu với nhãn trạng thái chứng từ
 * (nền nhạt, viền, chấm tròn) để mọi bảng của Kho đọc như nhau.
 */
export function TradeStatusBadge({ active }: { active: boolean }) {
  const badge = STOCK_DOCUMENT_STATUS_BADGE[active ? 'POSTED' : 'REJECTED'];
  return (
    <Badge
      className="h-auto gap-[0.35rem] px-[0.55rem] py-[0.15rem] font-bold tracking-[0.02em]"
      style={{ background: badge.bg, color: badge.text, border: `1px solid ${badge.border}` }}
    >
      <span className="inline-block size-1.5 rounded-full" style={{ background: badge.text }} />
      {active ? 'Đang dùng' : 'Ngừng dùng'}
    </Badge>
  );
}
