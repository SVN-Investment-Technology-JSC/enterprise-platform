/** @jest-environment jsdom */
import { render, screen, waitFor } from '@testing-library/react';
import { hrmFetch } from '../../hrm-api';
import { ApprovalDetailPanel, type ApprovalDetailPanelProps } from './approval-detail-panel';
import type { Row } from './approvals-model';

jest.mock('../../hrm-api', () => ({ ...jest.requireActual('../../hrm-api'), hrmFetch: jest.fn() }));

const row = (kind: string, extra: Record<string, unknown> = {}) =>
  ({
    id: 'r1',
    key: `${kind}:r1`,
    status: 'PENDING',
    source: { kind, label: kind },
    employeeName: 'Người Gửi',
    period: '08/12/2026',
    reasonLabel: '—',
    descriptionText: '—',
    ...extra,
  }) as unknown as Row;

const panel = (props: Partial<ApprovalDetailPanelProps>) =>
  render(
    <ApprovalDetailPanel
      {...({ progress: null, busy: false, error: '', threadRefresh: 0, canDecide: true, canProcedure: false, canReverse: false } as unknown as ApprovalDetailPanelProps)}
      {...props}
    />,
  );
/** Giá trị của ô theo nhãn, giữ xuống dòng. */
const valueOf = (label: string) => screen.getByText(label).nextElementSibling?.textContent;
const factCalls = () => (hrmFetch as jest.Mock).mock.calls.map(([path]) => String(path)).filter((path) => path.startsWith('/approval-scope/facts'));
const reply = (facts: unknown) =>
  (hrmFetch as jest.Mock).mockImplementation(async (path: string) => {
    if (!path.startsWith('/approval-scope/facts')) return { data: [] };
    if (facts instanceof Error) throw facts;
    return { data: facts };
  });

beforeEach(() => (hrmFetch as jest.Mock).mockReset());

describe('Dữ kiện trong chi tiết đơn', () => {
  it('đơn nghỉ: phép còn lại và người cùng nhóm vắng', async () => {
    reply({
      annualLeave: { available: 6.5, thisRequest: 1 },
      away: [
        { name: 'Người A', kind: 'leave', fromDate: '2026-12-08', toDate: '2026-12-08' },
        { name: 'Người B', kind: 'business_trip', fromDate: '2026-12-08', toDate: '2026-12-10' },
      ],
      overtime: null,
    });
    panel({ row: row('LEAVE') });
    await screen.findByText('Phép năm còn lại');
    expect(valueOf('Phép năm còn lại')).toBe('6,5 ngày, sau đơn này còn 5,5 ngày');
    expect(valueOf('Cùng nhóm vắng')).toBe('Người A nghỉ 08/12\nNgười B công tác 08/12 – 10/12');
    expect(factCalls()).toEqual(['/approval-scope/facts?kind=LEAVE&requestId=r1']);
  });

  it('đơn không trừ phép năm chỉ hiện số còn lại; không ai vắng thì ẩn ô', async () => {
    reply({ annualLeave: { available: 6.5, thisRequest: 0 }, away: [], overtime: null });
    panel({ row: row('LEAVE') });
    await screen.findByText('Phép năm còn lại');
    expect(valueOf('Phép năm còn lại')).toBe('6,5 ngày');
    expect(screen.queryByText('Cùng nhóm vắng')).toBeNull();
  });

  it('đơn làm thêm: giờ đã duyệt trong tháng cộng giờ của đơn', async () => {
    reply({ annualLeave: null, away: [], overtime: { month: '2026-12', approvedMinutes: 1320 } });
    panel({ row: row('OT', { workDate: '2026-12-08', startTime: '18:00', endTime: '21:00', plannedMinutes: 180 }) });
    await screen.findByText('Làm thêm tháng 12');
    expect(valueOf('Làm thêm tháng 12')).toBe('22 giờ, thêm đơn này là 25 giờ');
  });

  it('không được duyệt đơn này hoặc loại đơn khác thì không hỏi; lỗi thì chi tiết đơn như cũ', async () => {
    reply(new Error('403'));
    const { unmount } = panel({ row: row('LEAVE'), canDecide: false });
    unmount();
    panel({ row: row('ADVANCE') }).unmount();
    expect(factCalls()).toEqual([]);
    panel({ row: row('LEAVE') });
    await waitFor(() => expect(factCalls()).toHaveLength(1));
    expect(valueOf('Thời gian')).toBe('08/12/2026');
    expect(screen.queryByText('Phép năm còn lại')).toBeNull();
  });
});
