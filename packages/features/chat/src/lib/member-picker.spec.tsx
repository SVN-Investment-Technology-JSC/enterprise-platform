/** @jest-environment jsdom */
import type { ChatPerson, PeopleOrganization } from '@enterprise-platform/contracts-chat';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { chatApi } from './chat-api';
import { MemberPicker } from './member-picker';
import { resetOrganizationForTest, resetPeopleForTest } from './people-directory';

jest.mock('./chat-api', () => ({ chatApi: { organization: jest.fn(), people: jest.fn() } }));
jest.mock('./user-avatar', () => ({ UserAvatar: () => <span /> }));

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const AN = 'aaaaaaaa-0000-4000-8000-000000000002';
const BINH = 'aaaaaaaa-0000-4000-8000-000000000003';
const CUONG = 'aaaaaaaa-0000-4000-8000-000000000004';
const DUNG = 'aaaaaaaa-0000-4000-8000-000000000005';

const person = (id: string, fullName: string): ChatPerson => ({ id, fullName, email: `${id.slice(-1)}@savina.vn`, avatarVersion: null }) as ChatPerson;
const PEOPLE = [person(ME, 'Hồ Thọ'), person(AN, 'Nguyễn Văn An'), person(BINH, 'Trần Thị Bình'), person(CUONG, 'Lê Cường'), person(DUNG, 'Phạm Dũng')];
const ORG: PeopleOrganization = {
  units: [
    { id: 'root', name: 'Công ty', parentId: null, sortOrder: 1 },
    { id: 'kt', name: 'Phòng Kế toán', parentId: 'root', sortOrder: 1 },
    { id: 'kd', name: 'Phòng Kinh doanh', parentId: 'root', sortOrder: 2 },
  ],
  placements: [
    { userId: ME, unitId: 'root', positionName: 'Giám đốc' },
    { userId: AN, unitId: 'kt', positionName: 'Kế toán trưởng' },
    { userId: BINH, unitId: 'kt', positionName: null },
    { userId: CUONG, unitId: 'kd', positionName: 'Trưởng phòng' },
  ],
};

function Harness({ locked, maxSelected, initial = [] }: { locked?: ReadonlySet<string>; maxSelected?: number; initial?: string[] }) {
  const [selected, setSelected] = useState<string[]>(initial);
  return (
    <>
      <MemberPicker people={PEOPLE} me={ME} locked={locked} selected={selected} onChange={setSelected} maxSelected={maxSelected} />
      <output data-testid="picked">{selected.length}</output>
    </>
  );
}
const picked = () => screen.getByTestId('picked').textContent;
const tab = (name: string) => fireEvent.click(screen.getByRole('tab', { name }));

beforeEach(() => {
  jest.clearAllMocks();
  resetPeopleForTest(PEOPLE);
  resetOrganizationForTest(ORG);
});

describe('MemberPicker', () => {
  it('có đúng hai cách chọn; mặc định là danh sách phẳng, không hiện chính mình', () => {
    render(<Harness />);
    expect(screen.getAllByRole('tab').map((entry) => entry.textContent)).toEqual(['Theo cá nhân', 'Theo phòng ban / chức danh']);
    expect(screen.getByRole('tab', { name: 'Theo cá nhân' }).getAttribute('aria-selected')).toBe('true');
    const options = screen.getAllByRole('option').map((entry) => entry.textContent);
    expect(options.some((text) => text?.includes('Hồ Thọ'))).toBe(false);
    expect(options).toHaveLength(4);
  });

  it('danh sách phẳng: tìm không dấu, chọn và bỏ chọn, chip bỏ được từng người', () => {
    render(<Harness />);
    fireEvent.change(screen.getByLabelText('Tìm người'), { target: { value: 'tran thi' } });
    expect(screen.getAllByRole('option')).toHaveLength(1);
    fireEvent.click(screen.getByRole('option', { name: /Trần Thị Bình/ }));
    expect(picked()).toBe('1');
    expect(screen.getByLabelText('Người đã chọn')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ Trần Thị Bình' }));
    expect(picked()).toBe('0');
  });

  it('người đã trong nhóm hiện mờ kèm "Đã trong nhóm" và không chọn lại được (cả hai cách)', () => {
    render(<Harness locked={new Set([AN])} />);
    const row = screen.getByRole('option', { name: /Nguyễn Văn An/ });
    expect(within(row).getByText('Đã trong nhóm')).toBeTruthy();
    expect(row.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(row);
    expect(picked()).toBe('0');
    tab('Theo phòng ban / chức danh');
    fireEvent.click(screen.getByRole('button', { name: 'Mở Phòng Kế toán' }));
    const treeRow = screen.getByText('Nguyễn Văn An').closest('label') as HTMLElement;
    expect(within(treeRow).getByText('Đã trong nhóm')).toBeTruthy();
    expect((within(treeRow).getByRole('checkbox') as HTMLInputElement).disabled).toBe(true);
  });

  it('theo phòng ban: cây đơn vị, mở nhánh thấy nhân viên kèm chức danh, tích cả phòng ban, không có chính mình', () => {
    render(<Harness />);
    tab('Theo phòng ban / chức danh');
    expect(screen.getByText('Công ty')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Mở Phòng Kế toán' }));
    expect(screen.getByText('Nguyễn Văn An')).toBeTruthy();
    expect(screen.getByText('Kế toán trưởng')).toBeTruthy();
    expect(screen.queryByText('Hồ Thọ')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn cả đơn vị Phòng Kế toán' }));
    expect(picked()).toBe('2');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn cả đơn vị Phòng Kế toán' }));
    expect(picked()).toBe('0');
  });

  it('theo phòng ban: tìm theo chức danh không dấu; người chưa có đơn vị vào mục riêng', () => {
    render(<Harness />);
    tab('Theo phòng ban / chức danh');
    fireEvent.change(screen.getByLabelText('Tìm đơn vị hoặc người'), { target: { value: 'truong phong' } });
    expect(screen.getByText('Lê Cường')).toBeTruthy();
    expect(screen.queryByText('Trần Thị Bình')).toBeNull();
    fireEvent.change(screen.getByLabelText('Tìm đơn vị hoặc người'), { target: { value: 'dung' } });
    expect(screen.getByText('Chưa có đơn vị')).toBeTruthy();
    expect(screen.getByText('Phạm Dũng')).toBeTruthy();
  });

  it('giới hạn số người: chọn cả phòng ban làm vượt thì chặn hẳn và báo rõ, không chọn một phần', () => {
    render(<Harness maxSelected={1} />);
    tab('Theo phòng ban / chức danh');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn cả đơn vị Phòng Kế toán' }));
    expect(picked()).toBe('0');
    expect(screen.getByRole('alert').textContent).toContain('tối đa 1 người');
    tab('Theo cá nhân');
    fireEvent.click(screen.getByRole('option', { name: /Lê Cường/ }));
    expect(picked()).toBe('1');
    fireEvent.click(screen.getByRole('option', { name: /Phạm Dũng/ }));
    expect(picked()).toBe('1');
    expect(screen.getByRole('alert').textContent).toContain('tối đa 1 người');
  });

  it('chọn từ hai cách cộng dồn vào cùng một tập chọn', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('option', { name: /Lê Cường/ }));
    tab('Theo phòng ban / chức danh');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn cả đơn vị Phòng Kế toán' }));
    expect(picked()).toBe('3');
  });

  it('chưa tải được sơ đồ tổ chức thì báo lỗi, danh sách phẳng vẫn dùng được', async () => {
    resetOrganizationForTest();
    (chatApi.organization as jest.Mock).mockRejectedValue(new Error('x'));
    render(<Harness />);
    tab('Theo phòng ban / chức danh');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Không tải được sơ đồ tổ chức'));
    tab('Theo cá nhân');
    expect(screen.getAllByRole('option')).toHaveLength(4);
  });

  it('chỉ tải sơ đồ tổ chức khi mở tab phòng ban', async () => {
    resetOrganizationForTest();
    (chatApi.organization as jest.Mock).mockResolvedValue(ORG);
    render(<Harness />);
    expect(chatApi.organization).not.toHaveBeenCalled();
    tab('Theo phòng ban / chức danh');
    await waitFor(() => expect(screen.getByText('Công ty')).toBeTruthy());
    expect(chatApi.organization).toHaveBeenCalledTimes(1);
  });
});
