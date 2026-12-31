import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Asset, InstalledMaterial } from '@enterprise-platform/contracts-inventory';
import {
  AssetDetail,
  InventoryPermissionsContext,
  assetLocationChain,
} from '@enterprise-platform/feature-inventory';

// Cây tài sản (ISS-UI-003): không hiện thông số, vị trí, lịch sử, chỉ số hay mã QR bịa.
const mockUpdateAsset = jest.fn();
const mockLoadHistory = jest.fn();

jest.mock('../../../packages/features/inventory/src/lib/inventory-api', () => ({
  updateAsset: (...args: unknown[]) => mockUpdateAsset(...args),
  loadMaintenanceHistoryForAsset: (...args: unknown[]) => mockLoadHistory(...args),
  createMaintenanceIncidentForAsset: jest.fn(),
  loadAssetDocuments: jest.fn(async () => []),
  loadAssetSpareParts: jest.fn(async () => []),
}));

const FABRICATED = [
  'Siemens',
  'SKF',
  'SN-2024-8892',
  '-20°C ~ +85°C',
  '100 Bar',
  'Factory (Plant 1)',
  'Khu vực Turbine T1',
  'QR-AMM-',
  'WO-2026-0412',
  'Nguyễn Văn A',
  '99.8%',
  '2.4 giờ',
  'Cấp 1 — Bảo dưỡng hàng tháng',
];

function asset(patch: Partial<Asset> = {}): Asset {
  return {
    id: 'a-22323',
    code: '22323',
    name: 'Máy bơm 22323',
    type: 'EQUIPMENT',
    status: 'OPERATING',
    criticality: 'MEDIUM',
    taskTemplate: [],
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-01T00:00:00Z',
    ...patch,
  };
}

function renderDetail(props: {
  asset: Asset;
  assets?: Asset[];
  canManage?: boolean;
  canWriteAssets?: boolean;
  installed?: InstalledMaterial[];
  onHandByCode?: ReadonlyMap<string, number>;
  onSelectAsset?: (id: string) => void;
}) {
  const onSaved = jest.fn();
  const view = render(
    <InventoryPermissionsContext.Provider
      value={{
        canManage: props.canManage ?? true,
        canWriteAssets: props.canWriteAssets,
        canWriteTransactions: false,
        canWriteQuality: false,
        canApproveDocuments: false,
        canCreateStocktake: false,
        canApproveStocktake: false,
      }}
    >
      <AssetDetail
        asset={props.asset}
        assets={props.assets}
        installed={props.installed}
        onHandByCode={props.onHandByCode}
        onSelectAsset={props.onSelectAsset}
        onSaved={onSaved}
      />
    </InventoryPermissionsContext.Provider>,
  );
  return { ...view, onSaved };
}

function expectNoFabricated(container: HTMLElement) {
  const text = container.textContent ?? '';
  for (const value of FABRICATED) expect(text).not.toContain(value);
}

describe('AssetDetail', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockLoadHistory.mockResolvedValue(undefined);
    mockUpdateAsset.mockResolvedValue(undefined);
  });

  afterEach(cleanup);

  it('người chỉ có quyền khai thiết bị sửa được thông số, đầu việc nhưng không chọn được Đã thanh lý', () => {
    renderDetail({ asset: asset(), canManage: false, canWriteAssets: true });
    expect(screen.getByRole('button', { name: 'Khai báo' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Chỉnh sửa' }));
    expect(screen.queryByText(/thanh lý/i)).toBeNull();
    cleanup();
    renderDetail({ asset: asset(), canManage: false, canWriteAssets: false });
    expect(screen.queryByRole('button', { name: 'Chỉnh sửa' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Khai báo' })).toBeNull();
  });

  it('tài sản chưa có thông số: báo "Chưa nhập thông số kỹ thuật", nút "Khai báo", không có dữ liệu bịa', async () => {
    const { container } = renderDetail({ asset: asset() });
    await waitFor(() => expect(mockLoadHistory).toHaveBeenCalledWith('22323'));
    expect(screen.getByText('Chưa nhập thông số kỹ thuật')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Khai báo' })).toBeTruthy();
    expect(screen.getByText('Chưa có vị trí')).toBeTruthy();
    expect(screen.getByText('Chưa có mã QR')).toBeTruthy();
    // Hãng, serial, năm sản xuất thiếu thì "—".
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(3);
    expectNoFabricated(container);
  });

  it('mở form khai báo trên tài sản rỗng rồi lưu ngay: gửi specs rỗng, không có giá trị bịa', async () => {
    renderDetail({ asset: asset() });
    fireEvent.click(screen.getByRole('button', { name: 'Khai báo' }));
    // Form mở với giá trị thật: không có dòng nào.
    expect(screen.queryAllByPlaceholderText('VD: Điện áp định mức, Công suất…')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thông số' }));
    await waitFor(() => expect(mockUpdateAsset).toHaveBeenCalledTimes(1));
    expect(mockUpdateAsset).toHaveBeenCalledWith('22323', { specs: {} });
  });

  it('form sửa nạp đúng thông số thật đã khai báo', async () => {
    renderDetail({ asset: asset({ specs: { 'Công suất': '15 kW', 'Điện áp': '380 V' } }) });
    expect(screen.getByText('15 kW')).toBeTruthy();
    expect(screen.queryByText('Chưa nhập thông số kỹ thuật')).toBeNull();
    const section = screen.getByText('Thông số kỹ thuật & Đặc tính danh định').closest('section') as HTMLElement;
    fireEvent.click(within(section).getByRole('button', { name: 'Chỉnh sửa' }));
    const keys = within(section)
      .getAllByPlaceholderText('VD: Điện áp định mức, Công suất…')
      .map((input) => (input as HTMLInputElement).value);
    expect(keys).toEqual(['Công suất', 'Điện áp']);
    fireEvent.click(within(section).getByRole('button', { name: 'Lưu thông số' }));
    await waitFor(() =>
      expect(mockUpdateAsset).toHaveBeenCalledWith('22323', { specs: { 'Công suất': '15 kW', 'Điện áp': '380 V' } }),
    );
  });

  it('hiện hãng, serial, năm sản xuất, mã QR và vị trí theo chuỗi tài sản cha', async () => {
    const root = asset({ id: 'a-root', code: 'TRAM-1', name: 'Trạm biến áp Savina' });
    const parent = asset({ id: 'a-parent', code: 'MBA-1', name: 'Máy biến áp T1', parentId: 'a-root' });
    const child = asset({
      parentId: 'a-parent',
      manufacturer: 'ABB',
      serialNumber: 'SR-778',
      manufactureYear: 2019,
      qrCode: 'QR-THAT-001',
    });
    const { container } = renderDetail({ asset: child, assets: [root, parent, child] });
    await waitFor(() => expect(mockLoadHistory).toHaveBeenCalled());
    expect(screen.getByTestId('asset-location').textContent).toBe('Trạm biến áp Savina › Máy biến áp T1');
    expect(screen.getByText('ABB')).toBeTruthy();
    expect(screen.getAllByText('SR-778').length).toBeGreaterThan(0);
    expect(screen.getByText('2019')).toBeTruthy();
    expect(screen.getByText('Mã quét: QR-THAT-001')).toBeTruthy();
    expectNoFabricated(container);
  });

  it('tab lịch sử và kế hoạch bảo trì: trạng thái rỗng, MTTR và độ sẵn sàng là "—"', async () => {
    const { container } = renderDetail({ asset: asset({ code: 'AST-001' }) });
    await waitFor(() => expect(mockLoadHistory).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('tab', { name: /Lịch sử vận hành/ }));
    expect(screen.getByText('Chưa có nhật ký vận hành nào.')).toBeTruthy();
    const availability = screen.getByText('Tỷ lệ sẵn sàng').closest('div')?.parentElement;
    expect(availability?.textContent).toContain('—');
    const mttr = screen.getByText('Chỉ số MTTR').closest('div')?.parentElement;
    expect(mttr?.textContent).toContain('—');
    expectNoFabricated(container);

    fireEvent.click(screen.getByRole('tab', { name: /Kế hoạch bảo trì/ }));
    expect(screen.getByText('Chưa có kế hoạch bảo dưỡng định kỳ nào cho thiết bị này.')).toBeTruthy();
    expectNoFabricated(container);
  });

  it('kế hoạch bảo trì lấy từ lệnh bảo dưỡng định kỳ thật của module Bảo trì', async () => {
    mockLoadHistory.mockResolvedValue({
      items: [
        {
          id: 'occ-1',
          kind: 'preventive',
          code: 'BT-0001',
          title: 'Bảo dưỡng quý IV',
          status: 'planned',
          priority: 'Normal',
          dueAt: '2026-12-01T00:00:00Z',
        },
      ],
      stats: { total: 1, completed: 0, onTimeRate: 0 },
    });
    renderDetail({ asset: asset() });
    await waitFor(() => expect(mockLoadHistory).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('tab', { name: /Kế hoạch bảo trì/ }));
    expect(await screen.findByText('Bảo dưỡng quý IV')).toBeTruthy();
    expect(screen.getByText('Đã lên lịch')).toBeTruthy();
  });

  it('đầu chi tiết: tên, mã mono, nhãn tình trạng và cấp trọng yếu, vị trí; không cắt chữ, không cỡ chữ lẻ', async () => {
    const root = asset({ id: 'a-root', code: 'TRAM-1', name: 'Trạm biến áp Savina', type: 'PLANT' });
    const child = asset({ parentId: 'a-root', status: 'MAINTENANCE', criticality: 'CRITICAL' });
    const { container } = renderDetail({ asset: child, assets: [root, child] });
    await waitFor(() => expect(mockLoadHistory).toHaveBeenCalled());
    expect(screen.getByRole('heading', { name: 'Máy bơm 22323' })).toBeTruthy();
    const code = screen.getByText('22323', { selector: 'span.font-mono' });
    expect(code.className).not.toMatch(/\bbg-/);
    expect(screen.getByText('Đang bảo trì')).toBeTruthy();
    expect(screen.getByText('Trọng yếu')).toBeTruthy();
    expect(screen.getByTestId('asset-location').textContent).toBe('Trạm biến áp Savina');
    expect(container.innerHTML).not.toMatch(/truncate|line-clamp|text-ellipsis|text-\[\d+px\]/);
  });

  it('các tab con theo thứ tự thống nhất và chỉ một tab đang chọn', async () => {
    renderDetail({ asset: asset() });
    await waitFor(() => expect(mockLoadHistory).toHaveBeenCalled());
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      'Thông số',
      'Cấu trúc',
      'Phụ tùng (BOM)',
      'Tài liệu',
      'Lịch sử vận hành',
      'Kế hoạch bảo trì',
    ]);
    expect(tabs.filter((tab) => tab.getAttribute('aria-selected') === 'true')).toHaveLength(1);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    fireEvent.click(tabs[1]);
    expect(tabs[1].getAttribute('aria-selected')).toBe('true');
    expect(tabs[0].getAttribute('aria-selected')).toBe('false');
  });

  it('tab Cấu trúc: cây phần tử bên dưới, số lượng lắp, ĐVT và tồn kho ở các cột riêng', async () => {
    const root = asset({ id: 'a-root', code: 'TRAM-1', name: 'Trạm biến áp Savina' });
    const sys = asset({ id: 'a-sys', code: 'HT-1', name: 'Hệ thống tự dùng', parentId: 'a-root' });
    const cable = asset({ id: 'a-cable', code: 'CAP-01', name: 'Cáp trung thế 24kV', type: 'COMPONENT', parentId: 'a-sys' });
    const installed: InstalledMaterial[] = [
      { unitId: 'a-cable', unitCode: 'CAP-01', materialCode: 'CAP-TT-01', materialName: 'Cáp trung thế', quantity: 120, unit: 'Mét' },
    ];
    const onSelectAsset = jest.fn();
    renderDetail({ asset: root, assets: [root, sys, cable], installed, onHandByCode: new Map([['CAP-TT-01', 3000]]), onSelectAsset });
    await waitFor(() => expect(mockLoadHistory).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('tab', { name: 'Cấu trúc' }));
    const tree = screen.getByRole('tree', { name: 'Cấu trúc của Trạm biến áp Savina' });
    expect(within(tree).getAllByRole('treeitem')).toHaveLength(3);
    // Tiêu đề cột: số lượng, ĐVT, tồn kho là ba cột tách biệt.
    for (const header of ['Số lượng lắp', 'ĐVT', 'Tồn kho']) expect(screen.getByText(header)).toBeTruthy();
    const row = within(tree).getByTitle(/ · CAP-01$/) as HTMLElement;
    const quantity = within(row).getByText('120');
    expect(quantity.className).toContain('text-right');
    expect(within(row).getByText('Mét')).not.toBe(quantity);
    expect(row.textContent).not.toContain('120 Mét');
    expect(within(row).getByText('3.000')).toBeTruthy();
    // Bấm dòng của phần tử khác thì chuyển sang xem phần tử đó.
    fireEvent.click(row);
    expect(onSelectAsset).toHaveBeenCalledWith('a-cable');
  });

  it('tab Cấu trúc của thiết bị không có phần tử con: báo trống', async () => {
    renderDetail({ asset: asset() });
    await waitFor(() => expect(mockLoadHistory).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('tab', { name: 'Cấu trúc' }));
    expect(screen.getByText('Thiết bị này chưa có phần tử, vật tư hay phụ tùng bên dưới.')).toBeTruthy();
  });

  it('assetLocationChain dừng khi gặp vòng lặp hoặc cha không có trong danh sách', () => {
    const a = asset({ id: 'a', name: 'A', parentId: 'b' });
    const b = asset({ id: 'b', name: 'B', parentId: 'a' });
    expect(assetLocationChain(a, [a, b])).toEqual(['B']);
    expect(assetLocationChain(asset({ id: 'x', parentId: 'missing' }), [])).toEqual([]);
  });
});
