import { render } from '@testing-library/react';
import { toContextMenuItems } from './context-menu';

describe('toContextMenuItems – mục có dấu tick', () => {
  it('mục bật hiện dấu tick, mục tắt giữ chỗ trống cùng cỡ, mục thường không có biểu tượng', () => {
    const items = toContextMenuItems(
      [
        { kind: 'item', id: 'share', label: 'Chia sẻ' },
        { kind: 'item', id: 'assistant-readable', label: 'Trợ lý được đọc', checked: true },
        { kind: 'item', id: 'rename', label: 'Thay đổi tên', checked: false },
      ],
      jest.fn(),
    );
    expect(items[0].icon).toBeUndefined();
    const on = render(<>{items[1].icon}</>);
    expect(on.container.querySelector('svg')).not.toBeNull();
    on.unmount();
    const off = render(<>{items[2].icon}</>);
    expect(off.container.querySelector('svg')).toBeNull();
    expect(off.container.firstElementChild).not.toBeNull();
  });
});
