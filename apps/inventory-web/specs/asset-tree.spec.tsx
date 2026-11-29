import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { Asset, InstalledMaterial } from '@enterprise-platform/contracts-inventory';
// Chưa xuất ra từ gói; import thẳng tệp nguồn (cùng cách với spec Báo cáo kho).
// eslint-disable-next-line @nx/enforce-module-boundaries
import { AssetTree } from '../../../packages/features/inventory/src/lib/components/asset-tree';
// eslint-disable-next-line @nx/enforce-module-boundaries
import { assetSubtree } from '../../../packages/features/inventory/src/lib/components/asset-structure-panel';

// Cây tài sản: dùng TreeView chung (ui/tree), cùng thang chữ/màu với các màn danh sách của Kho.
function asset(id: string, name: string, patch: Partial<Asset> = {}): Asset {
  return {
    id,
    code: id.toUpperCase(),
    name,
    type: 'EQUIPMENT',
    status: 'OPERATING',
    criticality: 'MEDIUM',
    taskTemplate: [],
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-01T00:00:00Z',
    ...patch,
  };
}

const PLANT = asset('plant', 'Nhà máy điện mặt trời Savina 1', { type: 'PLANT' });
const SCADA = asset('scada', 'Hệ thống giám sát SCADA', { type: 'SYSTEM', parentId: 'plant' });
const SWITCH = asset('switch', 'Switch công nghiệp tủ SCADA', { type: 'COMPONENT', parentId: 'scada', status: 'STOPPED', criticality: 'CRITICAL' });
const INV = asset('inv', 'Hệ thống biến tần', { type: 'SYSTEM', parentId: 'plant' });
const INV1 = asset('inv1', 'Biến tần Fimer PVS-100 số 1', { parentId: 'inv' });
const ASSETS = [PLANT, SCADA, SWITCH, INV, INV1];

const INSTALLED: InstalledMaterial[] = [
  { unitId: 'inv1', unitCode: 'INV1', materialCode: 'BT-100', materialName: 'Biến tần', quantity: 2, unit: 'Bộ' },
];

function renderTree(props: Partial<React.ComponentProps<typeof AssetTree>> = {}) {
  const handlers = {
    onSelect: jest.fn(),
    onInstall: jest.fn(),
    onReturn: jest.fn(),
    onAddAsset: jest.fn(),
    onMove: jest.fn(),
  };
  const view = render(
    <div>
      <AssetTree assets={ASSETS} installed={INSTALLED} {...handlers} {...props} />
    </div>,
  );
  return { ...view, ...handlers };
}

// Mã không hiện sẵn trong cây: tìm dòng theo tooltip "Tên · MÃ".
const rowOf = (code: string) => screen.getByTitle(new RegExp(` · ${code}$`)) as HTMLElement;

describe('AssetTree (cây tài sản)', () => {
  afterEach(cleanup);

  it('hiện cây theo cấp, mã chữ mono, tên đủ chữ không cắt, số lượng con là nhãn nhỏ', () => {
    const { container } = renderTree();
    expect(screen.getByRole('tree', { name: 'Cây cấu trúc thiết bị' })).toBeTruthy();
    expect(rowOf('PLANT').getAttribute('aria-level')).toBe('1');
    expect(rowOf('SCADA').getAttribute('aria-level')).toBe('2');
    expect(rowOf('SWITCH').getAttribute('aria-level')).toBe('3');
    expect(rowOf('SWITCH').querySelectorAll('[data-slot="tree-indent"]')).toHaveLength(2);
    expect(within(rowOf('PLANT')).getByLabelText('2 nút con')).toBeTruthy();
    // Mã không hiện sẵn trong cây, chỉ ở tooltip.
    expect(screen.queryByText('PLANT')).toBeNull();
    expect(rowOf('PLANT').getAttribute('title')).toContain('PLANT');
    expect(container.innerHTML).not.toMatch(/truncate|line-clamp|text-ellipsis|text-\[\d+px\]/);
    expect(screen.getByText('5 vị trí / thiết bị')).toBeTruthy();
  });

  it('cây gọn: không có biểu tượng loại nút, không có nhãn tình trạng / trọng yếu (đã có ở phần chi tiết)', () => {
    renderTree();
    const stopped = within(rowOf('SWITCH'));
    expect(stopped.queryByText('Đang dừng')).toBeNull();
    expect(stopped.queryByText('Trọng yếu')).toBeNull();
    expect(within(rowOf('PLANT')).queryByText('Đang vận hành')).toBeNull();
    expect(rowOf('SWITCH').querySelector('svg.lucide-cog')).toBeNull();
  });

  it('nút cha chữ lớn và đậm hơn nút lá', () => {
    renderTree();
    const parent = within(rowOf('SCADA')).getByText('Hệ thống giám sát SCADA');
    expect(parent.className).toContain('text-base');
    expect(parent.className).toContain('font-semibold');
    const leaf = within(rowOf('SWITCH')).getByText(/Switch/);
    expect(leaf.className).toContain('text-sm');
    expect(leaf.className).not.toContain('font-semibold');
  });

  it('chọn nút: gọi onSelect, dòng đang chọn có nền xanh nhạt và viền trái xanh', () => {
    const { onSelect } = renderTree({ selectedId: 'scada' });
    expect(rowOf('SCADA').getAttribute('aria-selected')).toBe('true');
    expect(rowOf('SCADA').className).toContain('border-blue-600');
    fireEvent.click(rowOf('INV1'));
    expect(onSelect).toHaveBeenCalledWith('inv1');
  });

  it('thu/mở một nhánh và thu/mở toàn bộ cây', () => {
    renderTree();
    fireEvent.click(within(rowOf('SCADA')).getByRole('button', { name: /Thu gọn Hệ thống giám sát SCADA/ }));
    expect(screen.queryByTitle(/ · SWITCH$/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Thu gọn toàn bộ cây' }));
    expect(screen.queryByTitle(/ · SCADA$/)).toBeNull();
    expect(rowOf('PLANT')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Mở rộng toàn bộ cây' }));
    expect(rowOf('SWITCH')).toBeTruthy();
  });

  it('tìm trong cây: tự mở đường tới kết quả kể cả nhánh đang thu, tô sáng đoạn khớp', () => {
    const { container } = renderTree();
    fireEvent.click(screen.getByRole('button', { name: 'Thu gọn toàn bộ cây' }));
    expect(screen.queryByText('SWITCH')).toBeNull();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Tìm thiết bị trong cây' }), { target: { value: 'switch' } });
    // Tổ tiên (nhà máy, hệ thống) được giữ lại để thấy đường tới kết quả.
    expect(rowOf('PLANT')).toBeTruthy();
    expect(rowOf('SCADA')).toBeTruthy();
    expect(rowOf('SWITCH')).toBeTruthy();
    expect(screen.queryByText('INV1')).toBeNull();
    expect(Array.from(container.querySelectorAll('mark')).map((mark) => mark.textContent?.toLowerCase())).toContain('switch');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Tìm thiết bị trong cây' }), { target: { value: 'không có thật' } });
    expect(screen.getByText('Không có tài sản khớp tìm kiếm.')).toBeTruthy();
  });

  it('bàn phím: mũi tên xuống đổi dòng, Enter chọn', () => {
    const { onSelect } = renderTree();
    act(() => rowOf('PLANT').focus());
    fireEvent.keyDown(rowOf('PLANT'), { key: 'ArrowDown' });
    // Anh em xếp theo mã: INV đứng trước SCADA.
    expect(document.activeElement).toBe(rowOf('INV'));
    fireEvent.keyDown(rowOf('INV'), { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledWith('inv');
  });

  it('nút thao tác trên nút cây có aria-label; lắp vật tư và gỡ không làm đổi dòng đang chọn', () => {
    const { onInstall, onSelect } = renderTree();
    fireEvent.click(screen.getByRole('button', { name: 'Lắp vật tư vào Hệ thống giám sát SCADA' }));
    expect(onInstall).toHaveBeenCalledWith(SCADA);
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Gỡ Hệ thống giám sát SCADA khỏi cây' })).toBeTruthy();
    // Vật tư đã lắp thì nút gỡ thành "Tháo" (cần onUninstall).
    expect(screen.queryByRole('button', { name: 'Tháo Biến tần Fimer PVS-100 số 1' })).toBeNull();
  });

  it('nút Thêm ở thanh trên gọi onAddAsset; không có quyền thì không hiện', () => {
    const { onAddAsset } = renderTree();
    fireEvent.click(screen.getByRole('button', { name: 'Thêm thiết bị gốc' }));
    expect(onAddAsset).toHaveBeenCalledWith(undefined);
    cleanup();
    renderTree({ onAddAsset: undefined, onInstall: undefined, onReturn: undefined });
    expect(screen.queryByRole('button', { name: 'Thêm thiết bị gốc' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Lắp vật tư vào|Gỡ .* khỏi cây/ })).toBeNull();
  });

  it('công tắc Cây / Dạng bảng: "Dạng bảng" mở hộp thoại Danh mục thiết bị', () => {
    renderTree();
    expect(screen.getByRole('button', { name: 'Cây' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Dạng bảng' }));
    expect(screen.getByRole('dialog', { name: 'Danh mục Thiết bị (Bảng liệt kê đồng cấp)' })).toBeTruthy();
  });

  it('kéo thả: chỉ khi có quyền chuyển (onMove)', () => {
    renderTree({ onMove: undefined });
    expect(rowOf('INV1').getAttribute('draggable')).not.toBe('true');
    cleanup();
    renderTree();
    expect(rowOf('INV1').getAttribute('draggable')).toBe('true');
  });
});

describe('assetSubtree (cấu trúc của một thiết bị)', () => {
  it('gồm chính nó và mọi con cháu, bỏ qua nhánh khác', () => {
    expect(assetSubtree(SCADA, ASSETS).map((item) => item.id)).toEqual(['scada', 'switch']);
    expect(assetSubtree(PLANT, ASSETS)).toHaveLength(5);
    expect(assetSubtree(SWITCH, ASSETS)).toEqual([SWITCH]);
  });

  it('không lặp vô hạn khi dữ liệu có vòng', () => {
    const a = asset('a', 'A', { parentId: 'b' });
    const b = asset('b', 'B', { parentId: 'a' });
    expect(assetSubtree(a, [a, b]).map((item) => item.id)).toEqual(['a', 'b']);
  });
});
