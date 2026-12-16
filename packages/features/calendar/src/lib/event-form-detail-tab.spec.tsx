import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { EventFormDetailTab } from './event-form-detail-tab';
import { emptyForm, meetingRoomRequest, type EventForm } from './event-form-model';
import { fakeApi, SETTINGS } from '../test-support/fixtures';
import type { CalendarApi } from './calendar-api';

jest.mock('@enterprise-platform/shared-ui/date-picker', () => ({
  DatePickerInput: ({ value }: { value: string }) => <input readOnly value={value} />,
  TimePickerInput: ({ value }: { value: string }) => <input readOnly value={value} />,
}));

const online = (over: Partial<EventForm> = {}): EventForm => ({
  ...emptyForm('u-me', SETTINGS, { startDate: '2026-12-20', startTime: '09:00', endTime: '10:30' }),
  mode: 'ONLINE',
  title: 'Họp kế hoạch',
  ...over,
});

function Harness({ api, initial }: { readonly api: CalendarApi; readonly initial: EventForm }) {
  const [form, setForm] = useState(initial);
  return (
    <EventFormDetailTab
      form={form}
      errors={{}}
      settings={SETTINGS}
      api={api}
      index={null}
      groups={[]}
      names={{}}
      canBookRooms={false}
      roomConflicts={[]}
      onChange={setForm}
      onGroupsChange={() => undefined}
    />
  );
}

describe('Lịch Online: nút "Tạo phòng họp"', () => {
  it('tạo phòng bằng tiêu đề + giờ BẮT ĐẦU của lịch (không gửi giờ kết thúc), KHÔNG mời ai (lịch tự báo), rồi điền link vào ô đường dẫn', async () => {
    const api = fakeApi();
    render(<Harness api={api as unknown as CalendarApi} initial={online()} />);
    fireEvent.click(screen.getByRole('button', { name: /Tạo phòng họp/ }));
    await waitFor(() => expect((screen.getByLabelText(/Đường dẫn họp trực tuyến/) as HTMLInputElement).value).toBe('https://erp.test/meet/k3m9x2tq7d4h'));
    expect(api.createMeetingRoom).toHaveBeenCalledWith({
      title: 'Họp kế hoạch',
      scheduledAt: new Date('2026-12-20T09:00:00').toISOString(),
    });
    expect((api.createMeetingRoom as jest.Mock).mock.calls[0]![0]).not.toHaveProperty('participantUserIds');
    expect((api.createMeetingRoom as jest.Mock).mock.calls[0]![0]).not.toHaveProperty('endAt');
  });

  it('chưa có tiêu đề thì báo, không gọi máy chủ; lỗi máy chủ hiện dưới ô; vẫn dán link ngoài được', async () => {
    const api = fakeApi({ createMeetingRoom: jest.fn(async () => { throw new Error('Tính năng họp bằng link chưa bật.'); }) });
    const { unmount } = render(<Harness api={api as unknown as CalendarApi} initial={online({ title: '  ' })} />);
    fireEvent.click(screen.getByRole('button', { name: /Tạo phòng họp/ }));
    expect(await screen.findByText('Nhập tiêu đề lịch trước khi tạo phòng họp.')).toBeTruthy();
    expect(api.createMeetingRoom).not.toHaveBeenCalled();
    unmount();
    render(<Harness api={api as unknown as CalendarApi} initial={online()} />);
    fireEvent.click(screen.getByRole('button', { name: /Tạo phòng họp/ }));
    expect(await screen.findByText('Tính năng họp bằng link chưa bật.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Đường dẫn họp trực tuyến/), { target: { value: 'https://meet.google.com/abc' } });
    expect((screen.getByLabelText(/Đường dẫn họp trực tuyến/) as HTMLInputElement).value).toBe('https://meet.google.com/abc');
  });

  it('lịch Trực tiếp thì không có nút', () => {
    render(<Harness api={fakeApi() as unknown as CalendarApi} initial={online({ mode: 'OFFLINE' })} />);
    expect(screen.queryByRole('button', { name: /Tạo phòng họp/ })).toBeNull();
  });
});

describe('meetingRoomRequest', () => {
  it('cả ngày thì không đặt giờ; chỉ gửi giờ bắt đầu (không endAt); tên cắt 120 ký tự', () => {
    expect(meetingRoomRequest(online({ allDay: true }))).toEqual({ title: 'Họp kế hoạch' });
    expect(meetingRoomRequest(online())).toEqual({ title: 'Họp kế hoạch', scheduledAt: new Date('2026-12-20T09:00:00').toISOString() });
    expect(meetingRoomRequest(online({ endTime: '08:00' }))).toEqual({ title: 'Họp kế hoạch', scheduledAt: new Date('2026-12-20T09:00:00').toISOString() });
    const long = meetingRoomRequest(online({ title: 'x'.repeat(200) }));
    expect('title' in long && long.title).toHaveLength(120);
  });
});
