/**
 * @jest-environment jsdom
 */
import type { MaintenanceFrequencyCatalog } from '@enterprise-platform/contracts-maintenance';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { FrequencyCatalogEditor } from './frequency-catalog-editor';

const catalog: MaintenanceFrequencyCatalog = {
  options: [
    { code: 'week', label: 'Tuần', intervalUnit: 'week', intervalCount: 1, sortOrder: 1, isActive: true },
    { code: 'quarter', label: 'Quý', intervalUnit: 'month', intervalCount: 3, sortOrder: 2, isActive: true },
  ],
};

function setup(usage = new Map([['quarter', 4]]), value = catalog) {
  const onChange = jest.fn();
  render(<FrequencyCatalogEditor value={value} savedValue={catalog} usage={usage} onChange={onChange} />);
  return onChange;
}

describe('Trình sửa danh mục tần suất', () => {
  beforeAll(() => {
    // jsdom thiếu PointerEvent mà ô tick của Base UI cần.
    if (!('PointerEvent' in window)) Object.defineProperty(window, 'PointerEvent', { value: MouseEvent, configurable: true });
  });
  beforeEach(() => window.localStorage.clear());

  it('bảng sắp xếp được mọi cột dữ liệu, kéo đổi độ rộng được, chu kỳ nói bằng lời', () => {
    setup();
    for (const name of ['Thứ tự', 'Tên tần suất', 'Mã', 'Chu kỳ lặp lại', 'Trạng thái', 'Lịch đang dùng']) {
      expect(screen.getByRole('button', { name: `Sắp xếp theo ${name}` })).toBeTruthy();
    }
    expect(screen.getByText('Mỗi 3 tháng')).toBeTruthy();
    expect(screen.getByText('Mỗi tuần')).toBeTruthy();
    expect(document.body.innerHTML).not.toMatch(/\btruncate\b|line-clamp|text-ellipsis/);
  });

  it('tần suất đang có lịch dùng không xoá được, nói rõ số lịch', () => {
    setup();
    expect((screen.getByRole('button', { name: 'Xoá tần suất Quý' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Xoá tần suất Tuần' }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByText('4 lịch')).toBeTruthy();
  });

  it('thêm tần suất mới: báo lỗi dưới ô khi trùng tên, hợp lệ thì sinh mã và giữ thứ tự cuối', async () => {
    const onChange = setup();
    fireEvent.click(screen.getByRole('button', { name: /Thêm tần suất/ }));
    const name = screen.getByLabelText(/Tên hiển thị/);
    fireEvent.change(name, { target: { value: 'quý' } });
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Thêm tần suất' }).pop() as HTMLElement);
    });
    expect(screen.getByText(/Đã có tần suất tên này/)).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.change(name, { target: { value: 'Hai tuần một lần' } });
    fireEvent.change(screen.getByLabelText(/Lặp lại mỗi/), { target: { value: '2' } });
    // Đơn vị mặc định "tháng"; mã sinh từ tên, không dấu.
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Thêm tần suất' }).pop() as HTMLElement);
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    const saved = onChange.mock.calls[0][0] as MaintenanceFrequencyCatalog;
    expect(saved.options.map((option) => option.code)).toEqual(['week', 'quarter', 'hai-tuan-mot-lan']);
    expect(saved.options[2]).toMatchObject({ intervalCount: 2, intervalUnit: 'month', sortOrder: 3, isActive: true });
  });

  it('sửa chu kỳ của tần suất đang dùng thì cảnh báo số lịch bị ảnh hưởng', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Sửa tần suất Quý' }));
    fireEvent.change(screen.getByLabelText(/Lặp lại mỗi/), { target: { value: '4' } });
    expect(screen.getByText(/lần sinh phiếu kế tiếp của từng lịch/)).toBeTruthy();
  });

  it('đưa tần suất lên trên đổi thứ tự và đánh số lại', () => {
    const onChange = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Đưa Quý lên trên' }));
    const next = onChange.mock.calls[0][0] as MaintenanceFrequencyCatalog;
    expect(next.options.map((option) => [option.code, option.sortOrder])).toEqual([
      ['quarter', 1],
      ['week', 2],
    ]);
  });

  it('đánh dấu dòng mới chưa lưu', () => {
    setup(new Map(), { options: [...catalog.options, { code: 'moi', label: 'Mới thêm', intervalUnit: 'day', intervalCount: 10, sortOrder: 3, isActive: true }] });
    expect(screen.getByText('Mới, chưa lưu')).toBeTruthy();
  });
});
