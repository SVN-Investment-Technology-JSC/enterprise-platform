import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  CreateProcedureDefinitionRequest,
  ProcedureAttributeValue,
  ProcedureInstance,
} from '@enterprise-platform/contracts-procedure-engine';
import type { ProcedureActor } from '../domain/procedure-authorization.js';
import { InMemoryProcedureStore } from '../infrastructure/in-memory-procedure-store.js';
import type { DirectManagerChain, DirectManagerResolver } from './direct-manager.port.js';
import { ProcedureEngineApplication } from './procedure-engine.application.js';
import type { ProcedureClock, ProcedureIdGenerator } from './procedure-store.port.js';

/**
 * Định nghĩa do Kinh doanh biên dịch từ sơ đồ luồng duyệt (bản mẫu dùng chung với `approval-flow-compile.spec.ts` của
 * module Bán hàng) chạy thật trên máy chạy quy trình: chọn nhánh theo điều kiện, giao người duyệt, tuần tự và song song,
 * từ chối, người theo dõi, ẩn khỏi màn Quy trình, khoá sửa.
 */

const FIXTURE = join(
  __dirname,
  '../../../../crm/src/lib/domain/__fixtures__/approval-flow-quote.definition.json',
);
const definitionBody = (): CreateProcedureDefinitionRequest => JSON.parse(readFileSync(FIXTURE, 'utf8'));

const TENANT = 'tenant-managed';
const QUOTE_SOURCE_ID = '3f2b8a40-0000-4000-8000-000000000001';

class FixedClock implements ProcedureClock {
  constructor(private readonly at = '2026-12-15T08:00:00.000Z') {}
  now(): Date {
    return new Date(this.at);
  }
}
class SequentialIds implements ProcedureIdGenerator {
  private value = 0;
  next(): string {
    this.value += 1;
    return `id-${this.value.toString().padStart(5, '0')}`;
  }
}
class FakeManagers implements DirectManagerResolver {
  result: DirectManagerChain = { chain: [] };
  async chain(): Promise<DirectManagerChain> {
    return this.result;
  }
}

function person(userId: string, extra: Partial<ProcedureActor> = {}): ProcedureActor {
  return {
    tenantId: TENANT,
    userId,
    membershipId: userId,
    displayName: userId,
    canDesign: false,
    canPublish: false,
    canCreateInstances: true,
    isOverride: false,
    organizationUnitIds: [],
    positionIds: [],
    ...extra,
  };
}
const designer = person('designer', { canDesign: true, canPublish: true, canDeleteDefinitions: true });
const admin = person('admin', { canDesign: true, canPublish: true, isOverride: true });
const ceo = person('u-tgd', { positionIds: ['pos-tgd'] });
const unitHead = person('u-tp-kd', { organizationUnitIds: ['unit-kd'] });
const backup = person('u-backup');
const accountant1 = person('u-ketoan-1');
const accountant2 = person('u-ketoan-2');
const outsider = person('u-la');
const salesUuid = '11111111-1111-4111-8111-111111111111';

const money = (value: number): ProcedureAttributeValue => ({ type: 'money', value });
const num = (value: number): ProcedureAttributeValue => ({ type: 'number', value });

function setup(clock = new FixedClock(), managers: DirectManagerResolver = new FakeManagers()) {
  const store = new InMemoryProcedureStore();
  const application = new ProcedureEngineApplication(store, clock, new SequentialIds(), undefined, undefined, managers);
  return { store, application };
}

async function publishFlow(application: ProcedureEngineApplication, version = 1) {
  return application.createManagedDefinition(TENANT, {
    source: 'crm',
    ref: 'flow-1',
    version,
    definition: { ...definitionBody(), code: `CRM-QUOTE-FLOW1-V${version}` },
  });
}

const currentName = (instance: ProcedureInstance) => instance.steps.find((step) => step.id === instance.currentStepId)?.name;

async function submit(
  application: ProcedureEngineApplication,
  definitionId: string,
  values: Record<string, ProcedureAttributeValue>,
  extra: { key?: string; observerIds?: string[] } = {},
) {
  const created = await application.createInstance(TENANT, {
    definitionId,
    title: 'Duyệt báo giá BG-1',
    sourceType: 'crm_quote',
    sourceId: QUOTE_SOURCE_ID,
    idempotencyKey: extra.key ?? `k-${JSON.stringify(values)}`,
    initiatedBy: salesUuid,
    initiatedByName: 'Nhân viên kinh doanh',
    autoCompleteInitiatorStep: true,
    attributeValues: values,
    ...(extra.observerIds ? { observerIds: extra.observerIds } : {}),
  });
  return { created, instance: await application.getInstance(admin, created.id) };
}

describe('Định nghĩa do Kinh doanh quản lý (luồng duyệt)', () => {
  it('công bố ngay, gọi lại cùng phiên bản thì trả bản cũ, phiên bản mới là định nghĩa mới', async () => {
    const { application } = setup();
    const first = await publishFlow(application);
    const again = await publishFlow(application);
    expect(again.id).toBe(first.id);
    const second = await publishFlow(application, 2);
    expect(second.id).not.toBe(first.id);
    const published = await application.getPublishedDefinitionForService(TENANT, first.id);
    expect(published).toMatchObject({ status: 'published', managedBy: { source: 'crm', ref: 'flow-1', version: 1 } });
  });

  it('ẩn khỏi danh sách quy trình và danh sách mở hồ sơ, không sửa hay xoá được ở Quy trình', async () => {
    const { application } = setup();
    const definition = await publishFlow(application);
    const workspace = await application.getWorkspace(designer);
    expect(workspace.definitions.map((item) => item.id)).not.toContain(definition.id);
    const startable = await application.listStartableDefinitions(person('u-bat-ky'));
    expect(startable.map((item) => item.id)).not.toContain(definition.id);

    const steps = definitionBody().steps;
    await expect(application.updateDefinition(designer, definition.id, { steps })).rejects.toThrow(/do phân hệ khác quản lý/);
    await expect(application.reviseDefinition(designer, definition.id)).rejects.toThrow(/do phân hệ khác quản lý/);
    await expect(application.archiveDefinition(designer, definition.id)).rejects.toThrow(/do phân hệ khác quản lý/);
    await expect(application.deleteDefinition(designer, definition.id)).rejects.toThrow(/do phân hệ khác quản lý/);
    await expect(application.setDefinitionCategory(designer, definition.id, 'x')).rejects.toThrow(/do phân hệ khác quản lý/);
  });

  it('định nghĩa sai luật công bố bị Quy trình từ chối kèm lý do', async () => {
    const { application } = setup();
    const body = definitionBody();
    await expect(
      application.createManagedDefinition(TENANT, {
        source: 'crm',
        ref: 'bad',
        version: 1,
        definition: { ...body, steps: body.steps.map((step) => (step.key === 'B1' ? { ...step, assignments: [] } : step)) },
      }),
    ).rejects.toThrow(/chưa được phân vai/);
  });

  it('giá trị lớn đi nhánh Tổng giám đốc rồi bước kế toán chung (song song: cả hai phải duyệt)', async () => {
    const { application } = setup();
    const definition = await publishFlow(application);
    const { instance } = await submit(application, definition.id, {
      'process:tong_gia_tri': money(2_000_000_000),
      'process:bien_loi_nhuan': num(30),
      'process:chiet_khau_binh_quan': num(1),
    });
    expect(currentName(instance)).toBe('Tổng giám đốc duyệt');
    expect((await application.getWorkspace(outsider)).instances.find((item) => item.id === instance.id)?.authorization?.availableActions ?? []).not.toContain('approve');

    const afterCeo = await application.applyAction(ceo, instance.id, { action: 'approve', idempotencyKey: 'a1' });
    expect(currentName(afterCeo)).toBe('Kế toán kiểm tra');
    const afterFirst = await application.applyAction(accountant1, instance.id, { action: 'approve', idempotencyKey: 'a2' });
    expect(afterFirst.status).toBe('running');
    const done = await application.applyAction(accountant2, instance.id, { action: 'approve', idempotencyKey: 'a3' });
    expect(done.status).toBe('completed');
  });

  it('điều kiện HOẶC: biên thấp đi nhánh trưởng đơn vị; chiết khấu cao cũng vậy', async () => {
    const { application } = setup();
    const definition = await publishFlow(application);
    const low = await submit(application, definition.id, {
      'process:tong_gia_tri': money(50_000_000),
      'process:bien_loi_nhuan': num(5),
      'process:chiet_khau_binh_quan': num(1),
    });
    expect(currentName(low.instance)).toBe('Trưởng đơn vị kinh doanh duyệt');
    const high = await submit(application, definition.id, {
      'process:tong_gia_tri': money(50_000_000),
      'process:bien_loi_nhuan': num(30),
      'process:chiet_khau_binh_quan': num(20),
    });
    expect(currentName(high.instance)).toBe('Trưởng đơn vị kinh doanh duyệt');
    const approved = await application.applyAction(unitHead, low.instance.id, { action: 'approve', idempotencyKey: 'u1' });
    expect(currentName(approved)).toBe('Kế toán kiểm tra');
  });

  it('thứ tự xét nhánh: giá trị lớn thắng biên thấp; nhóm VIP không có bước duyệt riêng nhưng vẫn qua bước kế toán chung', async () => {
    const { application } = setup();
    const definition = await publishFlow(application);
    const both = await submit(application, definition.id, { 'process:tong_gia_tri': money(5_000_000_000), 'process:bien_loi_nhuan': num(1) });
    expect(currentName(both.instance)).toBe('Tổng giám đốc duyệt');
    const vip = await submit(application, definition.id, {
      'process:tong_gia_tri': money(10_000_000),
      'process:bien_loi_nhuan': num(40),
      'process:chiet_khau_binh_quan': num(0),
      'process:nhom_khach_hang': { type: 'select', value: 'grp-vip' },
    });
    expect(currentName(vip.instance)).toBe('Kế toán kiểm tra');
  });

  it('"Người tạo thuộc đơn vị/chức danh" và "không thuộc": công thức max của thuộc tính 0/1 chọn đúng nhánh', async () => {
    const { application } = setup();
    const definition = await publishFlow(application);
    const small = { 'process:tong_gia_tri': money(10_000_000), 'process:bien_loi_nhuan': num(30), 'process:chiet_khau_binh_quan': num(2) };
    // Thuộc "Phó phòng" (nút thứ hai của dòng) và đơn nhỏ: duyệt thẳng, sang bước kế toán chung.
    const member = await submit(application, definition.id, { ...small, 'process:ntt_unittn': num(0), 'process:ntt_pospho': num(1) }, { key: 'org1' });
    expect(currentName(member.instance)).toBe('Kế toán kiểm tra');
    // Thuộc đơn vị nhưng đơn từ 25 triệu: nhóm VÀ của nhánh 4 không thỏa, nhánh 5 cần "không thuộc": về nhánh còn lại.
    const bigger = await submit(application, definition.id, { ...small, 'process:tong_gia_tri': money(25_000_000), 'process:ntt_unittn': num(1), 'process:ntt_pospho': num(0) }, { key: 'org2' });
    expect(currentName(bigger.instance)).toBe('Quản lý trực tiếp duyệt');
    // Không thuộc, không phải khách VIP/đại lý, giá trị trong [20 triệu; 30 triệu): nhánh 5 duyệt thẳng.
    const outside = await submit(application, definition.id, { ...small, 'process:tong_gia_tri': money(25_000_000), 'process:ntt_unittn': num(0), 'process:ntt_pospho': num(0), 'process:nhom_khach_hang': { type: 'select', value: 'grp-xyz' } }, { key: 'org3' });
    expect(currentName(outside.instance)).toBe('Quản lý trực tiếp duyệt');
    const outsideNoGroup = await submit(application, definition.id, { ...small, 'process:tong_gia_tri': money(25_000_000), 'process:ntt_unittn': num(0), 'process:ntt_pospho': num(0), 'process:nhom_khach_hang': { type: 'select', value: '__none__' } }, { key: 'org4' });
    expect(currentName(outsideNoGroup.instance)).toBe('Kế toán kiểm tra');
    // Không đọc được sơ đồ tổ chức (không có thuộc tính): điều kiện theo đơn vị sai, rơi nhánh còn lại.
    const unknown = await submit(application, definition.id, small, { key: 'org5' });
    expect(currentName(unknown.instance)).toBe('Quản lý trực tiếp duyệt');
  });

  it('không nhánh nào thỏa mãn thì vào nhánh "Còn lại": quản lý trực tiếp, hoặc người dự phòng khi không có quản lý', async () => {
    const managers = new FakeManagers();
    managers.result = { chain: [{ positionId: 'pos-tp', positionName: 'Trưởng phòng', holderUserIds: ['u-tp'] }] };
    const { application } = setup(new FixedClock(), managers);
    const definition = await publishFlow(application);
    const normal = { 'process:tong_gia_tri': money(10_000_000), 'process:bien_loi_nhuan': num(30), 'process:chiet_khau_binh_quan': num(2) };
    const withManager = await submit(application, definition.id, normal, { key: 'm1' });
    expect(currentName(withManager.instance)).toBe('Quản lý trực tiếp duyệt');
    const step = withManager.instance.steps.find((item) => item.id === withManager.instance.currentStepId);
    expect(step?.assignments.map((item) => [item.subjectType, item.subjectId])).toEqual([['position', 'pos-tp']]);

    managers.result = { chain: [] };
    const noManager = await submit(application, definition.id, normal, { key: 'm2' });
    const fallbackStep = noManager.instance.steps.find((item) => item.id === noManager.instance.currentStepId);
    expect(fallbackStep?.assignments.map((item) => [item.subjectType, item.subjectId])).toEqual([['user', 'u-backup']]);
    const view = (await application.getWorkspace(backup)).instances.find((item) => item.id === noManager.instance.id);
    expect(view?.authorization?.availableActions).toContain('approve');
  });

  it('thiếu giá trị (biên không tính được) rơi vào nhánh mặc định thay vì lọt nhánh "< X"', async () => {
    const { application } = setup();
    const definition = await publishFlow(application);
    const { instance } = await submit(application, definition.id, { 'process:tong_gia_tri': money(10_000_000) });
    expect(currentName(instance)).toBe('Quản lý trực tiếp duyệt');
  });

  it('giá trị lạ (thuộc tính không có, lựa chọn ngoài danh sách) bị bỏ qua, không làm hỏng việc gửi duyệt', async () => {
    const { application } = setup();
    const definition = await publishFlow(application);
    const { instance } = await submit(application, definition.id, {
      'process:tong_gia_tri': money(2_000_000_000),
      'process:khong_co_thuoc_tinh_nay': num(1),
      'process:nhom_khach_hang': { type: 'select', value: 'nhom-khong-co-trong-dieu-kien' },
    });
    expect(currentName(instance)).toBe('Tổng giám đốc duyệt');
  });

  it('từ chối kết thúc hồ sơ', async () => {
    const { application } = setup();
    const definition = await publishFlow(application);
    const { instance } = await submit(application, definition.id, { 'process:tong_gia_tri': money(2_000_000_000) });
    const rejected = await application.applyAction(ceo, instance.id, { action: 'reject', comment: 'Giá thấp', idempotencyKey: 'r1' });
    expect(rejected.status).toBe('rejected');
  });

  it('người theo dõi được ghi vào hồ sơ (chỉ nhận mã hợp lệ, bỏ trùng)', async () => {
    const { application } = setup();
    const definition = await publishFlow(application);
    const follower = '22222222-2222-4222-8222-222222222222';
    const { instance } = await submit(
      application,
      definition.id,
      { 'process:tong_gia_tri': money(2_000_000_000) },
      { observerIds: [follower, follower.toUpperCase(), 'khong-phai-uuid'] },
    );
    expect(instance.observerIds).toEqual([follower]);
  });

  it('hồ sơ đang chạy giữ định nghĩa cũ khi luồng có phiên bản mới', async () => {
    const { application } = setup();
    const v1 = await publishFlow(application, 1);
    const { instance } = await submit(application, v1.id, { 'process:tong_gia_tri': money(2_000_000_000) }, { key: 'old' });
    const v2 = await publishFlow(application, 2);
    expect(v2.id).not.toBe(v1.id);
    const stillOld = await application.getInstance(admin, instance.id);
    expect(stillOld.definitionId).toBe(v1.id);
    const done = await application.applyAction(ceo, instance.id, { action: 'approve', idempotencyKey: 'old-1' });
    expect(done.definitionId).toBe(v1.id);
  });

  it('bản cũ không còn hồ sơ chạy và quá một ngày thì được lưu trữ khi có bản mới', async () => {
    const store = new InMemoryProcedureStore();
    let at = '2026-12-10T08:00:00.000Z';
    const clock: ProcedureClock = { now: () => new Date(at) };
    const application = new ProcedureEngineApplication(store, clock, new SequentialIds(), undefined, undefined, new FakeManagers());
    const v1 = await publishFlow(application, 1);
    at = '2026-12-15T08:00:00.000Z';
    await publishFlow(application, 2);
    const state = await store.read(TENANT);
    expect(state.definitions.find((item) => item.id === v1.id)?.status).toBe('archived');
    expect(state.definitions.filter((item) => item.managedBy && item.status === 'published')).toHaveLength(1);
  });

  it('không tính vào hạn mức số quy trình của công ty', async () => {
    const store = new InMemoryProcedureStore();
    const gate = { assertWithinLimit: jest.fn().mockRejectedValue(new Error('hết hạn mức')) };
    const application = new ProcedureEngineApplication(store, new FixedClock(), new SequentialIds(), undefined, undefined, new FakeManagers(), undefined, undefined, undefined, undefined, gate as never);
    await expect(publishFlow(application)).resolves.toBeDefined();
    expect(gate.assertWithinLimit).not.toHaveBeenCalled();
  });
});
