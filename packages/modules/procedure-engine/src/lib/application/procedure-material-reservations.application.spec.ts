import { Logger } from '@nestjs/common';
import type {
  CreateProcedureDefinitionRequest,
  CreateProcedureStepInput,
  ProcedureInstance,
} from '@enterprise-platform/contracts-procedure-engine';
import type { ProcedureActor } from '../domain/procedure-authorization.js';
import { InMemoryProcedureStore } from '../infrastructure/in-memory-procedure-store.js';
import {
  InventoryReservationKeyConflictError,
  InventoryReservationShortageError,
  type InventoryTaskTemplateResolver,
} from './inventory-task-template.port.js';
import { ProcedureEngineApplication } from './procedure-engine.application.js';

const TENANT = 'tenant-giu-cho-vat-tu';
const WORKSPACE_LINK = { projectId: '0a0a0a0a-0000-4000-8000-00000000d001', projectCode: 'DA-TEST' };

function person(userId: string, extra: Partial<ProcedureActor> = {}): ProcedureActor {
  return {
    tenantId: TENANT,
    userId,
    membershipId: userId,
    displayName: userId,
    canDesign: false,
    canPublish: false,
    canCreateInstances: false,
    isOverride: false,
    organizationUnitIds: [],
    positionIds: [],
    ...extra,
  };
}

const designer = person('designer', { canDesign: true, canPublish: true });
const requester = person('nguoi-tao', { canCreateInstances: true });
const worker = person('tho-thi-cong');
const approver = person('nghiem-thu');

interface FakeReservation {
  code: string;
  key: string;
  hash: string;
  status: 'RESERVED' | 'CANCELLED';
  lines: { materialCode: string; warehouseCode: string; quantity: number }[];
}

/** Kho giả: giữ chỗ trừ tồn khả dụng, idempotent theo khoá như Kho thật (kể cả trả lại phiếu đã đóng). */
class FakeInventory implements InventoryTaskTemplateResolver {
  readonly stock = new Map<string, Map<string, number>>();
  readonly reservations: FakeReservation[] = [];
  readonly reserveCalls: { idempotencyKey: string; instanceId: string; items: unknown }[] = [];
  failRelease = false;
  failReserve = false;

  constructor(initial: Record<string, Record<string, number>>) {
    for (const [material, warehouses] of Object.entries(initial)) {
      this.stock.set(material, new Map(Object.entries(warehouses)));
    }
  }

  available(material: string): number {
    return [...(this.stock.get(material)?.values() ?? [])].reduce((sum, value) => sum + value, 0);
  }

  async resolveAssetTaskTemplate() {
    return null;
  }
  async resolveMaterial(_tenant: string, code: string) {
    return { name: `Vật tư ${code}`, unit: 'cái' };
  }
  async readAvailability(_tenant: string, code: string) {
    return this.available(code);
  }
  async readAvailabilityByWarehouse(_tenant: string, code: string) {
    return [...(this.stock.get(code) ?? [])].map(([warehouseCode, available]) => ({ warehouseCode, available }));
  }

  async reserveMaterials(
    _tenant: string,
    input: {
      idempotencyKey: string;
      instanceId: string;
      items: { materialCode: string; warehouseCode: string; quantityReserved: number }[];
    },
  ) {
    this.reserveCalls.push({ idempotencyKey: input.idempotencyKey, instanceId: input.instanceId, items: input.items });
    if (this.failReserve) throw new Error('Kho không trả lời');
    const hash = JSON.stringify(input.items);
    const existing = this.reservations.find((item) => item.key === input.idempotencyKey);
    if (existing) {
      if (existing.hash !== hash) throw new InventoryReservationKeyConflictError('khác nội dung');
      return { reservationCode: existing.code, status: existing.status };
    }
    for (const item of input.items) {
      if ((this.stock.get(item.materialCode)?.get(item.warehouseCode) ?? 0) < item.quantityReserved) {
        throw new InventoryReservationShortageError('Không đủ tồn khả dụng để giữ hàng.');
      }
    }
    for (const item of input.items) {
      const warehouses = this.stock.get(item.materialCode);
      warehouses?.set(item.warehouseCode, (warehouses.get(item.warehouseCode) ?? 0) - item.quantityReserved);
    }
    const reservation: FakeReservation = {
      code: `RSV-${this.reservations.length + 1}`,
      key: input.idempotencyKey,
      hash,
      status: 'RESERVED',
      lines: input.items.map((item) => ({
        materialCode: item.materialCode,
        warehouseCode: item.warehouseCode,
        quantity: item.quantityReserved,
      })),
    };
    this.reservations.push(reservation);
    return { reservationCode: reservation.code, status: reservation.status };
  }

  async releaseReservation(_tenant: string, code: string) {
    if (this.failRelease) throw new Error('Kho không trả lời');
    const reservation = this.reservations.find((item) => item.code === code);
    if (!reservation || reservation.status !== 'RESERVED') return;
    reservation.status = 'CANCELLED';
    for (const line of reservation.lines) {
      const warehouses = this.stock.get(line.materialCode);
      warehouses?.set(line.warehouseCode, (warehouses.get(line.warehouseCode) ?? 0) + line.quantity);
    }
  }

  open(): FakeReservation[] {
    return this.reservations.filter((item) => item.status === 'RESERVED');
  }
}

const step = (
  key: string,
  order: number,
  name: string,
  assignments: CreateProcedureStepInput['assignments'],
  materials?: CreateProcedureStepInput['materials'],
): CreateProcedureStepInput => ({ key, order, name, assignments, ...(materials ? { materials } : {}) });

const DEFINITION: CreateProcedureDefinitionRequest = {
  code: 'THI-CONG',
  name: 'Thi công',
  kind: 'process',
  category: 'technical',
  steps: [
    step('TAO', 1, 'Lập phiếu', [{ role: 'S', subjectType: 'user', subjectId: requester.userId }]),
    step(
      'TC',
      2,
      'Thi công',
      [{ role: 'R', subjectType: 'user', subjectId: worker.userId }],
      [{ materialCode: 'VT-01', quantity: 4 }],
    ),
    step('XN', 3, 'Xác nhận', [{ role: 'A', subjectType: 'user', subjectId: approver.userId }]),
  ],
};

interface Options {
  readonly stock?: Record<string, Record<string, number>>;
  /** Cổng cũ không có `reserveMaterials`. */
  readonly legacyGateway?: boolean;
}

async function setup(options: Options = {}) {
  const inventory = new FakeInventory(options.stock ?? { 'VT-01': { 'KHO-A': 10 } });
  const gateway = options.legacyGateway
    ? (Object.assign(Object.create(null), {
        resolveAssetTaskTemplate: inventory.resolveAssetTaskTemplate.bind(inventory),
        resolveMaterial: inventory.resolveMaterial.bind(inventory),
        readAvailability: inventory.readAvailability.bind(inventory),
        readAvailabilityByWarehouse: inventory.readAvailabilityByWarehouse.bind(inventory),
        releaseReservation: inventory.releaseReservation.bind(inventory),
      }) as InventoryTaskTemplateResolver)
    : inventory;
  const store = new InMemoryProcedureStore();
  let id = 0;
  const application = new ProcedureEngineApplication(
    store,
    { now: () => new Date('2026-11-29T08:00:00.000Z') },
    { next: () => `id-${(id += 1).toString().padStart(5, '0')}` },
    gateway,
  );
  const draft = await application.createDefinition(designer, DEFINITION);
  const definition = await application.publishDefinition(designer, draft.id);
  const started = await application.startInstance(requester, {
    workspaceLink: WORKSPACE_LINK,
    definitionId: definition.id,
    title: 'Thi công trạm',
    idempotencyKey: 'start',
  });
  const submit = () => application.applyAction(requester, started.id, { action: 'complete', idempotencyKey: 'k-s' });
  const read = async (): Promise<ProcedureInstance> => {
    const found = (await store.read(TENANT)).instances.find((item) => item.id === started.id);
    if (!found) throw new Error('missing');
    return found;
  };
  return { application, inventory, store, instanceId: started.id, submit, read };
}

const stepNamed = (instance: ProcedureInstance, name: string) => {
  const found = instance.steps.find((item) => item.name === name);
  if (!found) throw new Error(`thiếu bước ${name}`);
  return found;
};

describe('Giữ chỗ vật tư thật của Quy trình', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  it('bước có vật tư vừa tới thì tạo giữ chỗ thật theo khoá ổn định, nguồn là hồ sơ, ghi mã vào bước', async () => {
    const { inventory, instanceId, submit, read } = await setup();
    await submit();

    const instance = await read();
    const work = stepNamed(instance, 'Thi công');
    expect(instance.currentStepId).toBe(work.id);
    expect(work.materialReservations).toEqual(['RSV-1']);
    expect(work.materialCheck?.state).toBe('ok');
    expect(inventory.reserveCalls).toHaveLength(1);
    expect(inventory.reserveCalls[0]).toMatchObject({
      idempotencyKey: `procedure:${instanceId}:${work.id}:VT-01`,
      instanceId,
      items: [{ materialCode: 'VT-01', warehouseCode: 'KHO-A', quantityReserved: 4 }],
    });
    expect(inventory.available('VT-01')).toBe(6);
  });

  it('chia dòng cần nhiều hơn một kho chứa vào nhiều kho, kho nhiều hàng nhất trước', async () => {
    const { inventory, submit, read } = await setup({ stock: { 'VT-01': { 'KHO-A': 1, 'KHO-B': 3, 'KHO-C': 5 } } });
    await submit();
    expect(inventory.reserveCalls[0]?.items).toEqual([
      { materialCode: 'VT-01', warehouseCode: 'KHO-C', quantityReserved: 4 },
    ]);
    expect((await read()).steps.find((item) => item.name === 'Thi công')?.materialReservations).toHaveLength(1);

    const split = await setup({ stock: { 'VT-01': { 'KHO-A': 1, 'KHO-B': 3 } } });
    await split.submit();
    expect(split.inventory.reserveCalls[0]?.items).toEqual([
      { materialCode: 'VT-01', warehouseCode: 'KHO-B', quantityReserved: 3 },
      { materialCode: 'VT-01', warehouseCode: 'KHO-A', quantityReserved: 1 },
    ]);
  });

  it('thiếu hàng thì không giữ chỗ, bước báo thiếu và vẫn bị chặn hoàn thành như trước', async () => {
    const { application, inventory, instanceId, submit, read } = await setup({ stock: { 'VT-01': { 'KHO-A': 2 } } });
    await submit();

    const work = stepNamed(await read(), 'Thi công');
    expect(work.materialCheck?.state).toBe('short');
    expect(work.materialReservations).toBeUndefined();
    expect(inventory.reserveCalls).toHaveLength(0);
    await expect(
      application.applyAction(worker, instanceId, { action: 'complete', idempotencyKey: 'k-r' }),
    ).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining('chưa đủ vật tư') });
  });

  it('Kho báo thiếu tồn lúc giữ (hồ sơ khác giữ trước) thì bước báo thiếu và không để lại phiếu nào', async () => {
    const { inventory, submit, read } = await setup();
    // Phép kiểm thấy đủ, nhưng lúc giữ Kho từ chối vì thiếu.
    jest.spyOn(inventory, 'reserveMaterials').mockRejectedValueOnce(new InventoryReservationShortageError('thiếu'));
    await submit();
    const work = stepNamed(await read(), 'Thi công');
    expect(work.materialReservations).toBeUndefined();
    expect(inventory.open()).toHaveLength(0);
  });

  it('hoàn thành bước: cộng lại phần tự giữ để không tự chặn mình, rồi nhả giữ chỗ trả hàng về kho', async () => {
    const { application, inventory, instanceId, submit, read } = await setup({ stock: { 'VT-01': { 'KHO-A': 4 } } });
    await submit();
    expect(inventory.available('VT-01')).toBe(0); // 4/4 đã giữ: tồn khả dụng bằng 0

    await application.applyAction(worker, instanceId, { action: 'complete', idempotencyKey: 'k-r' });

    const instance = await read();
    expect(stepNamed(instance, 'Thi công').materialReservations).toBeUndefined();
    expect(instance.pendingReservationReleases).toBeUndefined();
    expect(inventory.open()).toHaveLength(0);
    expect(inventory.available('VT-01')).toBe(4);
  });

  it('nhả lỗi: hành động vẫn thành công, ghi log cảnh báo, giữ mã để thử lại; lần sau nhả được thì xoá mã', async () => {
    const { application, inventory, instanceId, submit, read } = await setup();
    await submit();
    inventory.failRelease = true;

    await application.applyAction(worker, instanceId, { action: 'complete', idempotencyKey: 'k-r' });

    let instance = await read();
    expect(instance.currentStepId).toBe(stepNamed(instance, 'Xác nhận').id);
    expect(instance.pendingReservationReleases).toEqual(['RSV-1']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('RSV-1'));
    expect(inventory.open()).toHaveLength(1);

    // Kho hồi phục; lần hồ sơ đổi trạng thái kế tiếp nhả nốt.
    inventory.failRelease = false;
    await application.applyAction(approver, instanceId, { action: 'approve', idempotencyKey: 'k-a' });
    instance = await read();
    expect(instance.status).toBe('completed');
    expect(instance.pendingReservationReleases).toBeUndefined();
    expect(inventory.open()).toHaveLength(0);
  });

  it('quét định kỳ nhả nốt phiếu nhả lỗi và báo số hồ sơ còn tồn', async () => {
    const { application, inventory, instanceId, submit, read } = await setup();
    await submit();
    inventory.failRelease = true;
    await application.applyAction(worker, instanceId, { action: 'complete', idempotencyKey: 'k-r' });

    expect(await application.sweepPendingReservationReleases(TENANT)).toBe(1);
    inventory.failRelease = false;
    expect(await application.sweepPendingReservationReleases(TENANT)).toBe(0);
    expect((await read()).pendingReservationReleases).toBeUndefined();
    expect(inventory.open()).toHaveLength(0);
  });

  it('huỷ hồ sơ khi đang giữ vật tư thì nhả giữ chỗ', async () => {
    const { application, inventory, instanceId, submit, read } = await setup();
    await submit();
    expect(inventory.open()).toHaveLength(1);

    await application.applyAction(requester, instanceId, { action: 'cancel', idempotencyKey: 'k-c' }).catch(async () => {
      // Người khởi tạo không có thao tác huỷ ở bước này: dùng đường huỷ của dịch vụ.
      await application.cancelInstanceForService(TENANT, instanceId, { reason: 'Huỷ thử nghiệm' });
    });

    expect(inventory.open()).toHaveLength(0);
    expect((await read()).pendingReservationReleases).toBeUndefined();
    expect(stepNamed(await read(), 'Thi công').materialReservations).toBeUndefined();
  });

  it('trả bước về làm lại thì nhả phiếu cũ và giữ phiếu mới (khoá cũ đã đóng nên thử khoá kế tiếp)', async () => {
    const { application, inventory, instanceId, submit, read } = await setup();
    await submit();
    await application.applyAction(worker, instanceId, { action: 'complete', idempotencyKey: 'k-r' });
    expect(inventory.open()).toHaveLength(0);

    await application.applyAction(approver, instanceId, { action: 'return', idempotencyKey: 'k-back' });

    const instance = await read();
    const work = stepNamed(instance, 'Thi công');
    expect(instance.currentStepId).toBe(work.id);
    expect(work.materialReservations).toEqual(['RSV-2']);
    expect(inventory.reserveCalls.map((call) => call.idempotencyKey)).toEqual([
      `procedure:${instanceId}:${work.id}:VT-01`,
      `procedure:${instanceId}:${work.id}:VT-01`,
      `procedure:${instanceId}:${work.id}:VT-01:2`,
    ]);
    expect(inventory.open().map((item) => item.code)).toEqual(['RSV-2']);
  });

  it('kiểm lại tồn khi đang giữ chỗ không giữ thêm phiếu', async () => {
    const { application, inventory, instanceId, submit, read } = await setup();
    await submit();
    await application.recheckStepMaterials(worker, instanceId);
    expect(inventory.reservations).toHaveLength(1);
    expect(stepNamed(await read(), 'Thi công').materialReservations).toEqual(['RSV-1']);
  });

  it('kiểm lại tồn sau khi bổ sung hàng thì giữ chỗ được', async () => {
    const { application, inventory, instanceId, submit, read } = await setup({ stock: { 'VT-01': { 'KHO-A': 1 } } });
    await submit();
    expect(stepNamed(await read(), 'Thi công').materialReservations).toBeUndefined();

    inventory.stock.get('VT-01')?.set('KHO-A', 5);
    const refreshed = await application.recheckStepMaterials(worker, instanceId);
    expect(stepNamed(refreshed, 'Thi công').materialReservations).toEqual(['RSV-1']);
    expect(stepNamed(refreshed, 'Thi công').materialCheck?.state).toBe('ok');
  });

  it('Kho lỗi lúc giữ: hồ sơ vẫn chạy, không có phiếu, ghi log cảnh báo; lần kiểm lại sau đó giữ được', async () => {
    const { application, inventory, instanceId, submit, read } = await setup();
    inventory.failReserve = true;
    await submit();
    expect(stepNamed(await read(), 'Thi công').materialReservations).toBeUndefined();
    expect(warn).toHaveBeenCalled();

    inventory.failReserve = false;
    const refreshed = await application.recheckStepMaterials(worker, instanceId);
    expect(stepNamed(refreshed, 'Thi công').materialReservations).toEqual(['RSV-1']);
  });

  it('cổng Kho cũ không có giữ chỗ: chỉ kiểm tồn như trước, không lỗi', async () => {
    const { application, inventory, instanceId, submit, read } = await setup({ legacyGateway: true });
    await submit();
    const work = stepNamed(await read(), 'Thi công');
    expect(work.materialCheck?.state).toBe('ok');
    expect(work.materialReservations).toBeUndefined();
    expect(inventory.reserveCalls).toHaveLength(0);
    await expect(
      application.applyAction(worker, instanceId, { action: 'complete', idempotencyKey: 'k-r' }),
    ).resolves.toBeDefined();
  });

  it('quy trình không có vật tư không đụng tới Kho', async () => {
    const inventory = new FakeInventory({});
    const reserve = jest.spyOn(inventory, 'reserveMaterials');
    const application = new ProcedureEngineApplication(
      new InMemoryProcedureStore(),
      { now: () => new Date('2026-11-29T08:00:00.000Z') },
      { next: () => `id-${Math.random().toString(16).slice(2)}` },
      inventory,
    );
    const draft = await application.createDefinition(designer, {
      ...DEFINITION,
      code: 'KHONG-VT',
      steps: DEFINITION.steps.map((item) => ({ ...item, materials: undefined })),
    });
    const definition = await application.publishDefinition(designer, draft.id);
    const started = await application.startInstance(requester, {
      workspaceLink: WORKSPACE_LINK,
      definitionId: definition.id,
      title: 'Không vật tư',
      idempotencyKey: 'start-2',
    });
    await application.applyAction(requester, started.id, { action: 'complete', idempotencyKey: 'a' });
    await application.applyAction(worker, started.id, { action: 'complete', idempotencyKey: 'b' });
    const done = await application.applyAction(approver, started.id, { action: 'approve', idempotencyKey: 'c' });
    expect(done.status).toBe('completed');
    expect(reserve).not.toHaveBeenCalled();
  });
});
