import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MeetingButton, MeetingDialog } from './meeting-dialog';
import type { Meeting, MeetingApi } from './meeting-api';

const mockToast = { success: jest.fn(), error: jest.fn() };
// Tuỳ chọn của thông báo thành công (nút "Chia sẻ" sau khi tạo).
const mockToastOptions: { action?: { label: string; onClick: () => void } }[] = [];
jest.mock('@enterprise-platform/shared-ui', () => {
  const actual = jest.requireActual('@enterprise-platform/shared-ui');
  return {
    toast: {
      success: (m: string, options?: { action?: { label: string; onClick: () => void } }) => {
        mockToastOptions.push(options ?? {});
        mockToast.success(m);
      },
      error: (m: string) => mockToast.error(m),
    },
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
const mockDirect = jest.fn();
jest.mock('../chat-api', () => ({ chatApi: { send: (...args: unknown[]) => mockSend(...args), direct: (...args: unknown[]) => mockDirect(...args) } }));
// Hội thoại sẵn có: một nhóm và chat 1-1 với Bình. Võ Em chưa có hội thoại (chia sẻ thì mở 1-1 rồi gửi).
const mockConversations = [
  { id: 'g-hc', kind: 'group', title: 'Nhóm Hành chính', memberCount: 12, peerUserId: null },
  { id: 'g-kt', kind: 'group', title: 'Nhóm Kỹ thuật', memberCount: 8, peerUserId: null },
  { id: 'd-binh', kind: 'direct', title: null, memberCount: 2, peerUserId: 'u-binh' },
];
jest.mock('../chat-context', () => ({ useChat: () => ({ me: { userId: 'u-me', fullName: 'Nguyễn Văn A', email: 'a@savina.vn' }, conversations: mockConversations }) }));
jest.mock('../conversation-avatar', () => ({ ConversationAvatar: () => null }));
jest.mock('../user-avatar', () => ({ UserAvatar: () => null }));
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
  mockSend.mockReset().mockResolvedValue({});
  mockDirect.mockReset().mockImplementation(async (userId: string) => ({ id: `d-${userId}` }));
  mockToastOptions.length = 0;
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
  it('người tổ chức là chính mình; ngay dưới là chức danh/phòng ban CỦA NGƯỜI TẠO (chỉ đọc); chưa có sơ đồ tổ chức thì ẩn ô này', async () => {
    mockOrg = { status: 'ready', data: mockOrgData };
    const view = render(<MeetingDialog api={fakeApi()} onClose={jest.fn()} />);
    expect((screen.getByLabelText('Người tổ chức') as HTMLInputElement).value).toBe('Nguyễn Văn A');
    const role = screen.getByLabelText('Chức danh/Phòng ban') as HTMLInputElement;
    expect(role.value).toBe('Giám đốc · Hành chính');
    expect(role.readOnly).toBe(true);
    // Thứ tự theo mẫu: Người tổ chức → Chức danh/Phòng ban → Tên cuộc họp.
    const order = [screen.getByLabelText('Người tổ chức'), role, titleInput()];
    expect(order[0]!.compareDocumentPosition(order[1]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(order[1]!.compareDocumentPosition(order[2]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await screen.findByText('Họp của Bình');
    view.unmount();
    mockOrg = { data: null, status: 'idle' };
    render(<MeetingDialog api={fakeApi()} onClose={jest.fn()} />);
    expect(screen.queryByLabelText('Chức danh/Phòng ban')).toBeNull();
    await screen.findByText('Họp của Bình');
  });

  it('một màn: khung đường dẫn (ô link mờ + Tạo cuộc họp + hàng "Chưa mời ai" và nút Mời), ô khách và bảng danh sách cùng hiện; không có giờ kết thúc', async () => {
    render(<MeetingDialog api={fakeApi()} onClose={jest.fn()} />);
    expect(screen.getByRole('dialog', { name: 'Họp trực tuyến' })).toBeTruthy();
    expect(linkInput().value).toBe('');
    const box = screen.getByRole('region', { name: 'Đường dẫn phòng họp' });
    expect(within(box).getByRole('button', { name: 'Tạo cuộc họp' })).toBeTruthy();
    expect(within(box).getByText('Chưa mời ai')).toBeTruthy();
    expect(within(box).getByRole('button', { name: 'Mời người tham gia' }).textContent).toBe(' Mời');
    // Không còn khối "Người tham gia" riêng phía trên tên cuộc họp.
    expect(screen.queryByText('Người tham gia')).toBeNull();
    expect(screen.queryByLabelText('Giờ kết thúc')).toBeNull();
    expect(screen.getByText('Tên cuộc họp và thời gian bắt đầu')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sao chép link' })).toBeNull();
    expect(screen.getByLabelText('Cho phép khách tham gia cuộc họp')).toBeTruthy();
    const table = await screen.findByRole('table');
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
    // Chỉ giờ BẮT ĐẦU: không gửi endAt.
    expect(api.create).toHaveBeenCalledWith({
      title: 'Giao ban tuần',
      scheduledAt: new Date('2026-12-07T16:00:00').toISOString(),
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

  it('phòng vừa tạo: thông báo có nút "Chia sẻ" mở hộp chia sẻ; Vào họp ở menu "…"; đang trong cuộc gọi khác thì báo, không mở', async () => {
    const fresh: Meeting = { ...meeting, id: 'm9', title: 'Giao ban tuần 49' };
    const onClose = await create(fakeApi({ create: jest.fn(async () => fresh) }), 'Giao ban tuần 49');
    await screen.findByText('Giao ban tuần 49');
    await waitFor(() => expect(mockToastOptions.some((options) => options.action?.label === 'Chia sẻ')).toBe(true));
    act(() => mockToastOptions.find((options) => options.action)!.action!.onClick());
    expect(screen.getByRole('dialog', { name: 'Chia sẻ vào chat' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
    expect(screen.queryByRole('dialog', { name: 'Chia sẻ vào chat' })).toBeNull();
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

  it('bảng đúng 3 cột Tên phòng họp | Link | Chi tiết; menu "…" có đủ mục; Sao chép link và Vào họp dùng đúng mã', async () => {
    const onClose = await openList(fakeApi());
    const headers = within(screen.getByRole('table')).getAllByRole('columnheader').map((cell) => cell.textContent?.trim());
    expect(headers).toEqual([expect.stringMatching(/^Tên phòng họp/), expect.stringMatching(/^Link/), expect.stringMatching(/^Chi tiết/)]);
    const items = within(openRowMenu('Giao ban tuần')).getAllByRole('menuitem').map((item) => item.textContent?.trim());
    expect(items).toEqual(['Xem chi tiết', 'Vào họp', 'Sao chép link', 'Chia sẻ vào chat', 'Thu hồi']);
    fireEvent.mouseDown(document.body);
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

  it('menu đóng khi bấm ra ngoài; "Chia sẻ vào chat" trong menu mở hộp chia sẻ của đúng phòng', async () => {
    await openList(fakeApi());
    openRowMenu('Họp của Bình');
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(within(openRowMenu('Họp của Bình')).getByRole('menuitem', { name: /Chia sẻ vào chat/ }));
    const dialog = screen.getByRole('dialog', { name: 'Chia sẻ vào chat' });
    expect(within(dialog).getByLabelText('Nội dung tin').textContent).toContain('Họp của Bình');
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

describe('MeetingDialog: người tham gia (hàng "N thành viên" + Mời trong khung đường dẫn, chọn hàng loạt)', () => {
  const openPicker = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Mời người tham gia' }));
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
    // Hàng mời trong khung đường dẫn: "3 thành viên".
    const box = screen.getByRole('region', { name: 'Đường dẫn phòng họp' });
    expect(within(box).getByText('3 thành viên')).toBeTruthy();
    const chosen = within(box).getByRole('list', { name: 'Người tham gia' });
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
    expect(within(box).getByText('2 thành viên')).toBeTruthy();
    // Bấm "N thành viên" để ẩn/hiện chip (form gọn khi mời đông).
    fireEvent.click(within(box).getByRole('button', { name: /2 thành viên/ }));
    expect(within(box).queryByRole('list', { name: 'Người tham gia' })).toBeNull();
    fireEvent.click(within(box).getByRole('button', { name: /2 thành viên/ }));
    expect(within(box).getByRole('list', { name: 'Người tham gia' })).toBeTruthy();
    fireEvent.change(titleInput(), { target: { value: 'Họp kế hoạch' } });
    fireEvent.click(createButton());
    await waitFor(() => expect(api.create).toHaveBeenCalled());
    const sent = (api.create as jest.Mock).mock.calls[0]![0] as { title: string; participantUserIds: string[] };
    expect(sent.title).toBe('Họp kế hoạch');
    expect([...sent.participantUserIds].sort()).toEqual(['u-binh', 'u-chi']);
    await waitFor(() => expect(within(box).getByText('Chưa mời ai')).toBeTruthy());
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
    expect(within(screen.getByRole('region', { name: 'Đường dẫn phòng họp' })).getByText('Chưa mời ai')).toBeTruthy();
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

  it('chỉ giờ bắt đầu: không có ô giờ kết thúc, tạo chỉ gửi scheduledAt (không endAt)', async () => {
    const api = fakeApi();
    render(<MeetingDialog api={api} onClose={jest.fn()} />);
    expect(screen.queryByLabelText('Giờ kết thúc')).toBeNull();
    fireEvent.change(titleInput(), { target: { value: 'Họp' } });
    fireEvent.change(screen.getByLabelText('Ngày bắt đầu'), { target: { value: '2026-12-20' } });
    fireEvent.change(screen.getByLabelText('Giờ bắt đầu'), { target: { value: '09:00' } });
    fireEvent.click(createButton());
    await waitFor(() => expect(api.create).toHaveBeenCalledWith({ title: 'Họp', scheduledAt: new Date('2026-12-20T09:00:00').toISOString() }));
    expect((api.create as jest.Mock).mock.calls[0]![0]).not.toHaveProperty('endAt');
  });

  it('danh sách: phòng mình tạo + phòng được mời; dòng phụ giờ bắt đầu + N thành viên; đủ link (không rút gọn), link khách chỉ phòng mình tạo; "Xem chi tiết" có người tham gia kèm chức danh', async () => {
    const owned: Meeting = {
      ...meeting,
      isOwner: true,
      role: 'owner',
      allowGuests: true,
      guestUrl: 'https://erp.svndts.com/meet/k7m2x9qp4t?org=cccccccc-0000-4000-8000-000000000001',
      scheduledAt: new Date('2026-12-20T09:00:00').toISOString(),
      participants: [
        { userId: 'u-binh', name: 'Trần Bình', positionName: 'Trưởng phòng', unitName: 'Hành chính' },
        { userId: 'u-em', name: 'Võ Em', positionName: null, unitName: 'Kỹ thuật' },
      ],
    };
    const invited: Meeting = { ...others, isOwner: false, role: 'invited', createdByName: 'Bình', allowGuests: true, participants: [{ userId: 'u-me', name: 'Nguyễn Văn A', positionName: null, unitName: null }] };
    render(<MeetingDialog api={fakeApi({ mine: jest.fn(async () => [owned, invited]) })} onClose={jest.fn()} />);
    const ownRow = (await screen.findByText('Giao ban tuần')).closest('tr') as HTMLElement;
    expect(within(ownRow).getByText('Chủ phòng')).toBeTruthy();
    expect(within(ownRow).getByText(owned.url)).toBeTruthy();
    expect(within(ownRow).getByText(owned.guestUrl!)).toBeTruthy();
    expect(within(ownRow).getByText('Link của tôi')).toBeTruthy();
    expect(within(ownRow).getByText('Link khách')).toBeTruthy();
    expect(within(ownRow).getByText('2 thành viên')).toBeTruthy();
    expect(within(ownRow).getByText('09:00 20/12/2026')).toBeTruthy();
    // Danh sách người tham gia không nằm trong bảng mà ở "Xem chi tiết".
    expect(within(ownRow).queryByText('Trần Bình')).toBeNull();
    // Nút sao chép nhỏ cạnh từng link.
    fireEvent.click(within(ownRow).getByRole('button', { name: 'Sao chép link khách' }));
    await waitFor(() => expect(mockCopy).toHaveBeenCalledWith(owned.guestUrl));
    fireEvent.click(within(openRowMenu('Giao ban tuần')).getByRole('menuitem', { name: /Xem chi tiết/ }));
    const details = screen.getByRole('dialog', { name: 'Giao ban tuần' });
    expect(within(details).getByText('Người tham gia (2)')).toBeTruthy();
    expect(within(details).getByText('Trần Bình')).toBeTruthy();
    expect(within(details).getByText('Trưởng phòng · Hành chính')).toBeTruthy();
    expect(within(details).getByText('Kỹ thuật')).toBeTruthy();
    expect(within(details).getByText('09:00 20/12/2026')).toBeTruthy();
    expect(within(details).getByText(owned.guestUrl!)).toBeTruthy();
    fireEvent.click(within(details).getByText('Đóng', { selector: 'button' }));
    expect(screen.queryByRole('dialog', { name: 'Giao ban tuần' })).toBeNull();
    const invitedRow = screen.getByText('Họp của Bình').closest('tr') as HTMLElement;
    expect(within(invitedRow).getByText('Mời bởi Bình')).toBeTruthy();
    expect(within(invitedRow).getByText('1 thành viên')).toBeTruthy();
    expect(within(invitedRow).queryByText('Link khách')).toBeNull();
    expect(within(invitedRow).getByText(others.url)).toBeTruthy();
    expect(within(invitedRow).queryByText(/\?org=/)).toBeNull();
    // Người được mời: không thu hồi, không bật/tắt khách.
    const menu = openRowMenu('Họp của Bình');
    expect(within(menu).queryByRole('menuitem', { name: /Thu hồi/ })).toBeNull();
    expect(within(menu).queryByLabelText(/Cho phép khách tham gia/)).toBeNull();
    expect(within(menu).getByRole('menuitem', { name: /Vào họp/ })).toBeTruthy();
  });
});

describe('MeetingDialog: Chia sẻ vào chat', () => {
  const guestUrl = 'https://erp.svndts.com/meet/k7m2x9qp4t?org=cccccccc-0000-4000-8000-000000000001';
  const owned: Meeting = { ...meeting, isOwner: true, allowGuests: true, guestUrl, scheduledAt: new Date('2026-12-20T09:00:00').toISOString() };
  const invited: Meeting = { ...others, isOwner: false, role: 'invited', createdByName: 'Bình', allowGuests: true };
  const openShare = async (title: string) => {
    render(<MeetingDialog api={fakeApi({ mine: jest.fn(async () => [owned, invited]) })} onClose={jest.fn()} />);
    await screen.findByText(title);
    fireEvent.click(within(openRowMenu(title)).getByRole('menuitem', { name: /Chia sẻ vào chat/ }));
    return screen.getByRole('dialog', { name: 'Chia sẻ vào chat' });
  };
  const pick = (dialog: HTMLElement, name: RegExp | string) => fireEvent.click(within(within(dialog).getByRole('listbox', { name: 'Nơi nhận' })).getByRole('option', { name }));

  it('gửi một lần tới NHIỀU nhóm và người (người chưa có hội thoại thì mở 1-1); tin có ghi chú, tên, giờ bắt đầu, link; báo "Đã chia sẻ vào N cuộc trò chuyện."', async () => {
    const dialog = await openShare('Giao ban tuần');
    pick(dialog, /Nhóm Hành chính/);
    pick(dialog, /Nhóm Kỹ thuật/);
    // Tìm không dấu: "vo em" ra Võ Em (chưa có hội thoại).
    fireEvent.change(within(dialog).getByLabelText('Tìm nơi nhận'), { target: { value: 'vo em' } });
    pick(dialog, /Võ Em/);
    fireEvent.change(within(dialog).getByLabelText('Ghi chú thêm vào tin'), { target: { value: 'Nhớ chuẩn bị số liệu' } });
    expect(within(dialog).getByText('Đã chọn 3 nơi nhận')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Gửi (3)' }));
    await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith('Đã chia sẻ vào 3 cuộc trò chuyện.'));
    expect(mockDirect).toHaveBeenCalledTimes(1);
    expect(mockDirect).toHaveBeenCalledWith('u-em');
    expect(mockSend.mock.calls.map((call) => call[0])).toEqual(['g-hc', 'g-kt', 'd-u-em']);
    const body = (mockSend.mock.calls[0]![1] as { body: string }).body;
    expect(body.startsWith('Nhớ chuẩn bị số liệu\n\nMời bạn tham gia cuộc họp "Giao ban tuần" (')).toBe(true);
    expect(body).toContain(meeting.url);
    // Mặc định KHÔNG kèm link khách.
    expect(body).not.toContain('?org=');
    expect(screen.queryByRole('dialog', { name: 'Chia sẻ vào chat' })).toBeNull();
  });

  it('chủ phòng (đang bật khách) tích "Kèm link cho khách" thì tin có link khách; người được mời không thấy tuỳ chọn này và không bao giờ gửi link khách', async () => {
    let dialog = await openShare('Giao ban tuần');
    expect((within(dialog).getByLabelText('Kèm link cho khách') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(within(dialog).getByLabelText('Kèm link cho khách'));
    expect(within(dialog).getByLabelText('Nội dung tin').textContent).toContain(guestUrl);
    pick(dialog, /Nhóm Hành chính/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Gửi (1)' }));
    await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
    expect((mockSend.mock.calls[0]![1] as { body: string }).body).toContain(guestUrl);
    cleanup();
    mockSend.mockClear();
    dialog = await openShare('Họp của Bình');
    expect(within(dialog).queryByLabelText('Kèm link cho khách')).toBeNull();
    pick(dialog, /Nhóm Kỹ thuật/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Gửi (1)' }));
    await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
    const body = (mockSend.mock.calls[0]![1] as { body: string }).body;
    expect(body).toContain(others.url);
    expect(body).not.toContain('?org=');
  });

  it('một nơi lỗi: nói rõ nơi lỗi, các nơi khác vẫn gửi; "Thử lại" riêng nơi lỗi, không gửi trùng nơi đã gửi', async () => {
    mockSend.mockImplementation(async (id: string) => {
      if (id === 'g-kt') throw new Error('Bạn không còn trong nhóm này.');
      return {};
    });
    const dialog = await openShare('Giao ban tuần');
    pick(dialog, /Nhóm Hành chính/);
    pick(dialog, /Nhóm Kỹ thuật/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Gửi (2)' }));
    await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Chưa gửi được tới Nhóm Kỹ thuật.'));
    const chosen = within(dialog).getByRole('list', { name: 'Nơi nhận đã chọn' });
    expect(within(chosen).getByText('Đã gửi')).toBeTruthy();
    expect(within(chosen).getByText('Lỗi: Bạn không còn trong nhóm này.')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Chia sẻ vào chat' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Gửi lại nơi lỗi (1)' })).toBeTruthy();
    mockSend.mockReset().mockResolvedValue({});
    fireEvent.click(within(chosen).getByRole('button', { name: 'Thử lại: Nhóm Kỹ thuật' }));
    await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith('Đã chia sẻ vào 2 cuộc trò chuyện.'));
    // Lần thử lại chỉ gửi nơi lỗi.
    expect(mockSend.mock.calls.map((call) => call[0])).toEqual(['g-kt']);
  });

  it('chọn lại người đã có chat 1-1 (Bình) qua tìm kiếm thì hiện hội thoại sẵn có, không mở hội thoại mới', async () => {
    const dialog = await openShare('Giao ban tuần');
    fireEvent.change(within(dialog).getByLabelText('Tìm nơi nhận'), { target: { value: 'binh' } });
    const options = within(within(dialog).getByRole('listbox', { name: 'Nơi nhận' })).getAllByRole('option');
    expect(options).toHaveLength(1);
    pick(dialog, /Trần Bình/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Gửi (1)' }));
    await waitFor(() => expect(mockSend).toHaveBeenCalledWith('d-binh', expect.anything()));
    expect(mockDirect).not.toHaveBeenCalled();
  });
});
