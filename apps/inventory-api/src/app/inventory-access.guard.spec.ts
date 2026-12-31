import type { ExecutionContext } from '@nestjs/common';
import type { TenantDatabaseRegistry } from '@enterprise-platform/adapter-database';
import { InventoryAccessGuard } from './inventory-access.guard';

jest.mock('jose', () => ({
  createRemoteJWKSet: jest.fn(),
  jwtVerify: jest.fn(async () => ({ payload: { principal: {
    kind: 'tenant-user', userId: 'user', sessionId: 'session', tenantId: 'tenant',
    permissions: ['inventory.manage'],
  } } })),
}));

describe('inventory module capabilities', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; });
  function setup(permissions: string[], path: string, method = 'POST') {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true, json: async () => ({
        allowed: true, database: { tenantId: 'tenant' },
        principal: { tenantId: 'tenant', userId: 'user', displayName: 'User', permissions },
      }),
    });
    const register = jest.fn();
    const guard = new InventoryAccessGuard({ register } as unknown as TenantDatabaseRegistry);
    const request = {
      path: '/api/inventory/v1' + path, method,
      headers: { authorization: 'Bearer token', 'x-csrf-token': 'csrf' },
      cookies: { ep_csrf: 'csrf' },
      inventoryActor: undefined as
        | undefined
        | {
            canManage: boolean;
            canWriteTransactions: boolean;
            canApproveDocuments?: boolean;
            canWriteQuality?: boolean;
            canReadCost?: boolean;
            canWriteCost?: boolean;
          },
    };
    const context = { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
    return { guard, request, context, register };
  }
  it('ignores stale elevated JWT claims and rejects a read-only mutation', async () => {
    const { guard, context, register } = setup(['inventory.read'], '/materials');
    await expect(guard.canActivate(context)).rejects.toMatchObject({ status: 403 });
    expect(register).not.toHaveBeenCalled();
  });
  it('allows narrow operations without granting management', async () => {
    const { guard, context, request } = setup(['inventory.read', 'inventory.transaction.write'], '/receipts');
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.inventoryActor).toMatchObject({ canManage: false, canWriteTransactions: true });
  });
  it('rejects management for a narrow operator', async () => {
    const { guard, context } = setup(['inventory.read', 'inventory.transaction.write'], '/materials');
    await expect(guard.canActivate(context)).rejects.toMatchObject({ status: 403 });
  });
  it('allows read requests without write capabilities', async () => {
    const { guard, context, request } = setup(['inventory.read'], '/materials', 'GET');
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.inventoryActor).toMatchObject({ canManage: false, canWriteTransactions: false });
  });
  it('thủ kho lập đề xuất vật tư và từ chối phiếu yêu cầu xuất bằng quyền ghi phát sinh, không cần quản lý', async () => {
    const writer = ['inventory.read', 'inventory.transaction.write'];
    const propose = setup(writer, '/material-proposals');
    await expect(propose.guard.canActivate(propose.context)).resolves.toBe(true);
    const reject = setup(writer, '/stock-documents/abc/reject-request');
    await expect(reject.guard.canActivate(reject.context)).resolves.toBe(true);
    // Đóng đề xuất vẫn là quyền quản lý, và người chỉ đọc không lập được.
    const close = setup(writer, '/material-proposals/abc/close');
    await expect(close.guard.canActivate(close.context)).rejects.toMatchObject({ status: 403 });
    const reader = setup(['inventory.read'], '/material-proposals');
    await expect(reader.guard.canActivate(reader.context)).rejects.toMatchObject({ status: 403 });
  });
  it('trao đổi và ý kiến: người chỉ có quyền đọc Kho vẫn gửi được ý kiến, nhưng không vào được Kho thì bị chặn', async () => {
    const reader = setup(['inventory.read'], '/comments');
    await expect(reader.guard.canActivate(reader.context)).resolves.toBe(true);
    const list = setup(['inventory.read'], '/comments', 'GET');
    await expect(list.guard.canActivate(list.context)).resolves.toBe(true);
  });
  it('mua hàng: thủ kho (ghi phát sinh) lập và duyệt đơn mua, người chỉ đọc chỉ xem được', async () => {
    const writer = ['inventory.read', 'inventory.transaction.write'];
    for (const path of ['/suppliers', '/suppliers/abc', '/purchase-orders', '/purchase-orders/abc', '/purchase-orders/abc/submit', '/purchase-orders/abc/withdraw', '/purchase-orders/abc/cancel', '/purchase-orders/abc/receive']) {
      const method = path === '/suppliers/abc' ? 'PATCH' : path === '/purchase-orders/abc' ? 'PUT' : 'POST';
      const allowed = setup(writer, path, method);
      await expect(allowed.guard.canActivate(allowed.context)).resolves.toBe(true);
      const denied = setup(['inventory.read'], path, method);
      await expect(denied.guard.canActivate(denied.context)).rejects.toMatchObject({ status: 403 });
    }
    for (const path of ['/suppliers', '/purchase-orders', '/purchase-orders/demand', '/purchase-orders/abc']) {
      const read = setup(['inventory.read'], path, 'GET');
      await expect(read.guard.canActivate(read.context)).resolves.toBe(true);
    }
  });
  it('duyệt đơn mua: approve/reject cần quyền duyệt chứng từ, thủ kho ghi phát sinh không đủ', async () => {
    const writer = ['inventory.read', 'inventory.transaction.write'];
    const approver = ['inventory.read', 'inventory.document.approve'];
    for (const path of ['/purchase-orders/abc/approve', '/purchase-orders/abc/reject']) {
      const byWriter = setup(writer, path, 'POST');
      await expect(byWriter.guard.canActivate(byWriter.context)).rejects.toMatchObject({ status: 403 });
      const byApprover = setup(approver, path, 'POST');
      await expect(byApprover.guard.canActivate(byApprover.context)).resolves.toBe(true);
    }
    // Gửi duyệt và thu hồi vẫn là việc của người lập đơn.
    const submit = setup(approver, '/purchase-orders/abc/submit', 'POST');
    await expect(submit.guard.canActivate(submit.context)).rejects.toMatchObject({ status: 403 });
  });
  it('duyệt đề xuất vật tư: approve/reject cần quyền duyệt chứng từ, gửi duyệt và thu hồi dùng quyền ghi phát sinh', async () => {
    const writer = ['inventory.read', 'inventory.transaction.write'];
    const approver = ['inventory.read', 'inventory.document.approve'];
    for (const path of ['/material-proposals/abc/approve', '/material-proposals/abc/reject']) {
      const byWriter = setup(writer, path, 'POST');
      await expect(byWriter.guard.canActivate(byWriter.context)).rejects.toMatchObject({ status: 403 });
      const byApprover = setup(approver, path, 'POST');
      await expect(byApprover.guard.canActivate(byApprover.context)).resolves.toBe(true);
    }
    for (const path of ['/material-proposals/abc/submit', '/material-proposals/abc/withdraw']) {
      const byWriter = setup(writer, path, 'POST');
      await expect(byWriter.guard.canActivate(byWriter.context)).resolves.toBe(true);
      const byApprover = setup(approver, path, 'POST');
      await expect(byApprover.guard.canActivate(byApprover.context)).rejects.toMatchObject({ status: 403 });
    }
  });
  it('sửa đề xuất vật tư (PATCH) và thu hồi phiếu kho dùng quyền ghi phát sinh, người chỉ đọc bị chặn', async () => {
    const writer = ['inventory.read', 'inventory.transaction.write'];
    for (const [path, method] of [
      ['/material-proposals/abc', 'PATCH'],
      ['/stock-documents/abc/withdraw', 'POST'],
    ] as const) {
      const byWriter = setup(writer, path, method);
      await expect(byWriter.guard.canActivate(byWriter.context)).resolves.toBe(true);
      const byReader = setup(['inventory.read'], path, method);
      await expect(byReader.guard.canActivate(byReader.context)).rejects.toMatchObject({ status: 403 });
    }
  });
  it('stock documents: writing needs transaction.write, approving needs document.approve', async () => {
    const writer = ['inventory.read', 'inventory.transaction.write'];
    const create = setup(writer, '/stock-documents');
    await expect(create.guard.canActivate(create.context)).resolves.toBe(true);
    const post = setup(writer, '/stock-documents/abc/post');
    await expect(post.guard.canActivate(post.context)).resolves.toBe(true);
    const approveByWriter = setup(writer, '/stock-documents/abc/approve');
    await expect(approveByWriter.guard.canActivate(approveByWriter.context)).rejects.toMatchObject({ status: 403 });
    const reader = setup(['inventory.read'], '/stock-documents/abc/submit');
    await expect(reader.guard.canActivate(reader.context)).rejects.toMatchObject({ status: 403 });

    const approver = setup(['inventory.read', 'inventory.document.approve'], '/stock-documents/abc/reject');
    await expect(approver.guard.canActivate(approver.context)).resolves.toBe(true);
    expect(approver.request.inventoryActor).toMatchObject({ canApproveDocuments: true, canWriteTransactions: false });
  });
  it('quality status changes need inventory.quality.write, not transaction.write', async () => {
    const writer = ['inventory.read', 'inventory.transaction.write'];
    for (const path of ['/lots/abc/quality', '/serials/SN001/quality']) {
      const denied = setup(writer, path);
      await expect(denied.guard.canActivate(denied.context)).rejects.toMatchObject({ status: 403 });
    }
    const inspector = setup(['inventory.read', 'inventory.quality.write'], '/lots/abc/quality');
    await expect(inspector.guard.canActivate(inspector.context)).resolves.toBe(true);
    expect(inspector.request.inventoryActor).toMatchObject({ canWriteQuality: true, canWriteTransactions: false });

    const serial = setup(['inventory.read', 'inventory.quality.write'], '/serials/SN001/quality');
    await expect(serial.guard.canActivate(serial.context)).resolves.toBe(true);

    // Đọc lô, lịch sử serial chỉ cần quyền đọc.
    const reader = setup(['inventory.read'], '/serials/SN001/history', 'GET');
    await expect(reader.guard.canActivate(reader.context)).resolves.toBe(true);
    expect(reader.request.inventoryActor).toMatchObject({ canWriteQuality: false });
  });
  it('vị trí lưu trữ của mặt hàng: sửa bằng quyền ghi phát sinh tồn kho, không cần quyền sửa danh mục', async () => {
    for (const path of ['/materials/VT-001/storage-locations/KHO-A', '/storage-locations/bulk']) {
      const readOnly = setup(['inventory.read'], path, 'PUT');
      await expect(readOnly.guard.canActivate(readOnly.context)).rejects.toMatchObject({ status: 403 });
      const writer = setup(['inventory.read', 'inventory.transaction.write'], path, 'PUT');
      await expect(writer.guard.canActivate(writer.context)).resolves.toBe(true);
      expect(writer.request.inventoryActor).toMatchObject({ canWriteTransactions: true, canManage: false });
    }
  });
  it('tên cấp vị trí của kho: sửa dùng quyền sửa danh mục (inventory.manage), đọc chỉ cần quyền đọc', async () => {
    const paths: [string, string][] = [
      ['PUT', '/warehouses/KHO-A/location-levels'],
    ];
    for (const [method, path] of paths) {
      // Người ghi phát sinh tồn kho không đủ quyền sửa danh mục.
      const writer = setup(['inventory.read', 'inventory.transaction.write'], path, method);
      await expect(writer.guard.canActivate(writer.context)).rejects.toMatchObject({ status: 403 });
      const readOnly = setup(['inventory.read'], path, method);
      await expect(readOnly.guard.canActivate(readOnly.context)).rejects.toMatchObject({ status: 403 });
      const manager = setup(['inventory.read', 'inventory.manage'], path, method);
      await expect(manager.guard.canActivate(manager.context)).resolves.toBe(true);
      expect(manager.request.inventoryActor).toMatchObject({ canManage: true });
    }
    for (const path of ['/materials/VT-001/storage-locations', '/warehouses/KHO-A/storage-locations', '/storage-locations']) {
      const reader = setup(['inventory.read'], path, 'GET');
      await expect(reader.guard.canActivate(reader.context)).resolves.toBe(true);
    }
  });
  it.each(['inventory.transaction.write', 'inventory.document.approve', 'inventory.manage'])(
    'reversing a stock document needs a separate grant from %s', async (permission) => {
      const path = '/stock-documents/abc/reverse';
      const denied = setup(['inventory.read', permission], path);
      await expect(denied.guard.canActivate(denied.context)).rejects.toMatchObject({
        status: 403,
        response: { message: 'Bạn không có quyền đảo chứng từ kho.' },
      });
      const allowed = setup(['inventory.read', 'inventory.document.approve', 'inventory.document.reverse'], path);
      await expect(allowed.guard.canActivate(allowed.context)).resolves.toBe(true);
      expect(allowed.request.inventoryActor).toMatchObject({ canApproveDocuments: true, canReverseDocuments: true });
    },
  );
  it('movement batch maps explicitly to transaction.write, not manage (ISS-BE-046)', async () => {
    const writer = setup(['inventory.read', 'inventory.transaction.write'], '/movements/batch');
    await expect(writer.guard.canActivate(writer.context)).resolves.toBe(true);
    expect(writer.request.inventoryActor).toMatchObject({ canManage: false, canWriteTransactions: true });
    const reader = setup(['inventory.read'], '/movements/batch');
    await expect(reader.guard.canActivate(reader.context)).rejects.toMatchObject({
      status: 403,
      response: { message: 'Bạn không có quyền ghi phát sinh tồn kho.' },
    });
  });
  it('requisition fulfil maps explicitly to transaction.write; status is a read (ISS-BE-031)', async () => {
    const keeper = setup(['inventory.read', 'inventory.transaction.write'], '/requisitions/PR-001/fulfil');
    await expect(keeper.guard.canActivate(keeper.context)).resolves.toBe(true);
    expect(keeper.request.inventoryActor).toMatchObject({ canManage: false, canWriteTransactions: true });
    const basic = setup(['inventory.read'], '/requisitions/PR-001/fulfil');
    await expect(basic.guard.canActivate(basic.context)).rejects.toMatchObject({
      status: 403,
      response: { message: 'Bạn không có quyền ghi phát sinh tồn kho.' },
    });
    const status = setup(['inventory.read'], '/requisitions/status', 'GET');
    await expect(status.guard.canActivate(status.context)).resolves.toBe(true);
  });
  it('nhập mua theo hồ sơ Quy trình cần quyền ghi phát sinh, không cần quyền quản lý; xem danh sách là quyền đọc', async () => {
    const keeper = setup(['inventory.read', 'inventory.transaction.write'], '/v1/purchase-receipts/HS-MUA-001/receive');
    await expect(keeper.guard.canActivate(keeper.context)).resolves.toBe(true);
    const basic = setup(['inventory.read'], '/v1/purchase-receipts/HS-MUA-001/receive');
    await expect(basic.guard.canActivate(basic.context)).rejects.toMatchObject({
      status: 403,
      response: { message: 'Bạn không có quyền ghi phát sinh tồn kho.' },
    });
    const list = setup(['inventory.read'], '/v1/purchase-receipts', 'GET');
    await expect(list.guard.canActivate(list.context)).resolves.toBe(true);
  });
  it('danh sách người vào tổ kiểm đếm chỉ mở cho người lập đợt kiểm kê (hoặc quản lý kho), không mở cho người chỉ xem kho', async () => {
    const reader = setup(['inventory.read'], '/auditor-candidates', 'GET');
    await expect(reader.guard.canActivate(reader.context)).rejects.toMatchObject({ status: 403 });
    const counter = setup(['inventory.read', 'inventory.stocktake.create'], '/auditor-candidates', 'GET');
    await expect(counter.guard.canActivate(counter.context)).resolves.toBe(true);
    const manager = setup(['inventory.read', 'inventory.manage', 'inventory.stocktake.create'], '/auditor-candidates', 'GET');
    await expect(manager.guard.canActivate(manager.context)).resolves.toBe(true);
  });
  it('cờ xem giá vốn: có inventory.cost.read hoặc quản trị thì true, người chỉ xem kho thì false', async () => {
    const reader = setup(['inventory.read'], '/materials', 'GET');
    await reader.guard.canActivate(reader.context);
    expect(reader.request.inventoryActor).toMatchObject({ canReadCost: false });
    const costReader = setup(['inventory.read', 'inventory.cost.read'], '/materials', 'GET');
    await costReader.guard.canActivate(costReader.context);
    expect(costReader.request.inventoryActor).toMatchObject({ canReadCost: true });
  });
  it('cờ sửa giá nhập, giá vốn: chỉ có inventory.cost.write, inventory.manage hoặc quản trị; xem giá vốn hay ghi phát sinh thì không', async () => {
    const cases: Array<[string[], boolean]> = [
      [['inventory.read'], false],
      [['inventory.read', 'inventory.cost.read'], false],
      [['inventory.read', 'inventory.transaction.write', 'inventory.stocktake.create'], false],
      [['inventory.cost.write'], true],
      [['inventory.manage'], true],
    ];
    for (const [actions, expected] of cases) {
      const { guard, context, request } = setup(actions, '/materials', 'GET');
      await guard.canActivate(context);
      expect({ actions, seen: request.inventoryActor?.canWriteCost }).toEqual({ actions, seen: expected });
    }
    const editor = setup(['inventory.cost.write'], '/materials', 'GET');
    await editor.guard.canActivate(editor.context);
    // Sửa giá nhập gồm xem giá vốn: người sửa phải thấy số mình sửa.
    expect(editor.request.inventoryActor).toMatchObject({ canWriteCost: true, canReadCost: true });
  });
});
