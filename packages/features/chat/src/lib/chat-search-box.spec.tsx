/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { ChatSearchBox } from './chat-search-box';

function Harness({ onEscape }: { onEscape?: () => void }) {
  const [value, setValue] = useState('');
  return (
    <div onKeyDown={(event) => event.key === 'Escape' && onEscape?.()}>
      <ChatSearchBox value={value} onChange={setValue} placeholder="Tìm..." label="Tìm người" />
    </div>
  );
}

describe('ChatSearchBox', () => {
  it('nút X chỉ hiện khi có chữ; bấm xoá hết và trả focus về ô', () => {
    render(<Harness />);
    const input = screen.getByLabelText('Tìm người') as HTMLInputElement;
    expect(screen.queryByRole('button', { name: 'Xoá tìm kiếm' })).toBeNull();
    fireEvent.change(input, { target: { value: 'tuyển' } });
    fireEvent.click(screen.getByRole('button', { name: 'Xoá tìm kiếm' }));
    expect(input.value).toBe('');
    expect(document.activeElement).toBe(input);
    expect(screen.queryByRole('button', { name: 'Xoá tìm kiếm' })).toBeNull();
  });

  it('Esc xoá chữ (không đi tiếp); ô trống thì Esc đi tiếp', () => {
    const onEscape = jest.fn();
    render(<Harness onEscape={onEscape} />);
    const input = screen.getByLabelText('Tìm người') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'an' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input.value).toBe('');
    expect(onEscape).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onEscape).toHaveBeenCalledTimes(1);
  });
});
