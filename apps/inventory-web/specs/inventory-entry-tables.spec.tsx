/* eslint-disable @nx/enforce-module-boundaries -- spec dùng thành phần nội bộ chưa export ra index */
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import {
  BatchRequisitionModal,
  BulkReturnToStockDialog,
  StorageLocationBulkImportDialog,
  type InventoryWorkspace,
  type ProcedureRequisition,
} from '@enterprise-platform/feature-inventory';
import { StockDocumentForm } from '../../../packages/features/inventory/src/lib/components/stock-document-form';
import { EntryCell, EntryRow, EntryTable } from '../../../packages/features/inventory/src/lib/ui/entry-table';
import { emptyDraft } from '../../../packages/features/inventory/src/lib/stock-document.model';

// Chuẩn bảng của Kho: bảng NHẬP LIỆU trong form/hộp thoại (dòng phiếu, thiết bị gỡ, dòng yêu cầu vật tư) cùng dáng với
// bảng danh sách: tiêu đề căn cùng dữ liệu (số căn phải), ô số dùng VnNumberInput căn phải, chữ không bị cắt "…".
afterEach(cleanup);

/** Mọi chữ dữ liệu phải xuống dòng: không có lớp cắt chữ nào trong bảng (nút biểu tượng không tính). */
function expectNoTruncation(table: HTMLElement) {
  expect(Array.from(table.querySelectorAll('.truncate, .text-ellipsis, .whitespace-nowrap, [class*="line-clamp"]')).filter((el) => !el.closest('button')).map((el) => el.outerHTML.slice(0, 160))).toEqual([]);
}

describe('EntryTable (bảng nhập liệu chung)', () => {
  it('tiêu đề căn theo cột, ô dùng cỡ chữ và màu chuẩn, cột nút không có chữ tiêu đề vẫn đọc được', () => {
    render(
      <EntryTable
        aria-label="Bảng thử"
        columns={[
          { key: 'name', header: 'Tên', width: 200 },
          { key: 'qty', header: 'Số lượng', width: 100, align: 'right' },
          { key: 'remove', header: null, label: 'Xoá dòng', width: 48, align: 'center' },
        ]}
      >
        <EntryRow>
          <EntryCell>Cáp điện</EntryCell>
          <EntryCell align="right">12</EntryCell>
          <EntryCell align="center">x</EntryCell>
        </EntryRow>
      </EntryTable>,
    );
    const table = screen.getByRole('table', { name: 'Bảng thử' });
    expect(screen.getByRole('columnheader', { name: 'Số lượng' }).className).toContain('text-right');
    expect(screen.getByRole('columnheader', { name: 'Tên' }).className).toContain('text-left');
    expect(screen.getByRole('columnheader', { name: 'Xoá dòng' }).className).toContain('text-center');
    const cell = screen.getByText('Cáp điện');
    expect(cell.className).toContain('text-sm');
    expect(cell.className).toContain('text-slate-800');
    expect(screen.getByText('12').className).toContain('text-right');
    // Bề rộng cột khai trong colgroup: bảng không cuộn ngang vô nghĩa khi tổng vừa khung.
    expect(Array.from(table.querySelectorAll('col')).map((col) => col.style.width)).toEqual(['200px', '100px', '48px']);
    expectNoTruncation(table);
  });
});

describe('Form chứng từ kho: bảng dòng', () => {
  it('số lượng, đơn giá căn phải cùng tiêu đề; ô số dùng VnNumberInput; chữ không bị cắt', () => {
    render(
      <StockDocumentForm
        open
        initial={emptyDraft('RECEIPT_PURCHASE', 'KHO-1')}
        warehouses={[{ id: 'w1', code: 'KHO-1', name: 'Kho chính', isActive: true }] as never}
        materials={[]}
        onSaved={jest.fn()}
        onClose={jest.fn()}
      />,
    );
    const table = screen.getByRole('table', { name: 'Dòng chứng từ' });
    for (const name of ['Số lượng', 'Đơn giá']) {
      expect(within(table).getByRole('columnheader', { name }).className).toContain('text-right');
    }
    // ĐVT là cột riêng đứng ngay sau Số lượng, không nối chuỗi số + chữ.
    const headers = within(table).getAllByRole('columnheader').map((cell) => cell.textContent);
    expect(headers[headers.indexOf('Số lượng') + 1]).toBe('ĐVT');
    const quantity = within(table).getByLabelText('Số lượng') as HTMLInputElement;
    expect(quantity.style.textAlign).toBe('right');
    // VnNumberInput chèn dấu chấm ngăn nghìn khi gõ.
    fireEvent.change(quantity, { target: { value: '12500' } });
    expect(quantity.value).toBe('12.500');
    expect(within(table).getByLabelText('Đơn giá').getAttribute('placeholder')).toBe('Bình quân');
    expectNoTruncation(table);
  });
});

describe('Hộp thoại tháo dỡ hàng loạt: bảng thiết bị', () => {
  it('có đủ cột, tiêu đề căn trái đúng dữ liệu, mã thiết bị chữ mono không nền', () => {
    const assets = [{ id: 'a1', code: 'TB-1', name: 'Máy đo điện trở cách điện', parentId: null, status: 'OPERATING', serialNumber: 'SN-9' }] as never;
    const warehouses = [{ id: 'w1', code: 'KHO-A', name: 'Kho A', type: 'MAIN', isActive: true }] as never;
    render(<BulkReturnToStockDialog assets={assets} warehouses={warehouses} onCancel={jest.fn()} onConfirm={jest.fn()} />);
    const table = screen.getByRole('table', { name: 'Thiết bị cần gỡ' });
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent?.replace(/\s*\*$/, ''))).toEqual([
      'STT',
      'Thiết bị / Tài sản',
      'Kho tiếp nhận',
      'Ghi chú tháo dỡ',
      'Xoá',
    ]);
    const code = within(table).getByText('TB-1');
    expect(code.className).toContain('font-mono');
    expect(code.className).not.toMatch(/bg-/);
    expectNoTruncation(table);
  });
});

describe('Hộp thoại cấp vật tư theo yêu cầu: bảng vật tư', () => {
  const workspace = {
    warehouses: [{ id: 'w1', code: 'KHO-01', name: 'Kho chính' }],
    materials: [{ id: 'm1', code: 'VT-01', name: 'Bu lông', isSerialized: false }],
    assets: [],
    stock: [{ materialCode: 'VT-01', warehouseCode: 'KHO-01', quantity: 10, available: 10 }],
  } as unknown as InventoryWorkspace;
  const req: ProcedureRequisition = {
    id: '22222222-2222-4222-8222-222222222222',
    code: 'PR-B',
    title: 'Xin vật tư',
    status: 'completed',
    startedAt: '2026-11-03T00:00:00Z',
    kind: 'issue',
    lines: [{ materialCode: 'VT-01', quantity: 2, unit: 'Cái' }],
    csvFileName: 'bang-ke-vat-tu-PR-B.csv',
    sourceType: 'auto_from_parent',
    sourceId: '33333333-3333-4333-8333-333333333333',
  };

  it('số lượng xuất căn phải với tiêu đề, mã vật tư chữ mono không nền, chữ không bị cắt', () => {
    render(<BatchRequisitionModal req={req} workspace={workspace} onClose={jest.fn()} onSuccess={jest.fn()} />);
    const table = screen.getByRole('table', { name: 'Vật tư của phiếu yêu cầu' });
    expect(within(table).getByRole('columnheader', { name: 'Số lượng xuất' }).className).toContain('text-right');
    const input = within(table).getByLabelText('Số lượng xuất của VT-01') as HTMLInputElement;
    expect(input.style.textAlign).toBe('right');
    // Ô số lượng chỉ có số; đơn vị ở cột ĐVT ngay sau, chữ căn trái.
    const headers = within(table).getAllByRole('columnheader').map((cell) => cell.textContent);
    expect(headers[headers.indexOf('Số lượng xuất') + 1]).toBe('ĐVT');
    expect(within(table).getByText('Cái').closest('td')?.className).toContain('text-left');
    expect(input.parentElement?.textContent).toBe('');
    const code = within(table).getAllByText('VT-01')[0];
    expect(code.className).toContain('font-mono');
    expectNoTruncation(table);
  });
});

describe('Nạp vị trí lưu trữ hàng loạt: bảng xem trước', () => {
  it('bảng xem trước dùng bảng chuẩn: sắp xếp được, có chân phân trang, dòng lỗi báo rõ', async () => {
    const { container } = render(<StorageLocationBulkImportDialog open onClose={jest.fn()} />);
    expect(screen.queryByRole('table', { name: 'Xem trước vị trí lưu trữ' })).toBeNull();
    const csv = 'Ma vat tu,Ma kho,Vi tri,IsPrimary\nMAT-1,WH-1,Khu A / Ke 1,yes\nMAT-2,WH-1,,no';
    const file = new File([csv], 'vi-tri.csv', { type: 'text/csv' });
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file] } });
    const table = await screen.findByRole('table', { name: 'Xem trước vị trí lưu trữ' });
    expect(within(table).getByText('Khu A / Ke 1')).toBeTruthy();
    expect(within(table).getByText('Thiếu vị trí')).toBeTruthy();
    expect(within(table).getByRole('button', { name: 'Sắp xếp theo Mã vật tư' })).toBeTruthy();
    expect(within(table).getByRole('columnheader', { name: /Dòng/ }).className).toContain('text-right');
    expect(screen.getByText('Trang 1 / 1')).toBeTruthy();
    expectNoTruncation(table);
  });
});
