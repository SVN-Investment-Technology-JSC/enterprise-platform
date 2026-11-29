import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { WarehouseEditor } from '@enterprise-platform/feature-inventory';

const mockLoad = jest.fn();
const mockUpdate = jest.fn();

jest.mock('../../../packages/features/inventory/src/lib/inventory-api', () => ({
  loadAllWarehouses: () => mockLoad(),
  updateWarehouse: (code: string, patch: unknown) => mockUpdate(code, patch),
  createWarehouse: jest.fn(),
  setWarehouseLocationLevels: jest.fn(),
}));
jest.mock('@enterprise-platform/shared-ui', () => ({
  toast: { success: jest.fn(), error: jest.fn(), warning: jest.fn() },
  SearchableSelect: () => null,
}));
jest.mock('../../../packages/features/inventory/src/lib/components/location-levels-editor', () => ({
  LocationLevelsEditor: () => <div>Bộ sửa cấp giả</div>,
}));

const warehouses = [
  { id: 'w1', code: 'K2', name: 'Kho phụ', location: 'Nhà xưởng B', type: 'PHYSICAL', isActive: true },
  { id: 'w2', code: 'K1', name: 'Kho chính', location: 'Tầng trệt', type: 'PHYSICAL', isActive: false, locationLevels: ['Dãy', 'Tầng'] },
];

const codes = () => screen.getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[0].textContent);

describe('WarehouseEditor: danh sách kho dùng bảng chuẩn', () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockLoad.mockResolvedValue(warehouses);
    mockUpdate.mockResolvedValue({});
  });
  afterEach(() => {
    cleanup();
    jest.clearAllMocks();
  });

  it('cột chuẩn, mã kho chữ mono không nền, sắp xếp được mọi cột và kéo co giãn được', async () => {
    render(<WarehouseEditor templateLevels={['Khu', 'Kệ']} />);
    await screen.findByText('K2');
    expect(screen.getAllByRole('columnheader').map((th) => th.textContent)).toEqual(['Mã kho', 'Tên kho', 'Vị trí', 'Cấp vị trí lưu trữ', 'Đang dùng']);
    expect(screen.getAllByRole('button', { name: /^Sắp xếp theo / })).toHaveLength(5);
    expect(screen.getAllByRole('separator', { name: /^Đổi độ rộng cột / })).toHaveLength(5);
    const code = screen.getByText('K2');
    expect(code.className).toContain('font-mono');
    expect(code.className).not.toMatch(/\bbg-/);

    expect(codes()).toEqual(['K2', 'K1']);
    fireEvent.click(screen.getByRole('button', { name: 'Sắp xếp theo Mã kho' }));
    expect(codes()).toEqual(['K1', 'K2']);
  });

  it('sửa tên kho rồi rời ô thì lưu ngay; bật tắt đang dùng gọi cập nhật', async () => {
    render(<WarehouseEditor />);
    const name = await screen.findByLabelText('Tên kho K2');
    fireEvent.change(name, { target: { value: 'Kho phụ mới' } });
    fireEvent.blur(name);
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith('K2', { name: 'Kho phụ mới' }));
    fireEvent.click(await screen.findByLabelText('Đang dùng kho K1'));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith('K1', { isActive: true }));
  });

  it('Sửa cấp mở phần khai cấp vị trí bên dưới bảng và Đóng thì ẩn đi', async () => {
    render(<WarehouseEditor templateLevels={['Khu', 'Kệ']} />);
    await screen.findByText('K2');
    expect(screen.queryByText('Bộ sửa cấp giả')).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'Sửa cấp' })[1]);
    expect(screen.getByText(/Cấp vị trí lưu trữ của kho/)).toBeTruthy();
    expect(screen.getByText('Bộ sửa cấp giả')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hủy' }));
    expect(screen.queryByText('Bộ sửa cấp giả')).toBeNull();
  });
});
