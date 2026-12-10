import { randomUUID } from 'node:crypto';
import type { Contract, Customer, Project } from '@enterprise-platform/contracts-workspace';
import { ContractService } from './contract.service.js';
import type { WorkspaceActor } from './workspace.application.js';
import type { ContractWriteModel, WorkspaceStore } from './workspace-store.port.js';

const actor: WorkspaceActor = {
  tenantId: 't1',
  userId: 'u1',
  displayName: 'U',
  isTenantAdmin: false,
  canManage: true,
  canWriteTasks: true,
  canWriteDocuments: true,
  canDeleteDocuments: true,
};

/** Store trong bộ nhớ với một khách hàng sẵn có. */
function makeStore() {
  const customerId = randomUUID();
  const customers = new Map<string, Customer>([
    [
      customerId,
      {
        id: customerId,
        code: 'KH01',
        name: 'Công ty A',
        createdBy: 'u1',
        createdAt: '',
        updatedAt: '',
      },
    ],
  ]);
  const contracts = new Map<string, Contract>();
  const projectId = randomUUID();
  const projects = new Map<string, Project>([
    [projectId, { id: projectId, code: 'DA01', name: 'Dự án A' } as Project],
  ]);

  const store = {
    customer: {
      findById: async (_tenant: string, id: string) => customers.get(id),
    },
    project: {
      findById: async (_tenant: string, id: string) => projects.get(id),
    },
    contract: {
      listByCustomer: async (_tenant: string, id: string) =>
        [...contracts.values()].filter((c) => c.customerId === id),
      findById: async (_tenant: string, id: string) => contracts.get(id),
      findByCode: async (_tenant: string, code: string) =>
        [...contracts.values()].find((c) => c.code === code),
      create: async (_tenant: string, actorUserId: string, input: ContractWriteModel) => {
        const contract: Contract = {
          id: randomUUID(),
          customerId: input.customerId,
          code: input.code,
          name: input.name,
          status: input.status,
          value: input.value ?? undefined,
          signedDate: input.signedDate ?? undefined,
          note: input.note ?? undefined,
          projectId: input.projectId ?? undefined,
          createdBy: actorUserId,
          createdAt: '2026-10-18T00:00:00.000Z',
          updatedAt: '2026-10-18T00:00:00.000Z',
        };
        contracts.set(contract.id, contract);
        return contract;
      },
      update: async (
        _tenant: string,
        id: string,
        input: Partial<ContractWriteModel>,
      ) => {
        const current = contracts.get(id) as Contract;
        const next = { ...current, ...input } as Contract;
        contracts.set(id, next);
        return next;
      },
      remove: async (_tenant: string, id: string) => {
        contracts.delete(id);
      },
    },
  } as unknown as WorkspaceStore;

  return { store, customerId, customers, contracts, projectId };
}

describe('ContractService.create', () => {
  it('tạo hợp đồng dưới khách hàng, mặc định trạng thái draft', async () => {
    const { store, customerId } = makeStore();
    const service = new ContractService(store);
    const contract = await service.create(actor, {
      customerId,
      code: ' hđ 01/2026 ',
      name: '  Hợp đồng 1  ',
      value: 1000,
      signedDate: '2026-10-01',
    });
    expect(contract.code).toBe('hđ 01/2026');
    expect(contract.name).toBe('Hợp đồng 1');
    expect(contract.status).toBe('draft');
    expect(contract.value).toBe(1000);
    expect(contract.customerId).toBe(customerId);
  });

  it('khách hàng không tồn tại nhận 404', async () => {
    const { store } = makeStore();
    const service = new ContractService(store);
    await expect(
      service.create(actor, { customerId: randomUUID(), code: 'HD01', name: 'X' }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it('trùng mã hợp đồng báo xung đột 409', async () => {
    const { store, customerId } = makeStore();
    const service = new ContractService(store);
    await service.create(actor, { customerId, code: 'HD01', name: 'A' });
    await expect(
      service.create(actor, { customerId, code: 'HD01', name: 'B' }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('giá trị âm bị từ chối', async () => {
    const { store, customerId } = makeStore();
    const service = new ContractService(store);
    await expect(
      service.create(actor, { customerId, code: 'HD02', name: 'A', value: -5 }),
    ).rejects.toThrow(/không âm/);
  });

  it('gắn dự án khi tạo', async () => {
    const { store, customerId, projectId } = makeStore();
    const service = new ContractService(store);
    const contract = await service.create(actor, {
      customerId,
      code: 'HD03',
      name: 'A',
      projectId,
    });
    expect(contract.projectId).toBe(projectId);
  });

  it('dự án không tồn tại bị từ chối', async () => {
    const { store, customerId } = makeStore();
    const service = new ContractService(store);
    await expect(
      service.create(actor, { customerId, code: 'HD04', name: 'A', projectId: randomUUID() }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('ContractService.update', () => {
  it('đổi trạng thái hợp đồng', async () => {
    const { store, customerId } = makeStore();
    const service = new ContractService(store);
    const created = await service.create(actor, { customerId, code: 'HD01', name: 'A' });
    const updated = await service.update(actor, created.id, { status: 'active' });
    expect(updated.status).toBe('active');
  });

  it('trạng thái không hợp lệ bị từ chối', async () => {
    const { store, customerId } = makeStore();
    const service = new ContractService(store);
    const created = await service.create(actor, { customerId, code: 'HD01', name: 'A' });
    await expect(
      service.update(actor, created.id, { status: 'xxx' as never }),
    ).rejects.toThrow(/không hợp lệ/);
  });

  it('hợp đồng không tồn tại nhận 404', async () => {
    const { store } = makeStore();
    const service = new ContractService(store);
    await expect(service.update(actor, randomUUID(), { name: 'X' })).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it('gắn rồi gỡ liên kết dự án bằng null', async () => {
    const { store, customerId, projectId } = makeStore();
    const service = new ContractService(store);
    const created = await service.create(actor, { customerId, code: 'HD01', name: 'A', projectId });
    expect(created.projectId).toBe(projectId);
    const updated = await service.update(actor, created.id, { projectId: null });
    expect(updated.projectId ?? null).toBeNull();
  });

  it('gắn dự án không tồn tại bị từ chối', async () => {
    const { store, customerId } = makeStore();
    const service = new ContractService(store);
    const created = await service.create(actor, { customerId, code: 'HD01', name: 'A' });
    await expect(
      service.update(actor, created.id, { projectId: randomUUID() }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('ContractService.remove', () => {
  it('xoá hợp đồng; không tồn tại thì 404', async () => {
    const { store, customerId, contracts } = makeStore();
    const service = new ContractService(store);
    const created = await service.create(actor, { customerId, code: 'HD01', name: 'A' });
    await service.remove(actor, created.id);
    expect(contracts.has(created.id)).toBe(false);
    await expect(service.remove(actor, randomUUID())).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('ContractService — quyền tenant', () => {
  const asActor = (flags: Partial<WorkspaceActor>): WorkspaceActor => ({ ...actor, ...flags });

  it('thiếu customer.write: không tạo, không sửa được', async () => {
    const { store, customerId } = makeStore();
    const service = new ContractService(store);
    const denied = asActor({ canWriteCustomers: false });
    await expect(service.create(denied, { customerId, code: 'HD1', name: 'HĐ' })).rejects.toMatchObject({
      code: 'WORKSPACE_ACTION_FORBIDDEN',
      statusCode: 403,
    });
    const created = await service.create(actor, { customerId, code: 'HD1', name: 'HĐ' });
    await expect(service.update(denied, created.id, { name: 'Đổi tên' })).rejects.toMatchObject({
      code: 'WORKSPACE_ACTION_FORBIDDEN',
    });
  });

  it('thiếu customer.delete: không xoá được; có thì xoá được', async () => {
    const { store, customerId, contracts } = makeStore();
    const service = new ContractService(store);
    const created = await service.create(actor, { customerId, code: 'HD1', name: 'HĐ' });
    await expect(service.remove(asActor({ canDeleteCustomers: false }), created.id)).rejects.toMatchObject({
      code: 'WORKSPACE_ACTION_FORBIDDEN',
    });
    expect(contracts.size).toBe(1);
    await service.remove(asActor({ canDeleteCustomers: true }), created.id);
    expect(contracts.size).toBe(0);
  });

  it('thiếu finance.read: danh sách và kết quả ghi không lộ giá trị; sửa không xoá mất giá trị cũ', async () => {
    const { store, customerId } = makeStore();
    const service = new ContractService(store);
    const created = await service.create(actor, { customerId, code: 'HD1', name: 'HĐ', value: 5_000_000 });
    const blind = asActor({ canReadFinance: false });
    const listed = await service.listByCustomer(blind, customerId);
    expect(listed[0]).not.toHaveProperty('value');
    // Ô giá trị bị ẩn nên giao diện gửi trống: không được hiểu là "xoá giá trị".
    const updated = await service.update(blind, created.id, { name: 'Tên mới', value: '' as never });
    expect(updated).not.toHaveProperty('value');
    const full = await service.listByCustomer(actor, customerId);
    expect(full[0]).toMatchObject({ name: 'Tên mới', value: 5_000_000 });
    // Tạo mới khi không thấy tiền: giá trị gửi lên bị bỏ qua.
    const second = await service.create(blind, { customerId, code: 'HD2', name: 'HĐ 2', value: 9 });
    expect(second).not.toHaveProperty('value');
  });

  it('gắn hợp đồng vào dự án mình không thấy: bị chặn; gửi lại dự án cũ thì không kiểm lại', async () => {
    const { store, customerId, projectId } = makeStore();
    const access = jest.fn().mockRejectedValue(Object.assign(new Error('no'), { code: 'PROJECT_FORBIDDEN' }));
    const service = new ContractService(store, { access });
    await expect(service.create(actor, { customerId, code: 'HD1', name: 'HĐ', projectId })).rejects.toMatchObject({
      code: 'PROJECT_FORBIDDEN',
    });
    const open = new ContractService(store);
    const created = await open.create(actor, { customerId, code: 'HD3', name: 'HĐ', projectId });
    await service.update(actor, created.id, { projectId, name: 'x' });
    expect(access).toHaveBeenCalledTimes(1);
  });
});
