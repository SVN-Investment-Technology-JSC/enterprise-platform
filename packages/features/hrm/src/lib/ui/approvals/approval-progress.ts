import { personNameOf, type ApprovalSummaryView } from '../../approver-status-view';

/** Đơn có từ 2 người duyệt cùng bước: "1/2 đã duyệt"; đơn một người duyệt hoặc chưa có dữ liệu thì không có tiến độ. */
export function progressLabelOf(summary: ApprovalSummaryView | null | undefined): string | null {
  if (!summary || summary.approvers.length < 2 || summary.requiredCount < 2) return null;
  return `${Math.min(summary.approvedCount, summary.requiredCount)}/${summary.requiredCount} đã duyệt`;
}

/** Tên những người còn thiếu từ nhãn suất ("Chức danh (Tên)" thành "Tên"). */
export function waitingNames(waitingFor: readonly string[]): string {
  return waitingFor.map((label) => personNameOf(label)).filter(Boolean).join(', ');
}

/** Dòng báo cho người đã duyệt phần của mình: "Bạn đã duyệt, đang chờ <tên>". */
export function waitingNotice(waitingFor: readonly string[]): string {
  const names = waitingNames(waitingFor);
  return names ? `Bạn đã duyệt, đang chờ ${names}` : 'Bạn đã duyệt, đang chờ người duyệt còn lại';
}
