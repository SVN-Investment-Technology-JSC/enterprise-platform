import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MeetingButton, MeetingDialog } from './meeting-dialog';
import type { Meeting, MeetingApi } from './meeting-api';

const mockToast = { success: jest.fn(), error: jest.fn() };
jest.mock('@enterprise-platform/shared-ui', () => {
  const actual = jest.requireActual('@enterprise-platform/shared-ui');
  return {
    toast: { success: (m: string) => mockToast.success(m), error: (m: string) => mockToast.error(m) },
    DataGrid: actual.DataGrid,
    OrgPeopleTree: actual.OrgPeopleTree,
    unitUserIds: actual.unitUserIds,
  };
});
type MockPickerProps = { value: string; onChange: (v: string) => void; disabled?: boolean; 'aria-label': string };
jest.mock('@enterprise-platform/shared-ui/date-picker', () => {
  const Field = ({ value, onChange, disabled, 'aria-label': label }: MockPickerProps) => (
    <input aria-label={label} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} />
  );
  return { DatePickerInput: Field, TimePickerInput: Field };
});
const mockSend = jest.fn();
jest.mock('../chat-api', () => ({ chatApi: { send: (...args: unknown[]) => mockSend(...args) } }));
jest.mock('../chat-context', () => ({ useChat: () => ({ me: { userId: 'u-me', fullName: 'Nguyễn Văn A', email: 'a@savina.vn' } }) }));
let mockOrg: { data: unknown; status: string } = { data: null, status: 'idle' };
// Danh bạ (người đang hoạt động) và sơ đồ tổ chức: Hành chính (Bình - Trưởng phòng, Chi - Chuyên viên) có phòng con Văn thư (Dung - Chuyên viên);
// Kỹ thuật (Em - Chuyên viên). Bản thân (u-me) cũng thuộc Hành chính nhưng không bao giờ được chọn.
const mockPeople = [
  { id: 'u-binh', fullName: 'Trần Bình', email: 'b@savina.vn', avatarVersion: null },
  { id: 'u-chi', fullName: 'Lê Chi', email: 'c@savina.vn', avatarVersion: null },
  { id: 'u-dung', fullName: 'Phạm Dung', email: 'd@savina.vn', avatarVersion: null },
  { id: 'u-em', fullName: 'Võ Em', email: 'e@savina.vn', avatarVersion: null },
  { id: 'u-me', fullName: 'Nguyễn Văn A', email: 'a@savina.vn', avatarVersion: null },
];
const mockOrgData = {
  units: [
    { id: 'hc', name: 'Hành chính', parentId: null, sortOrder: 0 },
    { id: 'vt', name: 'Văn thư', parentId: 'hc', sortOrder: 0 },
    { id: 'kt', name: 'Kỹ thuật', parentId: null, sortOrder: 1 },
  ],
  placements: [
    { userId: 'U-BINH', unitId: 'hc', positionName: 'Trưởng phòng' },
    { userId: 'u-chi', unitId: 'hc', positionName: 'Chuyên viên' },
    { userId: 'u-dung', unitId: 'vt', positionName: 'Chuyên viên' },
    { userId: 'u-em', unitId: 'kt', positionName: 'Chuyên viên' },
    { userId: 'u-me', unitId: 'hc', positionName: 'Giám đốc' },
  ],
};
jest.mock('../people-directory', () => {
  const { buildPeopleIndex } = jest.requireActual('@enterprise-platform/shared-ui');
  return {
    useOrganization: () => mockOrg,
    usePeople: () => ({ people: mockPeople, byId: new Map(mockPeople.map((person) => [person.id, person])) }),
    ensureOrganization: async () => undefined,
    useOrganizationIndex: (_enabled: boolean, omit?: ReadonlySet<string>) => {
      const data = mockOrg.data as typeof mockOrgData | null;
      if (!data) return { index: null, status: 'loading' };
      const place = new Map(data.placements.map((entry) => [entry.userId.toLowerCase(), entry]));
      return {
        status: 'ready',
        index: buildPeopleIndex({
          units: data.units,
          people: mockPeople
            .filter((person) => !omit?.has(person.id))
            .map((person) => ({ userId: person.id, name: person.fullName, positionName: place.get(person.id)?.positionName ?? null, unitId: place.get(person.id)?.unitId ?? null })),
        }),
      };
    },
  };
});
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
  mockOrg = { data: null, status: 'idle' };
});
afterEach(() => cleanup());

const createButton = () => screen.getByRole('button', { name: 'Tạo cuộc họp' });
const linkInput = () => screen.getByLabelText('Link cuộc họp') as HTMLInputElement;
const titleInput = () => screen.getByLabelText('Tên cuộc họp') as HTMLInputElement;

const create = async (api: MeetingApi, title = 'Giao ban tuần') => {
  const onClose = jest.fn();
  render(<MeetingDialog api={api} onClose={onClose} />);
  fireEvent.change(titleInput(), { target: { value: title } });
  fireEvent.click(createButton());
  await waitFor(() => expect(api.create).toHaveBeenCalled());
  return onClose;
};

/** Mở menu "…" của một dòng trong bảng danh sách phòng họp. */
const openRowMenu = (title: string) => {
  fireEvent.click(screen.getByRole('button', { name: `Chi tiết: ${title}` }));
  return screen.getByRole('menu', { name: `Thao tác: ${title}` });
};

describe('MeetingDialog: bố cục theo mẫu', () => {
  it('người tổ chức là chính mình; không còn ô chức danh/phòng ban của người tạo', async () => {
    render(<MeetingDialog api={fakeApi()} onClose={jest.fn()} />);
    expect((screen.getByLabelText('Người tổ chức') as HTMLInputElement).value).toBe('Nguyễn Văn A');
    expect(screen.queryByLabelText('Chức danh/Phòng ban')).toBeNull();
    expect(screen.getByText('Chưa chọn ai')).toBeTruthy();
    await screen.findByText('Họp của Bình');
  });

  it('một màn: khung đường dẫn (ô link mờ + Tạo cuộc họp), ô khách và bảng danh sách phòng họp cùng hiện', async () => {
    render(<MeetingDialog api={fakeApi()} onClose={jest.fn()} />);
    expect(screen.getByRole('dialog', { name: 'Họp trực tuyến' })).toBeTruthy();
    expect(linkInput().value).toBe('');
    expect(screen.queryByRole('button', { name: 'Sao chép link' })).toBeNull();
    expect(screen.getByLabelText('Cho phép khách tham gia cuộc họp')).toBeTruthy();
    const table = await screen.findByRole('table');
    expect(within(table).getByText('Tên phòng họp')).toBeTruthy();
    expect(within(table).getByText(meeting.url)).toBeTruthy();
  });
});

describe('MeetingDialog: tạo cuộc họp', () => {
  it('tên bắt buộc: để trống thì báo lỗi và không gọi máy chủ', async () => {
    const api = fakeApi();
    render(<MeetingDialog api={api} onClose={jest.fn()} />);
    fireEvent.click(createButton());
    expect((await screen.findByRole('alert')).textContent).toBe('Nhập tên cuộc họp.');
    expect(api.create).not.toHaveBeenCalled();
  });

  it('gửi tên, thời gian bắt đầu (ISO) và mô tả; tạo xong form trống ngay, link tự sao chép, phòng mới lên đầu danh sách và được tô sáng', async () => {
    const fresh: Meeting = { ...meeting, id: 'm9', code: 'nn8mm7ll6k', url: 'https://erp.svndts.com/meet/nn8mm7ll6k', title: 'Giao ban tuần 49' };
    const api = fakeApi({ create: jest.fn(async () => fresh) });
    render(<MeetingDialog api={api} onClose={jest.fn()} />);
    await screen.findByText('Họp của Bình');
    fireEvent.change(titleInput(), { target: { value: '  Giao ban   tuần ' } });
    fireEvent.change(screen.getByLabelText('Ngày bắt đầu'), { target: { value: '2026-12-07' } });
    fireEvent.change(screen.getByLabelText('Giờ bắt đầu'), { target: { value: '16:00' } });
    fireEvent.click(screen.getByRole('button', { name: '+ Thêm mô tả' }));
    fireEvent.change(screen.getByLabelText('Mô tả'), { target: { value: 'Tuần 49' } });
    fireEvent.click(screen.getByLabelText('Cho phép khách tham gia cuộc họp'));
    fireEvent.click(createButton());
    await screen.findByText('Giao ban tuần 49');
    // Chọn giờ bắt đầu thì giờ kết thúc tự gợi ý +60 phút.
    expect(api.create).toHaveBeenCalledWith({
      title: 'Giao ban tuần',
      scheduledAt: new Date('2026-12-07T16:00:00').toISOString(),
      endAt: new Date('2026-12-07T17:00:00').toISOString(),
      description: 'Tuần 49',
      allowGuests: true,
    });
    // Form trống ngay để tạo tiếp, không còn nhánh "đã tạo" trên form.
    expect(titleInput().value).toBe('');
    expect(titleInput().readOnly).toBe(false);
    expect((screen.getByLabelText('Ngày bắt đầu') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Giờ bắt đầu') as HTMLInputElement).value).toBe('');
    expect(screen.queryByLabelText('Mô tả')).toBeNull();
    expect((screen.getByLabelText('Cho phép khách tham gia cuộc họp') as HTMLInputElement).checked).toBe(false);
    expect(linkInput().value).toBe('');
    expect(createButton()).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Tạo cuộc họp khác' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Vào họp ngay/ })).toBeNull();
    // Link tự sao chép, báo gộp.
    await waitFor(() => expect(mockCopy).toHaveBeenCalledWith(fresh.url));
    await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith('Đã tạo cuộc họp và sao chép link.'));
    // Dòng mới nằm đầu danh sách và được tô sáng.
    const rows = within(screen.getByRole('table')).getAllByRole('row');
    expect(within(rows[1]!).getByText(fresh.url)).toBeTruthy();
    expect(rows[1]!.className).toMatch(/meetingRowNew/);
    expect(rows[2]!.className).not.toMatch(/meetingRowNew/);
  });

  it('tạo được phòng thứ hai liên tiếp; dòng sáng chuyển sang phòng mới nhất', async () => {
    const first: Meeting = { ...meeting, id: 'a1', code: 'aaaa1111aa', url: 'https://erp.svndts.com/meet/aaaa1111aa', title: 'Phòng A' };
    const second: Meeting = { ...meeting, id: 'b2', code: 'bbbb2222bb', url: 'https://erp.svndts.com/meet/bbbb2222bb', title: 'Phòng B' };
    const api = fakeApi({ create: jest.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second) });
    render(<MeetingDialog api={api} onClose={jest.fn()} />);
    await screen.findByText('Họp của Bình');
    fireEvent.change(titleInput(), { target: { value: 'Phòng A' } });
    fireEvent.click(createButton());
    await screen.findByText('Phòng A');
    await waitFor(() => expect(titleInput().value).toBe(''));
    fireEvent.change(titleInput(), { target: { value: 'Phòng B' } });
    fireEvent.click(createButton());
    await screen.findByText('Phòng B');
    expect(api.create).toHaveBeenNthCalledWith(2, { title: 'Phòng B' });
    const rows = within(screen.getByRole('table')).getAllByRole('row');
    expect(within(rows[1]!).getByText('Phòng B')).toBeTruthy();
    expect(within(rows[2]!).getByText('Phòng A')).toBeTruthy();
    expect(rows[1]!.className).toMatch(/meetingRowNew/);
    expect(rows[2]!.className).not.toMatch(/meetingRowNew/);
  });

  it('không sao chép được thì vẫn là tạo thành công, chỉ báo "Đã tạo cuộc họp."', async () => {
    mockCopy.mockResolvedValue(false);
    await create(fakeApi({ create: jest.fn(async () => ({ ...meeting, id: 'm9', title: 'Phòng mới' })) }));
    await screen.findByText('Phòng mới');
    await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith('Đã tạo cuộc họp.'));
    expect(mockToast.error).not.toHaveBeenCalled();
    expect(titleInput().value).toBe('');
  });

  it('ngày và giờ chọn riêng: có ngày thiếu giờ thì báo; chọn giờ trước thì lấy ngày hôm nay', async () => {
    const api = fakeApi();
    render(<MeetingDialog api={api} onClose={jest.fn()} />);
    fireEvent.change(titleInput(), { target: { value: 'Họp' } });
    fireEvent.change(screen.getByLabelText('Ngày bắt đầu'), { target: { value: '2026-12-07' } });
    fireEvent.click(createButton());
    expect((await screen.findByRole('alert')).textContent).toBe('Chọn giờ bắt đầu.');
    expect(api.create).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Ngày bắt đầu'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Giờ bắt đầu'), { target: { value: '08:30' } });
    const today = new Date();
    const day = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    expect((screen.getByLabelText('Ngày bắt đầu') as HTMLInputElement).value).toBe(day);
  });

  it('lỗi từ máy chủ: báo trong hộp, giữ nguyên dữ liệu form để sửa, không sao chép gì', async () => {
    const api = fakeApi({ create: jest.fn(async () => { throw new Error('Bạn tạo quá nhiều cuộc họp.'); }) });
    render(<MeetingDialog api={api} onClose={jest.fn()} />);
    fireEvent.change(titleInput(), { target: { value: 'Giao ban tuần' } });
    fireEvent.click(screen.getByRole('button', { name: '+ Thêm mô tả' }));
    fireEvent.change(screen.getByLabelText('Mô tả'), { target: { value: 'Tuần 49' } });
    fireEvent.click(screen.getByLabelText('Cho phép khách tham gia cuộc họp'));
    fireEvent.click(createButton());
    expect((await screen.findByRole('alert')).textContent).toBe('Bạn tạo quá nhiều cuộc họp.');
    expect(titleInput().value).toBe('Giao ban tuần');
    expect(titleInput().readOnly).toBe(false);
    expect((screen.getByLabelText('Mô tả') as HTMLTextAreaElement).value).toBe('Tuần 49');
    expect((screen.getByLabelText('Cho phép khách tham gia cuộc họp') as HTMLInputElement).checked).toBe(true);
    expect(mockCopy).not.toHaveBeenCalled();
    expect(createButton()).toBeTruthy();
  });

  it('phòng vừa tạo: Mời (gửi vào chat) và Vào họp ở menu "…" của dòng; đang trong cuộc gọi khác thì báo, không mở', async () => {
    mockSend.mockResolvedValue({});
    const fresh: Meeting = { ...meeting, id: 'm9', title: 'Giao ban tuần 49' };
    const onClose = await create(fakeApi({ create: jest.fn(async () => fresh) }), 'Giao ban tuần 49');
    await screen.findByText('Giao ban tuần 49');
    fireEvent.click(within(openRowMenu('Giao ban tuần 49')).getByRole('menuitem', { name: /Mời: gửi vào chat/ }));
    const dialog = screen.getByRole('dialog', { name: 'Gửi link họp vào chat' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Gửi tới hội thoại' }));
    const body = 'Mời bạn tham gia cuộc họp "Giao ban tuần 49":\nhttps://erp.svndts.com/meet/k7m2x9qp4t';
    await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(2));
    expect(mockSend).toHaveBeenNthCalledWith(1, 'conv-1', { body });
    mockOpener!.busy = true;
    fireEvent.click(within(openRowMenu('Giao ban tuần 49')).getByRole('menuitem', { name: /Vào họp/ }));
    expect(mockToast.error).toHaveBeenCalledWith('Bạn đang trong một cuộc gọi khác.');
    expect(mockOpener!.open).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    mockOpener!.busy = false;
    fireEvent.click(within(openRowMenu('Giao ban tuần 49')).getByRole('menuitem', { name: /Vào họp/ }));
    expect(mockOpener!.open).toHaveBeenCalledWith('k7m2x9qp4t');
    expect(onClose).toHaveBeenCalled();
  });
});

describe('MeetingDialog: Danh sách phòng họp', () => {
  const openList = async (api: MeetingApi) => {
    const onClose = jest.fn();
    render(<MeetingDialog api={api} onClose={onClose} />);
    await screen.findByText('Giao ban tuần');
    return onClose;
  };

  it('bảng Tên | Link | Chi tiết; menu "…" có Sao chép link và Vào họp dùng đúng mã', async () => {
    const onClose = await openList(fakeApi());
    expect(screen.getByText('Họp của Bình')).toBeTruthy();
    const row = screen.getByText('Giao ban tuần').closest('tr') as HTMLElement;
    expect(within(row).getByText(meeting.url)).toBeTruthy();
    fireEvent.click(within(openRowMenu('Giao ban tuần')).getByRole('menuitem', { name: /Sao chép link/ }));
    await waitFor(() => expect(mockCopy).toHaveBeenCalledWith(meeting.url));
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(within(openRowMenu('Giao ban tuần')).getByRole('menuitem', { name: /Vào họp/ }));
    expect(mockOpener!.open).toHaveBeenCalledWith('k7m2x9qp4t');
    expect(onClose).toHaveBeenCalled();
  });

  it('menu đóng khi bấm ra ngoài; Mời trong menu mở hộp gửi vào chat', async () => {
    await openList(fakeApi());
    openRowMenu('Họp của Bình');
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(within(openRowMenu('Họp của Bình')).getByRole('menuitem', { name: /Mời: gửi vào chat/ }));
    const dialog = screen.getByRole('dialog', { name: 'Gửi link họp vào chat' });
    expect(within(dialog).getByText(/Họp của Bình/)).toBeTruthy();
  });

  it('chỉ người tạo thấy Thu hồi; thu hồi phải xác nhận rồi mới xoá khỏi danh sách', async () => {
    const api = fakeApi();
    await openList(api);
    expect(within(openRowMenu('Họp của Bình')).queryByRole('menuitem', { name: /Thu hồi/ })).toBeNull();
    fireEvent.mouseDown(document.body);
    const menu = openRowMenu('Giao ban tuần');
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Thu hồi/ }));
    expect(api.remove).not.toHaveBeenCalled();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Xác nhận thu hồi' }));
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith('m1'));
    await waitFor(() => expect(screen.queryByText('Giao ban tuần')).toBeNull());
    expect(screen.getByText('Họp của Bình')).toBeTruthy();
  });

  it('rỗng thì báo chưa có; lỗi tải thì có nút Thử lại', async () => {
    const empty = fakeApi({ mine: jest.fn(async () => []) });
    render(<MeetingDialog api={empty} onClose={jest.fn()} />);
    expect(await screen.findByText('Chưa có cuộc họp nào.')).toBeTruthy();
    cleanup();
    const mine = jest.fn().mockRejectedValueOnce(new Error('Không tải được.')).mockResolvedValue([meeting]);
    render(<MeetingDialog api={fakeApi({ mine })} onClose={jest.fn()} />);
    expect((await screen.findByRole('alert')).textContent).toBe('Không tải được.');
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(await screen.findByText('Giao ban tuần')).toBeTruthy();
  });
});

describe('MeetingButton', () => {
  it('có tooltip "Họp" và mở hộp; trang không có tính năng họp thì ẩn', () => {
    const view = render(<MeetingButton />);
    const button = screen.getByRole('button', { name: 'Họp' });
    expect(button.getAttribute('title')).toMatch(/Họp trực tuyến/);
    fireEvent.click(button);
    expect(screen.getByRole('dialog', { name: 'Họp trực tuyến' })).toBeTruthy();
    view.unmount();
    mockOpener = null;
    expect(render(<MeetingButton />).container.textContent).toBe('');
  });
});

describe('MeetingDialog: khách (người ngoài, không tài khoản)', () => {
  const guestMeeting: Meeting = { ...meeting, allowGuests: true, guestUrl: 'https://erp.svndts.com/meet/k7m2x9qp4t?org=cccccccc-0000-4000-8000-000000000001' };

  it('tạo có tích "Cho phép khách tham gia": gửi allowGuests; phòng mới có nhãn "Có khách" và menu có sao chép lời mời cho khách', async () => {
    const created: Meeting = { ...guestMeeting, id: 'm9', title: 'Họp với đối tác' };
    const create = jest.fn(async () => created);
    render(<MeetingDialog onClose={jest.fn()} api={fakeApi({ create })} />);
    await screen.findByText('Họp của Bình');
    fireEvent.change(titleInput(), { target: { value: 'Họp với đối tác' } });
    fireEvent.click(screen.getByLabelText('Cho phép khách tham gia cuộc họp'));
    fireEvent.click(createButton());
    await waitFor(() => expect(create).toHaveBeenCalledWith({ title: 'Họp với đối tác', allowGuests: true }));
    const row = (await screen.findByText('Họp với đối tác')).closest('tr') as HTMLElement;
    expect(within(row).getByText('Có khách')).toBeTruthy();
    // Ô khách trên form trở về mặc định cho phòng sắp tạo.
    expect((screen.getByLabelText('Cho phép khách tham gia cuộc họp') as HTMLInputElement).checked).toBe(false);
    mockCopy.mockClear();
    fireEvent.click(within(openRowMenu('Họp với đối tác')).getByRole('menuitem', { name: /Sao chép lời mời cho khách/ }));
    await waitFor(() => expect(mockCopy).toHaveBeenCalledWith(expect.stringContaining(guestMeeting.guestUrl!)));
  });

  it('không tích thì không gửi allowGuests', async () => {
    const create = jest.fn(async () => ({ ...meeting, id: 'm9', title: 'Nội bộ' }));
    render(<MeetingDialog onClose={jest.fn()} api={fakeApi({ create })} />);
    fireEvent.change(titleInput(), { target: { value: 'Nội bộ' } });
    fireEvent.click(createButton());
    await waitFor(() => expect(create).toHaveBeenCalledWith({ title: 'Nội bộ' }));
    const row = (await screen.findByText('Nội bộ')).closest('tr') as HTMLElement;
    expect(within(row).queryByText('Có khách')).toBeNull();
  });

  it('danh sách: người tạo bật/tắt cho khách trong menu; người khác không thấy ô này', async () => {
    const setGuests = jest.fn(async () => guestMeeting);
    render(<MeetingDialog onClose={jest.fn()} api={fakeApi({ setGuests })} />);
    await screen.findByText('Giao ban tuần');
    expect(within(openRowMenu('Họp của Bình')).queryByLabelText(/Cho phép khách tham gia/)).toBeNull();
    fireEvent.mouseDown(document.body);
    fireEvent.click(within(openRowMenu('Giao ban tuần')).getByLabelText(/Cho phép khách tham gia/));
    await waitFor(() => expect(setGuests).toHaveBeenCalledWith('m1', true));
    expect(mockToast.success).toHaveBeenCalled();
    expect(await screen.findByText('Có khách')).toBeTruthy();
    const menu = screen.getByRole('menu', { name: 'Thao tác: Giao ban tuần' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Sao chép lời mời cho khách/ }));
    await waitFor(() => expect(mockCopy).toHaveBeenCalledWith(expect.stringContaining(guestMeeting.guestUrl!)));
  });
});

describe('MeetingDialog: người tham gia (chọn hàng loạt) và giờ kết thúc', () => {
  const openPicker = () => {
    fireEvent.click(screen.getByRole('button', { name: /Chọn người|Thêm\/bớt/ }));
    return screen.getByRole('dialog', { name: 'Chọn người tham gia' });
  };

  it('mặc định chọn theo phòng ban: tích cả "Hành chính" chọn mọi người kể cả phòng con Văn thư, không gồm chính mình; form hiện chip nhóm', async () => {
    mockOrg = { status: 'ready', data: mockOrgData };
    const api = fakeApi({ create: jest.fn(async () => ({ ...meeting, id: 'm9', title: 'Họp kế hoạch' })) });
    render(<MeetingDialog api={api} onClose={jest.fn()} />);
    const picker = openPicker();
    expect(within(picker).getByRole('tab', { name: 'Phòng ban' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(within(picker).getAllByRole('checkbox').find((box) => /Hành chính/.test(box.getAttribute('aria-label') ?? '')) as HTMLElement);
    expect(within(picker).getByRole('status').textContent).toBe('Đã chọn 3 · sẽ mời 3 người');
    fireEvent.click(within(picker).getByRole('button', { name: 'Xong' }));
    const chosen = screen.getByRole('list', { name: 'Người tham gia' });
    // Một chip cho cả phòng ban (kèm phòng con), không phải 3 chip người.
    expect(within(chosen).getByText('Hành chính · 3 người')).toBeTruthy();
    expect(within(chosen).queryByText('Trần Bình')).toBeNull();
    // Bấm chip để xem và bớt từng người.
    fireEvent.click(within(chosen).getByRole('button', { name: /Hành chính · 3 người: xem từng người/ }));
    const members = within(chosen).getByRole('list', { name: 'Thành viên Hành chính' });
    expect(within(members).getByText('Phạm Dung')).toBeTruthy();
    fireEvent.click(within(members).getByRole('button', { name: 'Bỏ Phạm Dung' }));
    // Không còn đủ cả phòng: còn 2 người trực thuộc Hành chính thành chip "một phần".
    expect(within(chosen).getByText('Hành chính · 2 người')).toBeTruthy();
    fireEvent.change(titleInput(), { target: { value: 'Họp kế hoạch' } });
    fireEvent.click(createButton());
    await waitFor(() => expect(api.create).toHaveBeenCalled());
    const sent = (api.create as jest.Mock).mock.calls[0]![0] as { title: string; participantUserIds: string[] };
    expect(sent.title).toBe('Họp kế hoạch');
    expect([...sent.participantUserIds].sort()).toEqual(['u-binh', 'u-chi']);
    await waitFor(() => expect(screen.getByText('Chưa chọn ai')).toBeTruthy());
    await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith('Đã tạo cuộc họp, đã mời 2 người và sao chép link.'));
  });

  it('cây phòng ban: tích một người thì phòng ở trạng thái "một phần"; tích phòng con chỉ chọn người phòng con', () => {
    mockOrg = { status: 'ready', data: mockOrgData };
    render(<MeetingDialog api={fakeApi()} onClose={jest.fn()} />);
    const picker = openPicker();
    const unitBox = () => within(picker).getByLabelText('Chọn cả đơn vị Hành chính') as HTMLInputElement;
    fireEvent.click(within(picker).getByRole('button', { name: 'Mở Văn thư' }));
    fireEvent.click(within(picker).getByLabelText('Chọn cả đơn vị Văn thư'));
    expect(within(picker).getByRole('status').textContent).toBe('Đã chọn 1 · sẽ mời 1 người');
    expect(unitBox().indeterminate).toBe(true);
    expect(unitBox().checked).toBe(false);
    fireEvent.click(unitBox());
    expect(unitBox().checked).toBe(true);
    expect(unitBox().indeterminate).toBe(false);
    expect(within(picker).getByRole('status').textContent).toBe('Đã chọn 3 · sẽ mời 3 người');
  });

  it('theo chức danh: tích "Chuyên viên" chọn mọi người giữ chức danh ở mọi phòng; chip theo chức danh; bỏ cả nhóm', () => {
    mockOrg = { status: 'ready', data: mockOrgData };
    render(<MeetingDialog api={fakeApi()} onClose={jest.fn()} />);
    const picker = openPicker();
    fireEvent.click(within(picker).getByRole('tab', { name: 'Chức danh' }));
    fireEvent.click(within(picker).getByLabelText('Chọn chức danh Chuyên viên'));
    expect(within(picker).getByRole('status').textContent).toBe('Đã chọn 3 · sẽ mời 3 người');
    fireEvent.click(within(picker).getByRole('button', { name: 'Xong' }));
    const chosen = screen.getByRole('list', { name: 'Người tham gia' });
    expect(within(chosen).getByText('Chuyên viên · 3 người')).toBeTruthy();
    fireEvent.click(within(chosen).getByRole('button', { name: 'Bỏ cả nhóm Chuyên viên' }));
    expect(screen.getByText('Chưa chọn ai')).toBeTruthy();
  });

  it('cá nhân: tìm rồi "Chọn tất cả" kết quả lọc; "Bỏ chọn tất cả"; Huỷ giữ nguyên lựa chọn cũ', () => {
    mockOrg = { status: 'ready', data: mockOrgData };
    render(<MeetingDialog api={fakeApi()} onClose={jest.fn()} />);
    let picker = openPicker();
    fireEvent.click(within(picker).getByRole('tab', { name: 'Cá nhân' }));
    // Bản thân không có trong danh sách chọn.
    expect(within(picker).queryByText('Nguyễn Văn A')).toBeNull();
    fireEvent.change(within(picker).getByLabelText('Tìm người'), { target: { value: 'chuyen vien' } });
    fireEvent.click(within(picker).getByRole('button', { name: 'Chọn tất cả (3)' }));
    expect(within(picker).getByRole('status').textContent).toBe('Đã chọn 3 · sẽ mời 3 người');
    fireEvent.click(within(picker).getByRole('button', { name: 'Bỏ chọn tất cả' }));
    expect(within(picker).getByRole('status').textContent).toBe('Chưa chọn ai');
    fireEvent.change(within(picker).getByLabelText('Tìm người'), { target: { value: '' } });
    fireEvent.click(within(picker).getByText('Trần Bình'));
    fireEvent.click(within(picker).getByRole('button', { name: 'Xong' }));
    expect(within(screen.getByRole('list', { name: 'Người tham gia' })).getByText('Trần Bình')).toBeTruthy();
    picker = openPicker();
    fireEvent.click(within(picker).getByRole('button', { name: 'Bỏ chọn tất cả' }));
    fireEvent.click(within(picker).getByRole('button', { name: 'Huỷ' }));
    expect(within(screen.getByRole('list', { name: 'Người tham gia' })).getByText('Trần Bình')).toBeTruthy();
  });

  it('giờ kết thúc: chọn giờ bắt đầu thì gợi ý +60 phút; kết thúc không sau bắt đầu thì báo; tạo gửi endAt', async () => {
    const api = fakeApi();
    render(<MeetingDialog api={api} onClose={jest.fn()} />);
    expect((screen.getByLabelText('Giờ kết thúc') as HTMLInputElement).disabled).toBe(true);
    fireEvent.change(titleInput(), { target: { value: 'Họp' } });
    fireEvent.change(screen.getByLabelText('Ngày bắt đầu'), { target: { value: '2026-12-20' } });
    fireEvent.change(screen.getByLabelText('Giờ bắt đầu'), { target: { value: '09:00' } });
    expect((screen.getByLabelText('Giờ kết thúc') as HTMLInputElement).value).toBe('10:00');
    fireEvent.change(screen.getByLabelText('Giờ kết thúc'), { target: { value: '08:30' } });
    fireEvent.click(createButton());
    expect((await screen.findByRole('alert')).textContent).toBe('Giờ kết thúc phải sau giờ bắt đầu.');
    expect(api.create).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Giờ kết thúc'), { target: { value: '10:30' } });
    fireEvent.click(createButton());
    await waitFor(() =>
      expect(api.create).toHaveBeenCalledWith({
        title: 'Họp',
        scheduledAt: new Date('2026-12-20T09:00:00').toISOString(),
        endAt: new Date('2026-12-20T10:30:00').toISOString(),
      }),
    );
  });

  it('danh sách: phòng mình tạo + phòng được mời; đủ link (không rút gọn), link khách chỉ phòng mình tạo, người tham gia kèm chức danh', async () => {
    const owned: Meeting = {
      ...meeting,
      isOwner: true,
      role: 'owner',
      allowGuests: true,
      guestUrl: 'https://erp.svndts.com/meet/k7m2x9qp4t?org=cccccccc-0000-4000-8000-000000000001',
      scheduledAt: new Date('2026-12-20T09:00:00').toISOString(),
      endAt: new Date('2026-12-20T10:00:00').toISOString(),
      participants: [{ userId: 'u-binh', name: 'Trần Bình', positionName: 'Trưởng phòng', unitName: 'Hành chính' }],
    };
    const invited: Meeting = { ...others, isOwner: false, role: 'invited', createdByName: 'Bình', allowGuests: true, participants: [{ userId: 'u-me', name: 'Nguyễn Văn A', positionName: null, unitName: null }] };
    render(<MeetingDialog api={fakeApi({ mine: jest.fn(async () => [owned, invited]) })} onClose={jest.fn()} />);
    const ownRow = (await screen.findByText('Giao ban tuần')).closest('tr') as HTMLElement;
    expect(within(ownRow).getByText('Chủ phòng')).toBeTruthy();
    expect(within(ownRow).getByText(owned.url)).toBeTruthy();
    expect(within(ownRow).getByText(owned.guestUrl!)).toBeTruthy();
    expect(within(ownRow).getByText('Trần Bình')).toBeTruthy();
    expect(within(ownRow).getByText('Trưởng phòng · Hành chính')).toBeTruthy();
    expect(within(ownRow).getByText(/09:00 20\/12\/2026 – 10:00/)).toBeTruthy();
    const invitedRow = screen.getByText('Họp của Bình').closest('tr') as HTMLElement;
    expect(within(invitedRow).getByText('Mời bởi Bình')).toBeTruthy();
    expect(within(invitedRow).getByText(others.url)).toBeTruthy();
    expect(within(invitedRow).queryByText(/\?org=/)).toBeNull();
    // Người được mời: không thu hồi, không bật/tắt khách.
    const menu = openRowMenu('Họp của Bình');
    expect(within(menu).queryByRole('menuitem', { name: /Thu hồi/ })).toBeNull();
    expect(within(menu).queryByLabelText(/Cho phép khách tham gia/)).toBeNull();
    expect(within(menu).getByRole('menuitem', { name: /Vào họp/ })).toBeTruthy();
  });
});

