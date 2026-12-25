/**
 * @jest-environment jsdom
 */
import { createEvent, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { ReorderStatus, RowHandle, moveKey, useRowReorder } from './use-row-reorder';

jest.mock('./quote-workspace.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));

const onReorder = jest.fn();

function Harness({ disabled }: { disabled?: boolean }) {
  const [keys, setKeys] = useState<readonly string[]>(['a', 'b', 'c', 'd']);
  const reorder = useRowReorder({
    keys,
    disabled,
    onReorder: (next) => {
      onReorder(next);
      setKeys(next);
    },
  });
  return (
    <div>
      {keys.map((key) => (
        <div key={key} data-testid={key} data-reorder-row="" className={reorder.rowClass(key)} {...reorder.rowProps(key)}>
          <RowHandle label={`Tay nắm ${key}`} binding={reorder.handleProps(key)} />
        </div>
      ))}
      <ReorderStatus reorder={reorder} />
    </div>
  );
}

const handle = (key: string) => screen.getByRole('button', { name: `Tay nắm ${key}` });
const shown = () => screen.getAllByRole('button').map((element) => element.getAttribute('aria-label')?.slice(-1));

/** jsdom không có `DragEvent.clientY`: gắn tay. Mỗi hàng cao 40px, đỉnh ở 0. */
function over(type: 'dragOver' | 'drop', key: string, clientY: number) {
  const row = screen.getByTestId(key);
  row.getBoundingClientRect = () => ({ top: 0, height: 40 }) as DOMRect;
  const event = createEvent[type](row);
  Object.defineProperty(event, 'clientY', { value: clientY });
  fireEvent(row, event);
  return event;
}

beforeEach(() => onReorder.mockClear());

describe('moveKey', () => {
  it('đưa tới trước hoặc sau; vị trí không đổi, khoá lạ thì null', () => {
    const keys = ['a', 'b', 'c', 'd'];
    expect(moveKey(keys, 'a', 'd', 'after')).toEqual(['b', 'c', 'd', 'a']);
    expect(moveKey(keys, 'd', 'b', 'before')).toEqual(['a', 'd', 'b', 'c']);
    expect(moveKey(keys, 'b', 'a', 'after')).toBeNull();
    expect(moveKey(keys, 'b', 'c', 'before')).toBeNull();
    expect(moveKey(keys, 'b', 'b', 'after')).toBeNull();
    expect(moveKey(keys, 'x', 'b', 'after')).toBeNull();
  });
});

describe('useRowReorder bằng chuột (UI-01)', () => {
  it('nửa trên thả lên trước, nửa dưới thả ra sau, có vạch báo chỗ thả', () => {
    render(<Harness />);
    fireEvent.dragStart(handle('a'));
    over('dragOver', 'c', 5);
    expect(screen.getByTestId('c').className).toBe('dropBefore');
    over('dragOver', 'c', 35);
    expect(screen.getByTestId('c').className).toBe('dropAfter');
    expect(over('drop', 'c', 35).defaultPrevented).toBe(true);
    expect(shown()).toEqual(['b', 'c', 'a', 'd']);
    expect(screen.getByTestId('c').className).toBe('');

    fireEvent.dragStart(handle('d'));
    over('drop', 'b', 5);
    expect(shown()).toEqual(['d', 'b', 'c', 'a']);
    expect(screen.getByRole('status').textContent).toBe('Đã chuyển tới vị trí 1 trên 4.');
  });

  it('thả về chỗ cũ hoặc thả ra ngoài thì không gọi onReorder', () => {
    render(<Harness />);
    fireEvent.dragStart(handle('b'));
    over('dragOver', 'a', 35);
    expect(screen.getByTestId('a').className).toBe('');
    over('drop', 'a', 35);
    fireEvent.dragStart(handle('b'));
    over('dragOver', 'd', 35);
    fireEvent.dragEnd(handle('b'));
    expect(screen.getByTestId('d').className).toBe('');
    expect(onReorder).not.toHaveBeenCalled();
  });

  it('kéo tệp hay chữ từ ngoài vào thì bỏ qua', () => {
    render(<Harness />);
    expect(over('dragOver', 'b', 5).defaultPrevented).toBe(false);
    expect(over('drop', 'b', 5).defaultPrevented).toBe(false);
    expect(onReorder).not.toHaveBeenCalled();
  });
});

describe('useRowReorder bằng bàn phím (UI-02)', () => {
  it('mũi tên đổi một bậc và giữ focus ở tay nắm; ở biên thì không gọi', () => {
    render(<Harness />);
    handle('b').focus();
    fireEvent.keyDown(handle('b'), { key: 'ArrowDown' });
    fireEvent.keyDown(handle('b'), { key: 'ArrowDown' });
    expect(shown()).toEqual(['a', 'c', 'd', 'b']);
    expect(document.activeElement).toBe(handle('b'));
    fireEvent.keyDown(handle('b'), { key: 'ArrowDown' });
    expect(onReorder).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(handle('a'), { key: 'ArrowUp' });
    expect(onReorder).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(handle('b'), { key: 'ArrowUp' });
    expect(shown()).toEqual(['a', 'c', 'b', 'd']);
  });

  it('bị khoá thì vẫn focus được nhưng không đổi gì', () => {
    render(<Harness disabled />);
    handle('b').focus();
    expect(document.activeElement).toBe(handle('b'));
    expect(handle('b').getAttribute('aria-disabled')).toBe('true');
    expect(handle('b').getAttribute('draggable')).toBe('false');
    fireEvent.keyDown(handle('b'), { key: 'ArrowDown' });
    fireEvent.dragStart(handle('b'));
    over('drop', 'd', 35);
    expect(onReorder).not.toHaveBeenCalled();
  });
});
