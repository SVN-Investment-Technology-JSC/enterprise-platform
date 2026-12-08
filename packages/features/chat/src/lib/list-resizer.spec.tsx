import { fireEvent, render, screen } from '@testing-library/react';
import { clampListWidth, LIST_WIDTH_DEFAULT, LIST_WIDTH_MAX, LIST_WIDTH_MIN, ListResizer } from './list-resizer';

describe('Thanh kéo cột danh sách của khung chat dạng trang', () => {
  it('kẹp bề rộng: trong [200, 560], cuộc chat còn ≥ 280px, số hỏng về mặc định', () => {
    expect(clampListWidth(100)).toBe(LIST_WIDTH_MIN);
    expect(clampListWidth(900)).toBe(LIST_WIDTH_MAX);
    expect(clampListWidth(420, 600)).toBe(320);
    expect(clampListWidth(Number.NaN)).toBe(LIST_WIDTH_DEFAULT);
    expect(clampListWidth(333.4)).toBe(333);
  });

  it('mũi tên trái/phải đổi 16px và nhớ cho lần sau', () => {
    const onChange = jest.fn();
    render(<ListResizer width={300} onChange={onChange} />);
    const bar = screen.getByRole('separator', { name: 'Kéo để đổi bề rộng danh sách' });
    expect(bar.getAttribute('aria-valuenow')).toBe('300');
    fireEvent.keyDown(bar, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith(316);
    expect(window.localStorage.getItem('ep.chat.listWidth')).toBe('316');
    fireEvent.keyDown(bar, { key: 'ArrowLeft' });
    expect(onChange).toHaveBeenLastCalledWith(284);
    fireEvent.keyDown(bar, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('bấm đúp về bề rộng mặc định của nơi đó và xoá bề rộng đã nhớ', () => {
    const onChange = jest.fn();
    window.localStorage.setItem('ep.chat.listWidth', '420');
    render(<ListResizer width={420} onChange={onChange} defaultWidth={312} />);
    fireEvent.doubleClick(screen.getByRole('separator'));
    expect(onChange).toHaveBeenCalledWith(312);
    expect(window.localStorage.getItem('ep.chat.listWidth')).toBeNull();
  });
});
