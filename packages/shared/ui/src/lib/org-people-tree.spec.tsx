import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { buildPeopleIndex, type OrgPeopleTreeInput } from './org-people-tree-model';
import { OrgPeopleBrowser, OrgPeopleTree } from './org-people-tree';
import { pruneUnitsToIds } from './org-people-tree-model';

const TREE: OrgPeopleTreeInput = {
  units: [
    { id: 'root', name: 'Công ty', parentId: null, sortOrder: 1 },
    { id: 'a', name: 'Phòng Kế toán', parentId: 'root', sortOrder: 1 },
    { id: 'a1', name: 'Tổ Thuế', parentId: 'a', sortOrder: 1 },
    { id: 'b', name: 'Phòng Kỹ thuật', parentId: 'root', sortOrder: 2 },
  ],
  people: [
    { userId: 'u-an', name: 'Nguyễn Văn An', positionName: 'Kế toán', unitId: 'a' },
    { userId: 'u-binh', name: 'Trần Thị Bình', positionName: null, unitId: 'a1' },
    { userId: 'u-cuong', name: 'Lê Cường', positionName: null, unitId: 'b' },
    { userId: 'u-dung', name: 'Phạm Dũng', positionName: null, unitId: 'b' },
    { userId: 'u-em', name: 'Vũ Em', positionName: null, unitId: null },
  ],
};
const index = buildPeopleIndex(TREE);

function Harness({ initial = [], locked, maxSelected }: { initial?: string[]; locked?: ReadonlySet<string>; maxSelected?: number }) {
  const [selected, setSelected] = useState<string[]>(initial);
  return (
    <>
      <OrgPeopleTree index={index} selected={selected} locked={locked} lockedLabel="Đã trong nhóm" maxSelected={maxSelected} onChange={setSelected} />
      <output data-testid="picked">{[...selected].sort().join(',')}</output>
    </>
  );
}
const picked = () => screen.getByTestId('picked').textContent;
const open = (name: string) => fireEvent.click(screen.getByRole('button', { name: `Mở ${name}` }));

describe('OrgPeopleTree', () => {
  it('mặc định chỉ mở đơn vị gốc, nhánh sâu thu gọn; mở từng nhánh', () => {
    render(<Harness />);
    expect(screen.getByText('Phòng Kế toán')).toBeTruthy();
    expect(screen.queryByText('Nguyễn Văn An')).toBeNull();
    open('Phòng Kế toán');
    expect(screen.getByText('Nguyễn Văn An')).toBeTruthy();
    expect(screen.queryByText('Trần Thị Bình')).toBeNull();
    open('Tổ Thuế');
    expect(screen.getByText('Trần Thị Bình')).toBeTruthy();
  });

  it('tích cả đơn vị chọn mọi người dưới nhánh, hiện "đã chọn/tổng" và trạng thái một phần', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn cả đơn vị Phòng Kế toán' }));
    expect(picked()).toBe('u-an,u-binh');
    expect(within(screen.getByText('Phòng Kế toán').closest('label') as HTMLElement).getByText('2/2')).toBeTruthy();
    open('Phòng Kế toán');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn cả đơn vị Tổ Thuế' }));
    expect(picked()).toBe('u-an');
    expect((screen.getByRole('checkbox', { name: 'Chọn cả đơn vị Phòng Kế toán' }) as HTMLInputElement).indeterminate).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn cả đơn vị Phòng Kế toán' }));
    expect(picked()).toBe('u-an,u-binh');
  });

  it('tìm không dấu tự mở nhánh chứa kết quả; mục "Chưa có đơn vị"', () => {
    render(<Harness />);
    fireEvent.change(screen.getByLabelText('Tìm đơn vị hoặc người'), { target: { value: 'binh' } });
    expect(screen.getByText('Trần Thị Bình')).toBeTruthy();
    expect(screen.queryByText('Lê Cường')).toBeNull();
    fireEvent.change(screen.getByLabelText('Tìm đơn vị hoặc người'), { target: { value: 'vu em' } });
    expect(screen.getByText('Chưa có đơn vị')).toBeTruthy();
    expect(screen.getByText('Vũ Em')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Tìm đơn vị hoặc người'), { target: { value: 'zzz' } });
    expect(screen.getByText('Không tìm thấy kết quả.')).toBeTruthy();
  });

  it('người bị khoá hiện mờ kèm nhãn, không chọn được và không tính vào đơn vị', () => {
    render(<Harness locked={new Set(['u-an'])} />);
    open('Phòng Kế toán');
    const row = screen.getByText('Nguyễn Văn An').closest('label') as HTMLElement;
    expect(within(row).getByText('Đã trong nhóm')).toBeTruthy();
    expect((within(row).getByRole('checkbox') as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn cả đơn vị Phòng Kế toán' }));
    expect(picked()).toBe('u-binh');
  });

  it('chọn đơn vị làm vượt giới hạn thì chặn hẳn và báo rõ, không chọn một phần', () => {
    render(<Harness maxSelected={1} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn cả đơn vị Phòng Kế toán' }));
    expect(picked()).toBe('');
    expect(screen.getByRole('alert').textContent).toContain('tối đa 1 người');
    open('Phòng Kỹ thuật');
    fireEvent.click(within(screen.getByText('Lê Cường').closest('label') as HTMLElement).getByRole('checkbox'));
    expect(picked()).toBe('u-cuong');
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(within(screen.getByText('Phạm Dũng').closest('label') as HTMLElement).getByRole('checkbox'));
    expect(picked()).toBe('u-cuong');
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('đơn vị đông người: chỉ dựng 100 người đầu, "Hiện thêm" dựng tiếp', () => {
    const many: OrgPeopleTreeInput = {
      units: [{ id: 'big', name: 'Khối lớn', parentId: null, sortOrder: 1 }],
      people: Array.from({ length: 250 }, (_, i) => ({ userId: `p${i}`, name: `Người ${String(i).padStart(3, '0')}`, positionName: null, unitId: 'big' })),
    };
    render(<OrgPeopleTree index={buildPeopleIndex(many)} selected={[]} onChange={() => undefined} />);
    expect(screen.getAllByRole('checkbox')).toHaveLength(1 + 100);
    fireEvent.click(screen.getByRole('button', { name: /Hiện thêm/ }));
    expect(screen.getAllByRole('checkbox')).toHaveLength(1 + 200);
  });
});

describe('OrgPeopleBrowser', () => {
  it('xem theo phòng ban: số người mỗi đơn vị, thu gọn được, mục chưa có đơn vị', () => {
    const ids = new Set(['u-an', 'u-cuong', 'u-em']);
    const units = pruneUnitsToIds(index.roots, ids);
    const loose = index.unassigned.filter((person) => ids.has(person.userId));
    render(<OrgPeopleBrowser units={units} loose={loose} openAll renderPerson={(person) => <span>{person.name}</span>} />);
    expect(screen.getByText('Nguyễn Văn An')).toBeTruthy();
    expect(screen.getByText('Vũ Em')).toBeTruthy();
    expect(screen.queryByText('Trần Thị Bình')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Thu gọn Phòng Kỹ thuật' }));
    expect(screen.queryByText('Lê Cường')).toBeNull();
  });
});
