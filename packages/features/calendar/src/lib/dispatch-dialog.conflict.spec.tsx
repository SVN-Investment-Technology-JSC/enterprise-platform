/** @jest-environment jsdom */
import type { CalendarDispatch, CalendarFleet } from '@enterprise-platform/contracts-calendar';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CalendarApi } from './calendar-api';
import { DispatchDialog } from './dispatch-dialog';
import { fakeApi } from '../test-support/fixtures';

const fleet: CalendarFleet = {
  vehicles: [
    { id: 'v1', plateNo: '43B-102.50', name: 'Fortuner', seats: 7, color: '#0ea5e9', active: true, sortOrder: 1, note: null },
    { id: 'v2', plateNo: '51A-111.11', name: 'Innova', seats: 7, color: '#22c55e', active: true, sortOrder: 2, note: null },
  ],
  drivers: [{ id: 'd1', userId: null, name: 'Anh Tài', phone: null, licenseNo: null, active: true, sortOrder: 1, note: null }],
};

const busy: CalendarDispatch = {
  id: 'busy1',
  vehicleId: 'v1',
  plateNo: '43B-102.50',
  vehicleName: 'Fortuner',
  vehicleColor: '#0ea5e9',
  driverId: 'd1',
  driverName: 'Anh Tài',
  startAt: new Date(2026, 11, 3, 7, 0).toISOString(),
  endAt: new Date(2026, 11, 3, 19, 0).toISOString(),
  destination: 'Bình Thuận',
  purpose: null,
  passengers: null,
  requesterUserId: null,
  requesterName: 'Phạm Viết Quân',
  projects: [{ id: 'p', code: 'DA-IMP-008', name: 'Dự án' }],
  note: null,
  status: 'ACTIVE',
  createdBy: 'u',
  createdByName: 'HCNS',
};

function mount(vehicleId: string, dispatches: CalendarDispatch[]) {
  const api = fakeApi({ dispatches: jest.fn(async () => ({ dispatches })) });
  render(
    <DispatchDialog
      api={api as unknown as CalendarApi}
      fleet={fleet}
      people={[]}
      dispatch={null}
      defaults={{ startDate: '2026-12-03', startTime: '08:00', endTime: '17:00', vehicleId }}
      canDispatch
      onSaved={jest.fn()}
      onClose={jest.fn()}
    />,
  );
  return api;
}

const saveButton = () => screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement;

describe('DispatchDialog: báo xe bận', () => {
  it('xe đã có lịch trùng giờ: cảnh báo kèm giờ, nơi đến, người dùng, dự án; không cho lưu', async () => {
    mount('v1', [busy]);
    expect(await screen.findByText(/Xe 43B-102.50 đã có lịch trùng giờ/)).toBeTruthy();
    expect(screen.getByText('07:00 03/12 - 19:00 03/12 (Bình Thuận · Phạm Viết Quân · DA-IMP-008)')).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
  });

  it('xe khác còn trống thì không cảnh báo và cho lưu', async () => {
    const api = mount('v2', [busy]);
    await waitFor(() => expect(api.dispatches).toHaveBeenCalled());
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    expect(screen.queryByText(/đã có lịch trùng giờ/)).toBeNull();
  });

  it('hỏi máy chủ đúng khoảng giờ đang chọn', async () => {
    const api = mount('v1', []);
    await waitFor(() => expect(api.dispatches).toHaveBeenCalledWith(new Date(2026, 11, 3, 8, 0).toISOString(), new Date(2026, 11, 3, 17, 0).toISOString()));
  });

  it('không kiểm được (lỗi mạng) thì không chặn: máy chủ vẫn kiểm khi lưu', async () => {
    const api = fakeApi({ dispatches: jest.fn(async () => { throw new Error('mất mạng'); }) });
    render(
      <DispatchDialog api={api as unknown as CalendarApi} fleet={fleet} people={[]} dispatch={null} defaults={{ startDate: '2026-12-03', startTime: '08:00', endTime: '17:00', vehicleId: 'v1' }} canDispatch onSaved={jest.fn()} onClose={jest.fn()} />,
    );
    await waitFor(() => expect(api.dispatches).toHaveBeenCalled());
    await waitFor(() => expect(saveButton().disabled).toBe(false));
  });
});

describe('DispatchDialog: nhiều khoảng thời gian', () => {
  const free: CalendarDispatch = { ...busy, id: 'mid', startAt: new Date(2026, 11, 3, 7, 0).toISOString(), endAt: new Date(2026, 11, 3, 19, 0).toISOString() };

  function mountMulti(over: Partial<{ dispatches: CalendarDispatch[] }> = {}) {
    const api = fakeApi({ dispatches: jest.fn(async () => ({ dispatches: over.dispatches ?? [] })) });
    const onSaved = jest.fn();
    render(
      <DispatchDialog
        api={api as unknown as CalendarApi}
        fleet={fleet}
        people={[]}
        dispatch={null}
        defaults={{ startDate: '2026-12-01', startTime: '07:00', endTime: '19:00', vehicleId: 'v1' }}
        canDispatch
        onSaved={onSaved}
        onClose={jest.fn()}
      />,
    );
    return { api, onSaved };
  }

  it('thêm và bỏ khoảng thời gian; khoảng mới bắt đầu ngày liền sau, giữ giờ', async () => {
    mountMulti();
    expect(screen.queryByRole('button', { name: /Bỏ khoảng thời gian/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Thêm khoảng thời gian/ }));
    expect(screen.getByRole('group', { name: 'Khoảng thời gian 2' })).toBeTruthy();
    expect((screen.getByLabelText('Giờ đi 2') as HTMLInputElement).value).toBe('07:00');
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ khoảng thời gian 2' }));
    expect(screen.queryByRole('group', { name: 'Khoảng thời gian 2' })).toBeNull();
  });

  it('xe bận giữa khoảng 01-05/12: bấm "Chia lại" ra hai khoảng 01-02 và 04-05; lưu gửi cả hai một lượt', async () => {
    const api = fakeApi({ dispatches: jest.fn(async () => ({ dispatches: [free] })), createDispatches: jest.fn(async () => ({ dispatches: [] })) });
    const onSaved = jest.fn();
    render(
      <DispatchDialog
        api={api as unknown as CalendarApi}
        fleet={fleet}
        people={[]}
        dispatch={null}
        defaults={{ startDate: '2026-12-01', endDate: '2026-12-05', startTime: '07:00', endTime: '19:00', vehicleId: 'v1' }}
        canDispatch
        onSaved={onSaved}
        onClose={jest.fn()}
      />,
    );
    expect(await screen.findByText(/Xe 43B-102.50 đã có lịch trùng giờ/)).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Chia lại, bỏ các ngày bận' }));
    expect(screen.getByRole('group', { name: 'Khoảng thời gian 1' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Khoảng thời gian 2' })).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(/đã có lịch trùng giờ/)).toBeNull());
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    fireEvent.click(saveButton());
    await waitFor(() => expect(api.createDispatches).toHaveBeenCalledTimes(1));
    const body = api.createDispatches.mock.calls[0][0];
    expect(body.vehicleId).toBe('v1');
    expect(body.periods).toEqual([
      { startAt: new Date(2026, 11, 1, 7, 0).toISOString(), endAt: new Date(2026, 11, 2, 19, 0).toISOString() },
      { startAt: new Date(2026, 11, 4, 7, 0).toISOString(), endAt: new Date(2026, 11, 5, 19, 0).toISOString() },
    ]);
    expect('startAt' in body).toBe(false);
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('Đã điều xe cho 2 khoảng thời gian.'));
  });

  it('khoảng chỉ một ngày bận thì không có nút chia', async () => {
    mount('v1', [free]);
    expect(await screen.findByText(/Xe 43B-102.50 đã có lịch trùng giờ/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Chia lại/ })).toBeNull();
  });
});
