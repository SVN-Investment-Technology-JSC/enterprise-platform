/**
 * Hàm thuần cho "Chỉnh sửa đơn đã duyệt": loại đơn có nút, phiên bản gửi lên, nhãn căn cứ thẩm quyền và nhãn thời gian hiển
 * thị của lịch sử điều chỉnh. Thẩm quyền thật do máy chủ quyết định; ở đây chỉ để ẩn / hiện nút.
 */

/** Loại đơn sửa được sau duyệt (khoá màn duyệt chữ hoa hoặc khoá API chữ thường). */
const KINDS = new Set(['leave', 'ot', 'business_trip', 'correction', 'attendance', 'shift_change', 'advance']);

export function postApprovalKindOf(kind: string | null | undefined): string | null {
  const key = String(kind ?? '').toLowerCase();
  if (!KINDS.has(key)) return null;
  return key === 'attendance' ? 'correction' : key;
}

/** Hiện nút "Chỉnh sửa" cho đơn đã duyệt khi người dùng có quyền duyệt loại đơn đó hoặc quyền chỉnh sửa đơn đã duyệt. */
export function showEditApproved(input: {
  status: string;
  kind: string;
  can: (action: string) => boolean;
  approvePermission: string;
}): boolean {
  if (input.status !== 'APPROVED' || !postApprovalKindOf(input.kind)) return false;
  return input.can('hrm.request.edit_approved') || input.can(input.approvePermission) || input.can('hrm.request.approve.all');
}

/** `updatedAt` của đơn lúc tải (khoá lạc quan), từ dữ liệu danh sách đơn. */
export function versionOfRow(raw: Record<string, unknown>): string {
  const value = raw.updatedAt ?? raw.updated_at ?? '';
  return value instanceof Date ? value.toISOString() : String(value);
}

export function dateTimeVn(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(d);
}

/** Tiền ở ô nhập: chỉ giữ chữ số, hiện phân cách nghìn khi gõ (10.000). */
export function formatMoneyInput(raw: string): string {
  const digits = raw.replace(/\D/g, '').replace(/^0+(?=\d)/, '');
  return digits ? Number(digits).toLocaleString('vi-VN') : '';
}

export function parseMoneyInput(text: string): number {
  return Number(text.replace(/\D/g, '')) || 0;
}
