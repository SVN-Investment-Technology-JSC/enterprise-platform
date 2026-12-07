/**
 * Logic thuần cho hiển thị "ai đã duyệt" của đơn đi qua quy trình: nhãn trạng thái từng người duyệt, tóm tắt
 * "1/2 đã duyệt" cho cột danh sách, khoá sắp xếp. Kiểu dữ liệu chép theo hình của Procedure Engine
 * (`ProcedureStepApprover`, `ProcedureApprovalSummary`), HRM chỉ đọc.
 */
import { formatDateTime } from '@enterprise-platform/shared-ui';

export type ApproverStatus = 'approved' | 'rejected' | 'returned' | 'pending' | 'waiting' | 'not_required';
export type ApprovalModeView = 'any' | 'all';

/** Một người duyệt của một bước (theo `ProcedureStepApprover`). */
export interface ApproverView {
  slotId?: string;
  role?: string;
  /** Người / chức danh / đơn vị được giao. */
  label: string;
  status: ApproverStatus;
  /** Người thật đã quyết định. */
  actorName?: string;
  at?: string;
  /** `not_required`: ai đã duyệt thay. */
  resolvedByName?: string;
  /** Lượt duyệt này là của chính người đang xem ("bạn"); chỉ có với duyệt trực tiếp. */
  isMe?: boolean;
  /** Ý kiến người duyệt kèm khi duyệt. */
  comment?: string;
}

/** Người duyệt trong tóm tắt của cả đơn (theo `ProcedureApprovalSummaryEntry`). */
export interface ApprovalSummaryEntryView extends ApproverView {
  stepId: string;
  stepName: string;
  approvalMode?: ApprovalModeView;
}

export interface ApprovalSummaryView {
  approvedCount: number;
  requiredCount: number;
  approvers: ApprovalSummaryEntryView[];
}

export const APPROVER_STATUS_LABEL: Record<ApproverStatus, string> = {
  approved: 'Đã duyệt',
  rejected: 'Từ chối',
  returned: 'Đã trả lại',
  pending: 'Đang chờ',
  waiting: 'Chưa tới lượt',
  not_required: 'Không cần duyệt nữa',
};

export const APPROVER_STATUS_TONE: Record<ApproverStatus, string> = {
  approved: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  rejected: 'bg-rose-50 text-rose-700 border-rose-200',
  returned: 'bg-amber-50 text-amber-800 border-amber-200',
  pending: 'bg-orange-50 text-orange-700 border-orange-200',
  waiting: 'bg-slate-50 text-slate-500 border-slate-200',
  not_required: 'bg-slate-100 text-slate-500 border-slate-200',
};

/**
 * Tên người trong nhãn của một suất duyệt. Nhãn suất thường kèm chức danh ("Quản lý trực tiếp (Nguyễn Tấn Thịnh)"):
 * chỉ lấy tên người trong ngoặc cuối. Nhãn không có ngoặc là tên người hoặc, khi bước chưa phân giải được ra người cụ
 * thể, tên chức danh/bước: giữ nguyên.
 */
export function personNameOf(label: string | null | undefined): string {
  const text = (label ?? '').trim();
  const match = /\(([^()]+)\)\s*$/.exec(text);
  return match ? match[1].trim() : text;
}

/** Như `personNameOf` cho nhiều tên ghép bằng dấu phẩy ("Quản lý (A), Giám đốc (B)" thành "A, B"). */
export function personNamesOf(labels: string | null | undefined): string {
  return (labels ?? '')
    .split(/,\s*(?![^()]*\))/)
    .map((part) => personNameOf(part))
    .filter(Boolean)
    .join(', ');
}

/** Tên hiển thị của một người duyệt: chỉ TÊN người (người thật đã quyết định, hoặc người được giao), không kèm chức danh. */
export function approverName(item: Pick<ApproverView, 'label' | 'actorName'>): string {
  return item.actorName?.trim() || personNameOf(item.label) || '—';
}

/** Dòng phụ: giờ quyết định dd/MM/yyyy HH:mm, hoặc ai đã duyệt thay khi "không cần duyệt nữa". */
export function approverDetail(item: ApproverView): string {
  if (item.status === 'not_required') {
    return item.resolvedByName ? `Đã được ${item.resolvedByName} duyệt` : '';
  }
  return item.at ? formatDateTime(item.at) : '';
}

/** Cách duyệt của bước, chỉ nói khi bước có từ 2 người duyệt. */
export function approvalModeLabel(mode: ApprovalModeView | undefined, count: number): string | null {
  if (count < 2) return null;
  if (mode === 'all') return count === 2 ? 'Cần cả hai người duyệt' : `Cần cả ${count} người duyệt`;
  return 'Một người duyệt là đủ';
}

/** Người duyệt đáng hiện trong cột danh sách: bỏ người "chưa tới lượt" khi đã có bước đang chạy, giữ nguyên thứ tự. */
function columnEntries(summary: ApprovalSummaryView): ApprovalSummaryEntryView[] {
  const active = summary.approvers.filter((item) => item.status !== 'waiting');
  return active.length ? active : summary.approvers;
}

/** Một dòng của cột "Người duyệt": tên + trạng thái ngắn. */
export interface ApproverColumnItem {
  key: string;
  name: string;
  status: ApproverStatus;
  /** Nhãn chữ ngắn (dự án không dùng ký hiệu/emoji). */
  short: string;
  /** Giờ quyết định dd/MM/yyyy HH:mm; rỗng khi chưa quyết định. */
  time: string;
  title: string;
}

const SHORT_LABEL: Record<ApproverStatus, string> = {
  approved: 'đã duyệt',
  rejected: 'từ chối',
  returned: 'trả lại',
  pending: 'chờ',
  waiting: 'chưa tới lượt',
  not_required: 'không cần duyệt',
};

/** Tóm tắt cho cột: "1/2 đã duyệt" và từng người duyệt (đã quyết định / đang chờ / không cần duyệt nữa). */
export function approvalColumnView(summary: ApprovalSummaryView | null | undefined): {
  headline: string;
  items: ApproverColumnItem[];
} | null {
  if (!summary || !summary.approvers.length) return null;
  const items = columnEntries(summary).map((item, index) => {
    const name = item.isMe ? `${approverName(item)} (bạn)` : approverName(item);
    const detail = approverDetail(item);
    return {
      key: `${item.stepId}:${item.slotId ?? index}`,
      name,
      status: item.status,
      short: SHORT_LABEL[item.status],
      time: item.at && item.status !== 'not_required' ? formatDateTime(item.at) : '',
      title: [`${item.stepName}: ${approverName(item)}`, APPROVER_STATUS_LABEL[item.status], detail].filter(Boolean).join(' — '),
    };
  });
  return {
    headline: `${Math.min(summary.approvedCount, summary.requiredCount)}/${summary.requiredCount} đã duyệt`,
    items,
  };
}

/** Khoá sắp xếp cột "Người duyệt": tỉ lệ đã duyệt, rồi tên người đầu tiên. Đơn không có dữ liệu xếp cuối. */
export function approvalSortKey(summary: ApprovalSummaryView | null | undefined): [number, string] {
  if (!summary || !summary.requiredCount) return [-1, ''];
  const view = approvalColumnView(summary);
  return [summary.approvedCount / summary.requiredCount, view?.items[0]?.name ?? ''];
}

export function compareApprovalSummaries(
  left: ApprovalSummaryView | null | undefined,
  right: ApprovalSummaryView | null | undefined,
): number {
  const [ratioA, nameA] = approvalSortKey(left);
  const [ratioB, nameB] = approvalSortKey(right);
  return ratioA - ratioB || nameA.localeCompare(nameB, 'vi');
}

/** Chia mã hồ sơ thành từng lô tối đa `size` (API người duyệt nhận tối đa 100 mã mỗi lần). */
export function chunkIds(ids: readonly string[], size = 100): string[][] {
  const unique = [...new Set(ids.filter(Boolean))];
  const chunks: string[][] = [];
  for (let index = 0; index < unique.length; index += size) chunks.push(unique.slice(index, index + size));
  return chunks;
}
