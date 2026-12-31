/* eslint-disable @nx/enforce-module-boundaries -- spec dùng thành phần nội bộ chưa export ra index */
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { WarehouseStockTab } from '@enterprise-platform/feature-inventory';
import {
  filterCounts,
  stockSheetRows,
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
  loadMaterialStorageLocations: () => Promise.resolve([]),
  replaceMaterialStorageLocations: () => Promise.resolve([]),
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
      '#stock/movements', '#stock/movements/PK-1', '#stock/history', '#stock/stocktakes', '#stock/proposals', '#stock/reorder', '#items/mat-1', '#stock/%E0%A4%A']) {
      expect(stockMaterialHashTarget(hash)).toBeUndefined();
    }
  });
  it('dòng Excel tồn kho theo cột đã chọn, đúng thứ tự chuẩn, không có cột Thiếu hay Đề xuất nhập', () => {
    const row = level({ code: 'VT-1', category: 'Dây dẫn', minStock: 10 }) as never;
    const [defaults] = stockSheetRows([row]);
    expect(Object.keys(defaults)).toEqual(['Mã vật tư', 'Tên vật tư', 'Phân loại', 'ĐVT', 'Tồn thực tế', 'Khả dụng', 'Trạng thái']);
    expect(defaults).toMatchObject({ 'Mã vật tư': 'VT-1', ĐVT: 'Cái', 'Phân loại': 'Dây dẫn', 'Khả dụng': 3, 'Trạng thái': 'Dưới tối thiểu' });
    // Chỉ mã và khả dụng; bấm cột sau trước cột trước vẫn ra theo thứ tự chuẩn.
    const [slim] = stockSheetRows([row], ['available', 'code']);
    expect(Object.keys(slim)).toEqual(['Mã vật tư', 'Khả dụng']);
    // Không chọn cột nào thì dùng mặc định.
    expect(Object.keys(stockSheetRows([row], [])[0])).toHaveLength(7);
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
    return render(<WarehouseStockTab materials={materials} warehouses={warehouses} stock={stock} canManage {...props} />);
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

  it('bảng chuẩn: ĐVT riêng, không cột định mức, mọi cột sắp xếp và kéo giãn được; không còn ô "Mức tồn"', async () => {
    setup();
    await screen.findByText('Cáp điện');
    expect(screen.getAllByRole('columnheader').map((th) => th.textContent?.trim())).toEqual([
      'Mã vật tư',
      'Tên vật tư',
      'Phân loại',
      'ĐVT',
      'Tồn thực tế',
      'Khả dụng',
      'Trạng thái',
    ]);
    expect(screen.getAllByRole('button', { name: /^Sắp xếp theo / })).toHaveLength(7);
    expect(screen.getAllByRole('separator', { name: /^Đổi độ rộng cột / })).toHaveLength(7);
    expect(screen.getAllByText('Hết hàng').length).toBeGreaterThan(0);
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

  it('chọn một kho: gửi mã kho, thêm cột "Tồn tại kho"', async () => {
    setup();
    await screen.findByText('Cáp điện');
    expect(screen.queryByRole('columnheader', { name: /Tồn tại kho/ })).toBeNull();
    fireEvent.change(filterSelect('Kho'), { target: { value: 'w1' } });
    await waitFor(() => expect(mockLevels).toHaveBeenLastCalledWith(expect.objectContaining({ warehouseCode: 'K1', offset: 0 })));
    expect(await screen.findByRole('columnheader', { name: /Tồn tại kho/ })).toBeTruthy();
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
    fireEvent.click(screen.getByRole('button', { name: 'Sắp xếp theo Khả dụng' }));
    await waitFor(() => expect(mockLevels).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'available', direction: 'asc' })));
  });

  it('căn lề và kiểu chữ chuẩn: số căn phải, ĐVT cột riêng, mã vật tư chữ mono không nền', async () => {
    setup({ canManage: false });
    await screen.findByText('Cáp điện');
    const cells = within(bodyRows()[0]).getAllByRole('cell');
    expect(cells[3].textContent).toBe('Mét');
    expect(cells[4].className).toContain('text-right');
    expect(cells[4].textContent).toBe('40');
    const code = within(cells[0]).getByText('VT-001');
    expect(code.className).toContain('font-mono');
    expect(code.className).not.toMatch(/\bbg-/);
  });

  it('bảng tồn kho chỉ đọc: không có ô sửa định mức, định mức sửa ở drawer Hàng hóa', async () => {
    setup();
    await screen.findByText('Cáp điện');
    expect(screen.queryByLabelText('Tối thiểu của VT-001')).toBeNull();
    expect(screen.queryByLabelText('Tối đa của VT-001')).toBeNull();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('xuất Excel theo đúng bộ lọc hiện tại (không ép cần nhập), cho chọn cột và nhớ lựa chọn', async () => {
    setup();
    await screen.findByText('Cáp điện');
    fireEvent.change(filterSelect('Kho'), { target: { value: 'w2' } });
    await waitFor(() => expect(mockLevels).toHaveBeenLastCalledWith(expect.objectContaining({ warehouseCode: 'K2' })));
    fireEvent.click(screen.getByRole('button', { name: /^Xuất Excel/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Xuất tồn kho ra Excel' });
    // Chỉ mã vật tư và khả dụng.
    for (const name of ['Tên vật tư', 'Phân loại', 'ĐVT', 'Tồn thực tế', 'Trạng thái']) fireEvent.click(within(dialog).getByLabelText(name));
    fireEvent.click(within(dialog).getByRole('button', { name: /^Xuất Excel/ }));
    await waitFor(() => expect(mockLevels).toHaveBeenLastCalledWith(expect.objectContaining({ warehouseCode: 'K2', limit: 5000 })));
    expect(mockLevels).not.toHaveBeenLastCalledWith(expect.objectContaining({ needOrder: true }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Xuất tồn kho ra Excel' })).toBeNull());
    expect(JSON.parse(window.localStorage.getItem('inventory.stock.export-columns') ?? '[]')).toEqual(['code', 'available']);
  });

  it('bảng có cột Phân loại; chọn lọc thì hiện nút Xóa lọc và bấm là bỏ hết lọc', async () => {
    setup();
    await screen.findByText('Cáp điện');
    expect(screen.getByRole('columnheader', { name: /Phân loại/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Xoá bộ lọc/ })).toBeNull();
    fireEvent.change(filterSelect('Kho'), { target: { value: 'w2' } });
    const reset = await screen.findByRole('button', { name: /Xoá bộ lọc/ });
    fireEvent.click(reset);
    await waitFor(() => expect(mockLevels).toHaveBeenLastCalledWith(expect.objectContaining({ warehouseCode: undefined })));
    expect(screen.queryByRole('button', { name: /Xoá bộ lọc/ })).toBeNull();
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
    view.rerender(<WarehouseStockTab materials={materials} warehouses={warehouses} stock={stock} canManage focusMaterialId="khong-co" />);
    expect((screen.getByLabelText('Tìm trong kho') as HTMLInputElement).value).toBe('');
    expect(screen.queryByRole('dialog')).toBeNull();
    view.rerender(<WarehouseStockTab materials={materials} warehouses={warehouses} stock={stock} canManage focusMaterialId="VT-002" />);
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

  it('drawer có khối Vị trí lưu trữ: sửa được khi có quyền ghi tồn kho, chỉ xem khi không', async () => {
    const view = setup({ canEditLocation: true });
    fireEvent.click(await screen.findByText('Cáp điện'));
    const drawer = screen.getByRole('dialog', { name: 'Tồn VT-001' });
    expect(within(drawer).getByRole('heading', { name: 'Vị trí lưu trữ' })).toBeTruthy();
    // Chế độ xem: chưa có vị trí thì chỉ hiện nhãn "Chưa khai báo", chưa có ô chọn kho.
    expect(await within(drawer).findByText('Chưa khai báo vị trí ở kho nào.')).toBeTruthy();
    expect(within(drawer).queryByLabelText('Thêm vị trí ở kho khác…')).toBeNull();
    // Kho K1 và K2 đều là kho vật lý: bấm Chỉnh sửa mới có ô chọn kho để thêm vị trí.
    fireEvent.click(within(drawer).getByRole('button', { name: 'Chỉnh sửa' }));
    expect(await within(drawer).findByLabelText('Thêm vị trí ở kho khác…')).toBeTruthy();
    view.unmount();
    setup({ canEditLocation: false });
    fireEvent.click(await screen.findByText('Cáp điện'));
    const readOnly = screen.getByRole('dialog', { name: 'Tồn VT-001' });
    expect(within(readOnly).getByRole('heading', { name: 'Vị trí lưu trữ' })).toBeTruthy();
    expect(within(readOnly).queryByLabelText('Thêm vị trí ở kho khác…')).toBeNull();
    expect(within(readOnly).queryByRole('button', { name: 'Chỉnh sửa' })).toBeNull();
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

  it('nút Tạo phiếu chỉ hiện khi có quyền, menu gom nhập, xuất, chuyển, kiểm kê và gửi đúng loại phiếu', async () => {
    const onOpenMovement = jest.fn();
    const onOpenStocktake = jest.fn();
    const onOpenBulkImport = jest.fn();
    const onCreateProposal = jest.fn();
    const view = setup();
    await screen.findByText('Cáp điện');
    expect(screen.queryByRole('button', { name: 'Tạo phiếu' })).toBeNull();
    view.rerender(
      <WarehouseStockTab
        materials={materials}
        warehouses={warehouses}
        stock={stock}
        onOpenMovement={onOpenMovement}
        onOpenStocktake={onOpenStocktake}
        onOpenBulkImport={onOpenBulkImport}
        onCreateProposal={onCreateProposal}
      />,
    );
    const open = () => fireEvent.click(screen.getByRole('button', { name: 'Tạo phiếu' }));
    open();
    expect(within(screen.getByRole('menu')).getAllByRole('menuitem')).toHaveLength(5);
    expect(screen.queryByRole('menuitem', { name: /Excel/ })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: /^Xuất kho/ }));
    expect(onOpenMovement).toHaveBeenLastCalledWith({ kind: 'issue' });
    open();
    fireEvent.click(screen.getByRole('menuitem', { name: /^Chuyển kho/ }));
    expect(onOpenMovement).toHaveBeenLastCalledWith({ kind: 'transfer' });
    fireEvent.click(screen.getByRole('button', { name: /^Import/ }));
    expect(onOpenBulkImport).toHaveBeenCalledTimes(1);
    open();
    fireEvent.click(screen.getByRole('menuitem', { name: /^Đề xuất vật tư/ }));
    expect(onCreateProposal).toHaveBeenCalledTimes(1);
    fireEvent.change(filterSelect('Kho'), { target: { value: 'w2' } });
    open();
    fireEvent.click(screen.getByRole('menuitem', { name: /^Kiểm kê/ }));
    expect(onOpenStocktake).toHaveBeenCalledWith({ warehouseCode: 'K2' });
    fireEvent.click(await screen.findByText('Cáp điện'));
    const drawer = screen.getByRole('dialog', { name: 'Tồn VT-001' });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Nhập kho' }));
    expect(onOpenMovement).toHaveBeenLastCalledWith({ kind: 'receipt', materialCode: 'VT-001' });
  });
});
