import type { ApprovalSummaryView } from '../../approver-status-view';
import { isPartlyApproved, progressLabelOf } from './approval-progress';
import { PARTLY_APPROVED_LABEL, PARTLY_APPROVED_TONE, rowStatusChip } from './approval-list-model';

const summary = (approvedCount: number, requiredCount = 2, approvers = requiredCount): ApprovalSummaryView =>
  ({
    approvedCount,
    requiredCount,
    approvers: Array.from({ length: approvers }, (_, index) => ({ slotId: `s${index}`, label: `Người ${index}` })),
  }) as unknown as ApprovalSummaryView;

describe('đơn nhiều người duyệt: Chờ duyệt (0/2) khác Đang duyệt (1/2)', () => {
  it('isPartlyApproved: chỉ khi đã có người duyệt và chưa đủ', () => {
    expect(isPartlyApproved(summary(0))).toBe(false);
    expect(isPartlyApproved(summary(1))).toBe(true);
    expect(isPartlyApproved(summary(2))).toBe(false);
    expect(isPartlyApproved(summary(1, 3))).toBe(true);
    expect(isPartlyApproved(summary(2, 3))).toBe(true);
  });

  it('đơn một người duyệt hoặc chưa có dữ liệu không bao giờ là "Đang duyệt"', () => {
    expect(isPartlyApproved(summary(1, 1, 1))).toBe(false);
    expect(isPartlyApproved(summary(1, 1, 2))).toBe(false);
    expect(isPartlyApproved(null)).toBe(false);
    expect(isPartlyApproved(undefined)).toBe(false);
  });

  it('chip: 0/2 giữ "Chờ duyệt" màu cam; 1/2 thành "Đang duyệt" màu xanh dương; không đổi trạng thái khác', () => {
    const pending = { status: 'PENDING' } as const;
    expect(rowStatusChip(pending, false)).toMatchObject({ label: 'Chờ duyệt', tone: 'bg-orange-50 text-orange-600' });
    expect(rowStatusChip(pending)).toMatchObject({ label: 'Chờ duyệt' });
    expect(rowStatusChip(pending, true)).toMatchObject({ label: PARTLY_APPROVED_LABEL, tone: PARTLY_APPROVED_TONE });
    expect(PARTLY_APPROVED_LABEL).toBe('Đang duyệt');
    // Đơn đã có kết quả thì cờ "đang duyệt" không có tác dụng.
    expect(rowStatusChip({ status: 'APPROVED' }, true)).toMatchObject({ label: 'Đã duyệt' });
    expect(rowStatusChip({ status: 'REJECTED' }, true)).toMatchObject({ label: 'Từ chối' });
  });

  it('dòng tiến độ vẫn "1/2 đã duyệt"', () => {
    expect(progressLabelOf(summary(1))).toBe('1/2 đã duyệt');
    expect(progressLabelOf(summary(0))).toBe('0/2 đã duyệt');
  });
});
