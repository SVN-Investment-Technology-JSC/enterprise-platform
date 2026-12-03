/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { ColorPicker, hexToHsv, hexToRgb, hsvToHex, normalizeHex, rgbToHex, rgbToHsv } from './color-picker';

describe('chuyển đổi màu', () => {
  it('hex ↔ rgb ↔ hsv khớp nhau cho các màu cơ bản và màu bất kỳ', () => {
    expect(hexToRgb('#ffc90a')).toEqual([255, 201, 10]);
    expect(rgbToHex(255, 201, 10)).toBe('#ffc90a');
    expect(rgbToHsv(255, 0, 0)).toEqual({ h: 0, s: 1, v: 1 });
    expect(hsvToHex({ h: 120, s: 1, v: 1 })).toBe('#00ff00');
    expect(hsvToHex({ h: 240, s: 1, v: 1 })).toBe('#0000ff');
    expect(hsvToHex({ h: 0, s: 0, v: 1 })).toBe('#ffffff');
    for (const hex of ['#dc2626', '#16a34a', '#2563eb', '#f59e0b', '#123456', '#fedcba', '#808080', '#000000']) {
      expect(hsvToHex(hexToHsv(hex))).toBe(hex);
    }
  });

  it('chuẩn hoá mã gõ tay: có hoặc không dấu #, ba hoặc sáu số, hoa thường', () => {
    expect(normalizeHex('#ABC')).toBe('#aabbcc');
    expect(normalizeHex('ffc90a')).toBe('#ffc90a');
    expect(normalizeHex(' #FFC90A ')).toBe('#ffc90a');
    expect(normalizeHex('#ffc90')).toBeNull();
    expect(normalizeHex('red')).toBeNull();
  });
});

describe('ColorPicker', () => {
  afterEach(() => window.localStorage.clear());

  it('gõ mã hợp lệ thì đổi màu ngay; mã dở thì chưa đổi; rời ô thì trả về màu hiện tại', () => {
    const onChange = jest.fn();
    render(<ColorPicker value="#ffc90a" onChange={onChange} aria-label="Màu chủ đạo" />);
    const input = screen.getByLabelText('Màu chủ đạo (mã màu)') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '#dc2' } });
    expect(onChange).toHaveBeenLastCalledWith('#ddcc22');
    onChange.mockClear();
    fireEvent.change(input, { target: { value: '#dc26' } });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.blur(input);
    expect(input.value).toBe('#ffc90a');
  });

  it('mở bảng chọn: có vùng kéo thả, thanh sắc độ, ba ô R-G-B; nhập R đổi đúng kênh đỏ', () => {
    const onChange = jest.fn();
    render(<ColorPicker value="#ffc90a" onChange={onChange} aria-label="Màu" />);
    fireEvent.click(screen.getByRole('button', { name: 'Màu' }));
    expect(screen.getByRole('dialog', { name: /Chọn màu/ })).toBeTruthy();
    expect(screen.getByRole('slider', { name: /Độ đậm/ })).toBeTruthy();
    expect(screen.getByLabelText('Sắc độ (màu cầu vồng)')).toBeTruthy();
    expect((screen.getByLabelText('Kênh R (0-255)') as HTMLInputElement).value).toBe('255');
    expect((screen.getByLabelText('Kênh G (0-255)') as HTMLInputElement).value).toBe('201');
    fireEvent.change(screen.getByLabelText('Kênh R (0-255)'), { target: { value: '16' } });
    expect(onChange).toHaveBeenLastCalledWith('#10c90a');
  });

  it('đổi thanh sắc độ giữ độ đậm và độ sáng; phím mũi tên trên vùng chọn đổi độ đậm/sáng', () => {
    const onChange = jest.fn();
    render(<ColorPicker value="#ff0000" onChange={onChange} aria-label="Màu" />);
    fireEvent.click(screen.getByRole('button', { name: 'Màu' }));
    fireEvent.change(screen.getByLabelText('Sắc độ (màu cầu vồng)'), { target: { value: '240' } });
    expect(onChange).toHaveBeenLastCalledWith('#0000ff');
    fireEvent.keyDown(screen.getByRole('slider', { name: /Độ đậm/ }), { key: 'ArrowLeft', shiftKey: true });
    expect(onChange).toHaveBeenLastCalledWith(hsvToHex({ h: 240, s: 0.9, v: 1 }));
  });

  it('Esc và bấm ra ngoài thì đóng; màu đã chọn được nhớ trong danh sách gần đây', () => {
    const onChange = jest.fn();
    render(
      <div>
        <ColorPicker value="#ff0000" onChange={onChange} aria-label="Màu" />
        <button type="button">ngoài</button>
      </div>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Màu' }));
    fireEvent.change(screen.getByLabelText('Kênh G (0-255)'), { target: { value: '128' } });
    fireEvent.blur(screen.getByLabelText('Kênh G (0-255)'));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Màu' }));
    expect(screen.getByRole('group', { name: 'Màu dùng gần đây' })).toBeTruthy();
    fireEvent.pointerDown(screen.getByRole('button', { name: 'ngoài' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('bị khoá thì không mở', () => {
    render(<ColorPicker value="#ff0000" onChange={jest.fn()} aria-label="Màu" disabled />);
    fireEvent.click(screen.getByRole('button', { name: 'Màu' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
