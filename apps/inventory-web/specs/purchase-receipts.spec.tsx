import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PurchaseReceiptOrder } from '@enterprise-platform/contracts-inventory';
import { PurchaseReceiveModal, loadPurchaseReceipts, type InventoryWorkspace } from '@enterprise-platform/feature-inventory';

// Nhập mua theo hồ sơ mua của Quy trình: danh sách đọc từ GET /purchase-receipts của Kho; một lần xác nhận là một
// lời gọi POST /purchase-receipts/:mã/receive có khoá chống lặp, nhà cung cấp, số hoá đơn, đơn giá từng dòng.
const INSTANCE = '22222222-2222-4222-8222-222222222222';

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

const workspace = {
  warehouses: [{ id: 'w1', code: 'KHO-01', name: 'Kho chính' }],
  materials: [
    { id: 'm1', code: 'VT-01', name: 'Bu lông', unit: 'Cái', trackingMode: 'NONE' },
    { id: 'm2', code: 'SR-01', name: 'Bơm', unit: 'Cái', trackingMode: 'SERIAL', isSerialized: true },
  ],
  assets: [],
  stock: [],
} as unknown as InventoryWorkspace;

const order = (patch: Partial<PurchaseReceiptOrder> = {}): PurchaseReceiptOrder => ({
  orderCode: 'HS-MUA-1',
  instanceId: INSTANCE,
  title: 'Đề nghị mua bu lông',
  procedureStatus: 'running',
  approvalsComplete: true,
  createdAt: '2026-12-13T00:00:00Z',
  parentInstanceId: '33333333-3333-4333-8333-333333333333',
  parentCode: 'HS-CHA',
  status: 'PARTIAL',
  lines: [{ materialCode: 'VT-01', ordered: 10, received: 4, remaining: 6, unit: 'Cái' }],
  documents: [],
  ...patch,
});

describe('nhập mua theo hồ sơ Quy trình', () => {
  it('đọc danh sách từ GET /purchase-receipts của Kho', async () => {
    mockFetch((url) => (url === '/api/inventory/v1/purchase-receipts' ? { body: { items: [order()] } } : undefined));
    expect(await loadPurchaseReceipts()).toEqual([order()]);
  });

  it('mặc định nhập số còn lại; gửi một lời gọi có khoá chống lặp, nhà cung cấp, số hoá đơn, đơn giá', async () => {
    mockFetch((url, method) =>
      method === 'POST' && url === '/api/inventory/v1/purchase-receipts/HS-MUA-1/receive'
        ? { status: 201, body: { orderCode: 'HS-MUA-1', instanceId: INSTANCE, document: { id: 'd1', code: 'PN-2026-12-0001', status: 'POSTED' }, order: { status: 'RECEIVED', lines: [] }, replayed: false } }
        : undefined,
    );
    const onSuccess = jest.fn();
    render(<PurchaseReceiveModal order={order()} workspace={workspace} onClose={jest.fn()} onSuccess={onSuccess} />);

    const confirm = screen.getByRole('button', { name: 'Xác nhận nhập kho' });
    // Chưa có nhà cung cấp thì chưa nhập được.
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText('Tên nhà cung cấp…'), { target: { value: 'Công ty ABC' } });
    fireEvent.change(screen.getByLabelText('Số hoá đơn'), { target: { value: 'HD-01' } });
    expect((screen.getByLabelText('Số lượng nhập của VT-01') as HTMLInputElement).value).toBe('6');
    fireEvent.change(screen.getByLabelText('Đơn giá của VT-01'), { target: { value: '15000' } });
    fireEvent.click(confirm);

    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith('Đã nhập kho theo hồ sơ mua HS-MUA-1 (phiếu PN-2026-12-0001).'));
    const post = calls.find((call) => call.method === 'POST');
    expect(post?.body).toMatchObject({
      instanceId: INSTANCE,
      warehouseCode: 'KHO-01',
      supplierName: 'Công ty ABC',
      invoiceNumber: 'HD-01',
      lines: [{ materialCode: 'VT-01', quantity: 6, unitCost: 15000 }],
    });
    expect(String(post?.body?.['receiptKey'])).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('nhập vượt số còn lại hoặc hồ sơ chưa duyệt xong thì không xác nhận được; hàng serial phải đủ serial', () => {
    const { unmount } = render(<PurchaseReceiveModal order={order()} workspace={workspace} onClose={jest.fn()} onSuccess={jest.fn()} />);
    fireEvent.change(screen.getByPlaceholderText('Tên nhà cung cấp…'), { target: { value: 'Công ty ABC' } });
    fireEvent.change(screen.getByLabelText('Số lượng nhập của VT-01'), { target: { value: '7' } });
    expect(screen.getByText('Vượt số còn phải nhập')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Xác nhận nhập kho' }) as HTMLButtonElement).disabled).toBe(true);
    unmount();

    render(<PurchaseReceiveModal order={order({ approvalsComplete: false })} workspace={workspace} onClose={jest.fn()} onSuccess={jest.fn()} />);
    expect(screen.getByText(/chưa được duyệt xong ở Quy trình/)).toBeTruthy();
    cleanup();

    render(
      <PurchaseReceiveModal
        order={order({ lines: [{ materialCode: 'SR-01', ordered: 2, received: 0, remaining: 2, unit: 'Cái' }] })}
        workspace={workspace}
        onClose={jest.fn()}
        onSuccess={jest.fn()}
      />,
    );
    fireEvent.change(screen.getByPlaceholderText('Tên nhà cung cấp…'), { target: { value: 'Công ty ABC' } });
    expect((screen.getByRole('button', { name: 'Xác nhận nhập kho' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Serial nhập của SR-01'), { target: { value: 'S1, S2' } });
    expect((screen.getByRole('button', { name: 'Xác nhận nhập kho' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
