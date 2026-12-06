/** @jest-environment jsdom */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { closeContextMenu, ContextMenuRoot } from '@enterprise-platform/shared-ui/context-menu';
import { ApprovalTable, type ApprovalTableProps } from './approval-table';
import type { Row } from './approvals-model';

const row = {
  id: 'r1',
  key: 'LEAVE:r1',
  status: 'PENDING',
  source: { kind: 'LEAVE', label: 'Nghỉ phép' },
  employeeName: 'Nguyễn Văn An',
  employeeCode: 'NV001',
  department: 'Kỹ thuật',
  created: '2026-11-20T01:00:00.000Z',
  period: '',
  reasonLabel: 'Việc riêng',
  descriptionText: '—',
} as unknown as Row;

function setup(over: Partial<ApprovalTableProps> = {}) {
  const props: ApprovalTableProps = {
    rows: [row],
    loading: false,
    emptyText: 'Không có đơn',
    sort: null,
    onSort: jest.fn(),
    areaRef: { current: null },
    busy: false,
    selectedKeys: [],
    isSelectable: () => true,
    allSelected: false,
    anySelectable: true,
    onToggleAll: jest.fn(),
    onToggle: jest.fn(),
    canAct: () => true,
    canRevise: () => false,
    canReverse: () => false,
    onOpen: jest.fn(),
    onApprove: jest.fn(),
    onReject: jest.fn(),
    onRevise: jest.fn(),
    onReverse: jest.fn(),
    ...over,
  };
  render(
    <>
      <ContextMenuRoot />
      <table>
        <tbody>
          <tr>
            <td>
              <ApprovalTable {...props} />
            </td>
          </tr>
        </tbody>
      </table>
    </>,
  );
  return props;
}

const menuLabels = () =>
  within(screen.getByRole('menu', { name: 'Menu thao tác' }))
    .getAllByRole('menuitem')
    .map((item) => item.textContent);

afterEach(() => act(() => closeContextMenu()));

describe('menu chuột phải của bảng đơn cần duyệt', () => {
  it('người có quyền duyệt: Xem chi tiết, Duyệt (qua hộp xác nhận như nút), Từ chối', () => {
    const props = setup();
    fireEvent.contextMenu(screen.getByText('Việc riêng'), { button: 2, clientX: 5, clientY: 5 });
    expect(menuLabels().slice(0, 4)).toEqual(['Xem chi tiết', 'Duyệt', 'Từ chối', 'Sao chép tên nhân viên']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Duyệt' }));
    // Chưa duyệt ngay: hộp xác nhận của nút Duyệt mở ra.
    expect(props.onApprove).not.toHaveBeenCalled();
    expect(screen.getByText('Duyệt đơn của Nguyễn Văn An?')).toBeTruthy();
  });

  it('không có quyền duyệt thì không có Duyệt / Từ chối; Hủy phê duyệt chỉ khi có quyền', () => {
    const props = setup({ canAct: () => false, canReverse: () => true });
    fireEvent.contextMenu(screen.getByText('Việc riêng'), { button: 2, clientX: 5, clientY: 5 });
    const labels = menuLabels();
    expect(labels).not.toContain('Duyệt');
    expect(labels).not.toContain('Từ chối');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hủy phê duyệt' }));
    expect(props.onReverse).toHaveBeenCalledWith(row);
  });
});
