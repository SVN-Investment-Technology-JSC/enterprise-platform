import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Page from '../src/app/page';

describe('Inventory capability-driven controls', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    cleanup();
    global.fetch = originalFetch;
    sessionStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  it.each([
    [false, false, undefined], [false, true, undefined], [true, true, undefined], [false, true, true], [false, false, true],
  ])('management=%s, transactions=%s and materials=%s control separate buttons', async (canManage, canWriteTransactions, canWriteMaterials) => {
    window.history.replaceState(null, '', '/#stock');
    global.fetch = jest.fn(async (url) => {
      const path = String(url);
      const body = path.endsWith('/capabilities') ? { canManage, canWriteTransactions, canWriteMaterials }
        : path.includes('/procedure/') ? { instances: [], definitions: [] }
        : path.endsWith('/settings') ? {
          'dashboard.cards': { value: { cardIds: [] }, version: 0 },
          'catalog.asset': { value: { types: [], statuses: [], usageStates: [] }, version: 0 },
          'catalog.unit': { value: { units: [] }, version: 0 },
        }
        : [];
      return { ok: true, status: 200, json: async () => body } as Response;
    });
    render(<Page />);
    // Trang Kho hàng: tab Hàng hóa (quyền quản lý danh mục) rồi tab Nhà kho (quyền ghi giao dịch).
    const warehouseTab = await screen.findByRole('button', { name: 'Nhà kho' });
    expect(Boolean(screen.queryByRole('button', { name: /Tạo mới/ }))).toBe(canWriteMaterials ?? canManage);
    fireEvent.click(warehouseTab);
    expect(Boolean(screen.queryByRole('button', { name: /Nhập kho/ }))).toBe(canWriteTransactions);
    expect(Boolean(screen.queryByRole('button', { name: /Xuất kho/ }))).toBe(canWriteTransactions);
  });

  it.each([
    [false, true, true, false], [true, undefined, true, true], [false, undefined, false, false],
  ])('management=%s, assets=%s: nút Khai thiết bị=%s, nút Thêm từ kho=%s', async (canManage, canWriteAssets, declare, install) => {
    window.history.replaceState(null, '', '/#assets');
    const posted: unknown[] = [];
    global.fetch = jest.fn(async (url, init) => {
      const path = String(url);
      if (init?.method === 'POST' && path.endsWith('/assets')) posted.push(JSON.parse(String(init.body)));
      const body = path.endsWith('/capabilities') ? { canManage, canWriteTransactions: false, canWriteAssets }
        : path.includes('/procedure/') ? { instances: [], definitions: [] }
        : path.endsWith('/settings') ? {
          'dashboard.cards': { value: { cardIds: [] }, version: 0 },
          'catalog.asset': { value: { types: [], statuses: [], usageStates: [] }, version: 0 },
          'catalog.unit': { value: { units: [] }, version: 0 },
        }
        : init?.method === 'POST' ? { code: 'INV-01' } : [];
      return { ok: true, status: 200, json: async () => body } as Response;
    });
    render(<Page />);
    await screen.findByLabelText('Tìm thiết bị trong cây');
    const button = screen.queryByRole('button', { name: 'Khai thiết bị' });
    expect(Boolean(button)).toBe(declare);
    expect(Boolean(screen.queryByRole('button', { name: 'Thêm thiết bị gốc' }))).toBe(install);
    if (!button) return;
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog', { name: 'Khai thiết bị mới' });
    fireEvent.change(within(dialog).getByPlaceholderText(/^VD: TBA-220/), { target: { value: 'inv-01' } });
    fireEvent.change(within(dialog).getByPlaceholderText(/^VD: Trạm biến áp/), { target: { value: 'Inverter 1' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu thiết bị' }));
    await waitFor(() => expect(posted).toEqual([expect.objectContaining({ code: 'INV-01', name: 'Inverter 1' })]));
  });
});
