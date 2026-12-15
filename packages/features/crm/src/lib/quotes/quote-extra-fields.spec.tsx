/**
 * @jest-environment jsdom
 */
import type { CustomFieldDefinition } from '@enterprise-platform/contracts-crm';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import {
  ExtraFieldsEditor,
  type ExtraFieldsChange,
} from './quote-extra-fields';
import type { CustomFieldTexts, ExtraRow } from './quote-form-edit.model';

const mockLabels = jest.fn();
const mockToast = { info: jest.fn() };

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
  toast: { info: (...args: unknown[]) => mockToast.info(...args) },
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

const definition: CustomFieldDefinition = {
  id: 'def-1',
  entityType: 'quote',
  name: 'Điều khoản',
  fieldType: 'TEXT',
  options: [],
  required: false,
  sortOrder: 1,
  active: true,
};

let state: { extra: readonly ExtraRow[]; custom: CustomFieldTexts };
function Harness({
  initial = [],
  custom = {},
}: {
  initial?: readonly ExtraRow[];
  custom?: CustomFieldTexts;
}) {
  const [value, setValue] = useState({ extra: initial, custom });
  state = value;
  const change = (next: ExtraFieldsChange) =>
    setValue((current) => ({
      extra: next.extra ?? current.extra,
      custom: next.custom ?? current.custom,
    }));
  return (
    <ExtraFieldsEditor
      rows={value.extra}
      definitions={[definition]}
      custom={value.custom}
      onChange={change}
    />
  );
}

const saved = (id: string, label: string, value: string): ExtraRow => ({
  key: `extra-${id}`,
  id,
  label,
  type: 'TEXT',
  value,
});

describe('ExtraFieldsEditor (trường thêm nhanh)', () => {
  beforeEach(() => {
    mockLabels.mockReset().mockResolvedValue(['Bảo hành', 'Giao hàng']);
    mockToast.info.mockReset();
  });

  it('bấm Thêm trường: có một dòng mới, ô tên được focus; gõ tên và giá trị', () => {
    render(<Harness />);
    expect(screen.queryByLabelText('Tên trường 1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Thêm trường/ }));
    const name = screen.getByLabelText('Tên trường 1') as HTMLInputElement;
    expect(document.activeElement).toBe(name);
    fireEvent.change(name, { target: { value: 'Bảo hành' } });
    fireEvent.change(screen.getByLabelText('Giá trị 1'), {
      target: { value: '12 tháng' },
    });
    expect(state.extra.map((row) => [row.label, row.value])).toEqual([
      ['Bảo hành', '12 tháng'],
    ]);
  });

  it('Enter ở ô tên chuyển sang giá trị; Enter ở giá trị của dòng cuối thêm dòng mới như Excel', () => {
    render(<Harness initial={[saved('aaaa1111', 'A', 'x')]} />);
    fireEvent.keyDown(screen.getByLabelText('Tên trường 1'), { key: 'Enter' });
    expect(document.activeElement).toBe(screen.getByLabelText('Giá trị 1'));
    fireEvent.keyDown(screen.getByLabelText('Giá trị 1'), { key: 'Enter' });
    expect(state.extra).toHaveLength(2);
    expect(document.activeElement).toBe(screen.getByLabelText('Tên trường 2'));
    // Dòng cuối còn trống tên thì Enter không chồng thêm dòng.
    fireEvent.keyDown(screen.getByLabelText('Giá trị 2'), { key: 'Enter' });
    expect(state.extra).toHaveLength(2);
  });

  it('sửa tại chỗ, xoá dòng, đổi thứ tự (nút và Alt+mũi tên)', () => {
    render(
      <Harness
        initial={[
          saved('aaaa1111', 'A', '1'),
          saved('bbbb2222', 'B', '2'),
          saved('cccc3333', 'C', '3'),
        ]}
      />,
    );
    fireEvent.change(screen.getByLabelText('Giá trị 2'), {
      target: { value: '22' },
    });
    expect(state.extra[1]).toMatchObject({ id: 'bbbb2222', value: '22' });
    fireEvent.click(screen.getByLabelText('Đưa trường 3 lên'));
    expect(state.extra.map((row) => row.label)).toEqual(['A', 'C', 'B']);
    fireEvent.keyDown(screen.getByLabelText('Tên trường 1'), {
      key: 'ArrowDown',
      altKey: true,
    });
    expect(state.extra.map((row) => row.label)).toEqual(['C', 'A', 'B']);
    expect(
      (screen.getByLabelText('Đưa trường 1 lên') as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByLabelText('Xoá trường A'));
    expect(state.extra.map((row) => row.label)).toEqual(['C', 'B']);
  });

  it('gợi ý tên đã dùng và trường cấu hình sẵn, bỏ tên đã có trong báo giá', async () => {
    const { container } = render(
      <Harness initial={[saved('aaaa1111', 'Bảo hành', '1')]} />,
    );
    fireEvent.focus(screen.getByLabelText('Tên trường 1'));
    await waitFor(() =>
      expect(
        container.querySelectorAll('datalist option').length,
      ).toBeGreaterThan(0),
    );
    expect(
      Array.from(container.querySelectorAll('datalist option')).map((option) =>
        option.getAttribute('value'),
      ),
    ).toEqual(['Giao hàng', 'Điều khoản']);
  });

  it('tải gợi ý lỗi thì vẫn nhập tay được', async () => {
    mockLabels.mockRejectedValue(new Error('x'));
    const { container } = render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: /Thêm trường/ }));
    fireEvent.focus(screen.getByLabelText('Tên trường 1'));
    await waitFor(() => expect(mockLabels).toHaveBeenCalled());
    fireEvent.change(screen.getByLabelText('Tên trường 1'), {
      target: { value: 'Tự gõ' },
    });
    expect(state.extra[0].label).toBe('Tự gõ');
    expect(container.querySelectorAll('datalist option').length).toBe(1);
  });

  it('gõ đúng tên trường cấu hình sẵn thì giá trị chuyển vào trường đó, bỏ dòng thêm nhanh', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: /Thêm trường/ }));
    fireEvent.change(screen.getByLabelText('Giá trị 1'), {
      target: { value: 'Thanh toán 30 ngày' },
    });
    fireEvent.change(screen.getByLabelText('Tên trường 1'), {
      target: { value: 'điều khoản' },
    });
    fireEvent.blur(screen.getByLabelText('Tên trường 1'));
    expect(state.extra).toHaveLength(0);
    expect(state.custom).toEqual({ 'def-1': 'Thanh toán 30 ngày' });
    expect(mockToast.info).toHaveBeenCalled();
  });

  it('đổi kiểu sang Số rồi Ngày đổi ô nhập và xoá giá trị cũ', () => {
    render(<Harness initial={[saved('aaaa1111', 'A', 'chữ')]} />);
    fireEvent.change(screen.getByLabelText('Kiểu trường 1'), {
      target: { value: 'NUMBER' },
    });
    expect(state.extra[0]).toMatchObject({ type: 'NUMBER', value: '' });
    fireEvent.change(screen.getByLabelText('Kiểu trường 1'), {
      target: { value: 'DATE' },
    });
    expect(state.extra[0].type).toBe('DATE');
  });

  it('đủ 30 dòng thì khoá nút Thêm trường', () => {
    render(
      <Harness
        initial={Array.from({ length: 30 }, (_, index) =>
          saved(`id${String(index).padStart(4, '0')}`, `T${index}`, 'x'),
        )}
      />,
    );
    expect(
      (screen.getByRole('button', { name: /Thêm trường/ }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it('ô giá trị là ô nhiều dòng: Shift+Enter không thêm dòng mới, Enter vẫn sang dòng kế', () => {
    render(<Harness initial={[saved('aaaa1111', 'Liên hệ', 'HỒ THỌ\nDEV')]} />);
    const box = screen.getByLabelText('Giá trị 1') as HTMLTextAreaElement;
    expect(box.tagName).toBe('TEXTAREA');
    expect(box.value).toBe('HỒ THỌ\nDEV');
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(state.extra).toHaveLength(1);
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(state.extra).toHaveLength(2);
  });

  it('không có savedFields thì không có ô tick "Lưu dùng lại"', () => {
    render(<Harness initial={[saved('aaaa1111', 'A', 'x')]} />);
    expect(screen.queryByLabelText('Lưu dùng lại trường 1')).toBeNull();
  });
});
