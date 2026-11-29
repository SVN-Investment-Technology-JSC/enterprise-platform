import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MaterialRequisitionsCard } from '@enterprise-platform/feature-inventory';

jest.mock('../../../packages/features/inventory/src/lib/inventory-permissions', () => ({
  useInventoryPermissions: () => ({ canWriteTransactions: true }),
}));
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('../../../packages/shared/ui/src/lib/currency-format'),
  formatDate: (value: string) => value,
  formatDateTime: (value: string) => value,
}));

const requisition = {
  id: 'wo-1',
  code: 'PR-001',
  title: 'Cấp vật tư bảo trì tủ RMU',
  status: 'completed',
  startedAt: '2026-11-20',
  kind: 'issue',
  csvFileName: 'bang-ke-PR-001.csv',
  lines: [
    { materialCode: 'CAP-01', materialName: 'Cáp đồng 3x95', quantity: 40, unit: 'Mét' },
    { materialCode: 'GT-02', materialName: 'Găng cách điện', quantity: 8, unit: 'Bộ' },
    { materialCode: 'XX-03', materialName: 'Vật tư hết hàng', quantity: 5, unit: 'Cái' },
  ],
} as never;

// CAP-01: cần 40, mỗi kho 25 (đủ nếu gom kho); GT-02: một kho có 10 (đủ ngay); XX-03: không có tồn.
const workspace = {
  warehouses: [
    { id: 'w1', code: 'K1', name: 'Kho chính' },
    { id: 'w2', code: 'K2', name: 'Kho phụ' },
  ],
  stock: [
    { id: 's1', materialCode: 'CAP-01', warehouseCode: 'K1', quantity: 25, available: 25 },
    { id: 's2', materialCode: 'CAP-01', warehouseCode: 'K2', quantity: 25, available: 25 },
    { id: 's3', materialCode: 'GT-02', warehouseCode: 'K1', quantity: 10, available: 10 },
  ],
} as never;

const bodyRows = () => within(screen.getByRole('table', { name: 'Vật tư của yêu cầu PR-001' })).getAllByRole('row').slice(1);

describe('MaterialRequisitionsCard: bảng vật tư chuẩn', () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(cleanup);

  const open = (props: Record<string, unknown> = {}) => {
    const onIssue = jest.fn();
    render(<MaterialRequisitionsCard requisitions={[requisition]} workspace={workspace} onOpenIssueFromRequisition={onIssue} {...props} />);
    fireEvent.click(screen.getByRole('button', { name: /Xem chi tiết/ }));
    return onIssue;
  };

  it('mở yêu cầu thì hiện bảng chuẩn: sắp xếp mọi cột trừ thao tác, số căn phải, mã vật tư chữ mono không nền', () => {
    open();
    const table = screen.getByRole('table', { name: 'Vật tư của yêu cầu PR-001' });
    expect(within(table).getAllByRole('columnheader').map((th) => th.textContent)).toEqual(['Mã vật tư', 'Tên vật tư', 'ĐVT', 'Cần xuất', 'Khả dụng trong kho', 'Thao tác']);
    expect(within(table).getAllByRole('button', { name: /^Sắp xếp theo / })).toHaveLength(5);
    const first = bodyRows()[0];
    const code = within(first).getByText('CAP-01');
    expect(code.className).toContain('font-mono');
    expect(code.className).not.toMatch(/\bbg-/);
    // ĐVT dùng chung cho Cần xuất và Khả dụng: một cột chữ căn trái ngay sau tên vật tư.
    expect(within(first).getAllByRole('cell')[2].className).toContain('text-left');
    expect(within(first).getAllByRole('cell')[3].className).toContain('text-right');
    expect(table.innerHTML).not.toMatch(/truncate|line-clamp|text-ellipsis/);
  });

  it('ba mức tồn dùng cùng kiểu nhãn và nút thao tác đúng mức', () => {
    const onIssue = open({ onOpenTransfer: jest.fn() });
    const rows = bodyRows();
    expect(within(rows[0]).getByText(/Đủ nếu gom kho/)).toBeTruthy();
    expect(within(rows[0]).getByRole('button', { name: /Tách kho xuất/ })).toBeTruthy();
    expect(within(rows[0]).getByRole('button', { name: /Chuyển kho/ })).toBeTruthy();
    expect(within(rows[1]).getByText(/Sẵn sàng 1 kho/)).toBeTruthy();
    expect(within(rows[2]).getByText(/Thiếu toàn kho/)).toBeTruthy();
    fireEvent.click(within(rows[1]).getByRole('button', { name: /Xuất kho món này/ }));
    expect(onIssue).toHaveBeenCalledWith(expect.objectContaining({ code: 'PR-001' }), 1);
  });

  it('sắp xếp theo Cần xuất: bấm một lần tăng dần, hai lần giảm dần', () => {
    open();
    const codes = () => bodyRows().map((row) => within(row).getAllByRole('cell')[0].textContent);
    expect(codes()).toEqual(['CAP-01', 'GT-02', 'XX-03']);
    fireEvent.click(screen.getByRole('button', { name: 'Sắp xếp theo Cần xuất' }));
    expect(codes()).toEqual(['XX-03', 'GT-02', 'CAP-01']);
    fireEvent.click(screen.getByRole('button', { name: 'Sắp xếp theo Cần xuất' }));
    expect(codes()).toEqual(['CAP-01', 'GT-02', 'XX-03']);
    fireEvent.click(screen.getByRole('button', { name: 'Sắp xếp theo Tên vật tư' }));
    expect(codes()).toEqual(['CAP-01', 'GT-02', 'XX-03']);
  });
});
