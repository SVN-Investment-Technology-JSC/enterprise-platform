/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { EmbedTabs } from './embed-tabs';
import type { ModuleNavItem } from './module-shell.types';

const NAV: readonly ModuleNavItem<'a' | 'b' | 'c'>[] = [
  { id: 'a', label: 'Cần tôi xử lý', badge: 3 },
  { id: 'b', label: 'Công văn đến', badge: 0 },
  { id: 'c', label: 'Cấu hình', hidden: true },
];

describe('EmbedTabs', () => {
  it('chỉ hiện mục không ẩn, tab đang chọn có aria-selected, số 0 không hiện', () => {
    render(<EmbedTabs nav={NAV} view="a" onChange={jest.fn()} label="Văn thư" />);
    expect(screen.getAllByRole('tab')).toHaveLength(2);
    expect(screen.getByRole('tab', { name: /Cần tôi xử lý/ }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: /Cần tôi xử lý/ }).textContent).toContain('3');
    expect(screen.getByRole('tab', { name: 'Công văn đến' }).textContent).toBe('Công văn đến');
  });

  it('bấm tab gọi onChange với id; chỉ có một mục thì không hiện dải tab', () => {
    const onChange = jest.fn();
    const { rerender } = render(<EmbedTabs nav={NAV} view="a" onChange={onChange} label="Văn thư" />);
    fireEvent.click(screen.getByRole('tab', { name: 'Công văn đến' }));
    expect(onChange).toHaveBeenCalledWith('b');
    rerender(<EmbedTabs nav={[NAV[0] as ModuleNavItem<'a'>]} view="a" onChange={onChange} label="Văn thư" />);
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('đổi nhóm thì có vạch ngăn, cùng nhóm thì không; không làm thêm tab', () => {
    const grouped: readonly ModuleNavItem<'a' | 'b' | 'c'>[] = [
      { id: 'a', label: 'Khách hàng', group: 'Quản lý khách hàng' },
      { id: 'b', label: 'Lead', group: 'Quản lý khách hàng' },
      { id: 'c', label: 'Báo giá', group: 'Bán hàng' },
    ];
    const { container } = render(<EmbedTabs nav={grouped} view="a" onChange={jest.fn()} label="Kinh doanh" />);
    expect(screen.getAllByRole('tab')).toHaveLength(3);
    expect(container.querySelectorAll('[aria-hidden="true"]')).toHaveLength(1);
  });
});
