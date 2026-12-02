/** @jest-environment jsdom */
import type { ChatConversationView, ChatPerson, PeopleOrganization } from '@enterprise-platform/contracts-chat';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { chatApi } from './chat-api';
import { CreateGroupDialog, GroupInfoDialog } from './group-dialog';
import { resetOrganizationForTest, resetPeopleForTest } from './people-directory';

jest.mock('./chat-api', () => ({
  chatApi: { group: jest.fn(), addMembers: jest.fn(), update: jest.fn(), removeMember: jest.fn(), leave: jest.fn(), organization: jest.fn(), people: jest.fn() },
}));
jest.mock('./user-avatar', () => ({ UserAvatar: () => <span /> }));
jest.mock('./conversation-avatar', () => ({ ConversationAvatar: () => <span /> }));

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const AN = 'aaaaaaaa-0000-4000-8000-000000000002';
const BINH = 'aaaaaaaa-0000-4000-8000-000000000003';
const CUONG = 'aaaaaaaa-0000-4000-8000-000000000004';
const GONE = 'aaaaaaaa-0000-4000-8000-000000000009';
const person = (id: string, fullName: string): ChatPerson => ({ id, fullName, email: `${fullName}@x.vn`, avatarVersion: null }) as ChatPerson;
const PEOPLE = [person(ME, 'Hồ Thọ'), person(AN, 'Nguyễn Văn An'), person(BINH, 'Trần Thị Bình'), person(CUONG, 'Lê Cường')];
const ORG: PeopleOrganization = {
  units: [
    { id: 'root', name: 'Công ty', parentId: null, sortOrder: 1 },
    { id: 'kt', name: 'Phòng Kế toán', parentId: 'root', sortOrder: 1 },
  ],
  placements: [
    { userId: ME, unitId: 'root', positionName: 'Giám đốc' },
    { userId: AN, unitId: 'kt', positionName: 'Kế toán trưởng' },
    { userId: BINH, unitId: 'kt', positionName: null },
    { userId: CUONG, unitId: null, positionName: null },
  ],
};
const nameOf = (id: string) => PEOPLE.find((entry) => entry.id === id)?.fullName ?? 'Người đã nghỉ';

const group = (over: Partial<ChatConversationView> = {}): ChatConversationView =>
  ({ id: 'g1', kind: 'group', title: 'Nhóm A', myRole: 'owner', memberIds: [ME, AN, GONE], memberCount: 3, ...over }) as ChatConversationView;

beforeEach(() => {
  jest.clearAllMocks();
  resetPeopleForTest(PEOPLE);
  resetOrganizationForTest(ORG);
});

describe('hộp tạo nhóm và thông tin nhóm', () => {
  it('hộp nổi ra body (portal), có lớp rộng; tạo nhóm bằng cách tích cả phòng ban', async () => {
    const onCreated = jest.fn();
    (chatApi.group as jest.Mock).mockResolvedValue({ id: 'g2' });
    render(<CreateGroupDialog me={ME} people={PEOPLE} onClose={jest.fn()} onCreated={onCreated} />);
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('dialogWide');
    expect(dialog.closest('[class*="overlayFloating"]')).not.toBeNull();
    expect(dialog.parentElement?.parentElement).toBe(document.body);
    fireEvent.change(screen.getByLabelText(/Tên nhóm/), { target: { value: 'Kế toán' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Theo phòng ban / chức danh' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn cả đơn vị Phòng Kế toán' }));
    expect(screen.getByText('Đã chọn 2 người')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Tạo nhóm \(3 người\)/ }));
    await screen.findByRole('dialog');
    expect(chatApi.group).toHaveBeenCalledWith('Kế toán', [AN, BINH]);
  });

  it('thêm thành viên vào nhóm đã có: người đã trong nhóm hiện mờ, chọn theo phòng ban rồi thêm', async () => {
    (chatApi.addMembers as jest.Mock).mockResolvedValue(group({ memberIds: [ME, AN, GONE, BINH], memberCount: 4 }));
    const onChanged = jest.fn();
    render(<GroupInfoDialog conversation={group()} me={ME} people={PEOPLE} nameOf={nameOf} onClose={jest.fn()} onChanged={onChanged} onLeft={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Thêm người' }));
    expect(screen.getAllByRole('tab').map((entry) => entry.textContent)).toEqual(['Theo cá nhân', 'Theo phòng ban / chức danh']);
    expect(within(screen.getByRole('option', { name: /Nguyễn Văn An/ })).getByText('Đã trong nhóm')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Theo phòng ban / chức danh' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mở Phòng Kế toán' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn cả đơn vị Phòng Kế toán' }));
    expect(screen.getByText('Đã chọn 1 người')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Thêm 1 người' }));
    await screen.findByRole('button', { name: 'Thêm người' });
    expect(chatApi.addMembers).toHaveBeenCalledWith('g1', [BINH]);
    expect(onChanged).toHaveBeenCalled();
  });

  it('xem thành viên theo phòng ban: nhóm theo đơn vị kèm chức danh, người đã nghỉ vào "Chưa có đơn vị", nút mời ra theo quyền', () => {
    render(<GroupInfoDialog conversation={group()} me={ME} people={PEOPLE} nameOf={nameOf} onClose={jest.fn()} onChanged={jest.fn()} onLeft={jest.fn()} />);
    expect(screen.getByLabelText('Mời Nguyễn Văn An ra khỏi nhóm')).toBeTruthy();
    expect(screen.queryByLabelText('Mời Hồ Thọ ra khỏi nhóm')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Theo phòng ban' }));
    expect(screen.getByText('Phòng Kế toán')).toBeTruthy();
    expect(screen.getByText(/Kế toán trưởng/)).toBeTruthy();
    expect(screen.getByText('Chưa có đơn vị')).toBeTruthy();
    expect(screen.getByText('Người đã nghỉ')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Thu gọn Phòng Kế toán' }));
    expect(screen.queryByText(/Kế toán trưởng/)).toBeNull();
  });

  it('không phải chủ nhóm thì không có nút mời ra', () => {
    render(<GroupInfoDialog conversation={group({ myRole: 'member' })} me={ME} people={PEOPLE} nameOf={nameOf} onClose={jest.fn()} onChanged={jest.fn()} onLeft={jest.fn()} />);
    expect(screen.queryByLabelText('Mời Nguyễn Văn An ra khỏi nhóm')).toBeNull();
  });
});
