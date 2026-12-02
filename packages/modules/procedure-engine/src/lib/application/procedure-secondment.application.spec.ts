import type {
  CreateProcedureDefinitionRequest,
  ProcedureInstance,
} from '@enterprise-platform/contracts-procedure-engine';
import type { ProcedureActor } from '../domain/procedure-authorization.js';
import { InMemoryProcedureStore } from '../infrastructure/in-memory-procedure-store.js';
import type { DirectManagerResolver } from './direct-manager.port.js';
import { ProcedureEngineApplication } from './procedure-engine.application.js';
import type { ProcedureClock, ProcedureIdGenerator } from './procedure-store.port.js';

/**
 * Lệnh điều động của HRM mở hồ sơ theo cấu trúc y "Quy trình điều động nhân viên" (QT-DD-NV) đang chạy thật:
 * B1 'Người khởi tạo' (vai S, 'everyone') → B2 'Quản lý kiểm tra' (A, quản lý trực tiếp của người khởi tạo, dự phòng
 * Trưởng phòng HC-TH) → B3 'Phòng HC-NS kiểm tra' (A, chức danh Trưởng phòng HC-TH) → B4 'Trình Lãnh Đạo Duyệt' (A, TGĐ).
 * Người khởi tạo là NHÂN VIÊN được điều động; HCNS là người tạo thay.
 */
const TENANT = 'tenant-dd';
const EMPLOYEE = 'nhan-vien';
const HCNS = '6f0b2a5e-1111-4a4a-9a9a-000000000001';
const POS_EMPLOYEE_MANAGER = 'pos-truong-phong-ky-thuat';
const POS_HCTH = 'pos-truong-phong-hcth';
const POS_TGD = 'pos-tong-giam-doc';

class FixedClock implements ProcedureClock {
  now(): Date {
    return new Date('2026-12-02T08:00:00.000Z');
  }
}
class SequentialIds implements ProcedureIdGenerator {
  private value = 0;
  next(): string {
    this.value += 1;
    return `id-${this.value.toString().padStart(5, '0')}`;
  }
}

const designer: ProcedureActor = {
  tenantId: TENANT,
  userId: 'designer',
  membershipId: 'designer',
  displayName: 'designer',
  canDesign: true,
  canPublish: true,
  canCreateInstances: true,
  isOverride: true,
  organizationUnitIds: [],
  positionIds: [],
};

const definitionInput: CreateProcedureDefinitionRequest = {
  code: 'QT-DD-NV',
  name: 'Quy trình điều động nhân viên',
  kind: 'process',
  category: 'admin_hr',
  steps: [
    { key: 'B4', order: 1, name: 'Người khởi tạo', assignments: [{ role: 'S', subjectType: 'everyone', subjectId: 'everyone' }] },
    {
      key: 'B1',
      order: 2,
      name: 'Quản lý kiểm tra',
      assignments: [
        {
          role: 'A',
          subjectType: 'initiator_manager',
          subjectId: '',
          subjectLabel: 'Quản lý trực tiếp của người khởi tạo',
          managerFallback: { subjectType: 'position', subjectId: POS_HCTH, subjectLabel: 'Trưởng phòng Hành chính - Tổng hợp' },
        },
      ],
    },
    {
      key: 'B2',
      order: 3,
      name: 'Phòng HC-NS kiểm tra',
      assignments: [{ role: 'A', subjectType: 'position', subjectId: POS_HCTH, subjectLabel: 'Trưởng phòng Hành chính - Tổng hợp' }],
    },
    {
      key: 'B3',
      order: 4,
      name: 'Trình Lãnh Đạo Duyệt',
      assignments: [{ role: 'A', subjectType: 'position', subjectId: POS_TGD, subjectLabel: 'Tổng Giám đốc' }],
    },
  ],
} as never;

function setup(chainOf: DirectManagerResolver['chain']) {
  const store = new InMemoryProcedureStore();
  const application = new ProcedureEngineApplication(store, new FixedClock(), new SequentialIds(), undefined, undefined, {
    chain: chainOf,
  });
  return { store, application };
}

async function created(application: ProcedureEngineApplication, store: InMemoryProcedureStore) {
  const draft = await application.createDefinition(designer, definitionInput);
  const definition = await application.publishDefinition(designer, draft.id);
  const result = await application.createInstance(TENANT, {
    definitionId: definition.id,
    title: 'Lệnh điều động ĐĐ-2026-0001',
    sourceType: 'hrm_secondment',
    sourceId: 'order-1',
    idempotencyKey: 'order-1',
    initiatedBy: EMPLOYEE,
    initiatedByName: 'Nhân viên được điều động',
    autoCompleteInitiatorStep: true,
    createdOnBehalfBy: { userId: HCNS, name: 'HCNS Nguyễn B' },
    expectedDefinitionSnapshot: definition,
  });
  const instance = (await store.read(TENANT)).instances.find((item) => item.id === result.id) as ProcedureInstance;
  return { result, instance };
}

describe('Lệnh điều động mở hồ sơ QT-DD-NV thay nhân viên', () => {
  it('người khởi tạo là nhân viên; bước vai S xong ngay; bước 2 giao quản lý trực tiếp của NHÂN VIÊN; ghi người tạo thay', async () => {
    const calls: string[] = [];
    const { application, store } = setup(async (_tenant, userId) => {
      calls.push(userId);
      return {
        initiatorPositionId: 'pos-nhan-vien',
        chain: [{ positionId: POS_EMPLOYEE_MANAGER, positionName: 'Trưởng phòng Kỹ thuật', holderUserIds: ['truong-phong-kt'] }],
      };
    });
    const { result, instance } = await created(application, store);
    expect(result.autoComplete).toEqual({ status: 'completed' });
    expect(result.currentStepName).toBe('Quản lý kiểm tra');
    expect(instance.initiatedBy).toBe(EMPLOYEE);
    expect(calls).toContain(EMPLOYEE);
    expect(calls).not.toContain(HCNS);
    const current = instance.steps.find((item) => item.id === instance.currentStepId);
    expect(current?.assignments).toEqual([
      expect.objectContaining({ role: 'A', subjectType: 'position', subjectId: POS_EMPLOYEE_MANAGER }),
    ]);
    expect(instance.createdOnBehalfBy).toEqual({ userId: HCNS, name: 'HCNS Nguyễn B' });
    expect(instance.activity.find((entry) => entry.action === 'start')?.summary).toContain('do HCNS Nguyễn B tạo thay');
    // Không uỷ quyền vai S cho HCNS (người tạo thay chỉ được ghi nhận).
    expect(instance.delegations ?? []).toEqual([]);
  });

  it('nhân viên không có quản lý theo sơ đồ: bước 2 rơi về người dự phòng (Trưởng phòng HC-TH)', async () => {
    const { application, store } = setup(async () => ({ initiatorPositionId: 'pos-nhan-vien', chain: [] }));
    const { instance } = await created(application, store);
    const current = instance.steps.find((item) => item.id === instance.currentStepId);
    expect(current?.assignments).toEqual([expect.objectContaining({ subjectType: 'position', subjectId: POS_HCTH })]);
  });

  it('lệnh điều động có hiệu lực sau khi hồ sơ (đơn khác) đã chờ ở bước quản lý: giao lại cho QLTT; bước đã qua giữ nguyên', async () => {
    let acting = false;
    const { application, store } = setup(async () => ({
      initiatorPositionId: 'pos-nhan-vien',
      chain: [
        ...(acting
          ? [{ positionId: 'pos-pm', positionName: 'Chủ nhiệm (quản lý trực tiếp tạm thời)', holderUserIds: ['pm'], actingUserId: 'pm' }]
          : []),
        { positionId: POS_EMPLOYEE_MANAGER, positionName: 'Trưởng phòng Kỹ thuật', holderUserIds: ['truong-phong-kt'] },
      ],
    }));
    const { instance } = await created(application, store);
    expect(instance.steps.find((item) => item.id === instance.currentStepId)?.assignments[0]).toMatchObject({
      subjectId: POS_EMPLOYEE_MANAGER,
    });
    acting = true;
    expect(await application.refreshInitiatorManagersForService(TENANT, EMPLOYEE)).toEqual({ refreshed: [instance.id] });
    const after = (await store.read(TENANT)).instances.find((item) => item.id === instance.id) as ProcedureInstance;
    const step = after.steps.find((item) => item.id === after.currentStepId);
    expect(step?.assignments).toEqual([expect.objectContaining({ role: 'A', subjectType: 'user', subjectId: 'pm' })]);
    expect(after.activity[0]).toMatchObject({ action: 'manager_refresh' });
    // Bước vai S đã qua giữ nguyên; gọi lại không đổi gì thêm.
    expect(after.steps.find((item) => item.key === 'B4')?.status).toBe('completed');
    expect(await application.refreshInitiatorManagersForService(TENANT, EMPLOYEE)).toEqual({ refreshed: [] });
    // Huỷ QLTT: bước quay lại quản lý cũ.
    acting = false;
    expect(await application.refreshInitiatorManagersForService(TENANT, EMPLOYEE)).toEqual({ refreshed: [instance.id] });
  });
});
