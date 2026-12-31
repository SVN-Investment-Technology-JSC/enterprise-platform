import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { IssueReadiness, StockDocument } from '@enterprise-platform/contracts-inventory';
import { InventoryPermissionsContext, IssueRequestPanel } from '@enterprise-platform/feature-inventory';

// Phiếu yêu cầu xuất từ đơn bán: thủ kho thấy tình trạng hàng so với tồn kho, thiếu thì tạo đề xuất vật tư, không
// hợp lệ thì từ chối kèm lý do, đủ hàng thì xác nhận xuất kho.
type Call = { url: string; method: string; body?: Record<string, unknown> };
let calls: Call[] = [];

function mockFetch(routes: (url: string, method: string) => { status?: number; body: unknown } | undefined) {
  calls = [];
  global.fetch = jest.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const method = (init.method ?? 'GET').toUpperCase();
    calls.push({ url, method, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const route = routes(url, method) ?? { body: {} };
    const status = route.status ?? 200;
    return { ok: status < 400, status, json: async () => route.body } as Response;
  }) as typeof fetch;
}

afterEach(() => cleanup());

const DOCUMENT_ID = '11111111-1111-4111-8111-111111111111';

const document: StockDocument = {
  id: DOCUMENT_ID,
  code: 'PX-0001',
  docType: 'ISSUE_SALES',
  status: 'DRAFT',
  warehouseId: 'w1',
  warehouseCode: 'KHO-A',
  sourceType: 'crm_delivery',
  sourceId: '22222222-2222-4222-8222-222222222222',
  documentDate: '2026-12-25',
  createdAt: '2026-12-25T00:00:00Z',
  updatedAt: '2026-12-25T00:00:00Z',
  lines: [
    { id: 'l1', lineNo: 1, materialId: 'm1', materialCode: 'VT-01', materialName: 'Bu lông', unit: 'Cái', quantity: 8, direction: 'OUT', unitCost: 0 },
  ],
} as unknown as StockDocument;

const readiness = (tier: IssueReadiness['tier'], contested = false): IssueReadiness => ({
  documentId: DOCUMENT_ID,
  warehouseCode: 'KHO-A',
  tier,
  contested,
  lines: [
    {
      materialCode: 'VT-01',
      materialName: 'Bu lông',
      unit: 'Cái',
      needed: 8,
      availableHere: tier === 'READY' ? 20 : 3,
      availableTotal: tier === 'SHORTAGE' ? 3 : 20,
      shortage: tier === 'SHORTAGE' ? 5 : 0,
      tier,
      byWarehouse: [],
      competing: contested ? [{ documentId: 'd-other', documentCode: 'PX-0002', documentDate: '2026-12-27', quantity: 15 }] : [],
      openDemand: contested ? 23 : 8,
      cumulativeShortage: contested ? 3 : tier === 'SHORTAGE' ? 5 : 0,
    },
  ],
});

const workspace = {
  warehouses: [
    { id: 'w1', code: 'KHO-A', name: 'Kho A', isActive: true },
    { id: 'w2', code: 'KHO-B', name: 'Kho B', isActive: true },
  ],
  materials: [{ id: 'm1', code: 'VT-01', name: 'Bu lông', unit: 'Cái', trackingMode: 'NONE' }],
};

function routesFor(tier: IssueReadiness['tier'], extra: Parameters<typeof mockFetch>[0] = () => undefined, contested = false) {
  return (url: string, method: string) => {
    if (method === 'GET' && url.startsWith('/api/inventory/v1/stock-documents/issue-readiness')) return { body: [readiness(tier, contested)] };
    if (method === 'GET' && url.startsWith('/api/inventory/v1/stock-documents')) {
      return { body: { items: url.includes('RECEIPT_SALES_RETURN') ? [] : [document], total: 1, limit: 200, offset: 0 } };
    }
    if (method === 'GET' && url.startsWith('/api/inventory/v1/reservations')) return { body: [] };
    return extra(url, method);
  };
}

const WRITER = {
  canManage: false,
  canWriteTransactions: true,
  canWriteQuality: false,
  canApproveDocuments: false,
  canReverseDocuments: false,
  canCreateStocktake: false,
  canApproveStocktake: false,
  canReadCost: true,
  canWriteCost: true,
};

async function openDocument() {
  render(
    <InventoryPermissionsContext.Provider value={{ ...WRITER }}>
      <IssueRequestPanel warehouses={workspace.warehouses as never} materials={workspace.materials as never} onNotice={jest.fn()} />
    </InventoryPermissionsContext.Provider>,
  );
  fireEvent.click(await screen.findByText('PX-0001'));
}

describe('phiếu yêu cầu xuất: tình trạng hàng và xử lý của thủ kho', () => {
  it('gọi tình trạng hàng theo các phiếu đang chờ và hiện huy hiệu ở danh sách', async () => {
    mockFetch(routesFor('SHORTAGE'));
    await openDocument();
    expect((await screen.findAllByText('Thiếu hàng')).length).toBeGreaterThan(0);
    expect(calls.some((call) => call.url === `/api/inventory/v1/stock-documents/issue-readiness?ids=${DOCUMENT_ID}`)).toBe(true);
  });

  it('thiếu hàng: chặn xác nhận, tạo đề xuất vật tư cho phần thiếu rồi hiện mã đề xuất', async () => {
    mockFetch(
      routesFor('SHORTAGE', (url, method) =>
        method === 'POST' && url === '/api/inventory/v1/material-proposals' ? { body: { id: 'p1', code: 'DXVT-000001' } } : undefined,
      ),
    );
    await openDocument();
    const confirm = (await screen.findByRole('button', { name: /Xác nhận xuất kho/ })) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    expect(screen.getByText(/Thiếu hàng ở 1 vật tư trên toàn hệ thống/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Tạo đề xuất vật tư' }));
    expect(await screen.findByText('Đã có đề xuất DXVT-000001')).toBeTruthy();
    const post = calls.find((call) => call.method === 'POST');
    expect(post?.body).toMatchObject({
      sourceId: DOCUMENT_ID,
      sourceCode: 'PX-0001',
      lines: [{ materialCode: 'VT-01', quantity: 5, warehouseCode: 'KHO-A' }],
    });
  });

  it('hai phiếu cùng đủ hàng nhưng cộng lại thiếu: hiện huy hiệu tranh hàng và phiếu kia theo hạn giao, vẫn cho xác nhận', async () => {
    mockFetch(routesFor('READY', undefined, true));
    await openDocument();
    expect((await screen.findAllByText('Tranh hàng')).length).toBeGreaterThan(0);
    const section = screen.getByRole('status', { name: 'Phiếu chờ khác cùng cần hàng' });
    expect(section.textContent).toContain('Còn 1 phiếu chờ khác');
    expect(section.textContent).toContain('PX-0002');
    expect(section.textContent).toContain('thiếu cộng dồn 3');
    expect((screen.getByRole('button', { name: /Xác nhận xuất kho/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('không tranh hàng thì không có huy hiệu và khung phiếu chờ khác', async () => {
    mockFetch(routesFor('READY'));
    await openDocument();
    await screen.findByRole('button', { name: /Xác nhận xuất kho/ });
    expect(screen.queryByText('Tranh hàng')).toBeNull();
    expect(screen.queryByRole('status', { name: 'Phiếu chờ khác cùng cần hàng' })).toBeNull();
  });

  it('kho của phiếu thiếu nhưng kho khác còn: hướng dẫn đổi kho, không có nút đề xuất, chưa xác nhận được', async () => {
    mockFetch(routesFor('TRANSFER_NEEDED'));
    await openDocument();
    expect(await screen.findByText(/kho khác còn hàng/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Tạo đề xuất vật tư' })).toBeNull();
    expect((screen.getByRole('button', { name: /Xác nhận xuất kho/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('đủ hàng: xác nhận được; từ chối bắt buộc có lý do và gọi API từ chối', async () => {
    mockFetch(
      routesFor('READY', (url, method) =>
        method === 'POST' && url === `/api/inventory/v1/stock-documents/${DOCUMENT_ID}/reject-request`
          ? { body: { ...document, status: 'CANCELLED' } }
          : undefined,
      ),
    );
    await openDocument();
    const confirm = (await screen.findByRole('button', { name: /Xác nhận xuất kho/ })) as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    expect(screen.queryByText(/Thiếu hàng ở/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Từ chối' }));
    const reject = screen.getAllByRole('button', { name: 'Từ chối' }).at(-1) as HTMLButtonElement;
    expect(reject.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Lý do từ chối'), { target: { value: 'Hàng đang kiểm kê' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Từ chối' }).at(-1) as HTMLButtonElement);
    await waitFor(() => expect(calls.some((call) => call.url.endsWith('/reject-request'))).toBe(true));
    expect(calls.find((call) => call.url.endsWith('/reject-request'))?.body).toEqual({ reason: 'Hàng đang kiểm kê' });
  });

  it('không có quyền ghi: không có nút từ chối và xác nhận', async () => {
    mockFetch(routesFor('READY'));
    render(<IssueRequestPanel warehouses={workspace.warehouses as never} materials={workspace.materials as never} onNotice={jest.fn()} />);
    fireEvent.click(await screen.findByText('PX-0001'));
    expect(await screen.findByText(/Cần quyền ghi phát sinh tồn kho/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Từ chối' })).toBeNull();
  });
});
