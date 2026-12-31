/* eslint-disable @nx/enforce-module-boundaries -- spec dùng thành phần nội bộ chưa export ra index */
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { WarehouseStockTab } from '@enterprise-platform/feature-inventory';
import {
  filterCounts,
  needOrderSheetRows,
  parseLevel,
  statusQuery,
  stockMaterialHashTarget,
  validateLevels,
} from '../../../packages/features/inventory/src/lib/stock-levels.model';

const mockHistory = jest.fn();
// Không ghi tệp Excel thật khi chạy test.
jest.mock('xlsx', () => ({
  utils: { json_to_sheet: () => ({}), book_new: () => ({}), book_append_sheet: () => undefined },
  writeFile: jest.fn(),
}));
const mockLevels = jest.fn();
const mockUpdate = jest.fn();

jest.mock('../../../packages/features/inventory/src/lib/inventory-api', () => ({
  loadMaterialHistory: (code: string) => mockHistory(code),
  loadStockLevels: (query: unknown) => mockLevels(query),
  updateMaterial: (code: string, patch: unknown) => mockUpdate(code, patch),
}));
jest.mock('@enterprise-platform/shared-ui', () => ({
  // Các hàm và ô nhập dùng chung là mã thuần, dùng bản thật để test khớp hành vi trên giao diện.
  ...jest.requireActual('../../../packages/shared/ui/src/lib/currency-format'),
  ...jest.requireActual('../../../packages/shared/ui/src/lib/vn-number-input'),
  ...jest.requireActual('../../../packages/shared/ui/src/lib/close-guard'),
  toast: { success: jest.fn(), error: jest.fn(), info: jest.fn() },
  formatDateTime: (value: string) => value,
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

const material = (patch: Record<string, unknown>) => ({
  id: String(patch.code),
  category: 'CONSUMABLE',
  unit: 'Cái',
  minStock: 0,
  maxStock: 0,
  isSerialized: false,
  isActive: true,
  kind: 'STOCK',
  ...patch,
});

const warehouses = [
  { id: 'w1', code: 'K1', name: 'Kho chính', type: 'PHYSICAL', isActive: true },
  { id: 'w2', code: 'K2', name: 'Kho phụ', type: 'PHYSICAL', isActive: true },
] as never;

const line = (id: string, warehouseId: string, materialId: string, quantity: number, reserved = 0) => ({
  id,
  warehouseId,
  materialId,
  quantity,
  quantityReserved: reserved,
  quantityBlocked: 0,
  available: quantity - reserved,
  updatedAt: '2026-11-01T00:00:00Z',
});

const materials = [
  material({ code: 'VT-001', name: 'Cáp điện', unit: 'Mét', minStock: 50 }),
  material({ code: 'VT-002', name: 'Găng tay' }),
  material({ code: 'DV-001', name: 'Dịch vụ lắp đặt', kind: 'SERVICE' }),
] as never;

const stock = [
  line('s1', 'w1', 'VT-001', 30, 5),
  line('s2', 'w2', 'VT-001', 10),
  line('s3', 'w1', 'VT-002', 0),
  line('s4', 'w2', 'VT-002', 200),
  line('s5', 'w1', 'DV-001', 3),
] as never;

/** Ô chọn của thanh lọc chuẩn: nhóm có nhãn, bên trong là ô chọn (bản giả là select). */
const filterSelect = (label: string) => within(screen.getByRole('group', { name: label })).getByRole('combobox');

/** Tên các dòng dữ liệu theo thứ tự đang hiện (bỏ dòng tiêu đề). */
const bodyRows = () => screen.getAllByRole('row').slice(1);

/** Dòng định mức như máy chủ trả (đã tính khả dụng, thiếu, đề xuất nhập, trạng thái). */
const level = (over: Record<string, unknown>) => ({
  materialId: String(over.code),
  name: 'Bu lông',
  unit: 'Cái',
  onHand: 4,
  reserved: 1,
  blocked: 0,
  available: 3,
  minStock: 10,
  maxStock: 50,
  shortage: 7,
  suggestedOrder: 47,
  status: 'BELOW_MIN',
  ...over,
});
const levelPage = (rows: unknown[]) => ({
  rows,
  total: rows.length,
  summary: { OK: 5, NEAR_MIN: 1, BELOW_MIN: 2, OUT: 1, NO_NORM: 0 },
  limit: 20,
  offset: 0,
  asOf: '2026-11-29T00:00:00Z',
});

describe('mô hình định mức tồn', () => {
  it('kiểm tối thiểu ≤ tối đa, không âm', () => {
    expect(validateLevels(5, 10)).toBeUndefined();
    expect(validateLevels(5, 0)).toBeUndefined();
    expect(validateLevels(11, 10)).toBe('Tối thiểu không được lớn hơn tối đa.');
    expect(validateLevels(-1, 10)).toBe('Định mức không được âm.');
  });
  it('đếm bộ lọc nhanh và tham số trạng thái', () => {
    const counts = filterCounts({ OK: 5, NEAR_MIN: 1, BELOW_MIN: 2, OUT: 1, NO_NORM: 3 });
    expect(counts.ALL).toBe(12);
    expect(counts.NEED_ORDER).toBe(4);
    expect(statusQuery('NEED_ORDER')).toEqual({ needOrder: true });
    expect(statusQuery('OUT')).toEqual({ status: 'OUT' });
    expect(statusQuery('ALL')).toEqual({});
    expect(parseLevel('')).toBe(0);
    expect(parseLevel('12.5')).toBe(12.5);
  });
  it('liên kết mặt hàng #stock/<id> (thông báo tồn kho dưới ngưỡng) chỉ nhận id, không nhận tab con hay chứng từ', () => {
    expect(stockMaterialHashTarget('#stock/mat-1')).toBe('mat-1');
    expect(stockMaterialHashTarget('stock/m%C3%A3%201')).toBe('mã 1');
    for (const hash of ['#stock', '#stock/', '#stock/goods', '#stock/warehouse', '#stock/warehouse/need-order', '#stock/serials',
      '#stock/movements', '#stock/movements/PK-1', '#stock/history', '#stock/stocktakes', '#stock/reorder', '#items/mat-1', '#stock/%E0%A4%A']) {
      expect(stockMaterialHashTarget(hash)).toBeUndefined();
    }
  });
  it('dòng Excel cần nhập có đủ cột', () => {
    const [first] = needOrderSheetRows([level({ code: 'VT-1' }) as never]);
    expect(first).toMatchObject({ 'Mã vật tư': 'VT-1', ĐVT: 'Cái', 'Khả dụng': 3, Thiếu: 7, 'Đề xuất nhập': 47, 'Trạng thái': 'Dưới tối thiểu' });
  });
});

describe('WarehouseStockTab', () => {
  const setup = (props: Record<string, unknown> = {}) => {
    mockLevels.mockResolvedValue(
      levelPage([
        level({ code: 'VT-001', name: 'Cáp điện', unit: 'Mét', onHand: 40, reserved: 5, available: 35, minStock: 50000, maxStock: 80000, shortage: 15, suggestedOrder: 79965, warehouseOnHand: 30 }),
        level({ code: 'VT-002', name: 'Găng tay', unit: 'Cái', onHand: 0, available: 0, minStock: 10, maxStock: 0, shortage: 10, suggestedOrder: 20, status: 'OUT' }),
      ]),
    );
    mockUpdate.mockResolvedValue({});
    return render(<WarehouseStockTab materials={materials} warehouses={warehouses} stock={stock} canWriteMaterials {...props} />);
  };

  beforeEach(() => {
    window.localStorage.clear();
    mockHistory.mockResolvedValue([
      { id: 'h1', transactionCode: 'TX-1', warehouseId: 'w1', materialId: 'VT-001', type: 'IMPORT', quantity: 30, createdBy: 'Thủ kho', createdAt: '2026-11-01', documentNumber: 'PN-01' },
      { id: 'h2', transactionCode: 'TX-2', warehouseId: 'w2', materialId: 'VT-001', type: 'IMPORT', quantity: 10, createdBy: 'Thủ kho', createdAt: '2026-11-02', documentNumber: 'PN-02' },
    ]);
  });
  afterEach(() => {
    cleanup();
    jest.clearAllMocks();
  });

  it('bảng chuẩn: có cột định mức, ĐVT riêng, mọi cột sắp xếp và kéo giãn được; không còn ô "Mức tồn"', async () => {
    setup();
    await screen.findByText('Cáp điện');
    expect(screen.getAllByRole('columnheader').map((th) => th.textContent?.trim())).toEqual([
      'Mã vật tư',
      'Tên vật tư',
      'ĐVT',
      'Tồn thực tế',
      'Khả dụng',
      'Tối thiểu',
      'Tối đa',
      'Thiếu',
      'Đề xuất nhập',
      'Trạng thái',
    ]);
    expect(screen.getAllByRole('button', { name: /^Sắp xếp theo / })).toHaveLength(10);
    expect(screen.getAllByRole('separator', { name: /^Đổi độ rộng cột / })).toHaveLength(10);
    expect(screen.getAllByText('Hết hàng').length).toBeGreaterThan(0);
    expect(screen.getAllByText('79.965').length).toBeGreaterThan(0);
    expect(screen.queryByRole('group', { name: 'Mức tồn' })).toBeNull();
    expect(document.querySelector('table')?.innerHTML).not.toMatch(/truncate|line-clamp|text-ellipsis/);
    // Dịch vụ không có tồn: không có dòng nào của dịch vụ.
    expect(screen.queryByText('Dịch vụ lắp đặt')).toBeNull();
  });

  it('không còn tab riêng "Quét mã" hay "Định mức tồn" trong màn Kho hàng', async () => {
    const source = jest.requireActual('fs').readFileSync(jest.requireActual('path').join(__dirname, '../../../packages/features/inventory/src/lib/inventory-screen.tsx'), 'utf8') as string;
    expect(source).not.toMatch(/label: 'Quét mã'/);
    expect(source).not.toMatch(/label: 'Định mức tồn'/);
    expect(source).not.toMatch(/scan-page|camera-scanner|stock-levels-page/);
  });

  it('chọn một kho: gửi mã kho, thêm cột "Tồn tại kho" mà vẫn hiện định mức', async () => {
    setup();
    await screen.findByText('Cáp điện');
    expect(screen.queryByRole('columnheader', { name: /Tồn tại kho/ })).toBeNull();
    fireEvent.change(filterSelect('Kho'), { target: { value: 'w1' } });
    await waitFor(() => expect(mockLevels).toHaveBeenLastCalledWith(expect.objectContaining({ warehouseCode: 'K1', offset: 0 })));
    expect(await screen.findByRole('columnheader', { name: /Tồn tại kho/ })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: /Tối thiểu/ })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: /Trạng thái/ })).toBeTruthy();
  });

  it('chip lọc nhanh có số đếm; Cần nhập gửi needOrder và về trang đầu', async () => {
    setup();
    await screen.findByText('Cáp điện');
    expect(screen.getByRole('button', { name: /Cần nhập/ }).textContent).toContain('4');
    for (const name of ['Hết hàng', 'Dưới tối thiểu', 'Sắp hết', 'Chưa đặt định mức']) {
      expect(within(screen.getByRole('group', { name: 'Lọc theo trạng thái tồn' })).getByRole('button', { name: new RegExp(name) })).toBeTruthy();
    }
    fireEvent.click(screen.getByRole('button', { name: /Cần nhập/ }));
    await waitFor(() => expect(mockLevels).toHaveBeenLastCalledWith(expect.objectContaining({ needOrder: true, offset: 0 })));
    fireEvent.click(within(screen.getByRole('group', { name: 'Lọc theo trạng thái tồn' })).getByRole('button', { name: /Hết hàng/ }));
    await waitFor(() => expect(mockLevels).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'OUT' })));
  });

  it('liên kết từ Tổng quan: mở sẵn bộ lọc Cần nhập', async () => {
    setup({ needOrderRequested: true });
    await waitFor(() => expect(mockLevels).toHaveBeenCalledWith(expect.objectContaining({ needOrder: true })));
    expect(screen.getByRole('button', { name: /Cần nhập/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it('tìm theo chữ và lọc phân loại gửi máy chủ', async () => {
    setup({ categories: ['Bulong'] });
    await screen.findByText('Cáp điện');
    fireEvent.change(screen.getByLabelText('Tìm trong kho'), { target: { value: 'gang' } });
    await waitFor(() => expect(mockLevels).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'gang' })));
    fireEvent.change(filterSelect('Phân loại'), { target: { value: 'Bulong' } });
    await waitFor(() => expect(mockLevels).toHaveBeenLastCalledWith(expect.objectContaining({ category: 'Bulong' })));
  });

  it('sắp xếp bằng máy chủ khi bấm tiêu đề', async () => {
    setup();
    await screen.findByText('Cáp điện');
    fireEvent.click(screen.getByRole('button', { name: 'Sắp xếp theo Thiếu' }));
    await waitFor(() => expect(mockLevels).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'shortage', direction: 'asc' })));
  });

  it('căn lề và kiểu chữ chuẩn: số căn phải, ĐVT cột riêng, mã vật tư chữ mono không nền', async () => {
    setup({ canWriteMaterials: false });
    await screen.findByText('Cáp điện');
    const cells = within(bodyRows()[0]).getAllByRole('cell');
    expect(cells[2].textContent).toBe('Mét');
    expect(cells[3].className).toContain('text-right');
    expect(cells[3].textContent).toBe('40');
    const code = within(cells[0]).getByText('VT-001');
    expect(code.className).toContain('font-mono');
    expect(code.className).not.toMatch(/\bbg-/);
  });

  it('sửa nhanh tối thiểu: gõ có dấu chấm, rời ô thì lưu', async () => {
    setup();
    await screen.findByText('Cáp điện');
    const input = screen.getByLabelText('Tối thiểu của VT-002') as HTMLInputElement;
    expect(input.value).toBe('10');
    fireEvent.change(input, { target: { value: '12000' } });
    expect(input.value).toBe('12.000');
    fireEvent.blur(input);
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith('VT-002', { minStock: 12000 }));
  });

  it('Esc hoàn lại giá trị cũ; tối thiểu lớn hơn tối đa thì báo đỏ và không lưu', async () => {
    setup();
    await screen.findByText('Cáp điện');
    const input = screen.getByLabelText('Tối đa của VT-001') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '99' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input.value).toBe('80.000');
    const min = screen.getByLabelText('Tối thiểu của VT-001');
    fireEvent.change(min, { target: { value: '90000' } });
    fireEvent.blur(min);
    expect((await screen.findAllByRole('alert'))[0].textContent).toBe('Tối thiểu không được lớn hơn tối đa.');
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('người không có quyền sửa chỉ thấy số', async () => {
    setup({ canWriteMaterials: false });
    await screen.findByText('Cáp điện');
    expect(screen.queryByLabelText('Tối thiểu của VT-001')).toBeNull();
  });

  it('xuất Excel cần nhập lấy theo bộ lọc hiện tại với needOrder', async () => {
    setup();
    await screen.findByText('Cáp điện');
    fireEvent.change(filterSelect('Kho'), { target: { value: 'w2' } });
    await waitFor(() => expect(mockLevels).toHaveBeenLastCalledWith(expect.objectContaining({ warehouseCode: 'K2' })));
    fireEvent.click(screen.getByRole('button', { name: /Xuất Excel cần nhập/ }));
    await waitFor(() => expect(mockLevels).toHaveBeenLastCalledWith(expect.objectContaining({ needOrder: true, warehouseCode: 'K2', limit: 5000 })));
  });

  it('mở từ liên kết mặt hàng: lượt tải đầu đã tìm theo mã và mở drawer của mặt hàng', async () => {
    setup({ focusMaterialId: 'VT-001' });
    expect((screen.getByLabelText('Tìm trong kho') as HTMLInputElement).value).toBe('VT-001');
    await waitFor(() => expect(mockLevels).toHaveBeenCalledWith(expect.objectContaining({ search: 'VT-001', offset: 0 })));
    expect(mockLevels).not.toHaveBeenCalledWith(expect.objectContaining({ search: undefined }));
    expect(await screen.findByRole('dialog', { name: 'Tồn VT-001' })).toBeTruthy();
  });

  it('đang ở tab mà bấm liên kết mặt hàng khác: tìm và mở mặt hàng mới; id lạ thì giữ nguyên', async () => {
    const view = setup();
    await screen.findByText('Cáp điện');
    view.rerender(<WarehouseStockTab materials={materials} warehouses={warehouses} stock={stock} canWriteMaterials focusMaterialId="khong-co" />);
    expect((screen.getByLabelText('Tìm trong kho') as HTMLInputElement).value).toBe('');
    expect(screen.queryByRole('dialog')).toBeNull();
    view.rerender(<WarehouseStockTab materials={materials} warehouses={warehouses} stock={stock} canWriteMaterials focusMaterialId="VT-002" />);
    await waitFor(() => expect(mockLevels).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'VT-002' })));
    expect(await screen.findByRole('dialog', { name: 'Tồn VT-002' })).toBeTruthy();
  });

  it('kết quả tải cũ về sau không ghi đè kết quả mới', async () => {
    let resolveFirst: (value: unknown) => void = () => undefined;
    mockLevels.mockReset();
    mockLevels.mockReturnValueOnce(new Promise((resolve) => (resolveFirst = resolve)));
    mockLevels.mockResolvedValue(levelPage([level({ code: 'VT-002', name: 'Găng tay' })]));
    render(<WarehouseStockTab materials={materials} warehouses={warehouses} stock={stock} />);
    fireEvent.click(within(screen.getByRole('group', { name: 'Lọc theo trạng thái tồn' })).getByRole('button', { name: /Hết hàng/ }));
    await screen.findByText('Găng tay');
    resolveFirst(levelPage([level({ code: 'VT-001', name: 'Cáp điện' })]));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText('Cáp điện')).toBeNull();
    expect(screen.getByText('Găng tay')).toBeTruthy();
  });

  it('bấm một dòng mở drawer: chi tiết tồn, lịch sử, tồn theo kho', async () => {
    setup();
    fireEvent.click(await screen.findByText('Cáp điện'));
    const drawer = screen.getByRole('dialog', { name: 'Tồn VT-001' });
    for (const label of ['Tồn thực tế', 'Đã giữ', 'Khả dụng']) {
      expect(within(drawer).getAllByText(label).length).toBeGreaterThanOrEqual(2);
    }
    expect(within(drawer).getByText('Tồn tối thiểu')).toBeTruthy();
    expect(within(drawer).getByRole('heading', { name: 'Lịch sử xuất nhập' })).toBeTruthy();
    await within(drawer).findByText('TX-1');
    expect(within(drawer).getByText('TX-2')).toBeTruthy();
    expect(within(drawer).getByRole('heading', { name: 'Tồn theo kho' })).toBeTruthy();
    expect(within(drawer).getByText('Tổng')).toBeTruthy();
  });

  it('đang chọn một kho: lịch sử trong drawer chỉ của kho đó', async () => {
    setup();
    await screen.findByText('Cáp điện');
    fireEvent.change(filterSelect('Kho'), { target: { value: 'w1' } });
    fireEvent.click(await screen.findByText('Cáp điện'));
    const drawer = screen.getByRole('dialog', { name: 'Tồn VT-001' });
    expect(within(drawer).getByRole('heading', { name: 'Lịch sử xuất nhập tại kho này' })).toBeTruthy();
    await within(drawer).findByText('TX-1');
    expect(within(drawer).queryByText('TX-2')).toBeNull();
  });

  it('nút thao tác chỉ hiện khi có quyền và gửi đúng loại phiếu, mã vật tư', async () => {
    const onOpenMovement = jest.fn();
    const onOpenStocktake = jest.fn();
    const view = setup();
    await screen.findByText('Cáp điện');
    expect(screen.queryByRole('button', { name: /Nhập kho/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Tạo đợt kiểm kê/ })).toBeNull();
    view.rerender(
      <WarehouseStockTab materials={materials} warehouses={warehouses} stock={stock} onOpenMovement={onOpenMovement} onOpenStocktake={onOpenStocktake} />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Xuất kho/ }));
    expect(onOpenMovement).toHaveBeenLastCalledWith({ kind: 'issue' });
    fireEvent.change(filterSelect('Kho'), { target: { value: 'w2' } });
    fireEvent.click(screen.getByRole('button', { name: /Tạo đợt kiểm kê/ }));
    expect(onOpenStocktake).toHaveBeenCalledWith({ warehouseCode: 'K2' });
    fireEvent.click(await screen.findByText('Cáp điện'));
    const drawer = screen.getByRole('dialog', { name: 'Tồn VT-001' });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Nhập kho' }));
    expect(onOpenMovement).toHaveBeenLastCalledWith({ kind: 'receipt', materialCode: 'VT-001' });
  });
});
