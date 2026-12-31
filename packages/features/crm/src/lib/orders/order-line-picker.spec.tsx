import type { CrmCatalogMaterial } from '@enterprise-platform/contracts-crm';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OrderLinePickerDialog } from './order-line-picker';

const material = (code: string, salePrice: number | null): CrmCatalogMaterial =>
  ({ id: `m-${code}`, code, name: `Tên ${code}`, unit: 'Cái', kind: 'STOCK', category: null, salePrice, avgCost: null, totalAvailable: 5, availableByWarehouse: null }) as CrmCatalogMaterial;
const mockCatalogItems = [material('VT-A', 3500000), material('VT-B', null)];

jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('./order-line-picker.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  VnNumberInput: ({ value, onChange, className, ...rest }: { value: string; onChange: (value: string) => void; className?: string } & Record<string, unknown>) => (
    <input className={className} value={value} onChange={(event) => onChange(event.target.value)} aria-label={rest['aria-label'] as string} aria-invalid={rest['aria-invalid'] as boolean | undefined} />
  ),
}));
// Bảng antd không chạy trong jsdom: vẽ lại ô của từng cột để thử nhập trên dòng.
jest.mock('antd', () => ({
  Table: ({
    dataSource,
    columns,
    onRow,
  }: {
    dataSource: readonly Record<string, unknown>[];
    columns: readonly { key?: string; dataIndex?: string; render?: (value: unknown, row: Record<string, unknown>) => unknown }[];
    onRow?: (row: Record<string, unknown>) => { onClick: () => void };
  }) => (
    <div>
      {dataSource.map((row) => (
        <div key={String(row.id)}>
          {onRow ? <button type="button" onClick={onRow(row).onClick}>{`Chọn ${String(row.code)}`}</button> : null}
          {columns.map((column, index) => (
            <span key={column.key ?? column.dataIndex ?? index}>{column.render && (column.key === 'quantity' || column.key === 'price' || column.key === 'vat' || column.key === 'remove') ? (column.render(undefined, row) as never) : null}</span>
          ))}
        </div>
      ))}
    </div>
  ),
}));
jest.mock('../components/catalog-search', () => ({
  useCatalogSearch: () => ({ items: mockCatalogItems, loading: false, error: undefined }),
  CatalogSearchBar: () => null,
  CatalogPager: () => null,
}));

describe('OrderLinePickerDialog', () => {
  it('chọn nhiều mặt hàng: giá đề xuất của Kho điền sẵn, mặt hàng chưa có giá để trống', () => {
    render(<OrderLinePickerDialog withPrice onClose={jest.fn()} onAdd={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chọn VT-A' }));
    fireEvent.click(screen.getByRole('button', { name: 'Chọn VT-B' }));
    expect((screen.getByLabelText('Đơn giá VT-A') as HTMLInputElement).value).toBe('3500000');
    expect((screen.getByLabelText('Đơn giá VT-B') as HTMLInputElement).value).toBe('');
    expect(screen.getByRole('button', { name: 'Thêm 2 dòng' })).toBeTruthy();
  });

  it('thiếu đơn giá: liệt kê lỗi ngay trên form, tô đỏ ô trống và không gọi server', () => {
    const onAdd = jest.fn();
    render(<OrderLinePickerDialog withPrice onClose={jest.fn()} onAdd={onAdd} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chọn VT-A' }));
    fireEvent.click(screen.getByRole('button', { name: 'Chọn VT-B' }));
    fireEvent.click(screen.getByRole('button', { name: 'Thêm 2 dòng' }));
    expect(onAdd).not.toHaveBeenCalled();
    expect(screen.getByRole('alert', { name: 'Dòng chưa hợp lệ' }).textContent).toContain('Dòng 2 (VT-B): Chưa nhập đơn giá.');
    expect(screen.getByLabelText('Đơn giá VT-B').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByLabelText('Đơn giá VT-B').className).toContain('invalidInput');
    expect(screen.getByLabelText('Đơn giá VT-A').getAttribute('aria-invalid')).toBeNull();
  });

  it('nhập giá thì gỡ đỏ ô đó; gửi dòng giữ giá đề xuất không ghi đè, dòng nhập giá thì ghi đè', async () => {
    const onAdd = jest.fn().mockResolvedValue(undefined);
    render(<OrderLinePickerDialog withPrice onClose={jest.fn()} onAdd={onAdd} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chọn VT-A' }));
    fireEvent.click(screen.getByRole('button', { name: 'Chọn VT-B' }));
    fireEvent.click(screen.getByRole('button', { name: 'Thêm 2 dòng' }));
    fireEvent.change(screen.getByLabelText('Đơn giá VT-B'), { target: { value: '12500' } });
    expect(screen.getByLabelText('Đơn giá VT-B').getAttribute('aria-invalid')).toBeNull();
    expect(screen.queryByRole('alert', { name: 'Dòng chưa hợp lệ' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Thêm 2 dòng' }));
    await waitFor(() =>
      expect(onAdd).toHaveBeenCalledWith([
        { materialId: 'm-VT-A', quantity: 1, overrideUnitPrice: null, overrideVatRate: null },
        { materialId: 'm-VT-B', quantity: 1, overrideUnitPrice: 12500, overrideVatRate: null },
      ]),
    );
  });

  it('server từ chối: câu lỗi hiện trên form', async () => {
    render(<OrderLinePickerDialog withPrice onClose={jest.fn()} onAdd={jest.fn().mockResolvedValue('Đơn đã bị sửa bởi người khác.')} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chọn VT-A' }));
    fireEvent.click(screen.getByRole('button', { name: 'Thêm 1 dòng' }));
    expect(await screen.findByText('Đơn đã bị sửa bởi người khác.')).toBeTruthy();
  });

  it('bỏ mặt hàng khỏi vùng đã chọn bằng nút xoá', () => {
    render(<OrderLinePickerDialog withPrice onClose={jest.fn()} onAdd={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chọn VT-A' }));
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ VT-A' }));
    expect(screen.queryByLabelText('Đơn giá VT-A')).toBeNull();
    expect(screen.getByText('Đã chọn 0 mặt hàng')).toBeTruthy();
  });

  it('đơn lập từ báo giá: không có cột giá, thuế suất', () => {
    render(<OrderLinePickerDialog withPrice={false} onClose={jest.fn()} onAdd={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chọn VT-B' }));
    expect(screen.getByLabelText('Số lượng VT-B')).toBeTruthy();
    expect(screen.queryByLabelText('Đơn giá VT-B')).toBeNull();
  });
});
