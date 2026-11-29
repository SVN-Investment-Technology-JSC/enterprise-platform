import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MaterialHistory, LotPanel } from '@enterprise-platform/feature-inventory';

const mockLoadLots = jest.fn();

jest.mock('../../../packages/features/inventory/src/lib/inventory-api', () => ({
  loadLots: (code: string) => mockLoadLots(code),
  changeLotQuality: jest.fn(),
}));
jest.mock('../../../packages/features/inventory/src/lib/inventory-permissions', () => ({
  useInventoryPermissions: () => ({ canWriteQuality: true }),
}));
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('../../../packages/shared/ui/src/lib/currency-format'),
  ...jest.requireActual('../../../packages/shared/ui/src/lib/close-guard'),
  formatDate: (value?: string, fallback = '') => value ?? fallback,
  formatDateTime: (value: string) => value,
  SearchableSelect: ({ options, value, onChange }: { options: { value: string; label: string }[]; value: string; onChange: (value: string) => void }) => (
    <select aria-label="Số bản ghi" value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">--</option>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

const filterSelect = (label: string) => within(screen.getByRole('group', { name: label })).getByRole('combobox');
const bodyRows = () => screen.getAllByRole('row').slice(1);

const entry = (id: string, quantity: number, patch: Record<string, unknown> = {}) => ({
  id,
  transactionCode: `TX-${id}`,
  warehouseId: 'w1',
  materialId: 'm1',
  type: quantity > 0 ? 'IMPORT' : 'EXPORT',
  quantity,
  createdBy: 'Thủ kho',
  createdAt: `2026-11-${String(10 + Number(id)).padStart(2, '0')}T08:00:00Z`,
  ...patch,
});

describe('MaterialHistory: bảng lịch sử chuẩn', () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(cleanup);

  const state = [entry('1', 30, { note: 'Nhập đầu kỳ' }), entry('2', -5, { serialNumber: 'SN-9' }), entry('3', 12)] as never;
  const renderHistory = (rows = state) => render(<MaterialHistory state={rows} unit="Mét" warehouseCodeById={new Map([['w1', 'K1']])} />);

  it('bảng bảy cột (ĐVT riêng sau Số lượng), mọi cột sắp xếp được, số lượng căn phải xanh/đỏ, mã kho và mã bút toán chữ mono', () => {
    renderHistory();
    expect(screen.getAllByRole('columnheader').map((th) => th.textContent)).toEqual(['Thời gian', 'Loại', 'Kho', 'Mã bút toán', 'Diễn giải', 'Số lượng', 'ĐVT']);
    expect(screen.getAllByRole('button', { name: /^Sắp xếp theo / })).toHaveLength(7);
    const rows = bodyRows();
    const qty = within(rows[0]).getAllByRole('cell')[5];
    expect(qty.className).toContain('text-right');
    // Ô số lượng chỉ có số; đơn vị ở cột ĐVT riêng ngay sau.
    expect(qty.textContent).toBe('+30');
    expect(within(rows[0]).getAllByRole('cell')[6].textContent).toBe('Mét');
    expect(within(qty).getByText(/\+30/).className).toContain('text-emerald-700');
    expect(within(within(rows[1]).getAllByRole('cell')[5]).getByText(/−5/).className).toContain('text-red-700');
    expect(within(rows[0]).getByText('K1').className).toContain('font-mono');
    expect(within(rows[0]).getByText('TX-1').className).not.toMatch(/\bbg-/);
    expect(screen.getByText('Sê-ri: SN-9')).toBeTruthy();
  });

  it('sắp xếp theo Số lượng và lọc theo hướng nhập xuất', () => {
    renderHistory();
    fireEvent.click(screen.getByRole('button', { name: 'Sắp xếp theo Số lượng' }));
    expect(bodyRows().map((row) => within(row).getAllByRole('cell')[3].textContent)).toEqual(['TX-2', 'TX-3', 'TX-1']);
    fireEvent.change(filterSelect('Loại giao dịch'), { target: { value: 'OUT' } });
    expect(bodyRows()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Xoá bộ lọc' }));
    expect(bodyRows()).toHaveLength(3);
  });

  it('nhiều dòng thì phân trang 10 dòng một trang', () => {
    renderHistory(Array.from({ length: 25 }, (_, i) => entry(String(i + 1), 1)) as never);
    expect(bodyRows()).toHaveLength(10);
    expect(screen.getByText('Trang 1 / 3')).toBeTruthy();
  });
});

describe('LotPanel: bảng lô chuẩn', () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockLoadLots.mockResolvedValue([
      { id: 'l1', lotNo: 'LOT-B', expiresOn: '2099-01-01', qualityStatus: 'PASSED', balances: [{ warehouseId: 'w1', warehouseCode: 'K1', quantity: 5, available: 5 }] },
      { id: 'l2', lotNo: 'LOT-A', expiresOn: '2000-01-01', qualityStatus: 'QUARANTINE', balances: [], supplier: 'NCC An Phát', certificateNo: 'CQ-1' },
    ]);
  });
  afterEach(() => {
    cleanup();
    jest.clearAllMocks();
  });

  it('hiện lô bằng bảng chuẩn: nhãn chất lượng, hạn dùng quá hạn đỏ, sắp xếp theo hạn, nút đổi chất lượng', async () => {
    render(<LotPanel materialCode="VT-1" unit="Mét" />);
    await screen.findByText('LOT-B');
    expect(screen.getAllByRole('columnheader').map((th) => th.textContent)).toEqual(['Số lô', 'Hạn dùng', 'Ngày sản xuất', 'Chất lượng', 'Tồn theo kho', 'ĐVT', 'Nhà cung cấp, CO/CQ', 'Thao tác']);
    expect(screen.getByText('Đạt')).toBeTruthy();
    expect(screen.getByText('Cách ly')).toBeTruthy();
    expect(screen.getByText(/hết hạn/).className).toContain('text-red-700');
    expect(screen.getByText('Đã xuất hết')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Đổi chất lượng' })).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Sắp xếp theo Hạn dùng' }));
    await waitFor(() => expect(bodyRows().map((row) => within(row).getAllByRole('cell')[0].textContent)).toEqual(['LOT-A', 'LOT-B']));
    fireEvent.click(screen.getAllByRole('button', { name: 'Đổi chất lượng' })[0]);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});
