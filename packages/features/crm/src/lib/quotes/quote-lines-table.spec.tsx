/**
 * @jest-environment jsdom
 */
import { cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { fixtureLine } from '../quote-layout/quote-layout.fixtures';
import { LINES_LOCKED_TEXT, QuoteLinesTable, REORDER_SORT_HINT, lineMenuItems } from './quote-lines-table';

jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('../pricing/pricing.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('./quote-workspace.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));

// Bảng antd đo kích thước bằng API jsdom không có; thay bằng bảng HTML giữ đúng `columns`, `onRow`, `rowClassName`.
jest.mock('antd', () => ({
  Table: ({
    columns,
    dataSource,
    rowKey,
    onRow,
    rowClassName,
    locale,
    onChange,
  }: {
    columns: { key?: string; dataIndex?: string; render?: (value: unknown, row: unknown, index: number) => unknown }[];
    dataSource: Record<string, unknown>[];
    rowKey: string;
    onRow: (row: unknown, index: number) => Record<string, unknown>;
    rowClassName: (row: unknown) => string;
    locale: { emptyText: string };
    onChange?: (pagination: unknown, filters: unknown, sorter: unknown, extra: unknown) => void;
  }) => (
    <table>
      <caption>
        {['lineAmount', 'lineNo'].flatMap((columnKey) =>
          ['ascend', 'descend'].map((order) => (
            <button key={columnKey + order} type="button" onClick={() => onChange?.({}, {}, { columnKey, order }, { action: 'sort' })}>
              {`sắp ${columnKey} ${order}`}
            </button>
          )),
        )}
      </caption>
      <tbody>
        {dataSource.length ? (
          dataSource.map((row, index) => (
            <tr key={String(row[rowKey])} data-row-key={String(row[rowKey])} className={rowClassName(row)} {...onRow(row, index)}>
              {columns.map((column, cell) => (
                <td key={column.key ?? column.dataIndex ?? cell}>
                  {(column.render ? column.render(column.dataIndex ? row[column.dataIndex] : undefined, row, index) : row[column.dataIndex ?? '']) as never}
                </td>
              ))}
            </tr>
          ))
        ) : (
          <tr>
            <td>{locale.emptyText}</td>
          </tr>
        )}
      </tbody>
    </table>
  ),
}));

const lines = [
  fixtureLine({ id: 'l1', lineNo: 1, materialCode: 'VT-01', materialName: 'Máy bơm' }),
  fixtureLine({ id: 'l2', lineNo: 2, materialCode: 'VT-02', materialName: 'Van một chiều' }),
  fixtureLine({ id: 'l3', lineNo: 3, materialCode: 'VT-03', materialName: 'Ống thép' }),
];

function setup(patch: Partial<Parameters<typeof QuoteLinesTable>[0]> = {}) {
  const handlers = {
    onAdd: jest.fn(),
    onInsert: jest.fn(),
    onEdit: jest.fn(),
    onView: jest.fn(),
    onRemove: jest.fn().mockResolvedValue(true),
  };
  render(<QuoteLinesTable title="Dòng hàng" lines={lines} editable {...handlers} {...patch} />);
  return handlers;
}

const row = (lineNo: number) => screen.getByRole('row', { name: new RegExp(`^Dòng ${lineNo}:`) });
const menuItems = () => within(screen.getByRole('menu')).getAllByRole('menuitem').map((item) => item.textContent?.trim());

describe('E-03: dòng chưa có giá vốn', () => {
  it('hàng hoá chưa có giá vốn: biên ghi "Chưa có giá vốn", không phải 100%; có giá vốn thì hiện biên', () => {
    setup({
      lines: [
        fixtureLine({ id: 'm1', lineNo: 1, materialCode: 'VT-A', estUnitCost: null, estCost: 0, margin: null }),
        fixtureLine({ id: 'm2', lineNo: 2, materialCode: 'VT-B', margin: 22.2 }),
        fixtureLine({ id: 'm3', lineNo: 3, materialCode: 'DV-C', materialKind: 'SERVICE', estUnitCost: null, estCost: 0, margin: 100 }),
      ],
    });
    expect(within(row(1)).getByText('Chưa có giá vốn')).toBeTruthy();
    expect(within(row(1)).queryByText(/100/)).toBeNull();
    expect(within(row(2)).queryByText('Chưa có giá vốn')).toBeNull();
    expect(within(row(3)).queryByText('Chưa có giá vốn')).toBeNull();
  });
});

describe('Thiết bị của dòng (Testinghub)', () => {
  it('dòng gắn thiết bị hiện "Nhà máy · cấp áp · thiết bị" dưới tên mặt hàng; dòng không gắn thì không', () => {
    setup({
      lines: [
        fixtureLine({ id: 'd1', lineNo: 1, materialCode: 'MBA-01', plantName: 'NMĐ Tân An', voltageKv: 22.5, deviceName: 'MBA T1' }),
        fixtureLine({ id: 'd2', lineNo: 2, materialCode: 'CONG-TAC' }),
      ],
    });
    expect(within(row(1)).getByText('NMĐ Tân An · 22,5 kV · MBA T1')).toBeTruthy();
    expect(within(row(2)).queryByText(/kV/)).toBeNull();
  });
});

describe('QuoteLinesTable (P3C4-04)', () => {
  it('bảng trống chỉ nhắc nhập từ tệp Excel khi nhập được', () => {
    const hint = 'Chọn từ danh mục, gõ tay, hoặc nhập từ tệp Excel.';
    setup({ lines: [] });
    expect(screen.queryByText(hint)).toBeNull();
    cleanup();
    setup({ lines: [], importAvailable: true });
    expect(screen.getByText(hint)).toBeTruthy();
  });

  it('menu theo quyền sửa: Nháp có Thêm / Hiệu chỉnh / Chèn / Xoá; không còn Nháp chỉ có Xem', () => {
    expect(lineMenuItems(true)).toEqual(['add', 'edit', 'insert', 'remove']);
    expect(lineMenuItems(false)).toEqual(['view']);
  });

  it('TC-QW-11: không có ô tìm riêng; nút + (màu xanh) mở chọn mặt hàng, tìm trong hộp chọn', () => {
    const { onAdd } = setup();
    expect(screen.queryByLabelText('Tìm sản phẩm, hàng hoá, dịch vụ')).toBeNull();
    const add = screen.getByRole('button', { name: 'Thêm dòng hàng' });
    expect(add.className).toContain('buttonPrimary');
    fireEvent.click(add);
    expect(onAdd).toHaveBeenLastCalledWith('');
  });

  it('ghi chú cách tính của mẫu nằm trên bảng, tổng tiền (children) nằm dưới', () => {
    render(
      <QuoteLinesTable title="Dòng hàng" lines={lines} editable onAdd={jest.fn()} onInsert={jest.fn()} onEdit={jest.fn()} onView={jest.fn()} onRemove={jest.fn()} note={<p>GHI CHÚ MẪU</p>}>
        <p>TỔNG TIỀN</p>
      </QuoteLinesTable>,
    );
    const table = screen.getByRole('table');
    const note = screen.getByText('GHI CHÚ MẪU');
    const totals = screen.getByText('TỔNG TIỀN');
    expect(note.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(table.compareDocumentPosition(totals) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('TC-QW-12: bấm đúp dòng 2 mở sửa đúng dòng 2', () => {
    const { onEdit } = setup();
    fireEvent.doubleClick(row(2));
    expect(onEdit).toHaveBeenCalledWith(lines[1]);
  });

  it('TC-QW-13, TC-QW-14: chuột phải → Thêm (thêm cuối) và Chèn (trên dòng đang chọn)', () => {
    const { onAdd, onInsert } = setup();
    fireEvent.contextMenu(row(1), { clientX: 10, clientY: 20 });
    expect(menuItems()).toEqual(['Thêm', 'Hiệu chỉnh', 'Chèn', 'Xoá']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Thêm' }));
    expect(onAdd).toHaveBeenCalledWith('');
    expect(screen.queryByRole('menu')).toBeNull();

    fireEvent.contextMenu(row(2), { clientX: 10, clientY: 40 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Chèn' }));
    expect(onInsert).toHaveBeenCalledWith(lines[1]);
  });

  it('chuột phải → Hiệu chỉnh mở sửa dòng', () => {
    const { onEdit } = setup();
    fireEvent.contextMenu(row(3));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hiệu chỉnh' }));
    expect(onEdit).toHaveBeenCalledWith(lines[2]);
  });

  it('TC-QW-16: Xoá hỏi xác nhận; Huỷ không xoá, Xoá thì gọi xoá đúng dòng', async () => {
    const { onRemove } = setup();
    fireEvent.contextMenu(row(2));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Xoá' }));
    const dialog = screen.getByRole('dialog', { name: 'Xoá dòng 2?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Huỷ' }));
    expect(onRemove).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.contextMenu(row(2));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Xoá' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Xoá' }));
    await waitFor(() => expect(onRemove).toHaveBeenCalledWith(lines[1]));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('TC-QW-17: Enter sửa, Delete hỏi xoá, Shift+F10 và phím menu mở menu, Esc đóng menu, mũi tên chọn dòng', () => {
    const { onEdit } = setup();
    fireEvent.keyDown(row(1), { key: 'Enter' });
    expect(onEdit).toHaveBeenCalledWith(lines[0]);

    fireEvent.keyDown(row(1), { key: 'ArrowDown' });
    expect(row(2).getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(row(2));

    fireEvent.keyDown(row(2), { key: 'F10', shiftKey: true });
    expect(screen.getByRole('menu', { name: 'Dòng 2' })).toBeTruthy();
    expect(document.activeElement?.textContent).toContain('Thêm');
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toContain('Hiệu chỉnh');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();

    fireEvent.keyDown(row(3), { key: 'ContextMenu' });
    expect(screen.getByRole('menu', { name: 'Dòng 3' })).toBeTruthy();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();

    fireEvent.keyDown(row(3), { key: 'Delete' });
    expect(screen.getByRole('dialog', { name: 'Xoá dòng 3?' })).toBeTruthy();
  });

  it('TC-QW-18: không còn Nháp thì chỉ xem: menu chỉ có Xem, bấm đúp mở chỉ đọc, không có nút +, Sửa % chiết khấu', () => {
    const discount = { enabled: true, hint: 'x', onOpen: jest.fn() };
    const { onView, onEdit, onRemove } = setup({ editable: false, discount });
    expect(screen.queryByRole('button', { name: 'Thêm dòng hàng' })).toBeNull();
    expect(screen.queryByRole('button', { name: /chiết khấu/i })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sửa' })).toBeNull();

    fireEvent.contextMenu(row(1));
    expect(menuItems()).toEqual(['Xem']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Xem' }));
    expect(onView).toHaveBeenCalledWith(lines[0]);

    fireEvent.doubleClick(row(2));
    expect(onView).toHaveBeenLastCalledWith(lines[1]);
    fireEvent.keyDown(row(2), { key: 'Delete' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onEdit).not.toHaveBeenCalled();
    expect(onRemove).not.toHaveBeenCalled();
  });

  it('TC-QW-18, TC-QW-09: nút Chiết khấu tắt kèm chú giải khi mẫu theo dòng; bật thì mở phần chiết khấu tổng đơn', () => {
    const onOpen = jest.fn();
    const { unmount } = render(
      <QuoteLinesTable
        title="Dòng hàng"
        lines={lines}
        editable
        discount={{ enabled: false, hint: 'Mẫu báo giá này tính chiết khấu theo dòng.', onOpen }}
        onAdd={jest.fn()}
        onInsert={jest.fn()}
        onEdit={jest.fn()}
        onView={jest.fn()}
        onRemove={jest.fn()}
      />,
    );
    const off = screen.getByRole('button', { name: 'Sửa % chiết khấu' }) as HTMLButtonElement;
    expect(off.disabled).toBe(true);
    expect(screen.getByText('Mẫu báo giá này tính chiết khấu theo dòng.')).toBeTruthy();
    unmount();

    setup({ discount: { enabled: true, onOpen } });
    fireEvent.click(screen.getByRole('button', { name: 'Sửa % chiết khấu' }));
    expect(onOpen).toHaveBeenCalled();
  });

  it('TC-QW-26: báo giá chưa lưu thì khoá bảng kèm câu hướng dẫn; nút + vẫn bấm được', () => {
    const { onAdd } = setup({ lines: [], editable: false, lockedText: LINES_LOCKED_TEXT });
    expect(screen.getByText('Lưu báo giá để thêm dòng hàng')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Thêm dòng hàng' }));
    expect(onAdd).toHaveBeenCalledWith('');
  });

  it('nút + khoá khi đang bận', () => {
    const { onAdd } = setup({ busy: true });
    const add = screen.getByRole('button', { name: 'Thêm dòng hàng' }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    fireEvent.click(add);
    expect(onAdd).not.toHaveBeenCalled();
  });

  it('TC-QW-17: Huỷ hộp xoá thì focus trở về hàng, Shift+F10 dùng tiếp được', async () => {
    setup();
    row(2).focus();
    fireEvent.keyDown(row(2), { key: 'Delete' });
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Xoá dòng 2?' })).getByRole('button', { name: 'Huỷ' }));
    await waitFor(() => expect(document.activeElement).toBe(row(2)));
    fireEvent.keyDown(row(2), { key: 'F10', shiftKey: true });
    expect(screen.getByRole('menu', { name: 'Dòng 2' })).toBeTruthy();
  });

  it('TC-P3PERM-08: không có quyền xem giá vốn thì ẩn cột giá vốn và biên', () => {
    setup();
    const shown = within(row(1)).getAllByRole('cell').length;
    cleanup();
    setup({ costHidden: true });
    expect(within(row(1)).getAllByRole('cell')).toHaveLength(shown - 2);
  });

  it('C4.2: chưa chọn bảng giá thì nút + khoá, menu không có Thêm, Chèn, có dòng nhắc', () => {
    const { onAdd } = setup({ addBlockedText: 'Chọn bảng giá trước' });
    const add = screen.getByRole('button', { name: 'Thêm dòng hàng' }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    expect(screen.getByRole('note').textContent).toBe('Chọn bảng giá trước');
    fireEvent.contextMenu(row(1));
    expect(menuItems()).toEqual(['Hiệu chỉnh', 'Xoá']);
    expect(onAdd).not.toHaveBeenCalled();
  });

  it('mặc định sắp theo số dòng; mũi tên đi theo thứ tự đang hiện; nút Sửa, Xoá ở cuối dòng', () => {
    const shuffled = [lines[2], lines[0], lines[1]];
    const handlers = { onAdd: jest.fn(), onInsert: jest.fn(), onEdit: jest.fn(), onView: jest.fn(), onRemove: jest.fn() };
    render(<QuoteLinesTable title="Dòng hàng" lines={shuffled} editable {...handlers} />);
    expect(screen.getAllByRole('row').map((item) => item.getAttribute('data-row-key'))).toEqual(['l1', 'l2', 'l3']);
    fireEvent.keyDown(row(1), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(row(2));
    fireEvent.click(within(row(3)).getByRole('button', { name: 'Sửa dòng 3' }));
    expect(handlers.onEdit).toHaveBeenCalledWith(lines[2]);
    fireEvent.click(within(row(1)).getByRole('button', { name: 'Xoá dòng 1' }));
    expect(screen.getByRole('dialog', { name: 'Xoá dòng 1?' })).toBeTruthy();
  });

  it('C4.13: cột nguồn giá ghi "Bảng giá <mã>", "Hợp đồng <mã>", "Nhập tay"', () => {
    cleanup();
    render(
      <QuoteLinesTable
        title="Dòng hàng"
        editable={false}
        lines={[
          fixtureLine({ id: 'p1', lineNo: 1, priceSource: 'GROUP_LIST', priceReferenceCode: 'BG-105' }),
          fixtureLine({ id: 'p2', lineNo: 2, priceSource: 'CONTRACT', priceReferenceCode: 'HĐ-01' }),
          fixtureLine({ id: 'p3', lineNo: 3, priceSource: 'MANUAL', priceReferenceCode: null }),
        ]}
        onAdd={jest.fn()}
        onInsert={jest.fn()}
        onEdit={jest.fn()}
        onView={jest.fn()}
        onRemove={jest.fn()}
      />,
    );
    expect(row(1).textContent).toContain('Bảng giá BG-105');
    expect(row(2).textContent).toContain('Hợp đồng HĐ-01');
    expect(row(3).textContent).toContain('Nhập tay');
  });
});

describe('Kéo thả đổi vị trí dòng', () => {
  const handles = () => screen.queryAllByRole('button', { name: /^Đổi vị trí dòng/ });

  it('UI-04: mũi tên ở tay nắm gửi thứ tự id mới; không mở sửa, không đổi dòng đang chọn', () => {
    const onReorder = jest.fn();
    const { onEdit } = setup({ onReorder });
    expect(handles()).toHaveLength(3);
    fireEvent.keyDown(handles()[0], { key: 'ArrowDown' });
    expect(onReorder).toHaveBeenCalledWith(['l2', 'l1', 'l3']);
    fireEvent.doubleClick(handles()[0]);
    expect(onEdit).not.toHaveBeenCalled();
  });

  it('UI-03: kéo dòng 1 thả xuống nửa dưới dòng 3', () => {
    const onReorder = jest.fn();
    setup({ onReorder });
    fireEvent.dragStart(handles()[0]);
    row(3).getBoundingClientRect = () => ({ top: 0, height: 40 }) as DOMRect;
    const drop = createEvent.drop(row(3));
    Object.defineProperty(drop, 'clientY', { value: 30 });
    fireEvent(row(3), drop);
    expect(onReorder).toHaveBeenCalledWith(['l2', 'l3', 'l1']);
  });

  it('UI-05: sắp theo cột khác hoặc "#" giảm dần thì khoá kèm chú giải; "#" tăng dần thì mở lại', () => {
    const onReorder = jest.fn();
    setup({ onReorder });
    fireEvent.click(screen.getByRole('button', { name: 'sắp lineAmount ascend' }));
    expect(handles()[0].getAttribute('aria-disabled')).toBe('true');
    expect(handles()[0].getAttribute('title')).toBe(REORDER_SORT_HINT);
    fireEvent.keyDown(handles()[0], { key: 'ArrowDown' });
    fireEvent.click(screen.getByRole('button', { name: 'sắp lineNo descend' }));
    expect(handles()[0].getAttribute('aria-disabled')).toBe('true');
    expect(onReorder).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'sắp lineNo ascend' }));
    expect(handles()[0].getAttribute('aria-disabled')).toBe('false');
  });

  it('UI-06: chỉ xem, một dòng hoặc màn cha không nhận thì không có tay nắm', () => {
    setup({ onReorder: jest.fn(), editable: false });
    expect(handles()).toHaveLength(0);
    cleanup();
    setup({ onReorder: jest.fn(), lines: lines.slice(0, 1) });
    expect(handles()).toHaveLength(0);
    cleanup();
    setup();
    expect(handles()).toHaveLength(0);
  });

  it('đang lưu thì khoá tay nắm và nút sửa, xoá của dòng', () => {
    setup({ onReorder: jest.fn(), busy: true });
    expect(handles()[0].getAttribute('aria-disabled')).toBe('true');
    expect((screen.getByRole('button', { name: 'Sửa dòng 1' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Xoá dòng 1' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('UI-08: báo giá có thứ tự cột riêng thì tay nắm vẫn ở cột đầu', () => {
    setup({ onReorder: jest.fn(), columnOrder: ['std:material', 'std:lineNo'] });
    const cells = within(row(1)).getAllByRole('cell');
    expect(cells[0].contains(handles()[0])).toBe(true);
    expect(cells[1].textContent).toContain('Máy bơm');
  });
});
