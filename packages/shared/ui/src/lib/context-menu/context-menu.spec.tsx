import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { registerContextMenuCapability } from './context-menu-actions';
import {
  ContextMenuArea,
  ContextMenuRoot,
  closeContextMenu,
  contextMenuHandler,
  openContextMenu,
  useContextMenu,
  useGlobalContextMenu,
} from './context-menu-root';

jest.mock('../sonner', () => ({ toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() }) }));

const menu = () => screen.queryByRole('menu', { name: 'Menu thao tác' });
const labels = () =>
  within(menu() as HTMLElement)
    .getAllByRole('menuitem')
    .map((item) => item.textContent);

/** Bấm chuột phải; trả `true` nếu trình duyệt vẫn được hiện menu gốc (không bị `preventDefault`). */
const rightClick = (element: Element, init: MouseEventInit = {}) =>
  fireEvent.contextMenu(element, { button: 2, clientX: 120, clientY: 80, ...init });

afterEach(() => {
  act(() => closeContextMenu());
  cleanup();
  window.getSelection()?.removeAllRanges();
});

describe('ContextMenuRoot', () => {
  it('mở menu ERP tại đúng chỗ con trỏ ở vùng trống, có mục chung của trang và chặn menu trình duyệt', () => {
    render(
      <>
        <ContextMenuRoot />
        <p>Nội dung</p>
      </>,
    );
    const allowed = rightClick(screen.getByText('Nội dung'));
    expect(allowed).toBe(false);
    const element = menu() as HTMLElement;
    expect(element.style.left).toBe('120px');
    expect(element.style.top).toBe('80px');
    expect(labels()).toEqual(expect.arrayContaining(['Tải lại trangF5', 'Sao chép đường dẫn trang']));
  });

  it('kẹp menu vào trong khung nhìn khi mở sát mép', () => {
    const spy = jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 200,
      height: 120,
      top: 0,
      left: 0,
      right: 200,
      bottom: 120,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    render(
      <>
        <ContextMenuRoot />
        <p>Mép</p>
      </>,
    );
    rightClick(screen.getByText('Mép'), { clientX: window.innerWidth - 5, clientY: window.innerHeight - 5 });
    const element = menu() as HTMLElement;
    expect(element.style.left).toBe(`${window.innerWidth - 200 - 8}px`);
    expect(element.style.top).toBe(`${window.innerHeight - 120 - 8}px`);
    spy.mockRestore();
  });

  it('gom vùng lồng nhau: mục của dòng trước, mục của màn sau, mục chung gom vào menu con', () => {
    function Screen() {
      const onPage = useContextMenu(() => [{ id: 'create', label: 'Tạo phiếu thu' }], { level: 'page' });
      return (
        <div onContextMenu={onPage}>
          <ul>
            <li onContextMenu={contextMenuHandler(() => ({ id: 'row', title: 'PT-001', items: [{ id: 'open', label: 'Mở phiếu' }] }))}>
              <span>Dòng PT-001</span>
            </li>
          </ul>
        </div>
      );
    }
    render(
      <>
        <ContextMenuRoot />
        <Screen />
      </>,
    );
    rightClick(screen.getByText('Dòng PT-001'));
    expect(labels()).toEqual(['Mở phiếu', 'Tạo phiếu thu', 'Thao tác chung']);
    expect(within(menu() as HTMLElement).getByText('PT-001')).toBeTruthy();
  });

  it('giữ menu gốc của trình duyệt ở ô nhập liệu, textarea và vùng soạn thảo', () => {
    render(
      <>
        <ContextMenuRoot />
        <div onContextMenu={contextMenuHandler(() => [{ id: 'x', label: 'Mục' }])}>
          <input aria-label="Ô tên" />
          <textarea aria-label="Ô ghi chú" />
          <div contentEditable suppressContentEditableWarning aria-label="Soạn tin">
            Chữ
          </div>
          <input type="checkbox" aria-label="Chọn" />
        </div>
      </>,
    );
    expect(rightClick(screen.getByLabelText('Ô tên'))).toBe(true);
    expect(rightClick(screen.getByLabelText('Ô ghi chú'))).toBe(true);
    expect(rightClick(screen.getByText('Chữ'))).toBe(true);
    expect(menu()).toBeNull();
    // Ô tích chọn không phải ô gõ chữ: vẫn là menu ERP.
    expect(rightClick(screen.getByLabelText('Chọn'))).toBe(false);
    expect(menu()).not.toBeNull();
  });

  it('Shift + chuột phải là lối thoát về menu trình duyệt; Shift+F10 (bàn phím) vẫn mở menu ERP', () => {
    render(
      <>
        <ContextMenuRoot />
        <button type="button">Nút</button>
      </>,
    );
    expect(rightClick(screen.getByText('Nút'), { shiftKey: true })).toBe(true);
    expect(menu()).toBeNull();
    expect(rightClick(screen.getByText('Nút'), { shiftKey: true, button: 0, clientX: 0, clientY: 0 })).toBe(false);
    expect(menu()).not.toBeNull();
  });

  it('không tranh với thành phần cũ đã tự xử lý chuột phải bằng preventDefault', () => {
    render(
      <>
        <ContextMenuRoot />
        <canvas data-testid="canvas" onContextMenu={(event) => event.preventDefault()} />
        <div data-native-context-menu="true">Bản đồ</div>
      </>,
    );
    expect(rightClick(screen.getByTestId('canvas'))).toBe(false);
    expect(menu()).toBeNull();
    expect(rightClick(screen.getByText('Bản đồ'))).toBe(true);
    expect(menu()).toBeNull();
  });

  it('bỏ vùng của màn phía sau khi bấm trong hộp thoại portal', () => {
    function Screen() {
      const onPage = useContextMenu(() => [{ id: 'create', label: 'Tạo phiếu thu' }], { level: 'page' });
      return <div onContextMenu={onPage}>{createPortal(<div role="dialog">Trong hộp thoại</div>, document.body)}</div>;
    }
    render(
      <>
        <ContextMenuRoot />
        <Screen />
      </>,
    );
    rightClick(screen.getByText('Trong hộp thoại'));
    expect(labels()).not.toContain('Tạo phiếu thu');
  });

  it('dòng bảng chưa khai báo menu: mượn đúng nút đang hiện trên dòng, bỏ nút bị khoá, có sao chép ô/dòng', () => {
    const approve = jest.fn();
    const remove = jest.fn();
    render(
      <>
        <ContextMenuRoot />
        <table>
          <thead>
            <tr>
              <th>Mã</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>DT-01</td>
              <td>Nghỉ phép</td>
              <td>
                <button type="button" onClick={approve}>
                  Duyệt
                </button>
                <button type="button" disabled>
                  Sửa
                </button>
                <button type="button" onClick={remove}>
                  Xoá
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </>,
    );
    rightClick(screen.getByText('Nghỉ phép'));
    expect(labels()).toEqual(['Duyệt', 'Xoá', 'Sao chép ô', 'Sao chép dòng', 'Thao tác chung']);
    expect(within(menu() as HTMLElement).getByText('Xoá').closest('button')?.className).toMatch(/itemDanger/);
    fireEvent.click(within(menu() as HTMLElement).getByText('Duyệt'));
    expect(approve).toHaveBeenCalledTimes(1);
    expect(menu()).toBeNull();
    // Tiêu đề bảng không phải dòng dữ liệu.
    rightClick(screen.getByText('Mã'));
    expect(labels()).not.toContain('Sao chép dòng');
  });

  it('nút thao tác của màn (`data-ctx-page-actions`) và ô tìm kiếm có trong menu chung của màn', () => {
    const create = jest.fn();
    render(
      <>
        <ContextMenuRoot />
        <main>
          <div data-ctx-page-actions>
            <button type="button" onClick={create}>
              + Phiếu thu
            </button>
          </div>
          <input type="search" placeholder="Tìm phiếu" />
          <p>Trống</p>
        </main>
      </>,
    );
    rightClick(screen.getByText('Trống'));
    expect(labels().slice(0, 2)).toEqual(['+ Phiếu thu', 'Tìm trên màn hình này']);
    fireEvent.click(within(menu() as HTMLElement).getByText('+ Phiếu thu'));
    expect(create).toHaveBeenCalled();
  });

  it('chữ đang bôi đen có "Sao chép"; liên kết có mở tab mới và sao chép liên kết', () => {
    render(
      <>
        <ContextMenuRoot />
        <p>
          Đoạn <a href="/modules/hrm#leave">chữ cần chép</a>
        </p>
      </>,
    );
    const text = screen.getByText('chữ cần chép');
    const range = document.createRange();
    range.selectNodeContents(text);
    window.getSelection()?.addRange(range);
    rightClick(text);
    expect(labels()).toEqual(
      expect.arrayContaining(['Sao chépCtrl+C', 'Mở liên kết trong tab mới', 'Sao chép liên kết']),
    );
  });

  it('bàn phím: ↓ chọn mục, Enter chạy, → mở menu con, ← quay lại, Esc đóng và trả focus', () => {
    const first = jest.fn();
    const child = jest.fn();
    function Demo() {
      const onMenu = useContextMenu(() => [
        { id: 'a', label: 'Mục A', onSelect: first },
        { id: 'b', label: 'Mục B', children: [{ id: 'b1', label: 'Con B1', onSelect: child }] },
      ]);
      return (
        <button type="button" onContextMenu={onMenu}>
          Mở menu
        </button>
      );
    }
    render(
      <>
        <ContextMenuRoot />
        <Demo />
      </>,
    );
    const opener = screen.getByText('Mở menu');
    opener.focus();
    rightClick(opener, { button: 0, clientX: 0, clientY: 0 });
    const items = within(menu() as HTMLElement).getAllByRole('menuitem');
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0], { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(items[1], { key: 'ArrowRight' });
    const sub = screen.getByRole('menu', { name: 'Mục B' });
    const subItem = within(sub).getByRole('menuitem');
    expect(document.activeElement).toBe(subItem);
    fireEvent.keyDown(subItem, { key: 'ArrowLeft' });
    expect(screen.queryByRole('menu', { name: 'Mục B' })).toBeNull();
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(items[1], { key: 'ArrowUp' });
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(first).not.toHaveBeenCalled();
    rightClick(opener);
    fireEvent.click(within(menu() as HTMLElement).getByText('Mục A'));
    expect(first).toHaveBeenCalledTimes(1);
  });

  it('đóng khi bấm ra ngoài', () => {
    render(
      <>
        <ContextMenuRoot />
        <p>Ngoài</p>
      </>,
    );
    rightClick(screen.getByText('Ngoài'));
    expect(menu()).not.toBeNull();
    fireEvent.mouseDown(screen.getByText('Ngoài'));
    expect(menu()).toBeNull();
  });

  it('mục chỉ hiện khi có quyền (nơi khai báo lọc theo cờ quyền) và mục bị khoá không chạy', () => {
    const remove = jest.fn();
    function Row({ canDelete }: { canDelete: boolean }) {
      return (
        <div
          onContextMenu={contextMenuHandler(() => [
            { id: 'open', label: 'Mở' },
            canDelete ? { id: 'delete', label: 'Xoá', danger: true, onSelect: remove } : null,
            { id: 'lock', label: 'Khoá sổ', disabled: 'Kỳ đã khoá' },
          ])}
        >
          Dòng {canDelete ? 'có quyền' : 'không quyền'}
        </div>
      );
    }
    render(
      <>
        <ContextMenuRoot />
        <Row canDelete={false} />
        <Row canDelete />
      </>,
    );
    rightClick(screen.getByText('Dòng không quyền'));
    expect(labels()).not.toContain('Xoá');
    act(() => closeContextMenu());
    rightClick(screen.getByText('Dòng có quyền'));
    expect(labels()).toContain('Xoá');
    const locked = within(menu() as HTMLElement).getByText('Khoá sổ').closest('button') as HTMLElement;
    expect(locked.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(locked);
    expect(menu()).not.toBeNull();
  });

  it('mục toàn cục do khung góp và khả năng chat (nhắn tin cho người dùng)', () => {
    const message = jest.fn();
    const off = registerContextMenuCapability('messageUser', message);
    function Shell() {
      useGlobalContextMenu(() => [{ id: 'quick', label: 'Đi tới Đơn từ' }]);
      return (
        <span data-ctx-user-id="u-1" data-ctx-user-name="Trần Văn A">
          Avatar
        </span>
      );
    }
    render(
      <>
        <ContextMenuRoot />
        <Shell />
      </>,
    );
    rightClick(screen.getByText('Avatar'));
    expect(labels()).toEqual(['Nhắn tin', 'Sao chép tên', 'Thao tác chung']);
    fireEvent.click(within(menu() as HTMLElement).getByText('Nhắn tin'));
    expect(message).toHaveBeenCalledWith('u-1');
    off();
  });

  it('ContextMenuArea bọc ngoài không đổi bố cục; openContextMenu mở menu dùng chung bằng tay', () => {
    function Demo() {
      const [count, setCount] = useState(0);
      return (
        <>
          <ContextMenuArea build={() => [{ id: 'inc', label: 'Tăng', onSelect: () => setCount((value) => value + 1) }]}>
            <p>Đếm {count}</p>
          </ContextMenuArea>
          <button type="button" onClick={(event) => openContextMenu(event.currentTarget, [{ id: 'x', label: 'Từ nút ba chấm' }])}>
            …
          </button>
        </>
      );
    }
    const { container } = render(
      <>
        <ContextMenuRoot />
        <Demo />
      </>,
    );
    expect((container.querySelector('div') as HTMLElement).style.display).toBe('contents');
    rightClick(screen.getByText('Đếm 0'));
    fireEvent.click(within(menu() as HTMLElement).getByText('Tăng'));
    expect(screen.getByText('Đếm 1')).toBeTruthy();
    fireEvent.click(screen.getByText('…'));
    expect(labels()).toEqual(['Từ nút ba chấm']);
  });

  it('màn không có vùng nút đầu trang: lấy nút Thêm/Tạo và nút Làm mới (thành "Tải lại dữ liệu") ngoài dòng bảng', () => {
    const reload = jest.fn();
    render(
      <>
        <ContextMenuRoot />
        <section>
          <button type="button">+ Thêm khách hàng</button>
          <button type="button" onClick={reload}>
            Làm mới
          </button>
          <p>Vùng trống</p>
        </section>
      </>,
    );
    rightClick(screen.getByText('Vùng trống'));
    expect(labels().slice(0, 2)).toEqual(['Thêm khách hàng', 'Tải lại dữ liệu']);
    fireEvent.click(within(menu() as HTMLElement).getByText('Tải lại dữ liệu'));
    expect(reload).toHaveBeenCalled();
  });

  it('khối lớn (article chứa bảng) không bị coi là một dòng để mượn nút', () => {
    render(
      <>
        <ContextMenuRoot />
        <article>
          <p>Bài dài</p>
          <table>
            <tbody>
              <tr>
                <td>
                  <button type="button">Sửa ô</button>
                </td>
              </tr>
            </tbody>
          </table>
        </article>
      </>,
    );
    rightClick(screen.getByText('Bài dài'));
    expect(labels()).not.toContain('Sửa ô');
  });
});
