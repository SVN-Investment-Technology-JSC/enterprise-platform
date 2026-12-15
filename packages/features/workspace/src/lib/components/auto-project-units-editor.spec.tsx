import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { AutoProjectUnit, AutoProjectUnitsPreview } from '@enterprise-platform/contracts-workspace';
import * as api from '../workspace-api';
import { AutoProjectUnitsEditor } from './auto-project-units-editor';

jest.mock('../workspace-api', () => ({
  previewAutoProjectUnits: jest.fn().mockResolvedValue({
    units: [],
    uniqueTotal: 0,
    addedTotal: 0,
    truncated: false,
    truncatedCount: 0,
    cutMembers: [],
    warnings: [],
  }),
  loadDirectory: jest.fn().mockResolvedValue({
    people: [
      { userId: 'a', displayName: 'An', unitNames: ['Kế toán'], positionName: 'Kế toán viên' },
      { userId: 'b', displayName: 'Bình', unitNames: ['Kế toán'], positionName: 'Kế toán trưởng' },
      { userId: 'c', displayName: 'Chi', unitNames: ['Giám đốc'], positionName: 'Trợ lý' },
    ],
    degraded: false,
    orgNodes: [
      { id: 'u-kt', name: 'Kế toán', kind: 'unit' },
      { id: 'u-gd', name: 'Giám đốc', kind: 'unit' },
    ],
  }),
  listProjectRoles: jest.fn().mockResolvedValue({
    items: [
      { key: 'owner', name: 'Chủ nhiệm' },
      { key: 'member', name: 'Thành viên' },
      { key: 'viewer', name: 'Người xem' },
    ],
    canEdit: false,
  }),
}));

afterEach(cleanup);

const row = (patch: Partial<AutoProjectUnit> = {}): AutoProjectUnit => ({
  unitId: 'u-kt',
  projectRoleId: 'member',
  includeChildren: false,
  ...patch,
});

describe('AutoProjectUnitsEditor', () => {
  it('danh sách rỗng hiện mô tả và nút thêm; thêm dòng mới với vai thành viên, chưa chọn phòng ban', async () => {
    const onChange = jest.fn();
    render(<AutoProjectUnitsEditor units={[]} onChange={onChange} />);
    expect(screen.getByText(/chỉ có người tạo/)).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: /Thêm phòng ban/ }));
    expect(onChange).toHaveBeenCalledWith([{ unitId: '', projectRoleId: 'member', includeChildren: false }]);
  });

  it('bật gồm đơn vị con và bỏ dòng', () => {
    const onChange = jest.fn();
    render(<AutoProjectUnitsEditor units={[row(), row({ unitId: 'u-gd' })]} onChange={onChange} />);
    fireEvent.click(screen.getAllByRole('checkbox')[0]);
    expect(onChange).toHaveBeenLastCalledWith([row({ includeChildren: true }), row({ unitId: 'u-gd' })]);
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ phòng ban tự thêm 1' }));
    expect(onChange).toHaveBeenLastCalledWith([row({ unitId: 'u-gd' })]);
  });

  it('chỉ đọc thì không có nút thêm, bỏ và các công tắc bị khoá', () => {
    render(<AutoProjectUnitsEditor units={[row()]} onChange={jest.fn()} disabled />);
    expect(screen.queryByRole('button', { name: /Thêm phòng ban/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Bỏ phòng ban/ })).toBeNull();
    expect((screen.getByRole('checkbox') as HTMLInputElement).disabled).toBe(true);
  });
});

describe('AutoProjectUnitsEditor: xem trước người trong từng phòng ban', () => {
  const previewMock = api.previewAutoProjectUnits as jest.Mock;
  const member = (userId: string, name: string, extra: Record<string, unknown> = {}) => ({
    userId,
    name,
    positionTitle: 'Kế toán viên',
    orgUnitName: 'Kế toán',
    alsoIn: [],
    effectiveRoleId: 'member',
    effectiveFromUnitId: 'u-kt',
    cut: false,
    ...extra,
  });
  const preview = (over: Partial<AutoProjectUnitsPreview> = {}): AutoProjectUnitsPreview => ({
    units: [
      {
        unitId: 'u-kt',
        name: 'Kế toán',
        projectRoleId: 'member',
        includeChildren: false,
        usable: true,
        count: 2,
        listTruncated: false,
        members: [
          member('a', 'An'),
          member('b', 'Bình', { alsoIn: [{ unitId: 'u-gd', name: 'Giám đốc' }], effectiveRoleId: 'viewer', effectiveFromUnitId: 'u-gd' }),
        ],
      },
      { unitId: 'u-gd', name: 'Giám đốc', projectRoleId: 'viewer', includeChildren: false, usable: true, count: 0, members: [], listTruncated: false },
    ],
    uniqueTotal: 2,
    addedTotal: 2,
    truncated: false,
    truncatedCount: 0,
    cutMembers: [],
    warnings: ['Phòng ban "Giám đốc" không có ai sẽ được thêm.'],
    ...over,
  });

  beforeEach(() => previewMock.mockReset());

  it('hiện người, vai áp dụng, đánh dấu cũng thuộc, tổng và cảnh báo rỗng', async () => {
    previewMock.mockResolvedValue(preview());
    render(<AutoProjectUnitsEditor units={[row(), row({ unitId: 'u-gd', projectRoleId: 'viewer' })]} onChange={jest.fn()} />);
    expect(await screen.findByText('An', {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByText('Bình')).toBeTruthy();
    expect(screen.getByText(/cũng thuộc Giám đốc/)).toBeTruthy();
    expect(screen.getByText(/lấy từ Giám đốc/)).toBeTruthy();
    expect(screen.getByText('Tổng: 2 người duy nhất sẽ được tự thêm')).toBeTruthy();
    expect(screen.getAllByText(/không có ai/).length).toBeGreaterThan(0);
    expect(previewMock).toHaveBeenCalledWith([row(), row({ unitId: 'u-gd', projectRoleId: 'viewer' })], []);
  });

  it('thu gọn và mở rộng danh sách', async () => {
    previewMock.mockResolvedValue(preview());
    render(<AutoProjectUnitsEditor units={[row()]} onChange={jest.fn()} />);
    await screen.findByText('An', {}, { timeout: 3000 });
    fireEvent.click(screen.getByRole('button', { name: /2 người sẽ được tự thêm/ }));
    expect(screen.queryByText('An')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /2 người sẽ được tự thêm/ }));
    expect(screen.getByText('An')).toBeTruthy();
  });

  it('đổi "Gồm cả đơn vị con" thì xem trước tính lại theo cấu hình đang soạn', async () => {
    previewMock.mockResolvedValue(preview());
    const { rerender } = render(<AutoProjectUnitsEditor units={[row()]} onChange={jest.fn()} />);
    await screen.findByText('An', {}, { timeout: 3000 });
    previewMock.mockResolvedValue(
      preview({
        units: [{ ...preview().units[0], includeChildren: true, count: 3, members: [...preview().units[0].members, member('c', 'Chi')] }],
        uniqueTotal: 3,
        addedTotal: 3,
        warnings: [],
      }),
    );
    rerender(<AutoProjectUnitsEditor units={[row({ includeChildren: true })]} onChange={jest.fn()} />);
    expect(await screen.findByText('Chi', {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByText('Tổng: 3 người duy nhất sẽ được tự thêm')).toBeTruthy();
    expect(previewMock).toHaveBeenLastCalledWith([row({ includeChildren: true })], []);
  });

  it('vượt trần: cảnh báo và nêu tên người bị cắt', async () => {
    previewMock.mockResolvedValue(
      preview({
        uniqueTotal: 302,
        addedTotal: 300,
        truncated: true,
        truncatedCount: 2,
        cutMembers: [{ userId: 'z1', name: 'Vũ Z1' }, { userId: 'z2', name: 'Vũ Z2' }],
        warnings: ['Có 302 người nhưng mỗi dự án chỉ tự thêm tối đa 300: 2 người cuối bị cắt.'],
      }),
    );
    render(<AutoProjectUnitsEditor units={[row()]} onChange={jest.fn()} />);
    expect(await screen.findByText('Tổng: 300 người duy nhất sẽ được tự thêm', {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByText(/tối đa 300/)).toBeTruthy();
    expect(screen.getByText(/Không được thêm: Vũ Z1, Vũ Z2/)).toBeTruthy();
  });

  it('chỉ đọc hoặc lỗi 403 thì không gọi/không hiện xem trước', async () => {
    render(<AutoProjectUnitsEditor units={[row()]} onChange={jest.fn()} disabled />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 450));
    });
    expect(previewMock).not.toHaveBeenCalled();
    cleanup();
    previewMock.mockRejectedValue(new Error('403'));
    render(<AutoProjectUnitsEditor units={[row()]} onChange={jest.fn()} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 450));
    });
    expect(screen.queryByText(/duy nhất/)).toBeNull();
  });
});


describe('AutoProjectUnitsEditor: nhân viên cụ thể và loại người thừa', () => {
  const previewMock = api.previewAutoProjectUnits as jest.Mock;
  const unitPreview = (over: Record<string, unknown> = {}) => ({
    units: [
      {
        unitId: 'u-kt',
        name: 'Kế toán',
        projectRoleId: 'member',
        includeChildren: false,
        usable: true,
        count: 2,
        listTruncated: false,
        members: [
          { userId: 'a', name: 'An', positionTitle: 'Kế toán viên', orgUnitName: 'Kế toán', alsoIn: [], effectiveRoleId: 'member', effectiveFromUnitId: 'u-kt', cut: false },
          { userId: 'b', name: 'Bình', positionTitle: 'Kế toán trưởng', orgUnitName: 'Kế toán', alsoIn: [], effectiveRoleId: 'member', effectiveFromUnitId: 'u-kt', cut: false },
        ],
      },
    ],
    uniqueTotal: 2,
    addedTotal: 2,
    truncated: false,
    truncatedCount: 0,
    cutMembers: [],
    warnings: [],
    ...over,
  });
  beforeEach(() => {
    previewMock.mockReset();
    previewMock.mockResolvedValue(unitPreview());
  });

  it('loại người thừa: bấm "Không thêm" lưu vào excludedUserIds của dòng, số người tính lại ngay', async () => {
    const onChange = jest.fn();
    const { rerender } = render(<AutoProjectUnitsEditor units={[row()]} onChange={onChange} />);
    await screen.findByText('An', {}, { timeout: 3000 });
    expect(screen.getByRole('button', { name: /2 người sẽ được tự thêm/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Không thêm Bình' }));
    expect(onChange).toHaveBeenLastCalledWith([row({ excludedUserIds: ['b'] })]);
    rerender(<AutoProjectUnitsEditor units={[row({ excludedUserIds: ['b'] })]} onChange={onChange} />);
    expect(screen.getByRole('button', { name: /1 người sẽ được tự thêm · 1 đã loại/ })).toBeTruthy();
    expect(screen.getByText('Không thêm từ phòng ban này')).toBeTruthy();
    expect(screen.getByText('Bình').closest('li')?.getAttribute('data-excluded')).toBe('true');
    // Hoàn tác: bỏ khoá excludedUserIds hẳn khi rỗng (cấu hình không đổi hình dạng).
    fireEvent.click(screen.getByRole('button', { name: 'Hoàn tác Bình' }));
    expect(onChange).toHaveBeenLastCalledWith([row()]);
    expect(Object.keys((onChange.mock.calls.at(-1) as [AutoProjectUnit[]])[0][0])).not.toContain('excludedUserIds');
  });

  it('người đã loại do máy chủ trả về hiện mờ kèm Hoàn tác', async () => {
    const base = unitPreview();
    previewMock.mockResolvedValue(
      unitPreview({
        units: [
          {
            ...base.units[0],
            count: 1,
            excludedCount: 1,
            members: [base.units[0].members[0], { ...base.units[0].members[1], excluded: true }],
          },
        ],
      }),
    );
    render(<AutoProjectUnitsEditor units={[row({ excludedUserIds: ['b'] })]} onChange={jest.fn()} />);
    expect(await screen.findByRole('button', { name: 'Hoàn tác Bình' }, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByRole('button', { name: /1 người sẽ được tự thêm · 1 đã loại/ })).toBeTruthy();
    expect(previewMock).toHaveBeenLastCalledWith([row({ excludedUserIds: ['b'] })], []);
  });

  it('chỉ đọc: không có nút loại/hoàn tác (không có xem trước) và không có ô thêm nhân viên', async () => {
    render(<AutoProjectUnitsEditor units={[row()]} onChange={jest.fn()} users={[{ userId: 'c', projectRoleId: 'viewer' }]} onUsersChange={jest.fn()} disabled />);
    expect(screen.queryByRole('button', { name: /Không thêm/ })).toBeNull();
    expect(screen.queryByPlaceholderText(/Thêm nhân viên/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Bỏ nhân viên/ })).toBeNull();
    expect(await screen.findByText('Chi')).toBeTruthy();
  });

  it('thêm nhân viên cụ thể: chọn từ danh bạ, vai mặc định thành viên; người đã chọn không còn trong gợi ý', async () => {
    const onUsersChange = jest.fn();
    const { rerender } = render(<AutoProjectUnitsEditor units={[]} onChange={jest.fn()} users={[]} onUsersChange={onUsersChange} />);
    expect(screen.getByText('Nhân viên cụ thể')).toBeTruthy();
    expect(screen.getByText('Chưa chọn nhân viên nào.')).toBeTruthy();
    const input = await screen.findByPlaceholderText(/Thêm nhân viên/);
    await screen.findByText('Chưa chọn nhân viên nào.');
    // đợi danh bạ tải xong rồi mở danh sách
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    fireEvent.click(input);
    fireEvent.click(await screen.findByRole('option', { name: /Chi/ }));
    expect(onUsersChange).toHaveBeenCalledWith([{ userId: 'c', projectRoleId: 'member' }]);
    rerender(<AutoProjectUnitsEditor units={[]} onChange={jest.fn()} users={[{ userId: 'c', projectRoleId: 'member' }]} onUsersChange={onUsersChange} />);
    fireEvent.click(screen.getByPlaceholderText(/Thêm nhân viên/));
    expect(screen.queryByRole('option', { name: /Chi/ })).toBeNull();
    expect(screen.getByRole('option', { name: /An/ })).toBeTruthy();
  });

  it('xoá nhân viên cụ thể; xem trước gọi kèm danh sách cá nhân', async () => {
    const onUsersChange = jest.fn();
    previewMock.mockResolvedValue(
      unitPreview({
        units: [],
        users: [{ userId: 'c', name: 'Chi', projectRoleId: 'viewer', usable: true, cut: false, alsoIn: [] }],
        uniqueTotal: 1,
        addedTotal: 1,
      }),
    );
    render(
      <AutoProjectUnitsEditor
        units={[]}
        onChange={jest.fn()}
        users={[{ userId: 'c', projectRoleId: 'viewer' }]}
        onUsersChange={onUsersChange}
      />,
    );
    expect(await screen.findByText('Tổng: 1 người duy nhất sẽ được tự thêm', {}, { timeout: 3000 })).toBeTruthy();
    expect(previewMock).toHaveBeenLastCalledWith([], [{ userId: 'c', projectRoleId: 'viewer' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ nhân viên Chi' }));
    expect(onUsersChange).toHaveBeenCalledWith([]);
  });

  it('nhân viên trùng với phòng ban: báo cũng thuộc, lấy vai cá nhân; người không còn trong danh bạ bị cảnh báo bỏ qua', async () => {
    previewMock.mockResolvedValue(
      unitPreview({
        users: [
          { userId: 'a', name: 'An', projectRoleId: 'viewer', usable: true, cut: false, alsoIn: [{ unitId: 'u-kt', name: 'Kế toán' }] },
          { userId: 'z', name: 'z', projectRoleId: 'member', usable: false, reason: 'đã nghỉ việc hoặc chưa có tài khoản', cut: false, alsoIn: [] },
        ],
      }),
    );
    render(
      <AutoProjectUnitsEditor
        units={[row()]}
        onChange={jest.fn()}
        users={[{ userId: 'a', projectRoleId: 'viewer' }, { userId: 'z', projectRoleId: 'member' }]}
        onUsersChange={jest.fn()}
      />,
    );
    expect(await screen.findByText(/cũng thuộc Kế toán: lấy vai cá nhân/, {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByText(/Sẽ bị bỏ qua: đã nghỉ việc/)).toBeTruthy();
  });
});
