import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
// Chưa xuất ra từ gói; import thẳng tệp nguồn (cùng cách với spec Báo cáo kho).
// eslint-disable-next-line @nx/enforce-module-boundaries
import { TreeRow, TreeView, highlightMatch, type TreeColumn } from '../../../packages/features/inventory/src/lib/ui/tree';

/** Cây mẫu dạng phẳng: Nhà máy > (Hệ thống A > Thiết bị A1, Thiết bị A2), Hệ thống B. */
interface Node {
  readonly id: string;
  readonly name: string;
  readonly code: string;
  readonly depth: number;
  readonly parent?: string;
}

const NODES: readonly Node[] = [
  { id: 'plant', name: 'Nhà máy điện mặt trời Savina 1', code: 'NMDMT-01', depth: 0 },
  { id: 'sysA', name: 'Hệ thống giám sát SCADA', code: 'NMDMT-01-GS', depth: 1, parent: 'plant' },
  { id: 'a1', name: 'Switch công nghiệp tủ SCADA có tên rất dài để kiểm tra việc xuống dòng đủ chữ không bị cắt', code: 'SW-SCADA-01', depth: 2, parent: 'sysA' },
  { id: 'a2', name: 'Máy chủ SCADA', code: 'SV-SCADA-01', depth: 2, parent: 'sysA' },
  { id: 'sysB', name: 'Hệ thống biến tần', code: 'NMDMT-01-INV', depth: 1, parent: 'plant' },
];

function Harness(props: {
  readonly onSelect?: (id: string) => void;
  readonly onToggle?: (id: string) => void;
  readonly query?: string;
  readonly columns?: readonly TreeColumn[];
}) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<string>();
  const hidden = (node: Node): boolean => {
    for (let parent = node.parent; parent; parent = NODES.find((item) => item.id === parent)?.parent) {
      if (collapsed.has(parent)) return true;
    }
    return false;
  };
  return (
    <TreeView aria-label="Cây thử" columns={props.columns}>
      {NODES.filter((node) => !hidden(node)).map((node) => {
        const children = NODES.filter((item) => item.parent === node.id);
        return (
          <TreeRow
            key={node.id}
            depth={node.depth}
            label={node.name}
            code={node.code}
            kind={node.depth === 0 ? 'plant' : children.length > 0 ? 'area' : 'equipment'}
            hasChildren={children.length > 0}
            expanded={!collapsed.has(node.id)}
            selected={selected === node.id}
            childCount={children.length}
            query={props.query}
            cells={{ quantity: '12', unit: 'Mét' }}
            onToggle={() => {
              props.onToggle?.(node.id);
              setCollapsed((current) => {
                const next = new Set(current);
                if (next.has(node.id)) next.delete(node.id);
                else next.add(node.id);
                return next;
              });
            }}
            onSelect={() => {
              props.onSelect?.(node.id);
              setSelected(node.id);
            }}
            actions={
              <button type="button" aria-label={`Thêm con vào ${node.name}`}>
                +
              </button>
            }
          />
        );
      })}
    </TreeView>
  );
}

const focusEl = (element: HTMLElement) => act(() => element.focus());
// Mã không hiện sẵn trong cây: tìm dòng theo tooltip "Tên · MÃ".
const rowOf = (code: string) => screen.getByTitle(new RegExp(` · ${code}$`)) as HTMLElement;

describe('ui/tree: TreeView và TreeRow', () => {
  afterEach(cleanup);

  it('thụt lề 16px mỗi cấp bằng các đoạn đường dẫn, aria-level theo cấp', () => {
    render(<Harness />);
    expect(screen.getByRole('tree', { name: 'Cây thử' })).toBeTruthy();
    for (const [code, depth] of [['NMDMT-01', 0], ['NMDMT-01-GS', 1], ['SW-SCADA-01', 2]] as const) {
      const row = rowOf(code);
      expect(row.getAttribute('aria-level')).toBe(String(depth + 1));
      expect(row.querySelectorAll('[data-slot="tree-indent"]')).toHaveLength(depth);
      row.querySelectorAll('[data-slot="tree-indent"]').forEach((guide) => expect(guide.className).toContain('w-4'));
    }
  });

  it('tên dài xuống dòng đủ chữ: không truncate, không line-clamp, không ellipsis; mã chữ mono text-xs không nền màu', () => {
    const { container } = render(<Harness />);
    const longName = NODES[2].name;
    const name = screen.getByText(longName);
    expect(name.className).toContain('break-words');
    expect(name.className).toContain('text-sm');
    expect(name.className).toContain('text-slate-800');
    expect(container.innerHTML).not.toMatch(/truncate|line-clamp|text-ellipsis|whitespace-nowrap/);
    // Mã không hiện sẵn trong cây cho gọn: chỉ nằm ở tooltip của dòng.
    expect(screen.queryByText('SW-SCADA-01')).toBeNull();
    expect(rowOf('SW-SCADA-01').getAttribute('title')).toContain('SW-SCADA-01');
  });

  it('hàng cao tối thiểu 36px, nút mở/thu vùng bấm 24px, không dùng cỡ chữ lẻ', () => {
    const { container } = render(<Harness />);
    expect(rowOf('NMDMT-01').className).toContain('min-h-9');
    const toggle = within(rowOf('NMDMT-01')).getByRole('button', { name: /Thu gọn Nhà máy/ });
    expect(toggle.className).toContain('size-6');
    expect(container.innerHTML).not.toMatch(/text-\[\d+px\]|text-\[0\./);
  });

  it('mở/thu nhánh: bấm chevron đổi aria-expanded và ẩn/hiện con; không chọn dòng', () => {
    const onSelect = jest.fn();
    const onToggle = jest.fn();
    render(<Harness onSelect={onSelect} onToggle={onToggle} />);
    expect(rowOf('NMDMT-01-GS').getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(within(rowOf('NMDMT-01-GS')).getByRole('button', { name: /Thu gọn Hệ thống giám sát/ }));
    expect(onToggle).toHaveBeenCalledWith('sysA');
    expect(onSelect).not.toHaveBeenCalled();
    expect(rowOf('NMDMT-01-GS').getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTitle(/ · SW-SCADA-01$/)).toBeNull();
    fireEvent.click(within(rowOf('NMDMT-01-GS')).getByRole('button', { name: /Mở rộng Hệ thống giám sát/ }));
    expect(screen.getByTitle(/ · SW-SCADA-01$/)).toBeTruthy();
    // Nút không có con thì không có chevron và không có aria-expanded.
    expect(rowOf('SW-SCADA-01').getAttribute('aria-expanded')).toBeNull();
    expect(within(rowOf('SW-SCADA-01')).queryByRole('button', { name: /Thu gọn|Mở rộng/ })).toBeNull();
  });

  it('chọn dòng: nền blue-50, viền trái blue-600, aria-selected; số con hiện dạng nhãn nhỏ', () => {
    const onSelect = jest.fn();
    render(<Harness onSelect={onSelect} />);
    fireEvent.click(rowOf('SV-SCADA-01'));
    expect(onSelect).toHaveBeenCalledWith('a2');
    const row = rowOf('SV-SCADA-01');
    expect(row.getAttribute('aria-selected')).toBe('true');
    expect(row.className).toContain('bg-blue-50');
    expect(row.className).toContain('border-blue-600');
    expect(rowOf('NMDMT-01').className).toContain('hover:bg-slate-50');
    expect(within(rowOf('NMDMT-01')).getByLabelText('2 nút con').textContent).toBe('2');
  });

  it('nhóm nút thao tác có aria-label và bấm không làm chọn dòng', () => {
    const onSelect = jest.fn();
    render(<Harness onSelect={onSelect} />);
    fireEvent.click(screen.getByRole('button', { name: 'Thêm con vào Máy chủ SCADA' }));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('bàn phím: Tab vào cây dồn tiêu điểm vào dòng; mũi tên lên/xuống, Home/End đổi dòng', () => {
    render(<Harness />);
    const tree = screen.getByRole('tree');
    fireEvent.focus(tree);
    expect(document.activeElement).toBe(rowOf('NMDMT-01'));
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(rowOf('NMDMT-01-GS'));
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(rowOf('SW-SCADA-01'));
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(rowOf('NMDMT-01-GS'));
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'End' });
    expect(document.activeElement).toBe(rowOf('NMDMT-01-INV'));
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Home' });
    expect(document.activeElement).toBe(rowOf('NMDMT-01'));
  });

  it('bàn phím: mũi tên trái thu nhánh rồi lên cha; mũi tên phải mở nhánh rồi xuống con đầu; Enter chọn', () => {
    const onSelect = jest.fn();
    render(<Harness onSelect={onSelect} />);
    focusEl(rowOf('NMDMT-01-GS'));
    fireEvent.keyDown(rowOf('NMDMT-01-GS'), { key: 'ArrowLeft' });
    expect(rowOf('NMDMT-01-GS').getAttribute('aria-expanded')).toBe('false');
    // Đã thu: mũi tên trái lên cha.
    fireEvent.keyDown(rowOf('NMDMT-01-GS'), { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(rowOf('NMDMT-01'));
    // Mũi tên phải ở nhánh đã thu thì mở ra.
    focusEl(rowOf('NMDMT-01-GS'));
    fireEvent.keyDown(rowOf('NMDMT-01-GS'), { key: 'ArrowRight' });
    expect(rowOf('NMDMT-01-GS').getAttribute('aria-expanded')).toBe('true');
    // Đã mở: mũi tên phải xuống con đầu tiên.
    fireEvent.keyDown(rowOf('NMDMT-01-GS'), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(rowOf('SW-SCADA-01'));
    fireEvent.keyDown(rowOf('SW-SCADA-01'), { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledWith('a1');
    expect(rowOf('SW-SCADA-01').getAttribute('aria-selected')).toBe('true');
  });

  it('phím bấm ở nút thao tác trong dòng không bị cây nuốt', () => {
    const onSelect = jest.fn();
    render(<Harness onSelect={onSelect} />);
    const action = screen.getByRole('button', { name: 'Thêm con vào Máy chủ SCADA' });
    focusEl(action);
    fireEvent.keyDown(action, { key: 'Enter' });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('tìm trong cây: tô sáng đoạn khớp ở tên và mã, không phân biệt hoa thường', () => {
    const { container } = render(<Harness query="scada" />);
    const marks = Array.from(container.querySelectorAll('mark')).map((mark) => mark.textContent);
    expect(marks.length).toBeGreaterThan(0);
    expect(marks.every((text) => text?.toLowerCase() === 'scada')).toBe(true);
    // Giữ nguyên chữ gốc (hoa/thường) khi tô sáng.
    expect(marks).toContain('SCADA');
    expect(container.querySelector('mark')?.className).toContain('bg-amber-200');
  });

  it('mã chỉ hiện kèm khi tìm khớp mã mà tên không khớp (để biết vì sao dòng xuất hiện)', () => {
    const { container } = render(<Harness query="SV-SCADA" />);
    expect(container.querySelector('mark')?.textContent).toBe('SV-SCADA');
    expect(container.textContent).toContain('SV-SCADA-01');
    expect(container.textContent).not.toContain('SW-SCADA-01');
  });

  it('highlightMatch không đổi chữ khi từ khoá rỗng hoặc không khớp', () => {
    expect(highlightMatch('Máy bơm', '')).toBe('Máy bơm');
    expect(highlightMatch('Máy bơm', undefined)).toBe('Máy bơm');
    expect(highlightMatch('Máy bơm', 'xyz')).toBe('Máy bơm');
  });

  it('bảng cây: tiêu đề cột và ô số liệu căn phải, ĐVT tách khỏi số lượng', () => {
    render(
      <Harness
        columns={[
          { id: 'quantity', header: 'Số lượng', width: 80, align: 'right' },
          { id: 'unit', header: 'ĐVT', width: 56 },
        ]}
      />,
    );
    const quantityHeader = screen.getByText('Số lượng');
    expect(quantityHeader.className).toContain('text-right');
    expect(screen.getByText('ĐVT').className).toContain('text-left');
    const row = rowOf('NMDMT-01');
    const quantity = within(row).getByText('12');
    expect(quantity.className).toContain('text-right');
    expect(quantity.className).toContain('tabular-nums');
    // Số và chữ nằm ở hai ô khác nhau, không nối chuỗi.
    expect(within(row).getByText('Mét')).not.toBe(quantity);
    expect(row.textContent).not.toContain('12 Mét');
  });

  it('cây rỗng hiện lời báo', () => {
    render(
      <TreeView aria-label="Cây rỗng" empty="Không có gì khớp.">
        {null}
      </TreeView>,
    );
    expect(screen.getByText('Không có gì khớp.')).toBeTruthy();
  });
});
