/* eslint-disable @nx/enforce-module-boundaries -- spec dùng thành phần nội bộ chưa export ra index */
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MovementForm } from '../../../packages/features/inventory/src/lib/components/movement-form';

const mockWarehouseStock = jest.fn();

jest.mock('../../../packages/features/inventory/src/lib/inventory-api', () => ({
  loadLots: () => Promise.resolve([]),
  loadSerialCoverage: () => Promise.resolve(undefined),
  loadSerials: () => Promise.resolve([]),
  loadStorageLocations: () => Promise.resolve([]),
  loadWarehouseStock: (code: string) => mockWarehouseStock(code),
}));
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('../../../packages/shared/ui/src/lib/currency-format'),
  ...jest.requireActual('../../../packages/shared/ui/src/lib/vn-number-input'),
  ...jest.requireActual('../../../packages/shared/ui/src/lib/close-guard'),
  toast: { success: jest.fn(), error: jest.fn(), info: jest.fn() },
  SearchableSelect: ({ options, value, placeholder, onChange }: { options: { value: string; label: string }[]; value: string; placeholder?: string; onChange: (value: string) => void }) => (
    <select aria-label={placeholder ?? 'Chọn'} value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">--</option>
      {options.map((option) => (
        <option key={option.value} value={option.value}>{option.label}</option>
      ))}
    </select>
  ),
}));
jest.mock('@enterprise-platform/shared-ui/date-picker', () => ({ DatePickerInput: () => null }));

afterEach(cleanup);

const material = (id: string, code: string, name: string) => ({ id, code, name, unit: 'Cái', isActive: true, isSerialized: false, kind: 'GOODS', minStock: 0, maxStock: 0 });
const workspace = {
  warehouses: [
    { id: 'w1', code: 'KHO-01', name: 'Kho tổng', isActive: true },
    { id: 'w2', code: 'KHO-02', name: 'Kho phụ', isActive: true },
  ],
  materials: [material('m1', 'VT-01', 'Bu lông'), material('m2', 'VT-02', 'Tủ điện')],
  stock: [],
  assets: [],
} as never;

function renderForm(initialKind: 'receipt' | 'issue' | 'transfer') {
  return render(
    <MovementForm
      workspace={workspace}
      initialKind={initialKind}
      isDialog
      onCancel={jest.fn()}
      onSubmit={jest.fn()}
    />,
  );
}

describe('MovementForm: mỗi loại phiếu một form riêng', () => {
  beforeEach(() => {
    mockWarehouseStock.mockReset();
    mockWarehouseStock.mockImplementation((code: string) =>
      Promise.resolve(code === 'KHO-01' ? [{ materialId: 'm1', quantity: 9, available: 7 }] : []),
    );
  });

  it('không còn thanh chuyển nhanh Nhập kho, Xuất kho, Điều chuyển kho', () => {
    renderForm('transfer');
    expect(screen.getByText('Lệnh Điều Chuyển Kho Nội Bộ')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Nhập kho' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Xuất kho' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Điều chuyển kho' })).toBeNull();
  });

  it('phiếu xuất chỉ gợi ý vật tư còn tồn ở kho đang chọn, kèm tồn khả dụng', async () => {
    renderForm('issue');
    await waitFor(() => expect(mockWarehouseStock).toHaveBeenCalledWith('KHO-01'));
    fireEvent.focus(screen.getByPlaceholderText('Tìm theo tên hoặc mã vật tư...'));
    expect(await screen.findByText('Bu lông')).toBeTruthy();
    expect(screen.getByText('Khả dụng 7')).toBeTruthy();
    expect(screen.queryByText('Tủ điện')).toBeNull();
  });

  it('phiếu nhập chọn trong cả danh mục sản phẩm', async () => {
    renderForm('receipt');
    fireEvent.focus(screen.getByPlaceholderText('Tìm theo tên hoặc mã vật tư...'));
    expect(await screen.findByText('Bu lông')).toBeTruthy();
    expect(screen.getByText('Tủ điện')).toBeTruthy();
    expect(mockWarehouseStock).not.toHaveBeenCalled();
  });
});
