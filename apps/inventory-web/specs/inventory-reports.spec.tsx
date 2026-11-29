import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
// Màn Báo cáo chưa xuất ra từ gói; import thẳng tệp nguồn (giống cách các spec khác giả lập inventory-api).
// eslint-disable-next-line @nx/enforce-module-boundaries
import { InventoryReports } from '../../../packages/features/inventory/src/lib/components/inventory-reports';

const mockStock = jest.fn();
const mockMovements = jest.fn();
const mockApprovals = jest.fn();
const mockWriteFile = jest.fn();

jest.mock('../../../packages/features/inventory/src/lib/inventory-api', () => ({
  loadStockReport: (query: unknown) => mockStock(query),
  loadMovementReport: (query: unknown) => mockMovements(query),
  loadApprovalReport: (query: unknown) => mockApprovals(query),
}));
jest.mock('xlsx', () => ({
  utils: { book_new: () => ({}), aoa_to_sheet: () => ({}), book_append_sheet: jest.fn() },
  writeFile: (...args: unknown[]) => mockWriteFile(...args),
}));
jest.mock('@enterprise-platform/shared-ui/date-picker', () => ({
  DatePickerInput: ({ value, onChange, ...rest }: { value: string; onChange: (value: string) => void; 'aria-label'?: string }) => (
    <input aria-label={rest['aria-label']} value={value} onChange={(event) => onChange(event.target.value)} />
  ),
}));
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('../../../packages/shared/ui/src/lib/date-format'),
  ...jest.requireActual('../../../packages/shared/ui/src/lib/currency-format'),
  toast: { success: jest.fn(), error: jest.fn() },
  authFetch: () => Promise.resolve({ ok: false }),
  SearchableSelect: ({
    options,
    value,
    onChange,
  }: {
    options: { value: string; label: string }[];
    value: string;
    onChange: (value: string) => void;
  }) => (
    <select aria-label="Ô chọn" value={value} onChange={(event) => onChange(event.target.value)}>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

const warehouses = [
  { id: 'w1', code: 'KHO-1', name: 'Kho chính', type: 'MAIN', isActive: true },
  { id: 'w2', code: 'KHO-2', name: 'Kho bảo hành', type: 'MAIN', isActive: true },
] as never;

const stockRow = (materialCode: string, onHand: number, extra: Record<string, unknown> = {}) => ({
  warehouseId: 'w1',
  warehouseCode: 'KHO-1',
  warehouseName: 'Kho chính',
  materialId: materialCode,
  materialCode,
  materialName: `Tên ${materialCode}`,
  category: 'Vật tư tiêu hao',
  unit: 'Cái',
  onHand,
  reserved: 0,
  blocked: 0,
  available: onHand,
  avgCost: 1000,
  stockValue: onHand * 1000,
  ...extra,
});

const warehouseReport = (rows: unknown[], total = rows.length, extra: Record<string, unknown> = {}) => ({
  groupBy: 'WAREHOUSE',
  rows,
  total,
  limit: 50,
  offset: 0,
  asOf: '2026-11-29T01:00:00Z',
  totals: { onHand: 1234567, reserved: 20, blocked: 7, available: 1234540, stockValue: 62639944500 },
  ...extra,
});

const lotReport = {
  groupBy: 'LOT',
  rows: [
    {
      lotId: 'l1', lotNo: 'LOT-01', warehouseId: 'w1', warehouseCode: 'KHO-1', warehouseName: 'Kho chính', materialId: 'm1', materialCode: 'VT-001', materialName: 'Cáp điện',
      unit: 'Mét', expiresOn: '2026-12-10', daysToExpiry: 11, qualityStatus: 'PASSED', onHand: 10, reserved: 0, blocked: 0, available: 10,
    },
  ],
  total: 1, limit: 50, offset: 0, asOf: '2026-11-29T01:00:00Z', totals: { onHand: 10, reserved: 0, blocked: 0, available: 10 },
};

const serialReport = {
  groupBy: 'SERIAL',
  rows: [
    { serialId: 's1', serialNumber: 'SN-0001', materialId: 'm1', materialCode: 'VT-001', materialName: 'Máy biến áp', warehouseCode: 'KHO-1', stockState: 'IN_STOCK', qualityStatus: 'PASSED', updatedAt: '2026-11-20T01:00:00Z' },
  ],
  total: 1, limit: 50, offset: 0, asOf: '2026-11-29T01:00:00Z', totals: { serials: 1, inStock: 1, blocked: 0, available: 1 },
};

const amounts = { quantityIn: 10, quantityOut: 4, valueIn: 1000000, valueOut: 400000, entries: 3 };
const movementReport = {
  fromDate: '2026-11-01',
  toDate: '2026-11-29',
  summary: [{ category: 'RECEIPT', ...amounts }, { category: 'ISSUE', ...amounts }],
  breakdown: [{ category: 'RECEIPT', docType: 'RECEIPT_PURCHASE', warehouseCode: 'KHO-1', warehouseName: 'Kho chính', ...amounts }],
  totals: amounts,
  lines: [
    {
      transactionId: 't1', transactionCode: 'TX-1', postedAt: '2026-11-10T03:00:00Z', category: 'RECEIPT', ledgerType: 'IMPORT', documentCode: 'PN-001', docType: 'RECEIPT_PURCHASE',
      warehouseCode: 'KHO-1', warehouseName: 'Kho chính', materialCode: 'VT-001', materialName: 'Cáp điện', unit: 'Mét', quantity: 10, unitCost: 100000, value: 1000000, createdBy: 'u1',
    },
    {
      transactionId: 't2', transactionCode: 'TX-2', postedAt: '2026-11-11T03:00:00Z', category: 'ISSUE', ledgerType: 'EXPORT', documentCode: 'PX-001', docType: 'ISSUE_PROJECT',
      warehouseCode: 'KHO-1', warehouseName: 'Kho chính', materialCode: 'VT-002', materialName: 'Găng tay', quantity: -4, unitCost: 100000, value: 400000, createdBy: 'u1',
    },
  ],
  total: 2, limit: 50, offset: 0,
};

const approvalReport = {
  fromDate: '2026-11-01',
  toDate: '2026-11-29',
  rows: [
    {
      documentId: 'd1', documentCode: 'PDC-0001', docType: 'ADJUSTMENT', status: 'POSTED', documentDate: '2026-11-05', warehouseCode: 'KHO-1', warehouseName: 'Kho chính',
      reason: 'Kiểm kê lệch', createdBy: 'u1', createdAt: '2026-11-05T01:00:00Z', lineCount: 1, quantityIn: 3, quantityOut: 0, value: 300000,
    },
  ],
  total: 1, limit: 50, offset: 0,
};

const bodyRows = () => within(screen.getByRole('table')).getAllByRole('row').slice(1);
const cellsOf = (row: HTMLElement) => within(row).getAllByRole('cell').map((cell) => cell.textContent);
const tab = (name: string) => screen.getByRole('tab', { name });

describe('Báo cáo kho: bảng chuẩn', () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockStock.mockImplementation(async (query: { groupBy: string }) =>
      query.groupBy === 'LOT' ? lotReport : query.groupBy === 'SERIAL' ? serialReport : warehouseReport([stockRow('VT-001', 30), stockRow('VT-002', 5), stockRow('VT-003', 200)]),
    );
    mockMovements.mockResolvedValue(movementReport);
    mockApprovals.mockResolvedValue(approvalReport);
  });
  afterEach(() => {
    cleanup();
    jest.clearAllMocks();
  });

  it('Tồn theo kho: mọi cột sắp xếp và kéo co giãn được, số căn phải, mã vật tư không nền, chữ không bị cắt', async () => {
    render(<InventoryReports warehouses={warehouses} />);
    await screen.findByText('VT-001');
    const table = screen.getByRole('table', { name: 'Tồn theo kho' });
    expect(within(table).getAllByRole('columnheader').map((th) => th.textContent)).toEqual([
      'Kho', 'Vật tư', 'Phân loại', 'Tồn thực tế', 'Đã giữ', 'Chờ kiểm định', 'Khả dụng', 'ĐVT', 'Giá bình quân', 'Giá trị tồn',
    ]);
    expect(within(table).getAllByRole('button', { name: /^Sắp xếp theo / })).toHaveLength(10);
    expect(within(table).getAllByRole('separator', { name: /^Đổi độ rộng cột / })).toHaveLength(10);
    const cells = within(bodyRows()[0]).getAllByRole('cell');
    expect(cells[3].className).toContain('text-right');
    expect(cells[9].className).toContain('text-right');
    // Đơn vị tính ở cột ĐVT riêng (chữ căn trái), ô số lượng chỉ có số, không ghép "30 Cái".
    expect(cells[7].textContent).toBe('Cái');
    expect(cells[7].className).toContain('text-left');
    expect(cells[3].textContent).toBe('30');
    const code = within(cells[1]).getByText('VT-001');
    expect(code.className).not.toMatch(/\bbg-|font-mono/);
    expect(table.innerHTML).not.toMatch(/truncate|line-clamp|text-ellipsis|whitespace-nowrap/);
    // Không còn bảng antd cũ.
    expect(document.querySelector('.ant-table')).toBeNull();
  });

  it('Tồn theo kho: thanh lọc một hàng không có nhãn nhỏ phía trên, số liệu tổng gọn một thanh', async () => {
    render(<InventoryReports warehouses={warehouses} />);
    await screen.findByText('VT-001');
    expect(screen.getByLabelText('Tìm vật tư')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Lọc theo nhóm vật tư' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Lọc theo kho' })).toBeTruthy();
    expect(screen.getByLabelText('Hiện dòng tồn bằng 0')).toBeTruthy();
    expect(screen.queryByText('Nhóm vật tư')).toBeNull();
    const stats = screen.getByRole('group', { name: 'Số liệu tổng của tập đã lọc' });
    expect(within(stats).getByText('Tồn thực tế').previousSibling?.textContent).toBe('1.234.567');
    expect(within(stats).getByText('62.639.944.500')).toBeTruthy();
    for (const label of ['Đã giữ', 'Chờ kiểm định / không đạt', 'Khả dụng', 'Giá trị tồn']) expect(within(stats).getByText(label)).toBeTruthy();
    // Một nút chính đặt cạnh tiêu đề, không thanh công cụ rời.
    expect(screen.getByRole('button', { name: /Tải lại/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Xuất Excel/ })).toBeTruthy();
  });

  it('sắp xếp tại chỗ: bấm tiêu đề Tồn thực tế tăng dần rồi giảm dần', async () => {
    render(<InventoryReports warehouses={warehouses} />);
    await screen.findByText('VT-001');
    const onHand = () => bodyRows().map((row) => cellsOf(row)[3]);
    expect(onHand()).toEqual(['30', '5', '200']);
    fireEvent.click(screen.getByRole('button', { name: 'Sắp xếp theo Tồn thực tế' }));
    expect(onHand()).toEqual(['5', '30', '200']);
    fireEvent.click(screen.getByRole('button', { name: 'Sắp xếp theo Tồn thực tế' }));
    expect(onHand()).toEqual(['200', '30', '5']);
  });

  it('phân trang ở máy chủ: mặc định 50 dòng, chuyển trang gửi đúng offset, đổi số dòng về trang 1', async () => {
    mockStock.mockImplementation(async () => warehouseReport([stockRow('VT-001', 1)], 120));
    render(<InventoryReports warehouses={warehouses} />);
    await screen.findByText('Trang 1 / 3');
    expect(mockStock).toHaveBeenLastCalledWith(expect.objectContaining({ groupBy: 'WAREHOUSE', limit: 50, offset: 0 }));
    fireEvent.click(screen.getByRole('button', { name: 'Trang sau' }));
    await screen.findByText('Trang 2 / 3');
    expect(mockStock).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 50, offset: 50 }));
    const sizes = screen.getAllByRole('combobox').at(-1) as HTMLSelectElement;
    expect([...sizes.options].map((option) => option.value)).toEqual(['10', '20', '50', '100']);
    fireEvent.change(sizes, { target: { value: '20' } });
    await screen.findByText('Trang 1 / 6');
    expect(mockStock).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 20, offset: 0 }));
  });

  it('lọc: "Hiện dòng tồn bằng 0" và ô tìm gửi đúng điều kiện, quay về trang 1', async () => {
    render(<InventoryReports warehouses={warehouses} />);
    await screen.findByText('VT-001');
    fireEvent.click(screen.getByLabelText('Hiện dòng tồn bằng 0'));
    await waitFor(() => expect(mockStock).toHaveBeenLastCalledWith(expect.objectContaining({ includeZero: true, offset: 0 })));
    fireEvent.change(screen.getByLabelText('Tìm vật tư'), { target: { value: ' cáp ' } });
    await waitFor(() => expect(mockStock).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'cáp', includeZero: true })));
  });

  it('Tồn theo lô và Tồn theo serial dùng cùng bảng chuẩn, có thanh lọc riêng', async () => {
    render(<InventoryReports warehouses={warehouses} />);
    await screen.findByText('VT-001');
    fireEvent.click(tab('Tồn theo lô'));
    const lot = await screen.findByRole('table', { name: 'Tồn theo lô' });
    expect(within(lot).getByText('LOT-01')).toBeTruthy();
    expect(within(lot).getByText('Còn 11 ngày')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Lọc theo hạn dùng' })).toBeTruthy();
    expect(within(lot).getAllByRole('button', { name: /^Sắp xếp theo / })).toHaveLength(10);
    expect(within(lot).getByRole('columnheader', { name: /ĐVT/ })).toBeTruthy();
    fireEvent.click(tab('Tồn theo serial'));
    const serial = await screen.findByRole('table', { name: 'Tồn theo serial' });
    expect(within(serial).getByText('SN-0001')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Lọc theo trạng thái kho' })).toBeTruthy();
    expect(screen.queryByLabelText('Hiện dòng tồn bằng 0')).toBeNull();
    const stats = screen.getByRole('group', { name: 'Số liệu tổng của tập đã lọc' });
    expect(within(stats).getByText('Serial')).toBeTruthy();
  });

  it('Nhập xuất: bút toán chi tiết, tổng theo nhóm, theo loại chứng từ và kho trong cùng một khung', async () => {
    render(<InventoryReports warehouses={warehouses} />);
    fireEvent.click(tab('Nhập xuất'));
    const lines = await screen.findByRole('table', { name: 'Bút toán chi tiết' });
    const rows = within(lines).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    // Số lượng xuất âm hiện đỏ, nhập dương hiện xanh và căn phải.
    const quantityCell = within(rows[1]).getAllByRole('cell')[5];
    expect(quantityCell.className).toContain('text-right');
    expect(within(quantityCell).getByText('-4').className).toContain('text-red-700');
    expect(within(within(rows[0]).getAllByRole('cell')[5]).getByText('+10').className).toContain('text-emerald-700');
    const stats = screen.getByRole('group', { name: 'Số liệu tổng của tập đã lọc' });
    expect(within(stats).getByText('Giá trị nhập')).toBeTruthy();
    // Cột ĐVT đứng ngay sau cột Số lượng.
    expect(within(lines).getAllByRole('columnheader').map((th) => th.textContent).slice(5, 7)).toEqual(['Số lượng', 'ĐVT']);

    fireEvent.click(screen.getByRole('button', { name: /Tổng theo nhóm/ }));
    const summary = screen.getByRole('table', { name: 'Tổng theo nhóm' });
    expect(within(summary).getAllByRole('row').slice(1).map((row) => cellsOf(row)[0])).toEqual(['Nhập kho', 'Xuất kho']);
    fireEvent.click(screen.getByRole('button', { name: /Theo loại chứng từ và kho/ }));
    const breakdown = screen.getByRole('table', { name: 'Theo loại chứng từ và kho' });
    expect(within(breakdown).getByText('KHO-1')).toBeTruthy();
    expect(within(breakdown).getAllByRole('button', { name: /^Sắp xếp theo / })).toHaveLength(8);
  });

  it('Nhập xuất: sắp xếp bút toán theo số lượng và gửi kỳ lọc mặc định từ đầu tháng', async () => {
    render(<InventoryReports warehouses={warehouses} />);
    fireEvent.click(tab('Nhập xuất'));
    const lines = await screen.findByRole('table', { name: 'Bút toán chi tiết' });
    const quantities = () => within(lines).getAllByRole('row').slice(1).map((row) => cellsOf(row)[5]);
    expect(quantities()).toEqual(['+10', '-4']);
    fireEvent.click(within(lines).getByRole('button', { name: 'Sắp xếp theo Số lượng' }));
    expect(quantities()).toEqual(['-4', '+10']);
    expect(mockMovements).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 50, offset: 0, fromDate: expect.stringMatching(/^\d{4}-\d{2}-01$/) }));
  });

  it('Lịch sử duyệt: bảng chuẩn có trạng thái dạng nhãn, số căn phải; đổi lọc loại chứng từ gọi lại máy chủ', async () => {
    render(<InventoryReports warehouses={warehouses} />);
    fireEvent.click(tab('Lịch sử duyệt'));
    const table = await screen.findByRole('table', { name: 'Lịch sử duyệt' });
    expect(within(table).getByText('PDC-0001')).toBeTruthy();
    expect(within(table).getByText('Đã ghi sổ')).toBeTruthy();
    const cells = within(within(table).getAllByRole('row')[1]).getAllByRole('cell');
    expect(cells[7].className).toContain('text-right');
    expect(within(table).getAllByRole('button', { name: /^Sắp xếp theo / })).toHaveLength(10);
    fireEvent.change(within(screen.getByRole('group', { name: 'Lọc theo loại chứng từ' })).getByRole('combobox'), { target: { value: 'ADJUSTMENT' } });
    await waitFor(() => expect(mockApprovals).toHaveBeenLastCalledWith(expect.objectContaining({ docType: 'ADJUSTMENT', offset: 0 })));
  });

  it('Xuất Excel vẫn chạy ở từng tab: tải đủ tập đã lọc rồi ghi tệp .xlsx', async () => {
    render(<InventoryReports warehouses={warehouses} />);
    await screen.findByText('VT-001');
    fireEvent.click(screen.getByRole('button', { name: /Xuất Excel/ }));
    await waitFor(() => expect(mockWriteFile).toHaveBeenCalledTimes(1));
    expect(mockWriteFile.mock.calls[0][1]).toMatch(/^bao-cao-ton-warehouse-\d{4}-\d{2}-\d{2}\.xlsx$/);
    expect(mockStock).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 1000, offset: 0 }));

    fireEvent.click(tab('Lịch sử duyệt'));
    await screen.findByText('PDC-0001');
    fireEvent.click(screen.getByRole('button', { name: /Xuất Excel/ }));
    await waitFor(() => expect(mockWriteFile).toHaveBeenCalledTimes(2));
    expect(mockWriteFile.mock.calls[1][1]).toMatch(/^lich-su-duyet-kho-/);
  });

  it('báo lỗi tải ngay trên khung, không vỡ bảng', async () => {
    mockStock.mockRejectedValue(new Error('Máy chủ bận'));
    render(<InventoryReports warehouses={warehouses} />);
    expect((await screen.findByRole('alert')).textContent).toContain('Máy chủ bận');
    expect(screen.getByText('Không có dòng tồn nào khớp bộ lọc.')).toBeTruthy();
  });
});
