import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MeetingButton, MeetingDialog } from './meeting-dialog';
import type { Meeting, MeetingApi } from './meeting-api';

const mockToast = { success: jest.fn(), error: jest.fn() };
jest.mock('@enterprise-platform/shared-ui', () => ({ toast: { success: (m: string) => mockToast.success(m), error: (m: string) => mockToast.error(m) } }));
jest.mock('@enterprise-platform/shared-ui/date-picker', () => ({
  DateTimePickerInput: ({ value, onChange, id }: { value: string; onChange: (v: string) => void; id: string }) => (
    <input id={id} aria-label="Giờ dự kiến" value={value} onChange={(event) => onChange(event.target.value)} />
  ),
}));
const mockSend = jest.fn();
jest.mock('../chat-api', () => ({ chatApi: { send: (...args: unknown[]) => mockSend(...args) } }));
jest.mock('../chat-context', () => ({ useChat: () => ({ me: { userId: 'u-me' } }) }));
const mockCopy = jest.fn();
jest.mock('../clipboard', () => ({ copyText: (text: string) => mockCopy(text) }));
jest.mock('../forward-dialog', () => ({
  ForwardDialog: ({ body, title, forward, onClose }: { body: string; title: string; forward: (ids: string[]) => Promise<void>; onClose: () => void }) => (
    <div role="dialog" aria-label={title}>
      <pre>{body}</pre>
      <button type="button" onClick={() => void forward(['conv-1', 'conv-2']).then(onClose)}>
        Gửi tới hội thoại
      </button>
    </div>
  ),
}));
let mockOpener: { busy: boolean; open: jest.Mock } | null = null;
jest.mock('./call-button', () => ({ useMeetingOpener: () => mockOpener }));

const meeting: Meeting = { id: 'm1', code: 'k7m2x9qp4t', url: 'https://erp.svndts.com/meet/k7m2x9qp4t', title: 'Giao ban tuần', createdBy: 'u-me', createdAt: '2026-12-06T02:00:00.000Z' };
const others: Meeting = { id: 'm2', code: 'zz9yy8xx7w', url: 'https://erp.svndts.com/meet/zz9yy8xx7w', title: 'Họp của Bình', createdBy: 'u-peer' };
const fakeApi = (over: Partial<MeetingApi> = {}): MeetingApi => ({
  create: jest.fn(async () => meeting),
  mine: jest.fn(async () => [meeting, others]),
  byCode: jest.fn(),
  remove: jest.fn(async () => undefined),
  join: jest.fn(),
  ...over,
});

beforeEach(() => {
  mockToast.success.mockReset();
  mockToast.error.mockReset();
  mockSend.mockReset();
  mockCopy.mockReset().mockResolvedValue(true);
  mockOpener = { busy: false, open: jest.fn() };
});
afterEach(() => cleanup());

const create = async (api: MeetingApi, title = 'Giao ban tuần') => {
  const onClose = jest.fn();
  render(<MeetingDialog api={api} onClose={onClose} />);
  fireEvent.change(screen.getByLabelText('Tên cuộc họp'), { target: { value: title } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Tạo cuộc họp' }).find((b) => b.getAttribute('role') !== 'tab') as HTMLElement);
  await waitFor(() => expect(screen.queryByLabelText('Tên cuộc họp') === null || screen.queryByRole('alert') !== null || screen.queryByDisplayValue(meeting.url) !== null).toBe(true));
  return onClose;
};

describe('MeetingDialog: tạo cuộc họp', () => {
  it('tên bắt buộc: để trống thì báo lỗi và không gọi máy chủ', async () => {
    const api = fakeApi();
    render(<MeetingDialog api={api} onClose={jest.fn()} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Tạo cuộc họp' }).find((b) => b.getAttribute('role') !== 'tab') as HTMLElement);
    expect((await screen.findByRole('alert')).textContent).toBe('Nhập tên cuộc họp.');
    expect(api.create).not.toHaveBeenCalled();
  });

  it('gửi tên, giờ dự kiến (ISO) và mô tả; xong hiện link với Sao chép, Gửi vào chat, Vào họp ngay', async () => {
    const api = fakeApi();
    render(<MeetingDialog api={api} onClose={jest.fn()} />);
    fireEvent.change(screen.getByLabelText('Tên cuộc họp'), { target: { value: '  Giao ban   tuần ' } });
    fireEvent.change(screen.getByLabelText('Giờ dự kiến'), { target: { value: '2026-12-07T09:00:00.000Z' } });
    fireEvent.change(screen.getByLabelText(/Mô tả/), { target: { value: 'Tuần 49' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Tạo cuộc họp' }).find((b) => b.getAttribute('role') !== 'tab') as HTMLElement);
    expect(await screen.findByDisplayValue(meeting.url)).toBeTruthy();
    expect(api.create).toHaveBeenCalledWith({ title: 'Giao ban tuần', scheduledAt: '2026-12-07T09:00:00.000Z', description: 'Tuần 49' });
    expect(screen.getByRole('button', { name: /Sao chép link/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Gửi vào chat/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Vào họp ngay/ })).toBeTruthy();
  });

  it('lỗi từ máy chủ hiện trong hộp và hộp được giữ nguyên', async () => {
    await create(fakeApi({ create: jest.fn(async () => { throw new Error('Bạn tạo quá nhiều cuộc họp.'); }) }));
    expect((await screen.findByRole('alert')).textContent).toBe('Bạn tạo quá nhiều cuộc họp.');
    expect(screen.getByLabelText('Tên cuộc họp')).toBeTruthy();
  });

  it('Sao chép link: chép đúng link và báo; chép không được thì báo lỗi', async () => {
    await create(fakeApi());
    fireEvent.click(await screen.findByRole('button', { name: /Sao chép link/ }));
    await waitFor(() => expect(mockCopy).toHaveBeenCalledWith(meeting.url));
    await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith('Đã sao chép link cuộc họp.'));
    mockCopy.mockResolvedValue(false);
    fireEvent.click(screen.getByRole('button', { name: /Sao chép link/ }));
    await waitFor(() => expect(mockToast.error).toHaveBeenCalled());
  });

  it('Gửi vào chat: đăng tên và link thành tin ở từng hội thoại đã chọn', async () => {
    mockSend.mockResolvedValue({});
    await create(fakeApi());
    fireEvent.click(await screen.findByRole('button', { name: /Gửi vào chat/ }));
    const dialog = screen.getByRole('dialog', { name: 'Gửi link họp vào chat' });
    expect(within(dialog).getByText(/Mời bạn tham gia cuộc họp "Giao ban tuần"/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Gửi tới hội thoại' }));
    const body = 'Mời bạn tham gia cuộc họp "Giao ban tuần":\nhttps://erp.svndts.com/meet/k7m2x9qp4t';
    await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(2));
    expect(mockSend).toHaveBeenNthCalledWith(1, 'conv-1', { body });
    expect(mockSend).toHaveBeenNthCalledWith(2, 'conv-2', { body });
  });

  it('Vào họp ngay: mở cuộc họp bằng mã rồi đóng hộp; đang trong cuộc gọi khác thì báo, không mở', async () => {
    const onClose = await create(fakeApi());
    mockOpener!.busy = true;
    fireEvent.click(await screen.findByRole('button', { name: /Vào họp ngay/ }));
    expect(mockToast.error).toHaveBeenCalledWith('Bạn đang trong một cuộc gọi khác.');
    expect(mockOpener!.open).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    mockOpener!.busy = false;
    fireEvent.click(screen.getByRole('button', { name: /Vào họp ngay/ }));
    expect(mockOpener!.open).toHaveBeenCalledWith('k7m2x9qp4t');
    expect(onClose).toHaveBeenCalled();
  });
});

describe('MeetingDialog: Cuộc họp của tôi', () => {
  const openList = async (api: MeetingApi) => {
    const onClose = jest.fn();
    render(<MeetingDialog api={api} onClose={onClose} initialTab="mine" />);
    await screen.findByText('Giao ban tuần');
    return onClose;
  };

  it('liệt kê cuộc họp với link; Sao chép và Vào họp dùng đúng mã', async () => {
    const onClose = await openList(fakeApi());
    expect(screen.getByText('Họp của Bình')).toBeTruthy();
    const row = screen.getByText('Giao ban tuần').closest('li') as HTMLElement;
    expect(within(row).getByText(meeting.url)).toBeTruthy();
    fireEvent.click(within(row).getByRole('button', { name: /Sao chép/ }));
    await waitFor(() => expect(mockCopy).toHaveBeenCalledWith(meeting.url));
    fireEvent.click(within(row).getByRole('button', { name: /Vào họp/ }));
    expect(mockOpener!.open).toHaveBeenCalledWith('k7m2x9qp4t');
    expect(onClose).toHaveBeenCalled();
  });

  it('chỉ người tạo thấy nút Thu hồi; thu hồi phải xác nhận rồi mới xoá khỏi danh sách', async () => {
    const api = fakeApi();
    await openList(api);
    const mine = screen.getByText('Giao ban tuần').closest('li') as HTMLElement;
    const theirs = screen.getByText('Họp của Bình').closest('li') as HTMLElement;
    expect(within(theirs).queryByRole('button', { name: /Thu hồi/ })).toBeNull();
    fireEvent.click(within(mine).getByRole('button', { name: /Thu hồi/ }));
    expect(api.remove).not.toHaveBeenCalled();
    fireEvent.click(within(mine).getByRole('button', { name: 'Xác nhận thu hồi' }));
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith('m1'));
    await waitFor(() => expect(screen.queryByText('Giao ban tuần')).toBeNull());
    expect(screen.getByText('Họp của Bình')).toBeTruthy();
  });

  it('rỗng thì hướng dẫn tạo; lỗi tải thì có nút Thử lại', async () => {
    const empty = fakeApi({ mine: jest.fn(async () => []) });
    render(<MeetingDialog api={empty} onClose={jest.fn()} initialTab="mine" />);
    expect(await screen.findByText(/Bạn chưa có cuộc họp nào/)).toBeTruthy();
    cleanup();
    const mine = jest.fn().mockRejectedValueOnce(new Error('Không tải được.')).mockResolvedValue([meeting]);
    render(<MeetingDialog api={fakeApi({ mine })} onClose={jest.fn()} initialTab="mine" />);
    expect((await screen.findByRole('alert')).textContent).toBe('Không tải được.');
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(await screen.findByText('Giao ban tuần')).toBeTruthy();
  });
});

describe('MeetingButton', () => {
  it('có tooltip "Họp" và mở hộp; trang không có tính năng họp thì ẩn', () => {
    const view = render(<MeetingButton />);
    const button = screen.getByRole('button', { name: 'Họp' });
    expect(button.getAttribute('title')).toMatch(/Họp bằng link/);
    fireEvent.click(button);
    expect(screen.getByRole('dialog', { name: 'Họp bằng link' })).toBeTruthy();
    view.unmount();
    mockOpener = null;
    expect(render(<MeetingButton />).container.textContent).toBe('');
  });
});

describe('MeetingDialog: khách (người ngoài, không tài khoản)', () => {
  const guestMeeting: Meeting = { ...meeting, allowGuests: true, guestUrl: 'https://erp.svndts.com/meet/k7m2x9qp4t?org=cccccccc-0000-4000-8000-000000000001' };

  it('tạo có tích "Cho khách tham gia": gửi allowGuests, hiện link khách và nút sao chép lời mời cho khách', async () => {
    const create = jest.fn(async () => guestMeeting);
    render(<MeetingDialog onClose={jest.fn()} api={fakeApi({ create })} />);
    fireEvent.change(screen.getByLabelText('Tên cuộc họp'), { target: { value: 'Họp với đối tác' } });
    fireEvent.click(screen.getByLabelText(/Cho khách tham gia/));
    fireEvent.click(screen.getByRole('button', { name: 'Tạo cuộc họp' }));
    await waitFor(() => expect(create).toHaveBeenCalledWith({ title: 'Họp với đối tác', allowGuests: true }));
    expect((await screen.findByLabelText('Link cho khách (người ngoài công ty)') as HTMLInputElement).value).toBe(guestMeeting.guestUrl);
    mockCopy.mockResolvedValue(true);
    fireEvent.click(screen.getByRole('button', { name: /Sao chép lời mời cho khách/ }));
    await waitFor(() => expect(mockCopy).toHaveBeenCalledWith(expect.stringContaining(guestMeeting.guestUrl!)));
  });

  it('không tích thì không gửi allowGuests và không có link khách', async () => {
    const create = jest.fn(async () => meeting);
    render(<MeetingDialog onClose={jest.fn()} api={fakeApi({ create })} />);
    fireEvent.change(screen.getByLabelText('Tên cuộc họp'), { target: { value: 'Nội bộ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo cuộc họp' }));
    await waitFor(() => expect(create).toHaveBeenCalledWith({ title: 'Nội bộ' }));
    await screen.findByLabelText('Link cuộc họp');
    expect(screen.queryByLabelText('Link cho khách (người ngoài công ty)')).toBeNull();
  });

  it('Cuộc họp của tôi: người tạo bật/tắt cho khách; người khác không thấy ô này', async () => {
    const setGuests = jest.fn(async () => guestMeeting);
    render(<MeetingDialog onClose={jest.fn()} api={fakeApi({ setGuests })} initialTab="mine" />);
    const toggles = await screen.findAllByLabelText(/Cho khách tham gia/);
    expect(toggles).toHaveLength(1);
    fireEvent.click(toggles[0]!);
    await waitFor(() => expect(setGuests).toHaveBeenCalledWith('m1', true));
    expect(await screen.findByLabelText('Link cho khách (người ngoài công ty)')).toBeTruthy();
    expect(mockToast.success).toHaveBeenCalled();
  });
});
