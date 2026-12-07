import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { AutoProjectUnit } from '@enterprise-platform/contracts-workspace';
import { AutoProjectUnitsEditor } from './auto-project-units-editor';

jest.mock('../workspace-api', () => ({
  loadDirectory: jest.fn().mockResolvedValue({
    people: [],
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
