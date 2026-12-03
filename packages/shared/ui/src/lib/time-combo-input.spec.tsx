/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { nearestTimeOption, parseTimeText, TimeComboInput, timeOptions } from './time-combo-input';

describe('parseTimeText', () => {
  it('chuẩn hoá các cách gõ giờ', () => {
    expect(parseTimeText('730')).toBe('07:30');
    expect(parseTimeText('7:30')).toBe('07:30');
    expect(parseTimeText('7h30')).toBe('07:30');
    expect(parseTimeText('07.30')).toBe('07:30');
    expect(parseTimeText('7')).toBe('07:00');
    expect(parseTimeText('19h')).toBe('19:00');
    expect(parseTimeText('1830')).toBe('18:30');
  });

  it('từ chối giờ không hợp lệ', () => {
    expect(parseTimeText('')).toBeNull();
    expect(parseTimeText('24:00')).toBeNull();
    expect(parseTimeText('12:60')).toBeNull();
    expect(parseTimeText('abc')).toBeNull();
    expect(parseTimeText('12345')).toBeNull();
  });
});

describe('mốc giờ', () => {
  it('48 mốc mỗi 30 phút; mốc gần nhất không nhỏ hơn giờ đang nhập', () => {
    const options = timeOptions();
    expect(options).toHaveLength(48);
    expect(options[0]).toBe('00:00');
    expect(options[47]).toBe('23:30');
    expect(nearestTimeOption(options, '07:10')).toBe('07:30');
    expect(nearestTimeOption(options, '23:45')).toBe('23:30');
  });
});

describe('TimeComboInput', () => {
  it('bấm vào ô mở danh sách; chọn một mốc là đổi giờ và đóng danh sách', () => {
    const onChange = jest.fn();
    render(<TimeComboInput value="08:00" onChange={onChange} aria-label="Giờ đi" />);
    fireEvent.focus(screen.getByLabelText('Giờ đi'));
    expect(screen.getByRole('listbox', { name: 'Chọn giờ (24 giờ)' })).toBeTruthy();
    expect(screen.getByRole('option', { name: '08:00' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('option', { name: '17:30' }));
    expect(onChange).toHaveBeenCalledWith('17:30');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('gõ tay: "730" chuẩn hoá thành 07:30 khi nhấn Enter; gõ sai thì trả về giờ cũ khi rời ô', () => {
    const onChange = jest.fn();
    render(<TimeComboInput value="08:00" onChange={onChange} aria-label="Giờ về" />);
    const input = screen.getByLabelText('Giờ về') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '730' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('07:30');
    expect(input.value).toBe('07:30');
    onChange.mockClear();
    fireEvent.change(input, { target: { value: '99:99' } });
    fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();
    expect(input.value).toBe('08:00');
  });

  it('mũi tên đổi mốc khi danh sách mở; Escape đóng', () => {
    const onChange = jest.fn();
    render(<TimeComboInput value="08:00" onChange={onChange} aria-label="Giờ" />);
    const input = screen.getByLabelText('Giờ');
    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(onChange).toHaveBeenCalledWith('08:30');
    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('bị khoá thì không mở danh sách', () => {
    render(<TimeComboInput value="08:00" onChange={jest.fn()} disabled aria-label="Giờ" />);
    fireEvent.focus(screen.getByLabelText('Giờ'));
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});
