import React from 'react';
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import Page from '../src/app/page';
import {
  movementHashTarget,
  movementMaterialLabel,
  movementOutcomeMessage,
  movementTypeLabel,
  movementWarehouseLabel,
  sourceTypeLabel,
} from '@enterprise-platform/feature-inventory';

// Trang Kho dựng cả khung + bảng trong jsdom: trên CI chạy song song nhiều task, 1 giây chờ mặc định không đủ.
configure({ asyncUtilTimeout: 5000 });
jest.setTimeout(20000);

// Tab "Xuất/nhập kho" trên trang Kho thật, fetch giả lập: danh sách gộp do server
// trả, link cũ chuyển hướng, ẩn hiện nút theo quyền.
const DOCUMENT_ROW = {
  kind: 'document',
  id: 'doc-1',
  code: 'PK-0001',
  type: 'ISSUE_OTHER',
  status: 'PENDING',
  warehouseCode: 'QA-KHO-HN',
  occurredAt: '2026-10-27T01:00:00Z',
  movementDate: '2026-10-27',
  sourceType: 'stocktake',
  lineCount: 2,
  quantityTotal: 5,
  materialCode: 'QA-KHO-MUC',
  materialName: 'QA Mực in',
  createdBy: 'u-tk',
};

const LEGACY_ROW = {
  kind: 'legacy',
  id: 'tx-1',
  code: 'OLD-0001',
  type: 'IMPORT',
  status: 'POSTED',
  warehouseCode: 'QA-KHO-HN',
  occurredAt: '2020-01-10T03:00:00Z',
  movementDate: '2020-01-10',
  sourceType: 'manual',
  lineCount: 1,
  quantityTotal: 25,
  materialCode: 'QA-KHO-MUC',
  materialName: 'QA Mực in',
  createdBy: 'u-cu',
  note: 'Nhập tồn đầu kỳ',
};

const DOCUMENT = {
  id: 'doc-1',
  code: 'PK-0001',
  docType: 'ISSUE_OTHER',
  status: 'PENDING',
  warehouseId: 'w1',
  warehouseCode: 'QA-KHO-HN',
  sourceType: 'stocktake',
  documentDate: '2026-10-27',
  createdBy: 'u-tk',
  createdAt: '2026-10-27T01:00:00Z',
  updatedAt: '2026-10-27T01:00:00Z',
  lines: [
    {
      id: 'l1',
      lineNo: 1,
      materialId: 'm1',
      materialCode: 'QA-KHO-MUC',
      materialName: 'QA Mực in',
      quantity: 5,
      direction: 'OUT',
      unitCost: 0,
    },
  ],
};

function mockFetch(capabilities: Record<string, boolean>, movementsFail = false, withMaterial = false) {
  const calls: string[] = [];
  global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = String(url);
    calls.push(`${init?.method ?? 'GET'} ${path}`);
    if (path.includes('/stock-movements') && movementsFail) {
      return { ok: false, status: 500, json: async () => ({ message: 'Máy chủ đang bận.' }) } as Response;
    }
    const body = path.endsWith('/capabilities')
      ? capabilities
      : path.includes('/stock-movements')
        ? { rows: [DOCUMENT_ROW, LEGACY_ROW], total: 2, limit: 20, offset: 0, pendingCount: 3 }
        : /\/stock-documents\/[^/?]+$/.test(path)
          ? DOCUMENT
          : path.includes('/stock-documents')
            ? { items: [DOCUMENT], total: 1, limit: 100, offset: 0 }
            : withMaterial && path.includes('/materials?all=true')
              ? [{ id: 'm1', code: 'QA-KHO-MUC', name: 'QA Mực in', unit: 'Hộp', category: 'CONSUMABLE', kind: 'STOCK', minStock: 10, maxStock: 0, isSerialized: false, isActive: true }]
              : withMaterial && path.includes('/stock-levels')
                ? {
                    rows: [{ materialId: 'm1', code: 'QA-KHO-MUC', name: 'QA Mực in', unit: 'Hộp', onHand: 2, reserved: 0, blocked: 0, available: 2, minStock: 10, maxStock: 0, shortage: 8, suggestedOrder: 8, status: 'BELOW_MIN' }],
                    total: 1,
                    summary: { OK: 0, NEAR_MIN: 0, BELOW_MIN: 1, OUT: 0, NO_NORM: 0 },
                    limit: 20,
                    offset: 0,
                    asOf: '2026-12-05T00:00:00Z',
                  }
            : path.endsWith('/warehouses')
              ? [{ id: 'w1', code: 'QA-KHO-HN', name: 'Kho chính', type: 'PHYSICAL', isActive: true }]
              : path.includes('/procedure/')
                ? { instances: [], definitions: [] }
                : path.endsWith('/settings')
                  ? {
                      'dashboard.cards': { value: { cardIds: [] }, version: 0 },
                      'catalog.asset': { value: { types: [], statuses: [], usageStates: [] }, version: 0 },
                      'catalog.unit': { value: { units: [] }, version: 0 },
                    }
                  : [];
    return { ok: true, status: 200, json: async () => body } as Response;
  }) as typeof fetch;
  return calls;
}

describe('stock-movement.model', () => {
  it('lời báo nhập xuất nhanh: chứng từ chờ duyệt báo "Đã gửi duyệt", không báo đã ghi sổ (ISS-BE-006)', () => {
    expect(movementOutcomeMessage('Đã nhập kho 0 mặt hàng', [], ['PN-1', 'PN-2'])).toBe(
      'Đã gửi duyệt 2 chứng từ [PN-1, PN-2]; tồn kho chỉ thay đổi sau khi người duyệt duyệt và ghi sổ.',
    );
    expect(movementOutcomeMessage('Đã nhập kho 1 mặt hàng', ['TX-1'], [])).toBe(
      'Đã nhập kho 1 mặt hàng — chứng từ [TX-1].',
    );
    expect(movementOutcomeMessage('Đã xuất kho 1 mặt hàng', ['TX-1'], ['PX-1'])).toContain('. Đã gửi duyệt 1 chứng từ [PX-1]');
  });

  it('phân giải hash mới và hash của ba màn cũ', () => {
    expect(movementHashTarget('#stock/movements')).toEqual({ view: 'all', documentKey: undefined });
    expect(movementHashTarget('#stock/movements/PK-0001')).toEqual({ view: 'all', documentKey: 'PK-0001' });
    expect(movementHashTarget('#documents')).toEqual({ view: 'all', documentKey: undefined });
    expect(movementHashTarget('#vouchers/doc%2D1')).toEqual({ view: 'all', documentKey: 'doc-1' });
    expect(movementHashTarget('#approvals')).toEqual({ view: 'pending' });
    expect(movementHashTarget('#issue-requests')).toEqual({ view: 'requests' });
  });

  it('hash không thuộc tab thì không chuyển hướng', () => {
    expect(movementHashTarget('')).toBeUndefined();
    expect(movementHashTarget('#stock')).toBeUndefined();
    expect(movementHashTarget('#stock/VT-1')).toBeUndefined();
    expect(movementHashTarget('#assets/A-1')).toBeUndefined();
  });

  it('nhãn nguồn phát sinh: trống là Thủ công, mã lạ hiện nguyên văn', () => {
    expect(sourceTypeLabel(undefined)).toBe('Thủ công');
    expect(sourceTypeLabel('manual')).toBe('Thủ công');
    expect(sourceTypeLabel('crm_sales_order')).toBe('Đơn bán');
    expect(sourceTypeLabel('STOCKTAKE')).toBe('Kiểm kê');
    expect(sourceTypeLabel('asset')).toBe('Thiết bị vận hành');
    expect(sourceTypeLabel('procedure')).toBe('Quy trình');
    expect(sourceTypeLabel('nguon_moi')).toBe('nguon_moi');
  });

  it('nhãn loại, kho và mặt hàng của một dòng', () => {
    expect(movementTypeLabel({ kind: 'document', type: 'TRANSFER' })).toBe('Điều chuyển kho');
    expect(movementTypeLabel({ kind: 'legacy', type: 'IMPORT' })).toBe('Nhập kho');
    expect(movementTypeLabel({ kind: 'legacy', type: 'LOAI_LA' })).toBe('LOAI_LA');
    expect(movementWarehouseLabel({ warehouseCode: 'A', targetWarehouseCode: 'B' })).toBe('A → B');
    expect(movementWarehouseLabel({ warehouseCode: 'A' })).toBe('A');
    expect(movementMaterialLabel({ materialCode: 'VT-1', materialName: 'Dây', lineCount: 3 })).toBe(
      'VT-1 - Dây và 2 dòng khác',
    );
    expect(movementMaterialLabel({ lineCount: 0 })).toBe('—');
  });
});

describe('Link cũ của tab Xuất/nhập kho đã gộp vào Cần xử lý', () => {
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
    window.history.replaceState(null, '', '/');
  });

  it('Tồn kho không còn tab Phiếu xuất/nhập; link #stock/movements chuyển sang Cần xử lý', async () => {
    window.history.replaceState(null, '', '/#stock/movements');
    mockFetch({ canManage: false, canWriteTransactions: false });
    render(<Page />);
    expect(await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' })).toBeTruthy();
    expect(window.location.hash).toBe('#stock/queue');
    expect(screen.queryByRole('button', { name: 'Phiếu xuất/nhập' })).toBeNull();
    expect(screen.getByRole('button', { name: /^Cần xử lý/ }).getAttribute('aria-pressed')).toBe('true');
    cleanup();

    window.history.replaceState(null, '', '/#stock/warehouse');
    mockFetch({ canManage: false, canWriteTransactions: false });
    render(<Page />);
    expect(await screen.findByRole('button', { name: 'Kiểm kê' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Phiếu xuất/nhập' })).toBeNull();
    expect(screen.getByRole('button', { name: /^Tồn kho/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it('link cũ #documents và #vouchers/<id> đổi sang hash Cần xử lý, giữ mã chứng từ', async () => {
    window.history.replaceState(null, '', '/#documents');
    mockFetch({ canManage: false, canWriteTransactions: false });
    render(<Page />);
    expect(await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' })).toBeTruthy();
    expect(window.location.hash).toBe('#stock/queue');
    cleanup();

    window.history.replaceState(null, '', '/#vouchers/doc-1');
    mockFetch({ canManage: false, canWriteTransactions: false });
    render(<Page />);
    await waitFor(() => expect(window.location.hash).toBe('#stock/queue/DOCUMENT/doc-1'));
    expect(await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' })).toBeTruthy();
  });

  it('hash sâu #stock/queue/<loại>/<id> vẫn mở Cần xử lý, không bị đổi hướng', async () => {
    window.history.replaceState(null, '', '/#stock/queue/DOCUMENT/doc-1');
    mockFetch({ canManage: false, canWriteTransactions: false });
    render(<Page />);
    expect(await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' })).toBeTruthy();
    expect(window.location.hash).toBe('#stock/queue/DOCUMENT/doc-1');
  });

  it('link mặt hàng #stock/<id> (thông báo tồn kho dưới ngưỡng) mở Nhà kho, tìm theo mã và mở drawer của mặt hàng', async () => {
    window.history.replaceState(null, '', '/#stock/m1');
    const calls = mockFetch({ canManage: false, canWriteTransactions: false }, false, true);
    render(<Page />);
    const drawer = await screen.findByRole('dialog', { name: 'Tồn QA-KHO-MUC' });
    expect(within(drawer).getByRole('heading', { name: 'QA Mực in' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Nhà kho', hidden: true }).getAttribute('aria-pressed')).toBe('true');
    expect(calls.some((call) => call.includes('/stock-levels?') && call.includes('search=QA-KHO-MUC'))).toBe(true);
  });

});
