import React from 'react';
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Page from '../src/app/page';

// Các bảng của tab Lịch sử xuất nhập và Xuất/nhập kho theo chuẩn bảng chung (DataTable): sắp xếp mọi cột,
// phân trang, chữ không cắt, căn lề; fetch giả lập trên trang Kho thật.
configure({ asyncUtilTimeout: 5000 });
jest.setTimeout(20000);

const WAREHOUSE = { id: 'w1', code: 'KHO-1', name: 'Kho chính', type: 'PHYSICAL', isActive: true };
const MATERIAL = { id: 'm1', code: 'VT-1', name: 'Dây cáp', category: 'MATERIAL', unit: 'Mét', minStock: 0, isActive: true };

/** 25 bút toán sổ cái: số thứ tự chẵn là nhập, lẻ là xuất. */
const LEDGER = Array.from({ length: 25 }, (_value, index) => ({
  id: `tx-${index + 1}`,
  transactionCode: `TXN-${String(index + 1).padStart(3, '0')}`,
  type: index % 2 === 0 ? 'IMPORT' : 'EXPORT',
  materialId: 'm1',
  warehouseId: 'w1',
  quantity: index % 2 === 0 ? index + 1 : -(index + 1),
  createdBy: 'u1',
  createdAt: `2026-11-${String(index + 1).padStart(2, '0')}T03:00:00Z`,
  note: index === 0 ? 'Nhập đầu kỳ' : undefined,
}));

const entry = (index: number) => ({
  kind: 'document',
  id: `doc-${index}`,
  code: `PX-${String(index).padStart(3, '0')}`,
  type: 'ISSUE_OTHER',
  status: 'POSTED',
  warehouseCode: 'KHO-1',
  occurredAt: `2026-11-${String(index).padStart(2, '0')}T01:00:00Z`,
  movementDate: `2026-11-${String(index).padStart(2, '0')}`,
  sourceType: 'manual',
  lineCount: 1,
  quantityTotal: 10 - index,
  materialCode: 'VT-1',
  materialName: 'Dây cáp',
  createdBy: 'u1',
});

const DOCUMENT = {
  id: 'doc-1',
  code: 'PK-0001',
  docType: 'ISSUE_OTHER',
  status: 'PENDING',
  warehouseId: 'w1',
  warehouseCode: 'KHO-1',
  documentDate: '2026-11-10',
  createdBy: 'u1',
  createdAt: '2026-11-10T01:00:00Z',
  updatedAt: '2026-11-10T01:00:00Z',
  note: 'Xuất mẫu kiểm tra',
  lines: [
    { id: 'l1', lineNo: 1, materialId: 'm1', materialCode: 'VT-1', materialName: 'Dây cáp', unit: 'Mét', quantity: 5, direction: 'OUT', unitCost: 0 },
    { id: 'l2', lineNo: 2, materialId: 'm2', materialCode: 'VT-2', materialName: 'Ống luồn', unit: 'Mét', quantity: 3, direction: 'OUT', unitCost: 0 },
  ],
};

function mockFetch(canApprove = false) {
  const calls: string[] = [];
  global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = String(url);
    calls.push(`${init?.method ?? 'GET'} ${path}`);
    let body: unknown = [];
    if (path.endsWith('/capabilities')) body = { canManage: false, canWriteTransactions: false, canApproveDocuments: canApprove };
    else if (/\/stock-documents\/[^/?]+$/.test(path)) body = DOCUMENT;
    else if (path.includes('/stock-documents')) body = { items: [DOCUMENT], total: 1, limit: 100, offset: 0 };
    else if (path.includes('/stock-movements')) {
      const offset = Number(/offset=(\d+)/.exec(path)?.[1] ?? 0);
      const rows = Array.from({ length: 20 }, (_v, i) => entry(offset + i + 1)).filter((row) => Number(row.id.slice(4)) <= 45);
      body = { rows, total: 45, limit: 20, offset, pendingCount: 0 };
    } else if (path.includes('/transactions')) body = LEDGER;
    else if (path.endsWith('/warehouses')) body = [WAREHOUSE];
    else if (path.includes('/materials')) body = [MATERIAL];
    else if (path.includes('/requisitions')) body = { items: [] };
    else if (path.endsWith('/settings')) {
      body = {
        'dashboard.cards': { value: { cardIds: [] }, version: 0 },
        'catalog.asset': { value: { types: [], statuses: [], usageStates: [] }, version: 0 },
        'catalog.unit': { value: { units: [] }, version: 0 },
      };
    }
    return { ok: true, status: 200, json: async () => body } as Response;
  }) as typeof fetch;
  return calls;
}

const originalFetch = global.fetch;
beforeAll(() => {
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
  globalThis.ResizeObserver ??= class {
    observe() {
      return undefined;
    }
    unobserve() {
      return undefined;
    }
    disconnect() {
      return undefined;
    }
  } as unknown as typeof ResizeObserver;
});
afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
});

/** Mã ở cột đầu của các dòng dữ liệu đang hiện, theo thứ tự. */
const firstColumn = (table: HTMLElement) => within(table).getAllByRole('row').slice(1).map((row) => row.querySelector('td')?.textContent ?? '');

describe('Lịch sử xuất nhập: sổ cái giao dịch', () => {
  it('dùng bảng chuẩn: mọi cột sắp xếp được, số lượng căn phải, có phân trang 20 dòng', async () => {
    window.history.replaceState(null, '', '/#stock/history');
    mockFetch();
    render(<Page />);
    const table = await screen.findByRole('table', { name: 'Sổ cái giao dịch kho' });
    await waitFor(() => expect(within(table).getAllByRole('row').length).toBe(21));
    // Cột đầu là mã giao dịch; cột thao tác không có nút sắp xếp, các cột còn lại có.
    expect(within(table).getAllByRole('columnheader')[0].textContent).toContain('Mã giao dịch');
    for (const name of ['Mã giao dịch', 'Thời gian', 'Loại', 'Vật tư', 'Kho hàng', 'Số lượng', 'ĐVT', 'Ghi chú / Tham chiếu']) {
      expect(within(table).getByRole('button', { name: `Sắp xếp theo ${name}` })).toBeTruthy();
    }
    expect(within(table).queryByRole('button', { name: 'Sắp xếp theo Thao tác' })).toBeNull();
    // Số lượng căn phải CHỈ có số (không nối đơn vị); đơn vị ở cột ĐVT riêng ngay sau.
    const quantityHeader = within(table).getByRole('columnheader', { name: /Số lượng/ });
    expect(quantityHeader.className).toContain('text-right');
    const firstRow = within(table).getAllByRole('row')[1];
    const quantityCell = firstRow.querySelectorAll('td')[5];
    expect(quantityCell.className).toContain('text-right');
    expect(quantityCell.textContent).not.toContain('Mét');
    expect(quantityCell.textContent).toMatch(/^[+−]?[\d.,]+$/);
    const unitCell = firstRow.querySelectorAll('td')[6];
    expect(unitCell.className).toContain('text-left');
    expect(unitCell.textContent).toBe('Mét');
    // Phân trang tại chỗ: 25 giao dịch, trang 1 có 20.
    expect(document.body.textContent).toContain('Hiển thị 1–20 / 25 dòng');
    fireEvent.click(screen.getByRole('button', { name: 'Trang sau' }));
    await waitFor(() => expect(within(table).getAllByRole('row').length).toBe(6));
  });

  it('bấm tiêu đề Số lượng sắp xếp tăng rồi giảm; ô tìm lọc theo mã phiếu', async () => {
    window.history.replaceState(null, '', '/#stock/history');
    mockFetch();
    render(<Page />);
    const table = await screen.findByRole('table', { name: 'Sổ cái giao dịch kho' });
    await waitFor(() => expect(within(table).getAllByRole('row').length).toBe(21));
    const sortButton = within(table).getByRole('button', { name: 'Sắp xếp theo Số lượng' });
    fireEvent.click(sortButton);
    // Tăng dần: số âm nhỏ nhất (−24) đứng đầu; giảm dần: số dương lớn nhất (+25).
    expect(firstColumn(table)[0]).toContain('TXN-024');
    fireEvent.click(sortButton);
    expect(firstColumn(table)[0]).toContain('TXN-025');
    fireEvent.change(screen.getByRole('searchbox', { name: /Tìm kiếm mã phiếu/ }), { target: { value: 'TXN-007' } });
    await waitFor(() => expect(within(table).getAllByRole('row').length).toBe(2));
    expect(firstColumn(table)[0]).toContain('TXN-007');
  });

  it('bấm Chi tiết hoặc cả dòng mở ngăn kéo chi tiết giao dịch', async () => {
    window.history.replaceState(null, '', '/#stock/history');
    mockFetch();
    render(<Page />);
    const table = await screen.findByRole('table', { name: 'Sổ cái giao dịch kho' });
    await waitFor(() => expect(within(table).getAllByRole('row').length).toBe(21));
    fireEvent.click(within(table).getByRole('button', { name: 'Xem chi tiết TXN-001' }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });
});

describe('Xuất/nhập kho: danh sách gộp phân trang ở máy chủ', () => {
  it('bấm trang sau gọi lại máy chủ với offset mới; tiêu đề cột sắp xếp trong trang hiện tại và ghi rõ ở chân bảng', async () => {
    window.history.replaceState(null, '', '/#documents');
    const calls = mockFetch();
    render(<Page />);
    const table = await screen.findByRole('table', { name: 'Danh sách xuất/nhập kho' });
    await waitFor(() => expect(within(table).getAllByRole('row').length).toBe(21));
    expect(screen.getByText('Sắp xếp trong trang hiện tại')).toBeTruthy();
    expect(document.body.textContent).toContain('Hiển thị 1–20 / 45 dòng');
    expect(calls.some((call) => call.includes('limit=20') && call.includes('offset=0'))).toBe(true);

    // Sắp xếp giảm dần theo Số chứng từ: PX-020 lên đầu (chỉ trong 20 dòng của trang).
    const sortCode = within(table).getByRole('button', { name: 'Sắp xếp theo Số chứng từ' });
    fireEvent.click(sortCode);
    fireEvent.click(sortCode);
    expect(firstColumn(table)[0]).toContain('PX-020');

    fireEvent.click(screen.getByRole('button', { name: 'Trang sau' }));
    await waitFor(() => expect(calls.some((call) => call.includes('offset=20'))).toBe(true));
    await waitFor(() => expect(document.body.textContent).toContain('Hiển thị 21–40 / 45 dòng'));
  });

  it('ô tìm không kéo về trang 1 khi từ khoá thật sự không đổi (chỉ thêm khoảng trắng)', async () => {
    window.history.replaceState(null, '', '/#documents');
    mockFetch();
    render(<Page />);
    const table = await screen.findByRole('table', { name: 'Danh sách xuất/nhập kho' });
    await waitFor(() => expect(within(table).getAllByRole('row').length).toBe(21));
    fireEvent.click(screen.getByRole('button', { name: 'Trang sau' }));
    await waitFor(() => expect(document.body.textContent).toContain('Hiển thị 21–40 / 45 dòng'));
    // Chỉ gõ khoảng trắng: bỏ khoảng trắng thì từ khoá vẫn rỗng như cũ, phải ở nguyên trang 2.
    fireEvent.change(screen.getByRole('searchbox', { name: 'Tìm kiếm' }), { target: { value: '   ' } });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(document.body.textContent).toContain('Hiển thị 21–40 / 45 dòng');
  });

  it('số lượng căn phải chỉ có số, đơn vị ở cột ĐVT riêng; mã chứng từ là cột đầu', async () => {
    window.history.replaceState(null, '', '/#documents');
    mockFetch();
    render(<Page />);
    const table = await screen.findByRole('table', { name: 'Danh sách xuất/nhập kho' });
    await waitFor(() => expect(within(table).getAllByRole('row').length).toBe(21));
    expect(within(table).getAllByRole('columnheader')[0].textContent).toContain('Số chứng từ');
    const quantityCell = within(table).getAllByRole('row')[1].querySelectorAll('td')[6];
    expect(quantityCell.className).toContain('text-right');
    expect(quantityCell.textContent).toContain('−');
    expect(quantityCell.textContent).not.toContain('Mét');
    expect(within(table).getByRole('columnheader', { name: /ĐVT/ })).toBeTruthy();
    const unitCell = within(table).getAllByRole('row')[1].querySelectorAll('td')[7];
    expect(unitCell.textContent).toBe('Mét');
  });
});

describe('Xuất/nhập kho: chứng từ chờ duyệt và chi tiết chứng từ', () => {
  it('bảng chờ duyệt theo chuẩn: mã chứng từ ở cột đầu, số lượng cộng các dòng căn phải chỉ có số rồi cột ĐVT, nút Duyệt ở cột thao tác', async () => {
    window.history.replaceState(null, '', '/#approvals');
    mockFetch(true);
    render(<Page />);
    const table = await screen.findByRole('table', { name: 'Chứng từ chờ duyệt' });
    await waitFor(() => expect(within(table).getAllByRole('row').length).toBe(2));
    const heads = within(table).getAllByRole('columnheader').map((th) => th.textContent);
    expect(heads[0]).toContain('Số chứng từ');
    expect(heads[heads.length - 1]).toContain('Thao tác');
    expect(within(table).queryByRole('button', { name: 'Sắp xếp theo Thao tác' })).toBeNull();
    const cells = within(table).getAllByRole('row')[1].querySelectorAll('td');
    expect(cells[0].textContent).toBe('PK-0001');
    // Hai dòng 5 + 3 Mét, xuất nên dấu trừ.
    expect(cells[5].className).toContain('text-right');
    expect(cells[5].textContent).toContain('8');
    expect(cells[5].textContent).not.toContain('Mét');
    expect(cells[6].textContent).toBe('Mét');
    expect(within(cells[8] as HTMLElement).getByRole('button', { name: 'Duyệt' })).toBeTruthy();
  });

  it('ngăn kéo chi tiết: bảng dòng hàng chỉ xem sắp xếp được, số lượng căn phải, không phân trang', async () => {
    window.history.replaceState(null, '', '/#approvals');
    mockFetch(true);
    render(<Page />);
    const list = await screen.findByRole('table', { name: 'Chứng từ chờ duyệt' });
    await waitFor(() => expect(within(list).getAllByRole('row').length).toBe(2));
    fireEvent.click(within(list).getByText('PK-0001'));
    const drawer = await screen.findByRole('dialog');
    const lines = await within(drawer).findByRole('table', { name: 'Dòng hàng của chứng từ' });
    expect(within(lines).getAllByRole('row').length).toBe(3);
    expect(within(drawer).queryByRole('navigation', { name: 'Phân trang' })).toBeNull();
    expect(within(lines).getByRole('columnheader', { name: /Số lượng/ }).className).toContain('text-right');
    const sortQuantity = within(lines).getByRole('button', { name: 'Sắp xếp theo Số lượng' });
    fireEvent.click(sortQuantity);
    expect(within(lines).getAllByRole('row')[1].textContent).toContain('VT-2');
    fireEvent.click(sortQuantity);
    expect(within(lines).getAllByRole('row')[1].textContent).toContain('VT-1');
  });
});
