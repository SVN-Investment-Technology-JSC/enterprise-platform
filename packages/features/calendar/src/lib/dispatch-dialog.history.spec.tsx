/** @jest-environment jsdom */
import type { CalendarDispatch, CalendarDispatchHistory, CalendarFleet } from '@enterprise-platform/contracts-calendar';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { CalendarApi } from './calendar-api';
import { DispatchDialog } from './dispatch-dialog';
import { at, fakeApi } from '../test-support/fixtures';

const fleet: CalendarFleet = {
  vehicles: [{ id: 'v1', plateNo: '51A-111.11', name: 'Innova', seats: 7, color: '#0ea5e9', active: true, sortOrder: 1, note: null }],
  drivers: [],
};

const trip: CalendarDispatch = {
  id: 'd1',
  vehicleId: 'v1',
  plateNo: '51A-111.11',
  vehicleName: 'Innova',
  vehicleColor: '#0ea5e9',
  driverId: null,
  driverName: null,
  startAt: at(2026, 12, 21, 8),
  endAt: at(2026, 12, 21, 17),
  destination: 'Tây Ninh',
  purpose: null,
  passengers: null,
  requesterUserId: 'u-an',
  requesterName: 'An',
  projects: [],
  note: null,
  status: 'ACTIVE',
  createdBy: 'u',
  createdByName: 'HCNS',
};

const linked: CalendarDispatchHistory = {
  available: true,
  level: 'full',
  requestId: 'r1',
  entries: [{ id: 'h1', action: 'APPROVED', createdAt: at(2026, 12, 20, 9), actorName: 'Anh Duyệt', reason: null, requestId: 'r1', changes: [] }],
};

function mount(history: CalendarDispatchHistory | Error, over: Partial<React.ComponentProps<typeof DispatchDialog>> = {}) {
  const api = fakeApi({ dispatchHistory: jest.fn(async () => { if (history instanceof Error) throw history; return history; }) });
  const onSaved = jest.fn();
  render(<DispatchDialog api={api as unknown as CalendarApi} fleet={fleet} people={[]} dispatch={trip} defaults={{ startDate: '2026-12-21', startTime: '08:00', endTime: '17:00' }} canDispatch onSaved={onSaved} onClose={jest.fn()} {...over} />);
  return { api, onSaved };
}

describe('Điều chỉnh chuyến: lý do và lịch sử', () => {
  it('chuyến đã duyệt từ đăng ký: ô "Lý do điều chỉnh" bắt buộc; thiếu thì báo và không gọi máy chủ; đủ thì gửi kèm lý do', async () => {
    const { api, onSaved } = mount(linked);
    const field = await screen.findByLabelText(/Lý do điều chỉnh/);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.change(screen.getByLabelText('Nơi đến'), { target: { value: 'Đồng Nai' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    expect(await screen.findByText(/Nhập lý do điều chỉnh \(3 đến 500 ký tự\)/)).toBeTruthy();
    expect(api.updateDispatch).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: '  Khách đổi nơi đến  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(api.updateDispatch).toHaveBeenCalledWith('d1', expect.objectContaining({ destination: 'Đồng Nai', reason: 'Khách đổi nơi đến', requesterUserId: 'u-an' }));
  });

  it('chuyến xếp trực tiếp: lý do không bắt buộc (vẫn lưu được khi bỏ trống)', async () => {
    const { api, onSaved } = mount({ available: true, level: 'full', requestId: null, entries: [] });
    await screen.findByLabelText(/Lý do điều chỉnh/);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(api.updateDispatch).toHaveBeenCalledWith('d1', expect.objectContaining({ reason: null }));
  });

  it('chưa có bảng lịch sử: không có ô lý do, tab Lịch sử báo chưa khả dụng, lưu như cũ', async () => {
    const { api, onSaved } = mount({ available: false, level: 'full', requestId: null, entries: [] });
    await waitFor(() => expect(api.dispatchHistory).toHaveBeenCalled());
    expect(screen.queryByLabelText(/Lý do điều chỉnh/)).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /Lịch sử/ }));
    expect(await screen.findByText(/Lịch sử điều chỉnh chưa khả dụng/)).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Chi tiết' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it('tab Lịch sử: mới nhất trên cùng, hiện người làm, lý do và giá trị cũ sang mới (tên xe, tài xế)', async () => {
    mount({
      available: true,
      level: 'full',
      requestId: 'r1',
      entries: [
        { id: 'h2', action: 'UPDATED', createdAt: at(2026, 12, 21, 10), actorName: 'Chị Hà', reason: 'Xe cũ hỏng', requestId: 'r1', changes: [{ field: 'vehicle', label: 'Xe', from: '51A-111.11 (Innova)', to: '51B-222.22 (Transit)' }, { field: 'driver', label: 'Tài xế', from: null, to: 'Anh Tài' }] },
        linked.entries[0] as CalendarDispatchHistory['entries'][number],
      ],
    });
    fireEvent.click(await screen.findByRole('tab', { name: 'Lịch sử (2)' }));
    const list = await screen.findByRole('list', { name: 'Lịch sử điều chỉnh' });
    const first = within(list).getAllByRole('listitem')[0] as HTMLElement;
    expect(first.textContent).toContain('Điều chỉnh');
    expect(first.textContent).toContain('Chị Hà');
    expect(first.textContent).toContain('Lý do: Xe cũ hỏng');
    expect(first.textContent).toContain('51A-111.11 (Innova)');
    expect(first.textContent).toContain('51B-222.22 (Transit)');
    expect(first.textContent).toContain('Trống');
    expect(first.textContent).toContain('Anh Tài');
  });

  it('tài xế (mức cơ bản): thấy đổi gì, lúc nào, không có người làm và lý do', async () => {
    mount(
      { available: true, level: 'basic', requestId: null, entries: [{ id: 'h2', action: 'UPDATED', createdAt: at(2026, 12, 21, 10), actorName: null, reason: null, requestId: null, changes: [{ field: 'startAt', label: 'Giờ đi', from: '08:00 ngày 21/12/2026', to: '09:00 ngày 21/12/2026' }] }] },
      { canDispatch: false },
    );
    fireEvent.click(await screen.findByRole('tab', { name: 'Lịch sử (1)' }));
    const item = (await screen.findAllByRole('listitem'))[0] as HTMLElement;
    expect(item.textContent).toContain('Giờ đi');
    expect(item.textContent).not.toContain('Lý do');
    expect(screen.queryByLabelText(/Lý do điều chỉnh/)).toBeNull();
  });

  it('không có quyền xem lịch sử: báo lý do, hộp thoại vẫn dùng được', async () => {
    mount(new Error('Bạn không có quyền xem lịch sử chuyến này.'), { canDispatch: false });
    fireEvent.click(await screen.findByRole('tab', { name: /Lịch sử/ }));
    expect(await screen.findByText('Bạn không có quyền xem lịch sử chuyến này.')).toBeTruthy();
  });

  it('huỷ chuyến đã duyệt: bắt buộc nhập lý do trong hộp xác nhận rồi mới gọi máy chủ', async () => {
    const { api, onSaved } = mount(linked);
    await screen.findByLabelText(/Lý do điều chỉnh/);
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ lịch điều xe' }));
    const confirm = await screen.findByRole('button', { name: 'Huỷ lịch' });
    fireEvent.change(screen.getByPlaceholderText(/Lý do huỷ chuyến/), { target: { value: 'Khách huỷ hẹn' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('Đã huỷ lịch điều xe.'));
    expect(api.cancelDispatch).toHaveBeenCalledWith('d1', 'Khách huỷ hẹn');
  });
});
