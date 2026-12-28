/**
 * @jest-environment jsdom
 */
import { cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { ExtraFieldsEditor } from './quote-extra-fields';
import type { ExtraRow } from './quote-form-edit.model';
import type { MySavedFields } from './use-my-saved-fields';

const mockLabels = jest.fn();

jest.mock('../crm-api', () => ({
  listQuoteExtraFieldLabels: () => mockLabels(),
}));
jest.mock('../sales.module.scss', () => ({
  __esModule: true,
  default: new Proxy({}, { get: (_t, key) => String(key) }),
}));
jest.mock('./quote-workspace.module.scss', () => ({
  __esModule: true,
  default: new Proxy({}, { get: (_t, key) => String(key) }),
}));
jest.mock('../ui', () => ({
  IconAction: ({
    label,
    onClick,
    disabled,
  }: {
    label: string;
    onClick?: () => void;
    disabled?: boolean;
  }) => (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    />
  ),
}));
jest.mock('@enterprise-platform/shared-ui', () => ({
  VnNumberInput: ({
    value,
    onChange,
    ...rest
  }: { value: string; onChange: (value: string) => void } & Record<
    string,
    unknown
  >) => (
    <input
      value={value}
      onChange={(event) => onChange(event.target.value)}
      {...(rest as object)}
    />
  ),
}));
jest.mock('@enterprise-platform/shared-ui/date-picker', () => ({
  DatePickerInput: ({
    value,
    onChange,
    ...rest
  }: { value?: string; onChange: (value: string) => void } & Record<
    string,
    unknown
  >) => (
    <input
      value={value ?? ''}
      onChange={(event) => onChange(event.target.value)}
      aria-label={rest['aria-label'] as string}
    />
  ),
}));

let state: readonly ExtraRow[];
function Harness({ initial = [], savedFields }: { initial?: readonly ExtraRow[]; savedFields?: MySavedFields }) {
  const [rows, setRows] = useState<readonly ExtraRow[]>(initial);
  state = rows;
  return <ExtraFieldsEditor rows={rows} savedFields={savedFields} onChange={setRows} />;
}

const saved = (id: string, label: string, value: string): ExtraRow => ({ key: `extra-${id}`, id, label, value });

describe('ExtraFieldsEditor (trường thêm nhanh)', () => {
  beforeEach(() => {
    mockLabels.mockReset().mockResolvedValue(['Bảo hành', 'Giao hàng']);
  });

  it('bấm Thêm trường: có một hàng mới, ô tên được focus; gõ tên và giá trị; không còn chọn kiểu', () => {
    render(<Harness />);
    expect(screen.queryByLabelText('Tên trường 1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Thêm trường/ }));
    const name = screen.getByLabelText('Tên trường 1') as HTMLInputElement;
    expect(document.activeElement).toBe(name);
    fireEvent.change(name, { target: { value: 'Bảo hành' } });
    fireEvent.change(screen.getByLabelText('Giá trị 1'), { target: { value: '12 tháng' } });
    expect(state.map((row) => [row.label, row.value])).toEqual([['Bảo hành', '12 tháng']]);
    expect(screen.queryByLabelText('Kiểu trường 1')).toBeNull();
  });

  it('ô giá trị là ô nhiều dòng: Enter xuống dòng (không thêm hàng), Ctrl+Enter hoặc ⌘+Enter thêm hàng mới', () => {
    render(<Harness initial={[saved('aaaa1111', 'Liên hệ', 'HỒ THỌ\nDEV')]} />);
    const box = screen.getByLabelText('Giá trị 1') as HTMLTextAreaElement;
    expect(box.tagName).toBe('TEXTAREA');
    expect(box.value).toBe('HỒ THỌ\nDEV');
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    box.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(false);
    expect(state).toHaveLength(1);
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
    expect(state).toHaveLength(2);
    expect(document.activeElement).toBe(screen.getByLabelText('Tên trường 2'));
    fireEvent.keyDown(screen.getByLabelText('Giá trị 2'), { key: 'Enter', metaKey: true });
    expect(state).toHaveLength(3);
  });

  it('Enter ở ô tên chuyển sang ô giá trị', () => {
    render(<Harness initial={[saved('aaaa1111', 'A', 'x')]} />);
    fireEvent.keyDown(screen.getByLabelText('Tên trường 1'), { key: 'Enter' });
    expect(document.activeElement).toBe(screen.getByLabelText('Giá trị 1'));
  });

  it('sửa tại chỗ, xoá hàng, đổi thứ tự (nút và Alt+mũi tên)', () => {
    render(<Harness initial={[saved('aaaa1111', 'A', '1'), saved('bbbb2222', 'B', '2'), saved('cccc3333', 'C', '3')]} />);
    fireEvent.change(screen.getByLabelText('Giá trị 2'), { target: { value: '22' } });
    expect(state[1]).toMatchObject({ id: 'bbbb2222', value: '22' });
    fireEvent.click(screen.getByLabelText('Đưa trường 3 lên'));
    expect(state.map((row) => row.label)).toEqual(['A', 'C', 'B']);
    fireEvent.keyDown(screen.getByLabelText('Tên trường 1'), { key: 'ArrowDown', altKey: true });
    expect(state.map((row) => row.label)).toEqual(['C', 'A', 'B']);
    expect((screen.getByLabelText('Đưa trường 1 lên') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Xoá trường A'));
    expect(state.map((row) => row.label)).toEqual(['C', 'B']);
  });

  it('gợi ý tên đã dùng, bỏ tên đã có trong báo giá; tải gợi ý lỗi thì vẫn nhập tay được', async () => {
    const { container, unmount } = render(<Harness initial={[saved('aaaa1111', 'Bảo hành', '1')]} />);
    fireEvent.focus(screen.getByLabelText('Tên trường 1'));
    await waitFor(() => expect(container.querySelectorAll('datalist option').length).toBeGreaterThan(0));
    expect(Array.from(container.querySelectorAll('datalist option')).map((option) => option.getAttribute('value'))).toEqual(['Giao hàng']);
    unmount();
    mockLabels.mockRejectedValue(new Error('x'));
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: /Thêm trường/ }));
    fireEvent.focus(screen.getByLabelText('Tên trường 1'));
    await waitFor(() => expect(mockLabels).toHaveBeenCalledTimes(2));
    fireEvent.change(screen.getByLabelText('Tên trường 1'), { target: { value: 'Tự gõ' } });
    expect(state[0].label).toBe('Tự gõ');
  });

  it('gõ trùng tên trường cấu hình sẵn (ví dụ Điều khoản) là trường thêm nhanh bình thường', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: /Thêm trường/ }));
    fireEvent.change(screen.getByLabelText('Tên trường 1'), { target: { value: 'Điều khoản' } });
    fireEvent.blur(screen.getByLabelText('Tên trường 1'));
    expect(state.map((row) => row.label)).toEqual(['Điều khoản']);
  });

  it('đủ 30 hàng thì khoá nút Thêm trường', () => {
    render(<Harness initial={Array.from({ length: 30 }, (_, index) => saved(`id${String(index).padStart(4, '0')}`, `T${index}`, 'x'))} />);
    expect((screen.getByRole('button', { name: /Thêm trường/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  describe('Lưu dùng lại (theo từng tài khoản)', () => {
    const toggle = jest.fn();
    const savedFields = (fields: MySavedFields['fields']): MySavedFields => ({ fields, toggle });
    beforeEach(() => toggle.mockReset());

    it('không có savedFields thì không có ô tick', () => {
      render(<Harness initial={[saved('aaaa1111', 'A', 'x')]} />);
      expect(screen.queryByLabelText('Lưu dùng lại trường 1')).toBeNull();
    });

    it('ô tick có nhãn chữ "Lưu dùng lại", không bị khoá khi đã có tên, tooltip nói chỉ lưu cho tài khoản của bạn', () => {
      render(<Harness initial={[saved('aaaa1111', 'A', 'x')]} savedFields={savedFields([])} />);
      const box = screen.getByLabelText('Lưu dùng lại trường 1') as HTMLInputElement;
      expect(box.disabled).toBe(false);
      expect(screen.getAllByText('Lưu dùng lại').length).toBeGreaterThan(0);
      expect(box.closest('label')?.getAttribute('title')).toContain('tài khoản của bạn');
      fireEvent.click(box);
      expect(toggle).toHaveBeenCalledWith(expect.objectContaining({ label: 'A' }), true);
    });

    it('chỉ khoá khi chưa nhập tên (kèm lý do) hoặc đang tải danh sách; tick theo tên đã lưu của chính người dùng', () => {
      const { rerender } = render(<Harness initial={[saved('aaaa1111', '', 'x')]} savedFields={savedFields([])} />);
      const box = screen.getByLabelText('Lưu dùng lại trường 1') as HTMLInputElement;
      expect(box.disabled).toBe(true);
      expect(box.closest('label')?.getAttribute('title')).toBe('Nhập tên trường trước khi lưu dùng lại');
      rerender(<Harness initial={[saved('aaaa1111', '', 'x')]} savedFields={savedFields(undefined)} />);
      cleanup();
      render(<Harness initial={[saved('aaaa1111', 'Bảo hành', 'x')]} savedFields={savedFields(undefined)} />);
      const loading = screen.getByLabelText('Lưu dùng lại trường 1') as HTMLInputElement;
      expect(loading.disabled).toBe(true);
      expect(loading.closest('label')?.getAttribute('title')).toContain('Đang tải');
      cleanup();
      render(<Harness initial={[saved('aaaa1111', ' bảo  HÀNH ', 'x')]} savedFields={savedFields([{ label: 'Bảo hành', type: 'TEXT', value: '12' }])} />);
      expect((screen.getByLabelText('Lưu dùng lại trường 1') as HTMLInputElement).checked).toBe(true);
    });
  });
});

describe('Kéo thả "Nội dung in kèm" (UI-09)', () => {
  beforeEach(() => {
    mockLabels.mockReset().mockResolvedValue([]);
  });
  const rows = [saved('aaaa1111', 'A', '1'), saved('bbbb2222', 'B', '2'), saved('cccc3333', 'C', '3')];
  const handle = (index: number) => screen.getByRole('button', { name: `Đổi vị trí trường ${index}` });

  it('kéo trường 3 lên đầu: tên và giá trị đi cùng nhau', () => {
    render(<Harness initial={rows} />);
    fireEvent.dragStart(handle(3));
    const first = handle(1).closest('[data-reorder-row]') as HTMLElement;
    first.getBoundingClientRect = () => ({ top: 0, height: 40 }) as DOMRect;
    const drop = createEvent.drop(first);
    Object.defineProperty(drop, 'clientY', { value: 5 });
    fireEvent(first, drop);
    expect(state.map((row) => [row.id, row.label, row.value])).toEqual([
      ['cccc3333', 'C', '3'],
      ['aaaa1111', 'A', '1'],
      ['bbbb2222', 'B', '2'],
    ]);
  });

  it('mũi tên ở tay nắm đổi một bậc; chỉ một trường thì khoá', () => {
    render(<Harness initial={rows} />);
    fireEvent.keyDown(handle(1), { key: 'ArrowDown' });
    expect(state.map((row) => row.label)).toEqual(['B', 'A', 'C']);
    cleanup();
    render(<Harness initial={rows.slice(0, 1)} />);
    expect(handle(1).getAttribute('aria-disabled')).toBe('true');
  });
});
