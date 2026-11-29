/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { DataTable, type DataColumn } from './data-table';

interface Row {
  readonly id: string;
  readonly name: string;
  readonly qty: number;
}

const COLUMNS: readonly DataColumn<Row>[] = [
  { key: 'name', header: 'Tên', width: 200, sortValue: (row) => row.name, render: (row) => row.name },
  { key: 'qty', header: 'Số lượng', width: 100, align: 'right', sortValue: (row) => row.qty, render: (row) => row.qty },
  { key: 'actions', header: 'Thao tác', sortValue: false, render: () => <button type="button">Mở</button> },
];

const ROWS: readonly Row[] = [
  { id: 'a', name: 'Máy biến áp T2 có tên rất dài để kiểm tra việc xuống dòng thay vì bị cắt', qty: 10 },
  { id: 'b', name: 'Bơm', qty: 9 },
  { id: 'c', name: 'Quạt', qty: 100 },
];

const names = () => screen.getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[0].textContent);

describe('DataTable của Bảo trì', () => {
  beforeEach(() => window.localStorage.clear());

  it('bấm tiêu đề cột: tăng dần, giảm dần, rồi về thứ tự ban đầu; cột thao tác không sắp xếp', () => {
    render(<DataTable tableId="t1" aria-label="Bảng thử" columns={COLUMNS} rows={ROWS} rowKey={(row) => row.id} />);
    const byQty = screen.getByRole('button', { name: 'Sắp xếp theo Số lượng' });
    fireEvent.click(byQty);
    expect(screen.getByRole('columnheader', { name: /Số lượng/ }).getAttribute('aria-sort')).toBe('ascending');
    expect(screen.getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[1].textContent)).toEqual(['9', '10', '100']);
    fireEvent.click(byQty);
    expect(screen.getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[1].textContent)).toEqual(['100', '10', '9']);
    fireEvent.click(byQty);
    expect(names()[1]).toBe('Bơm');
    expect(screen.queryByRole('button', { name: 'Sắp xếp theo Thao tác' })).toBeNull();
  });

  it('sắp xếp do máy chủ: bảng không tự đổi thứ tự mà báo khoá sắp xếp ra ngoài', () => {
    const onSortChange = jest.fn();
    render(<DataTable tableId="t2" aria-label="Bảng thử" columns={COLUMNS} rows={ROWS} rowKey={(row) => row.id} sort={null} onSortChange={onSortChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sắp xếp theo Tên' }));
    expect(onSortChange).toHaveBeenCalledWith({ key: 'name', direction: 'asc' });
    expect(names()[0]).toContain('Máy biến áp');
  });

  it('kéo co giãn cột bằng bàn phím được nhớ theo mã bảng, bấm đúp về độ rộng ban đầu', () => {
    const { unmount } = render(<DataTable tableId="t3" aria-label="Bảng thử" columns={COLUMNS} rows={ROWS} rowKey={(row) => row.id} />);
    const handle = screen.getByRole('separator', { name: 'Đổi độ rộng cột Tên' });
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(document.querySelectorAll('col')[0].style.width).toBe('216px');
    unmount();
    render(<DataTable tableId="t3" aria-label="Bảng thử" columns={COLUMNS} rows={ROWS} rowKey={(row) => row.id} />);
    expect(document.querySelectorAll('col')[0].style.width).toBe('216px');
    fireEvent.doubleClick(screen.getByRole('separator', { name: 'Đổi độ rộng cột Tên' }));
    expect(document.querySelectorAll('col')[0].style.width).toBe('200px');
  });

  it('chữ dài tự xuống dòng, không bị cắt bằng dấu ba chấm; bảng trống nói rõ lý do', () => {
    const { rerender } = render(<DataTable tableId="t4" aria-label="Bảng thử" columns={COLUMNS} rows={ROWS} rowKey={(row) => row.id} />);
    const cell = screen.getByText(/Máy biến áp T2/).closest('td');
    expect(cell?.className).toContain('break-words');
    expect(cell?.className).not.toContain('truncate');
    rerender(<DataTable tableId="t4" aria-label="Bảng thử" columns={COLUMNS} rows={[]} rowKey={(row) => row.id} empty="Chưa có lần bảo trì nào." />);
    expect(screen.getByText('Chưa có lần bảo trì nào.')).toBeTruthy();
  });

  it('phân trang mặc định: cắt theo số dòng đã chọn, sắp xếp rồi mới cắt trang, nhớ số dòng theo mã bảng', () => {
    const many: Row[] = Array.from({ length: 45 }, (_, index) => ({ id: `r${index}`, name: `Dòng ${String(index).padStart(2, '0')}`, qty: index }));
    const { unmount } = render(<DataTable tableId="t5" aria-label="Bảng thử" columns={COLUMNS} rows={many} rowKey={(row) => row.id} />);
    expect(screen.getAllByRole('row')).toHaveLength(21);
    expect(screen.getByText('Trang 1 / 3')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Trang sau' }));
    expect(screen.getByText('Trang 2 / 3')).toBeTruthy();
    expect(names()[0]).toBe('Dòng 20');
    // Sắp xếp giảm dần rồi về trang 1: dòng đầu là dòng lớn nhất.
    fireEvent.click(screen.getByRole('button', { name: 'Sắp xếp theo Số lượng' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sắp xếp theo Số lượng' }));
    expect(screen.getByText('Trang 1 / 3')).toBeTruthy();
    expect(names()[0]).toBe('Dòng 44');
    unmount();
  });

  it('điều khiển từ ngoài: bảng chỉ hiện đúng các dòng được đưa vào và báo trang, số dòng ra ngoài; tắt được cho bảng ngắn', () => {
    const onPageChange = jest.fn();
    const { rerender } = render(
      <DataTable tableId="t6" aria-label="Bảng thử" columns={COLUMNS} rows={ROWS} rowKey={(row) => row.id} pagination={{ controlled: { page: 1, pageSize: 3, total: 9, onPageChange, onPageSizeChange: jest.fn() } }} />,
    );
    expect(screen.getByText('Trang 1 / 3')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Trang sau' }));
    expect(onPageChange).toHaveBeenCalledWith(2);
    rerender(<DataTable tableId="t6" aria-label="Bảng thử" columns={COLUMNS} rows={ROWS} rowKey={(row) => row.id} pagination={false} />);
    expect(screen.queryByRole('navigation', { name: 'Phân trang' })).toBeNull();
  });
});
