/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RequestRevisionDialog } from './request-revision-dialog';

jest.mock('../hrm-api', () => ({ hrmFetch: jest.fn(async () => ({ data: [] })) }));
jest.mock('./request-reason-fields', () => ({ useRequestReasonCatalog: () => ({ choices: [], loading: false }) }));

const single = {
  id: 'o1',
  fromAt: '2026-12-10T17:30',
  toAt: '2026-12-10T20:30',
  reasonId: 'reason-1',
  description: 'ád',
  nextDayRest: 'NONE',
};

const range = (id: string, day: string, nextDayRest: string) => ({
  id,
  workDate: day,
  startTime: '17:30:00',
  endTime: '20:30:00',
  fromAt: `${day}T17:30`,
  toAt: `${day}T20:30`,
  plannedMinutes: 180,
  nextDayRest,
  status: 'PENDING',
});

const group = {
  ...single,
  id: 'g1',
  groupId: 'g1',
  groupRanges: [
    range('g1', '2026-12-10', 'NONE'),
    range('g2', '2026-12-11', 'FULL'),
    range('g3', '2026-12-12', 'NONE'),
  ],
};

function open(raw: Record<string, unknown>) {
  const onSubmit = jest.fn(async (_fields: Record<string, unknown>, _options: unknown) => undefined);
  render(
    <RequestRevisionDialog
      open
      onOpenChange={() => undefined}
      mode="owner"
      kind="OT"
      raw={raw}
      title="Tăng ca"
      onSubmit={onSubmit}
    />,
  );
  return { onSubmit };
}

const save = () => fireEvent.click(screen.getByRole('button', { name: /Lưu thay đổi/ }));

describe('hộp chỉnh sửa đơn tăng ca: Ngày hôm sau', () => {
  it('đơn một khoảng có ô Ngày hôm sau, mặc định theo đơn; đổi giá trị thì chỉ gửi nextDayRest', async () => {
    const { onSubmit } = open(single);
    const rest = screen.getByLabelText('Ngày hôm sau') as HTMLInputElement;
    expect(rest.value).toBe('Làm việc bình thường');
    fireEvent.click(rest);
    fireEvent.click(await screen.findByText('Nghỉ cả ngày'));
    save();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toEqual({ nextDayRest: 'FULL' });
  });

  it('đơn một khoảng không đổi gì thì báo lỗi, không gọi máy chủ', async () => {
    const { onSubmit } = open(single);
    save();
    expect((await screen.findByRole('alert')).textContent).toContain('Chưa có thay đổi nào');
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe('hộp chỉnh sửa đơn tăng ca nhiều khoảng', () => {
  it('hiện từng khoảng với giờ và Ngày hôm sau riêng, không có ô thời gian cấp đơn', () => {
    open(group);
    const rows = screen.getAllByTestId('revision-ot-range');
    expect(rows).toHaveLength(3);
    expect(screen.queryByLabelText('Từ ngày giờ')).toBeNull();
    expect((within(rows[0]).getByLabelText('Ngày hôm sau') as HTMLInputElement).value).toBe('Làm việc bình thường');
    expect((within(rows[1]).getByLabelText('Ngày hôm sau') as HTMLInputElement).value).toBe('Nghỉ cả ngày');
  });

  it('chỉ gửi các khoảng đã đổi, kèm id khoảng', async () => {
    const { onSubmit } = open(group);
    const rows = screen.getAllByTestId('revision-ot-range');
    fireEvent.click(within(rows[2]).getByLabelText('Ngày hôm sau'));
    fireEvent.click(await screen.findByText('Nghỉ nửa ngày'));
    save();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toEqual({ ranges: [{ id: 'g3', nextDayRest: 'HALF' }] });
  });

  it('đổi giờ một khoảng: gửi cả từ và đến của khoảng đó, không đụng khoảng khác', async () => {
    const { onSubmit } = open(group);
    const to = screen.getByLabelText('Khoảng 2: đến ngày giờ (giờ)') as HTMLInputElement;
    fireEvent.change(to, { target: { value: '1900' } });
    fireEvent.blur(to);
    save();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toEqual({
      ranges: [{ id: 'g2', fromAt: '2026-12-11T17:30', toAt: '2026-12-11T19:00' }],
    });
  });

  it('đến ngày giờ không sau từ ngày giờ: báo rõ khoảng nào, không gọi máy chủ', async () => {
    const { onSubmit } = open(group);
    const to = screen.getByLabelText('Khoảng 3: đến ngày giờ (giờ)') as HTMLInputElement;
    fireEvent.change(to, { target: { value: '1700' } });
    fireEvent.blur(to);
    save();
    expect((await screen.findByRole('alert')).textContent).toContain('Khoảng 3: đến ngày giờ phải sau từ ngày giờ');
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
