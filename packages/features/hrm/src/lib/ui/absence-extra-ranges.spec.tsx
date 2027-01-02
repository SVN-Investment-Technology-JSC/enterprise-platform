import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AbsenceExtraRange } from '../absence-model';
import { AbsenceExtraRanges } from './absence-extra-ranges';

const mockHrmFetch = jest.fn();
jest.mock('../hrm-api', () => ({ hrmFetch: (...args: unknown[]) => mockHrmFetch(...args) }));

const MAIN = { date: '2026-11-03', from: '07:30', to: '08:30' };

const board = (date: string, shift: { start: string; end: string } | null) => ({
  data: {
    employees: [{ days: { [date]: shift ? { shiftStart: shift.start, shiftEnd: shift.end } : {} } }],
  },
});

/** Bọc có trạng thái như form tạo đơn, và lộ danh sách khoảng ra ngoài để kiểm. */
function Harness({ loadShift = true, initial = [] }: { loadShift?: boolean; initial?: AbsenceExtraRange[] }) {
  const [ranges, setRanges] = useState<AbsenceExtraRange[]>(initial);
  latest = ranges;
  return <AbsenceExtraRanges main={MAIN} ranges={ranges} onChange={setRanges} loadShift={loadShift} />;
}
let latest: AbsenceExtraRange[] = [];

const addButton = () => screen.getByRole('button', { name: /Thêm khoảng vắng/ });

beforeEach(() => {
  mockHrmFetch.mockReset();
  mockHrmFetch.mockImplementation(async (url: string) => {
    const month = new URLSearchParams(url.split('?')[1]).get('month');
    return board(`${month}-04`, { start: '07:30', end: '11:30' });
  });
  latest = [];
});

describe('AbsenceExtraRanges: các khoảng vắng bổ sung của đơn vắng mặt', () => {
  it('chưa có khoảng bổ sung: chỉ có nút thêm, không có ghi chú gửi thành một đơn', () => {
    render(<Harness />);
    expect(addButton()).toBeTruthy();
    expect(screen.queryByText(/Gửi thành một đơn/)).toBeNull();
    expect(screen.queryByTestId('absence-extra-2')).toBeNull();
  });

  it('thêm khoảng: gợi ý ngày liền sau khoảng chính, giữ giờ; thêm tiếp thì nối tiếp khoảng cuối', async () => {
    render(<Harness />);
    fireEvent.click(addButton());
    expect(latest.map((r) => [r.date, r.from, r.to])).toEqual([['2026-11-04', '07:30', '08:30']]);
    expect(screen.getByText('Khoảng vắng 2')).toBeTruthy();
    expect(screen.getByText('Gửi thành một đơn 2 khoảng, duyệt hoặc từ chối cùng lúc.')).toBeTruthy();
    fireEvent.click(addButton());
    expect(latest.map((r) => r.date)).toEqual(['2026-11-04', '2026-11-05']);
    expect(screen.getByText('Khoảng vắng 3')).toBeTruthy();
    expect(screen.getByText('Gửi thành một đơn 3 khoảng, duyệt hoặc từ chối cùng lúc.')).toBeTruthy();
    await waitFor(() => expect(mockHrmFetch).toHaveBeenCalled());
  });

  it('xoá một khoảng: khoảng còn lại giữ nguyên và được đánh số lại', async () => {
    render(<Harness />);
    fireEvent.click(addButton());
    fireEvent.click(addButton());
    const [first, second] = latest;
    fireEvent.click(within(screen.getByTestId('absence-extra-2')).getByRole('button', { name: /Xoá khoảng vắng 2/i }));
    expect(latest.map((r) => r.id)).toEqual([second.id]);
    expect(latest[0].id).not.toBe(first.id);
    expect(screen.queryByTestId('absence-extra-3')).toBeNull();
    fireEvent.click(within(screen.getByTestId('absence-extra-2')).getByRole('button', { name: /Xoá khoảng vắng 2/i }));
    expect(latest).toEqual([]);
    expect(screen.queryByText(/Gửi thành một đơn/)).toBeNull();
    await act(async () => undefined);
  });

  it('tải ca của ngày từng khoảng và báo ngược lên danh sách để kiểm khi gửi; hiện ghi chú ca', async () => {
    render(<Harness />);
    fireEvent.click(addButton());
    await waitFor(() => expect(latest[0].shift).toEqual({ start: '07:30', end: '11:30', breakStart: null, breakEnd: null }));
    expect(within(screen.getByTestId('absence-extra-2')).getByTestId('absence-time-note').textContent).toBe('Ca 07:30 - 11:30');
    expect(mockHrmFetch).toHaveBeenCalledWith(expect.stringContaining('month=2026-11'));
    expect(mockHrmFetch).toHaveBeenCalledWith(expect.stringContaining('self=1'));
  });

  it('ngày không có ca hoặc tải lỗi: ca là null, không chặn nhập (máy chủ kiểm lại khi gửi)', async () => {
    mockHrmFetch.mockImplementationOnce(async () => board('2026-11-04', null));
    const { unmount } = render(<Harness />);
    fireEvent.click(addButton());
    await waitFor(() => expect(mockHrmFetch).toHaveBeenCalledTimes(1));
    expect(latest[0].shift).toBeNull();
    unmount();
    mockHrmFetch.mockReset();
    mockHrmFetch.mockRejectedValue(new Error('offline'));
    render(<Harness />);
    fireEvent.click(addButton());
    await waitFor(() => expect(mockHrmFetch).toHaveBeenCalledTimes(1));
    expect(latest[0].shift).toBeNull();
  });

  it('tạo hộ: không tải bảng công của người đang đăng nhập', async () => {
    render(<Harness loadShift={false} />);
    fireEvent.click(addButton());
    await act(async () => undefined);
    expect(mockHrmFetch).not.toHaveBeenCalled();
    expect(latest[0].shift).toBeNull();
  });

  it('tối đa 10 khoảng kể cả khoảng chính: đủ rồi thì nút thêm bị khoá', () => {
    const initial = Array.from({ length: 9 }, (_, i) => ({ id: `r${i}`, date: `2026-11-${String(4 + i).padStart(2, '0')}`, from: '07:30', to: '08:30', shift: null }));
    render(<Harness loadShift={false} initial={initial} />);
    expect((addButton() as HTMLButtonElement).disabled).toBe(true);
  });
});
