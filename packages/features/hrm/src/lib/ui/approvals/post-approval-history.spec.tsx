/** @jest-environment jsdom */
import { render, screen, waitFor, within } from '@testing-library/react';
import type { HrmPostApprovalEditRecord } from '@enterprise-platform/contracts-hrm';
import { postApprovalHistory } from '../../hrm-post-approval-api';
import { PostApprovalHistory } from './post-approval-history';

jest.mock('../../hrm-post-approval-api', () => ({ postApprovalHistory: jest.fn() }));
const historyMock = postApprovalHistory as jest.MockedFunction<typeof postApprovalHistory>;

const edit = (over: Partial<HrmPostApprovalEditRecord> = {}): HrmPostApprovalEditRecord => ({
  id: 'e1',
  requestKind: 'business_trip',
  requestId: 'r1',
  groupId: null,
  batchId: 'b1',
  editNo: 1,
  employeeId: 'emp',
  actorId: 'u1',
  actorName: 'Trưởng phòng M',
  actorBasis: 'MANAGER_SCOPE',
  actorBasisLabel: 'Người có thẩm quyền duyệt đơn (quản lý, người duyệt theo cấu hình)',
  reason: 'Lịch công tác kéo dài đến ngày 21',
  changes: [{ field: 'destination', label: 'Nơi công tác', before: 'Hà Nội', after: 'Đà Nẵng' }],
  consequences: [{ code: 'TRIP_DAYS', label: 'Số ngày công tác', detail: 'Số ngày công tác: 1 → 3' }],
  before: {},
  after: {},
  createdAt: '2027-01-05T11:30:00.000Z',
  ...over,
});

describe('lịch sử điều chỉnh đơn sau duyệt', () => {
  beforeEach(() => historyMock.mockReset());

  it('hiện người sửa, lý do, từng trường cũ và mới và hậu quả đã tính lại', async () => {
    historyMock.mockResolvedValue({ data: { requestKind: 'business_trip', requestId: 'r1', edits: [edit(), edit({ id: 'e2', editNo: 2, actorName: 'Nhân sự H', reason: 'Nhân sự sửa lại' })] } });
    render(<PostApprovalHistory kind="BUSINESS_TRIP" requestId="r1" />);
    const section = await screen.findByTestId('post-approval-history');
    expect(within(section).getByText(/Đã chỉnh sửa sau duyệt \(2\)/)).toBeTruthy();
    expect(within(section).getByText(/Lần 1 · Trưởng phòng M/)).toBeTruthy();
    expect(within(section).getByText(/Lịch công tác kéo dài đến ngày 21/)).toBeTruthy();
    expect(within(section).getAllByText('Hà Nội').length).toBe(2);
    expect(within(section).getAllByText('Đà Nẵng').length).toBe(2);
    expect(within(section).getAllByText(/Số ngày công tác: 1 → 3/).length).toBeGreaterThan(0);
    expect(historyMock).toHaveBeenCalledWith('BUSINESS_TRIP', 'r1');
  });

  it('không có lần sửa nào hoặc không đọc được thì không hiện gì', async () => {
    historyMock.mockResolvedValue({ data: { requestKind: 'ot', requestId: 'r2', edits: [] } });
    const { container, rerender } = render(<PostApprovalHistory kind="ot" requestId="r2" />);
    await waitFor(() => expect(historyMock).toHaveBeenCalled());
    expect(container.querySelector('[data-testid="post-approval-history"]')).toBeNull();
    historyMock.mockRejectedValue(new Error('403'));
    rerender(<PostApprovalHistory kind="ot" requestId="r3" />);
    await waitFor(() => expect(historyMock).toHaveBeenCalledTimes(2));
    expect(container.querySelector('[data-testid="post-approval-history"]')).toBeNull();
  });
});
