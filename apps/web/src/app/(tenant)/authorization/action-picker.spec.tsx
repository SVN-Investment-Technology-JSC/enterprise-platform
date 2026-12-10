import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { ActionPicker } from './action-picker';

const actions = [
  { key: 'hrm.self.read', label: 'Xem hồ sơ cá nhân', group: 'Nhân sự & Công · Cá nhân' },
  { key: 'hrm.self.write', label: 'Sửa hồ sơ cá nhân', group: 'Nhân sự & Công · Cá nhân' },
  { key: 'hrm.leave.read', label: 'Xem đơn nghỉ phép', group: 'Nhân sự & Công · Phép và đơn' },
  { key: 'inventory.read', label: 'Xem kho và tài sản', group: 'Kho & Tài sản' },
  { key: 'inventory.manage', label: 'Quản lý kho', group: 'Kho & Tài sản' },
  { key: 'org.read', label: 'Xem tổ chức', group: 'Tổ chức' },
];

function Harness({
  initial = [],
  readOnly,
  spy,
}: {
  initial?: string[];
  readOnly?: boolean;
  spy?: (values: string[]) => void;
}) {
  const [values, setValues] = useState<string[]>(initial);
  return (
    <ActionPicker
      actions={actions}
      values={values}
      readOnly={readOnly}
      onChange={(next) => {
        spy?.(next);
        setValues(next);
      }}
    />
  );
}

const checkbox = (name: string | RegExp) =>
  screen.getByRole('checkbox', { name }) as HTMLInputElement;
const header = (name: string) =>
  screen.getByRole('button', { name: new RegExp(name, 'i') });

describe('ActionPicker', () => {
  afterEach(() => jest.restoreAllMocks());

  it('mở sẵn nhóm có mục đã chọn, đóng các nhóm còn lại', () => {
    render(<Harness initial={['inventory.read']} />);
    expect(header('Kho & Tài sản').getAttribute('aria-expanded')).toBe('true');
    expect(header('Nhân sự & Công').getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('hrm.self.read')).toBeNull();
    expect(screen.getByText('inventory.read')).toBeTruthy();
  });

  it('tích một hàng gọi onChange đúng một lần với mảng đúng', () => {
    const spy = jest.fn();
    render(<Harness initial={['inventory.read']} spy={spy} />);
    fireEvent.click(checkbox(/Quản lý kho/));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(['inventory.read', 'inventory.manage']);
    fireEvent.click(checkbox(/Xem kho và tài sản/));
    expect(spy).toHaveBeenLastCalledWith(['inventory.manage']);
  });

  it('ô checkbox nằm trong hàng relative, không dùng sr-only trần', () => {
    render(<Harness initial={['inventory.read']} />);
    const input = checkbox(/Xem kho và tài sản/);
    const row = input.closest('label');
    expect(row).not.toBeNull();
    expect(row?.className).toContain('relative');
    expect(input.className).toContain('peer');
    expect(row?.contains(input)).toBe(true);
  });

  it('hàng có vòng focus nhìn thấy và chừa lề cuộn để thanh dính không che', () => {
    render(<Harness initial={['inventory.read']} />);
    const input = checkbox(/Xem kho và tài sản/);
    expect(input.nextElementSibling?.className).toContain('peer-focus-visible:ring-2');
    expect(input.className).toContain('scroll-mt-24');
    expect(input.className).toContain('scroll-mb-24');
    expect(checkbox('Chọn cả nhóm Kho & Tài sản').className).toContain('scroll-mt-24');
    expect(header('Kho & Tài sản').className).toContain('scroll-mt-24');
  });

  it('thanh dính chỉ gồm ô tìm và số đã chọn; nút lọc nằm ngoài phần dính', () => {
    render(<Harness />);
    const sticky = screen.getByLabelText('Tìm hành động').closest('.sticky');
    expect(sticky).not.toBeNull();
    expect(sticky?.textContent).toContain('Đã chọn 0 / 6');
    expect(sticky?.contains(screen.getByRole('button', { name: 'Mở hết' }))).toBe(false);
    expect(sticky?.contains(screen.getByRole('button', { name: /Chọn tất cả/ }))).toBe(false);
  });

  it('đang lọc thì ô chọn cả nhóm và số đếm vẫn tính trên cả nhóm', () => {
    const spy = jest.fn();
    render(<Harness spy={spy} />);
    fireEvent.change(screen.getByLabelText('Tìm hành động'), { target: { value: 'xem kho' } });
    expect(screen.queryByText('inventory.manage')).toBeNull();
    expect(within(header('Kho & Tài sản')).getByText('0/2')).toBeTruthy();
    fireEvent.click(checkbox('Chọn cả nhóm Kho & Tài sản'));
    expect(spy).toHaveBeenLastCalledWith(['inventory.read', 'inventory.manage']);
    expect(within(header('Kho & Tài sản')).getByText('2/2')).toBeTruthy();
  });

  it('Chỉ hiện đã chọn mở sẵn các nhóm đang hiện, kể cả nhóm vừa tích sau khi mở form', () => {
    render(<Harness initial={['org.read']} />);
    expect(header('Kho & Tài sản').getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(header('Kho & Tài sản'));
    fireEvent.click(checkbox(/Xem kho và tài sản/));
    fireEvent.click(header('Kho & Tài sản'));
    expect(header('Kho & Tài sản').getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(checkbox('Chỉ hiện đã chọn'));
    expect(header('Kho & Tài sản').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('inventory.read')).toBeTruthy();
  });

  it('bỏ chọn hàng cuối khi lọc đã chọn trả focus về tiêu đề phân hệ, không rơi ra body', () => {
    render(<Harness initial={['inventory.read', 'inventory.manage']} />);
    fireEvent.click(checkbox('Chỉ hiện đã chọn'));
    const first = checkbox(/Xem kho và tài sản/);
    first.focus();
    fireEvent.click(first);
    expect(screen.queryByText('inventory.read')).toBeNull();
    expect(document.activeElement).toBe(header('Kho & Tài sản'));
    const last = checkbox(/Quản lý kho/);
    last.focus();
    fireEvent.click(last);
    expect(screen.queryByRole('button', { name: /Kho & Tài sản/ })).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText('Tìm hành động'));
  });

  it('giới hạn chiều cao cuộn nội bộ và không gọi cuộn khi tích', () => {
    const intoView = jest.fn();
    Element.prototype.scrollIntoView = intoView;
    const scrollTo = jest.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    const { container } = render(<Harness initial={['inventory.read']} />);
    expect(container.querySelector('.overflow-y-auto')).not.toBeNull();
    fireEvent.click(checkbox(/Quản lý kho/));
    fireEvent.click(checkbox(/Xem kho và tài sản/));
    expect(intoView).not.toHaveBeenCalled();
    expect(scrollTo).not.toHaveBeenCalled();
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it('ô chọn cả nhóm: indeterminate khi chọn một phần, chỉ chọn và bỏ action của nhóm đó', () => {
    const spy = jest.fn();
    render(<Harness initial={['inventory.read', 'org.read']} spy={spy} />);
    const module = checkbox('Chọn cả nhóm Kho & Tài sản');
    expect(module.indeterminate).toBe(true);
    expect(module.checked).toBe(false);
    expect(within(header('Kho & Tài sản')).getByText('1/2')).toBeTruthy();

    fireEvent.click(module);
    expect(spy).toHaveBeenLastCalledWith(['inventory.read', 'org.read', 'inventory.manage']);
    expect(module.indeterminate).toBe(false);
    expect(module.checked).toBe(true);

    fireEvent.click(module);
    expect(spy).toHaveBeenLastCalledWith(['org.read']);
    expect(module.checked).toBe(false);
  });

  it('bấm ô chọn cả nhóm không đóng mở nhóm', () => {
    render(<Harness initial={['inventory.read']} />);
    fireEvent.click(checkbox('Chọn cả nhóm Kho & Tài sản'));
    expect(header('Kho & Tài sản').getAttribute('aria-expanded')).toBe('true');
  });

  it('tìm kiếm mở các nhóm khớp, ẩn nhóm không khớp và hiện số mục đang hiện', () => {
    render(<Harness />);
    expect(screen.getByRole('button', { name: /Chọn tất cả \(6\)/ })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Tìm hành động'), { target: { value: 'xem' } });
    expect(header('Nhân sự & Công').getAttribute('aria-expanded')).toBe('true');
    expect(header('Kho & Tài sản').getAttribute('aria-expanded')).toBe('true');
    expect(screen.queryByRole('button', { name: /Tổ chức/ })).not.toBeNull();
    fireEvent.change(screen.getByLabelText('Tìm hành động'), { target: { value: 'kho' } });
    expect(screen.queryByRole('button', { name: /Nhân sự/ })).toBeNull();
    const selectVisible = screen.getByRole('button', { name: 'Chọn 2 mục đang hiện' });
    expect(selectVisible).toBeTruthy();
    fireEvent.click(selectVisible);
    expect(screen.getByRole('button', { name: 'Bỏ chọn mục đang hiện' })).toBeTruthy();
  });

  it('chọn mục đang hiện chỉ tác động tới kết quả lọc (gõ không dấu)', () => {
    const spy = jest.fn();
    render(<Harness initial={['org.read']} spy={spy} />);
    fireEvent.change(screen.getByLabelText('Tìm hành động'), { target: { value: 'quan ly' } });
    fireEvent.click(screen.getByRole('button', { name: 'Chọn 1 mục đang hiện' }));
    expect(spy).toHaveBeenCalledWith(['org.read', 'inventory.manage']);
  });

  it('hiện trạng thái rỗng thân thiện khi không có kết quả', () => {
    render(<Harness />);
    fireEvent.change(screen.getByLabelText('Tìm hành động'), { target: { value: 'zzzzz' } });
    expect(screen.getByRole('status').textContent).toContain('Không tìm thấy');
    expect(screen.queryAllByRole('checkbox').length).toBe(1);
  });

  it('Chỉ hiện đã chọn lọc danh sách và đếm cập nhật', () => {
    render(<Harness initial={['inventory.read', 'org.read']} />);
    expect(screen.getByText('Đã chọn 2 / 6')).toBeTruthy();
    fireEvent.click(checkbox('Chỉ hiện đã chọn'));
    expect(screen.queryByRole('button', { name: /Nhân sự/ })).toBeNull();
    expect(screen.queryByText('inventory.manage')).toBeNull();
    expect(screen.getByText('inventory.read')).toBeTruthy();
    fireEvent.click(checkbox(/Xem tổ chức/));
    expect(screen.getByText('Đã chọn 1 / 6')).toBeTruthy();
  });

  it('Mở hết và Thu hết', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Mở hết' }));
    expect(header('Nhân sự & Công').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('hrm.self.read')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Thu hết' }));
    expect(header('Nhân sự & Công').getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('hrm.self.read')).toBeNull();
  });

  it('tiêu đề nhóm là nút thật có aria-controls; bấm đóng mở nhóm', () => {
    render(<Harness initial={['inventory.read']} />);
    const button = header('Kho & Tài sản');
    expect(button.tagName).toBe('BUTTON');
    const panel = document.getElementById(button.getAttribute('aria-controls') ?? '');
    expect(panel).not.toBeNull();
    expect(panel?.hidden).toBe(false);
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(panel?.hidden).toBe(true);
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
  });

  // jsdom không tự đổi phím Space/Enter thành click như trình duyệt, nên bàn phím được kiểm
  // bằng cách xác nhận phần tử gốc có hành vi mặc định đó (button, input checkbox) rồi mô phỏng click.
  it('hàng là input checkbox thật nên Space đổi trạng thái; tiêu đề là button nên Enter/Space đóng mở', () => {
    const spy = jest.fn();
    render(<Harness initial={['inventory.read']} spy={spy} />);
    const row = checkbox(/Quản lý kho/);
    expect(row.type).toBe('checkbox');
    row.focus();
    fireEvent.keyDown(row, { key: ' ' });
    fireEvent.click(row);
    fireEvent.keyUp(row, { key: ' ' });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(row.checked).toBe(true);

    const button = header('Kho & Tài sản');
    expect(button.getAttribute('type')).toBe('button');
    button.focus();
    fireEvent.keyDown(button, { key: 'Enter' });
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    fireEvent.keyDown(button, { key: ' ' });
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
  });

  it('chỉ đọc: mọi ô chọn bị khoá và không gọi onChange', () => {
    const spy = jest.fn();
    render(<Harness initial={['inventory.read']} readOnly spy={spy} />);
    expect(checkbox(/Quản lý kho/).disabled).toBe(true);
    expect(checkbox('Chọn cả nhóm Kho & Tài sản').disabled).toBe(true);
    expect(
      (screen.getByRole('button', { name: /Chọn tất cả/ }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(checkbox(/Quản lý kho/));
    expect(spy).not.toHaveBeenCalled();
  });

  it('chọn tất cả và bỏ chọn tất cả khi không lọc', () => {
    const spy = jest.fn();
    render(<Harness spy={spy} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chọn tất cả (6)' }));
    expect(spy).toHaveBeenLastCalledWith(actions.map((a) => a.key));
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ chọn tất cả' }));
    expect(spy).toHaveBeenLastCalledWith([]);
  });

  describe('khóa không còn trong danh mục', () => {
    const legacy = 'hrm.device.manage';
    const legacyName = /hrm\.device\.manage/;

    it('hiện nhóm riêng với chính khóa và ghi chú, đếm nhất quán', () => {
      render(<Harness initial={['inventory.read', legacy]} />);
      expect(screen.getByText(`Đã chọn 2 / ${actions.length + 1}`)).toBeTruthy();
      expect(header('Không còn trong danh mục').getAttribute('aria-expanded')).toBe('true');
      expect(screen.getAllByText(legacy)).toHaveLength(2);
      expect(
        screen.getByText('Khóa này không còn được hệ thống hỗ trợ; bỏ chọn để gỡ khỏi permission'),
      ).toBeTruthy();
    });

    it('bỏ chọn thì dòng vẫn còn, onChange chỉ bỏ đúng khóa đó', () => {
      const spy = jest.fn();
      render(<Harness initial={['inventory.read', legacy]} spy={spy} />);
      fireEvent.click(checkbox(legacyName));
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith(['inventory.read']);
      expect(screen.getByText(`Đã chọn 1 / ${actions.length + 1}`)).toBeTruthy();
      expect(checkbox(legacyName).checked).toBe(false);
    });

    it('tìm được theo khóa; Chọn tất cả không thêm khóa lạ đã bỏ chọn', () => {
      const spy = jest.fn();
      render(<Harness initial={[legacy]} spy={spy} />);
      fireEvent.click(checkbox(legacyName));
      spy.mockClear();
      fireEvent.change(screen.getByLabelText('Tìm hành động'), { target: { value: 'device' } });
      expect(screen.getAllByText(legacy)).toHaveLength(2);
      expect(screen.getByRole('button', { name: 'Chọn 0 mục đang hiện' }).hasAttribute('disabled')).toBe(true);
      fireEvent.change(screen.getByLabelText('Tìm hành động'), { target: { value: '' } });
      fireEvent.click(screen.getByRole('button', { name: /Chọn tất cả/ }));
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][0]).not.toContain(legacy);
      expect(spy.mock.calls[0][0]).toHaveLength(actions.length);
    });
  });

  describe('quyền nâng cao đang ẩn', () => {
    const withAdvanced = [
      { key: 'fin.read', label: 'Xem phiếu', group: 'Tài chính', tier: 'basic' as const },
      { key: 'fin.create', label: 'Lập phiếu', group: 'Tài chính', tier: 'basic' as const },
      { key: 'fin.books.lock', label: 'Khoá sổ', group: 'Tài chính', tier: 'advanced' as const },
    ];
    const Advanced = ({ spy }: { spy: (values: string[]) => void }) => {
      const [values, setValues] = useState<string[]>([]);
      return (
        <ActionPicker
          actions={withAdvanced}
          values={values}
          onChange={(next) => {
            spy(next);
            setValues(next);
          }}
        />
      );
    };

    it('chọn cả nhóm và chọn tất cả không cấp theo quyền nâng cao chưa hiện', () => {
      const spy = jest.fn();
      render(<Advanced spy={spy} />);
      fireEvent.click(checkbox('Chọn cả nhóm Tài chính'));
      expect(spy).toHaveBeenLastCalledWith(['fin.read', 'fin.create']);
      fireEvent.click(checkbox('Chọn cả nhóm Tài chính'));
      expect(spy).toHaveBeenLastCalledWith([]);
      expect(screen.getByRole('button', { name: 'Chọn tất cả (2)' })).toBeTruthy();
    });

    it('hiện nâng cao rồi chọn cả nhóm thì cấp đủ', () => {
      const spy = jest.fn();
      render(<Advanced spy={spy} />);
      fireEvent.click(screen.getByRole('button', { name: /Hiện nâng cao/ }));
      fireEvent.click(checkbox('Chọn cả nhóm Tài chính'));
      expect(spy).toHaveBeenLastCalledWith(['fin.read', 'fin.create', 'fin.books.lock']);
    });
  });
});
