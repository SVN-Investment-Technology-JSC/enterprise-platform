import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SerialHub } from '@enterprise-platform/feature-inventory';

const mockLoadAllSerials = jest.fn();

jest.mock('../../../packages/features/inventory/src/lib/inventory-api', () => ({
  loadAllSerials: () => mockLoadAllSerials(),
  deleteSerial: jest.fn(),
  loadSerialHistory: jest.fn().mockResolvedValue({
    serialNumber: 'SN-A1',
    materialCode: 'MAT-A',
    events: [],
    movements: [],
  }),
  updateSerial: jest.fn(),
}));

jest.mock('../../../packages/features/inventory/src/lib/inventory-permissions', () => ({
  useInventoryPermissions: () => ({ canManage: true }),
}));

jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('../../../packages/shared/ui/src/lib/currency-format'),
  ...jest.requireActual('../../../packages/shared/ui/src/lib/vn-number-input'),
  ...jest.requireActual('../../../packages/shared/ui/src/lib/close-guard'),
  formatDateTime: (value: string) => value,
  toast: { success: jest.fn(), error: jest.fn(), warning: jest.fn() },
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
    <select aria-label={placeholder ?? 'Số bản ghi'} value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">--</option>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

const materials = [
  { id: 'm1', code: 'MAT-A', name: 'Sản phẩm A', unit: 'Cái', isSerialized: true, trackingMode: 'SERIAL', isActive: true },
  { id: 'm2', code: 'MAT-B', name: 'Sản phẩm B', unit: 'Cái', isSerialized: true, trackingMode: 'SERIAL', isActive: true },
] as never;

const warehouses = [{ id: 'w1', code: 'K1', name: 'Kho chính', type: 'PHYSICAL', isActive: true }] as never;

const serialRows = [
  { id: 's1', materialCode: 'MAT-A', serialNumber: 'SN-A1', stockState: 'IN_STOCK', currentWarehouseId: 'w1', qualityStatus: 'PASSED' },
  { id: 's2', materialCode: 'MAT-A', serialNumber: 'SN-A2', qualityStatus: 'PASSED' },
  { id: 's3', materialCode: 'MAT-B', serialNumber: 'SN-B1', stockState: 'IN_STOCK', currentWarehouseId: 'w1', qualityStatus: 'PASSED' },
  { id: 's4', materialCode: 'MAT-B', serialNumber: 'SN-B2', qualityStatus: 'PASSED' },
];

/** Ô chọn của thanh lọc chuẩn: nhóm có nhãn, bên trong là ô chọn (bản giả là select). */
const filterSelect = (label: string) => within(screen.getByRole('group', { name: label })).getByRole('combobox');

/** Số serial của các dòng dữ liệu theo thứ tự đang hiện (cột đầu, bỏ dòng tiêu đề). */
const serialsShown = () => screen.getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[0].textContent);

const renderHub = async () => {
  render(<SerialHub materials={materials} warehouses={warehouses} statuses={['PASSED']} usageStates={['NEW']} />);
  await waitFor(() => expect(screen.getByText('SN-A1')).toBeTruthy());
};

describe('SerialHub', () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockLoadAllSerials.mockResolvedValue(serialRows);
  });

  afterEach(() => {
    cleanup();
    jest.clearAllMocks();
  });

  it('bảng phẳng: mỗi dòng một serial, sắp theo mã vật tư; bấm dòng serial mở drawer vòng đời', async () => {
    await renderHub();
    expect(screen.getAllByRole('columnheader').map((th) => th.textContent)).toEqual([
      'Số serial',
      'Mã vật tư',
      'Tên vật tư',
      'Theo sổ kho',
      'Chất lượng',
    ]);
    // Không còn dòng nhóm "2 serial" để xổ ra: mọi serial hiện ngay.
    expect(serialsShown()).toEqual(['SN-A1', 'SN-A2', 'SN-B1', 'SN-B2']);
    expect(screen.queryByText('2 serial')).toBeNull();

    // Serial đã vào kho hiện nhãn "Trong kho" kèm mã kho; serial chưa vào kho hiện "Chưa vào kho".
    const rowA1 = screen.getByText('SN-A1').closest('tr') as HTMLElement;
    expect(within(rowA1).getByText('Trong kho')).toBeTruthy();
    expect(within(rowA1).getByText('K1')).toBeTruthy();
    expect(within(screen.getByText('SN-A2').closest('tr') as HTMLElement).getByText('Chưa vào kho')).toBeTruthy();

    fireEvent.click(screen.getByText('SN-A1'));
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Serial SN-A1' })).toBeTruthy();
    });
  });

  it('sắp xếp mọi cột: bấm Số serial hai lần đảo thứ tự', async () => {
    await renderHub();
    fireEvent.click(screen.getByRole('button', { name: 'Sắp xếp theo Số serial' }));
    expect(serialsShown()).toEqual(['SN-A1', 'SN-A2', 'SN-B1', 'SN-B2']);
    fireEvent.click(screen.getByRole('button', { name: 'Sắp xếp theo Số serial' }));
    expect(serialsShown()).toEqual(['SN-B2', 'SN-B1', 'SN-A2', 'SN-A1']);
    expect(screen.getAllByRole('separator', { name: /^Đổi độ rộng cột / })).toHaveLength(5);
  });

  it('lọc theo ô tìm, vật tư và vị trí theo sổ kho; Xoá bộ lọc trả lại đủ dòng', async () => {
    await renderHub();
    fireEvent.change(screen.getByLabelText('Tìm serial'), { target: { value: 'san pham b' } });
    expect(serialsShown()).toEqual(['SN-B1', 'SN-B2']);
    fireEvent.click(screen.getByRole('button', { name: 'Xoá bộ lọc' }));
    expect(serialsShown()).toHaveLength(4);

    fireEvent.change(filterSelect('Vật tư'), { target: { value: 'MAT-A' } });
    expect(serialsShown()).toEqual(['SN-A1', 'SN-A2']);
    fireEvent.change(filterSelect('Theo sổ kho'), { target: { value: 'NONE' } });
    expect(serialsShown()).toEqual(['SN-A2']);
    fireEvent.change(filterSelect('Theo sổ kho'), { target: { value: 'IN_STOCK' } });
    expect(serialsShown()).toEqual(['SN-A1']);
  });

  it('báo trống đúng lý do khi bộ lọc không khớp', async () => {
    await renderHub();
    fireEvent.change(screen.getByLabelText('Tìm serial'), { target: { value: 'khong-co' } });
    expect(screen.getByText('Không có serial khớp bộ lọc.')).toBeTruthy();
  });

  it('phân trang tại chỗ: 45 serial chia ba trang 20 dòng, đổi sang 50 dòng thì hiện đủ', async () => {
    mockLoadAllSerials.mockResolvedValue(
      Array.from({ length: 45 }, (_, i) => ({ id: `x${i}`, materialCode: 'MAT-A', serialNumber: `SN-${String(i).padStart(3, '0')}`, qualityStatus: 'PASSED' })),
    );
    render(<SerialHub materials={materials} warehouses={warehouses} statuses={['PASSED']} usageStates={['NEW']} />);
    await waitFor(() => expect(screen.getByText('SN-000')).toBeTruthy());
    expect(serialsShown()).toHaveLength(20);
    expect(screen.getByText('Trang 1 / 3')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Trang sau' }));
    expect(screen.getByText('SN-020')).toBeTruthy();
    // Ô chọn số dòng của chân bảng là ô chọn cuối (bản giả đặt nhãn chung "Số bản ghi").
    fireEvent.change(screen.getAllByLabelText('Số bản ghi').at(-1) as HTMLSelectElement, { target: { value: '50' } });
    expect(serialsShown()).toHaveLength(45);
  });
});
