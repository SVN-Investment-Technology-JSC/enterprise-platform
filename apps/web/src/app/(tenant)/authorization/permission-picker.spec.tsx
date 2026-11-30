import { fireEvent, render, screen } from '@testing-library/react';
import { PermissionPicker } from './permission-picker';

const options = [
  { id: 'p1', label: 'Quản lý nhân sự', description: 'Xem và sửa hồ sơ' },
  { id: 'p2', label: 'Quản lý kho', group: 'Kho' },
  { id: 'p3', label: 'Khoá', disabled: true },
];

describe('PermissionPicker', () => {
  it('ô checkbox nằm trong hàng relative, không dùng sr-only trần', () => {
    render(<PermissionPicker label="Quyền" options={options} values={[]} onChange={jest.fn()} />);
    for (const input of screen.getAllByRole('checkbox')) {
      const row = input.closest('label');
      expect(row?.className).toContain('relative');
      expect(input.className).toContain('peer');
      expect(input.className).toContain('scroll-mb-24');
      expect(input.nextElementSibling?.className).toContain('peer-focus-visible:ring-2');
    }
  });

  it('tích một ô gọi onChange một lần với mảng đúng', () => {
    const onChange = jest.fn();
    render(<PermissionPicker label="Quyền" options={options} values={['p1']} onChange={onChange} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /Quản lý kho/ }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(['p1', 'p2']);
    fireEvent.click(screen.getByRole('checkbox', { name: /Quản lý nhân sự/ }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it('chọn tất cả chỉ lấy mục đang bật', () => {
    const onChange = jest.fn();
    render(<PermissionPicker label="Quyền" options={options} values={[]} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /Chọn tất cả \(2\)/ }));
    expect(onChange).toHaveBeenCalledWith(['p1', 'p2']);
  });
});
