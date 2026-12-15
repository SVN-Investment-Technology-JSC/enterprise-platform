import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { InventoryTradeCatalog } from '@enterprise-platform/contracts-inventory';
import { InventoryPermissionsContext, MaterialForm } from '@enterprise-platform/feature-inventory';

jest.mock('@enterprise-platform/shared-ui', () => ({
  // Các hàm và ô nhập dùng chung là mã thuần, dùng bản thật để test khớp hành vi trên giao diện.
  ...jest.requireActual('../../../packages/shared/ui/src/lib/currency-format'),
  ...jest.requireActual('../../../packages/shared/ui/src/lib/vn-number-input'),
  ...jest.requireActual('../../../packages/shared/ui/src/lib/close-guard'),
  SearchableSelect: ({
    options,
    value,
    placeholder,
    onChange,
  }: {
    options: { value: string; label: string }[];
    value: string;
    placeholder?: string;
    onChange: (value: string) => void;
  }) => (
    <select aria-label={placeholder ?? 'Chọn'} value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">--</option>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

afterEach(cleanup);

const catalog: InventoryTradeCatalog = {
  goodsCategories: ['HH_1', 'HH_2'],
  serviceCategories: ['DV_1'],
  usageModes: [],
};

const optionValues = (label: string | RegExp) =>
  Array.from((screen.getByLabelText(label) as HTMLSelectElement).options).map((option) => option.value);

function fillBasics() {
  fireEvent.change(screen.getByLabelText(/Mã SKU/), { target: { value: 'vt-1' } });
  fireEvent.change(screen.getByLabelText(/Tên vật tư/), { target: { value: 'Cáp điện' } });
  fireEvent.change(screen.getByLabelText(/Đơn vị tính/), { target: { value: 'Mét' } });
}

describe('Form vật tư: Phân loại lấy từ Cài đặt', () => {
  it('không còn ô Nhóm vật tư cố định; ô Phân loại liệt kê danh mục hàng hóa', () => {
    render(<MaterialForm catalog={catalog} busy={false} onCancel={jest.fn()} onSubmit={jest.fn()} />);
    expect(screen.queryByText(/Nhóm vật tư/)).toBeNull();
    expect(optionValues('— Chọn phân loại —')).toEqual(['', 'HH_1', 'HH_2']);
  });

  it('gửi tradeCategory đã chọn; category kỹ thuật vẫn do chế độ theo dõi quyết định', () => {
    const onSubmit = jest.fn();
    render(<MaterialForm catalog={catalog} busy={false} onCancel={jest.fn()} onSubmit={onSubmit} />);
    fillBasics();
    fireEvent.change(screen.getByLabelText('— Chọn phân loại —'), { target: { value: 'HH_2' } });
    fireEvent.click(screen.getByRole('button', { name: /Lưu|Thêm|Tạo|Xác nhận/ }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ code: 'VT-1', tradeCategory: 'HH_2', category: 'SPARE_PART' });
  });

  it('đổi sang dịch vụ thì dùng danh mục dịch vụ và bỏ phân loại hàng hóa đã chọn', () => {
    const onSubmit = jest.fn();
    render(<MaterialForm catalog={catalog} busy={false} onCancel={jest.fn()} onSubmit={onSubmit} />);
    fillBasics();
    fireEvent.change(screen.getByLabelText('— Chọn phân loại —'), { target: { value: 'HH_1' } });
    fireEvent.change(screen.getByLabelText('Chọn loại mặt hàng'), { target: { value: 'SERVICE' } });
    expect(optionValues('— Chọn phân loại —')).toEqual(['', 'DV_1']);
    fireEvent.click(screen.getByRole('button', { name: /Lưu|Thêm|Tạo|Xác nhận/ }));
    expect(onSubmit.mock.calls[0][0].tradeCategory).toBeUndefined();
  });

  it('sửa vật tư giữ phân loại đang có dù đã bị bỏ khỏi danh mục Cài đặt', () => {
    const editing = {
      id: 'm1',
      code: 'VT-9',
      name: 'Bộ đo',
      unit: 'Bộ',
      category: 'SPARE_PART',
      kind: 'STOCK',
      tradeCategory: 'HH_CU',
      minStock: 0,
      maxStock: 0,
      isSerialized: false,
      isActive: true,
    } as never;
    render(<MaterialForm editing={editing} catalog={catalog} busy={false} onCancel={jest.fn()} onSubmit={jest.fn()} />);
    expect(optionValues('— Chọn phân loại —')).toContain('HH_CU');
    expect((screen.getByLabelText('— Chọn phân loại —') as HTMLSelectElement).value).toBe('HH_CU');
  });
});

describe('Form vật tư: giá nhập theo quyền xem và sửa giá vốn', () => {
  const editing = {
    id: 'm1',
    code: 'VT-9',
    name: 'Bộ đo',
    unit: 'Bộ',
    category: 'SPARE_PART',
    kind: 'STOCK',
    purchasePrice: 125_000,
    minStock: 0,
    maxStock: 0,
    isSerialized: false,
    isActive: true,
  } as never;
  const renderWith = (permissions: { canReadCost: boolean; canWriteCost: boolean }, onSubmit = jest.fn()) => {
    const base = {
      canManage: true,
      canWriteTransactions: true,
      canWriteQuality: true,
      canApproveDocuments: true,
      canReverseDocuments: true,
      canCreateStocktake: true,
      canApproveStocktake: true,
    };
    render(
      <InventoryPermissionsContext.Provider value={{ ...base, ...permissions }}>
        <MaterialForm editing={editing} catalog={catalog} busy={false} onCancel={jest.fn()} onSubmit={onSubmit} />
      </InventoryPermissionsContext.Provider>,
    );
    return onSubmit;
  };

  it('không có quyền xem giá vốn: không có ô đơn giá, lưu không gửi giá nhập (server giữ giá cũ)', () => {
    const onSubmit = renderWith({ canReadCost: false, canWriteCost: false });
    expect(screen.queryByText(/Đơn giá/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Lưu|Thêm|Tạo|Xác nhận/ }));
    expect(onSubmit.mock.calls[0][0].purchasePrice).toBeUndefined();
  });

  it('xem được nhưng không sửa được giá vốn: ô đơn giá bị khoá, lưu không gửi giá nhập', () => {
    const onSubmit = renderWith({ canReadCost: true, canWriteCost: false });
    expect((screen.getByLabelText(/Đơn giá/) as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(/không có quyền sửa giá nhập/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Lưu|Thêm|Tạo|Xác nhận/ }));
    expect(onSubmit.mock.calls[0][0].purchasePrice).toBeUndefined();
  });

  it('có quyền sửa giá vốn: sửa và gửi giá nhập như trước', () => {
    const onSubmit = renderWith({ canReadCost: true, canWriteCost: true });
    const input = screen.getByLabelText(/Đơn giá/) as HTMLInputElement;
    expect(input.disabled).toBe(false);
    fireEvent.change(input, { target: { value: '200000' } });
    fireEvent.click(screen.getByRole('button', { name: /Lưu|Thêm|Tạo|Xác nhận/ }));
    expect(onSubmit.mock.calls[0][0].purchasePrice).toBe(200000);
  });
});
