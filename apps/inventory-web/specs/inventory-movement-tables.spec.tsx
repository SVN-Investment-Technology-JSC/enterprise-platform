import React from 'react';
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Page from '../src/app/page';

// Các bảng của tab Xuất/nhập kho theo chuẩn bảng chung (DataTable): sắp xếp mọi cột,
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

describe('Lịch sử xuất nhập đã gộp vào Cần xử lý', () => {
  it('link cũ #stock/history mở hàng đợi Cần xử lý ở tab Đã xử lý, không còn bảng sổ cái', async () => {
    window.history.replaceState(null, '', '/#stock/history');
    mockFetch();
    render(<Page />);
    expect(await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Đã xử lý/ }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('table', { name: 'Sổ cái giao dịch kho' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Lịch sử xuất nhập' })).toBeNull();
  });
});
