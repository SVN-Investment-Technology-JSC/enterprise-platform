import type { AutoProjectUnit, DirectoryResponse } from '@enterprise-platform/contracts-workspace';
import {
  cleanAutoProjectUnits,
  loadAutoProjectUnits,
  planAutoMembers,
  previewAutoMembers,
} from './project-auto-units.js';
import { createProjectWithInitialTasks } from './project-initial-tasks.js';
import type { DirectoryService } from './directory.service.js';
import { ProjectService } from './project.service.js';
import type { ProjectRoleService } from './project-role.service.js';
import type { WorkItemService } from './work-item.service.js';
import type { WorkspaceActor } from './workspace.application.js';
import type { WorkspaceStore } from './workspace-store.port.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const KE_TOAN = id(1);
const GIAM_DOC = id(2);
const KE_TOAN_CON = id(3);
const CHUC_DANH_KT = id(11);
const CHUC_DANH_CON = id(13);

const actor: WorkspaceActor = {
  tenantId: 't1',
  userId: 'creator',
  displayName: 'Người tạo',
  isTenantAdmin: false,
  canManage: false,
  canWriteTasks: true,
  canWriteDocuments: true,
  canDeleteDocuments: true,
};
const admin: WorkspaceActor = { ...actor, isTenantAdmin: true, canManage: true };

/** Cây: Kế toán (có đơn vị con Kế toán thuế), Giám đốc; mỗi đơn vị một chức danh. */
function snapshot(extra: DirectoryResponse['people'] = []): DirectoryResponse {
  return {
    degraded: false,
    orgNodes: [
      { id: KE_TOAN, name: 'Kế toán', kind: 'unit' },
      { id: GIAM_DOC, name: 'Giám đốc', kind: 'unit' },
      { id: KE_TOAN_CON, name: 'Kế toán thuế', kind: 'unit', parentId: KE_TOAN },
      { id: CHUC_DANH_KT, name: 'Kế toán viên', kind: 'position', parentId: KE_TOAN },
      { id: id(12), name: 'Giám đốc điều hành', kind: 'position', parentId: GIAM_DOC },
      { id: CHUC_DANH_CON, name: 'Kế toán thuế viên', kind: 'position', parentId: KE_TOAN_CON },
    ],
    people: [
      { userId: 'ketoan1', displayName: 'An', unitNames: ['Kế toán'], orgNodeIds: [CHUC_DANH_KT, KE_TOAN] },
      { userId: 'thue1', displayName: 'Bình', unitNames: ['Kế toán thuế'], orgNodeIds: [CHUC_DANH_CON, KE_TOAN_CON, KE_TOAN] },
      { userId: 'gd1', displayName: 'Chi', unitNames: ['Giám đốc'], orgNodeIds: [id(12), GIAM_DOC] },
      ...extra,
    ],
  };
}

describe('cleanAutoProjectUnits', () => {
  const ok: AutoProjectUnit = { unitId: KE_TOAN, projectRoleId: 'member', includeChildren: false };
  it('nhận danh sách hợp lệ và rỗng', () => {
    expect(cleanAutoProjectUnits([ok])).toEqual([ok]);
    expect(cleanAutoProjectUnits([])).toEqual([]);
  });
  it('từ chối phòng ban trùng, vai chủ nhiệm, id hỏng, thiếu vai, quá 50 dòng', () => {
    expect(() => cleanAutoProjectUnits([ok, ok])).toThrow('một lần');
    expect(() => cleanAutoProjectUnits([{ ...ok, projectRoleId: 'owner' }])).toThrow('chủ nhiệm');
    expect(() => cleanAutoProjectUnits([{ ...ok, unitId: 'abc' }])).toThrow('không hợp lệ');
    expect(() => cleanAutoProjectUnits([{ ...ok, projectRoleId: '' }])).toThrow('vai trò');
    expect(() => cleanAutoProjectUnits('x')).toThrow('không hợp lệ');
    const many = Array.from({ length: 51 }, (_, n) => ({ ...ok, unitId: id(100 + n) }));
    expect(() => cleanAutoProjectUnits(many)).toThrow('tối đa 50');
  });
});

describe('loadAutoProjectUnits', () => {
  const storeWith = (value: unknown) => ({ settings: { get: async () => value } }) as unknown as WorkspaceStore;
  it('chưa cấu hình hoặc hỏng thì rỗng, dòng hỏng và trùng bị bỏ', async () => {
    expect(await loadAutoProjectUnits(storeWith(undefined), 't1')).toEqual([]);
    expect(await loadAutoProjectUnits(storeWith({ units: 'x' }), 't1')).toEqual([]);
    const loaded = await loadAutoProjectUnits(
      storeWith({
        units: [
          { unitId: KE_TOAN, projectRoleId: 'member', includeChildren: true },
          { unitId: KE_TOAN, projectRoleId: 'viewer' },
          { unitId: 'hỏng', projectRoleId: 'member' },
          null,
        ],
      }),
      't1',
    );
    expect(loaded).toEqual([{ unitId: KE_TOAN, projectRoleId: 'member', includeChildren: true }]);
  });
});

describe('planAutoMembers', () => {
  it('không gồm đơn vị con: chỉ người thuộc trực tiếp phòng ban', () => {
    const plan = planAutoMembers(snapshot(), [{ unitId: KE_TOAN, projectRoleId: 'member', includeChildren: false }]);
    expect(plan.members.map((m) => m.userId)).toEqual(['ketoan1']);
  });
  it('gồm đơn vị con: cả người ở đơn vị con', () => {
    const plan = planAutoMembers(snapshot(), [{ unitId: KE_TOAN, projectRoleId: 'member', includeChildren: true }]);
    expect(plan.members.map((m) => m.userId)).toEqual(['ketoan1', 'thue1']);
  });
  it('nhiều phòng ban: mỗi người một lần, vai mạnh hơn thắng, hoà thì phòng ban đứng trước', () => {
    const rank = (role: string) => (role === 'manager' ? 5 : role === 'member' ? 2 : 0);
    const people = [
      { userId: 'both', displayName: 'Cả hai', unitNames: [], orgNodeIds: [KE_TOAN, GIAM_DOC] },
    ];
    const plan = planAutoMembers(
      snapshot(people),
      [
        { unitId: KE_TOAN, projectRoleId: 'member', includeChildren: false },
        { unitId: GIAM_DOC, projectRoleId: 'manager', includeChildren: false },
      ],
      { rank },
    );
    expect(plan.members.filter((m) => m.userId === 'both')).toEqual([{ userId: 'both', role: 'manager' }]);
    expect(new Set(plan.members.map((m) => m.userId)).size).toBe(plan.members.length);
  });
  it('bỏ người trong danh sách loại (người tạo); người nghỉ việc không có trong people nên không được chọn', () => {
    const snap = { ...snapshot(), formerPeople: [{ userId: 'nghi', displayName: 'Đã nghỉ' }] };
    const plan = planAutoMembers(snap, [{ unitId: KE_TOAN, projectRoleId: 'member', includeChildren: true }], {
      skipUserIds: new Set(['ketoan1']),
    });
    expect(plan.members.map((m) => m.userId)).toEqual(['thue1']);
  });
  it('áp trần và báo số bị cắt', () => {
    const many = Array.from({ length: 400 }, (_, n) => ({
      userId: `u${n}`,
      displayName: `Người ${String(n).padStart(3, '0')}`,
      unitNames: [],
      orgNodeIds: [GIAM_DOC],
    }));
    const plan = planAutoMembers(snapshot(many), [{ unitId: GIAM_DOC, projectRoleId: 'member', includeChildren: false }]);
    expect(plan.members).toHaveLength(300);
    expect(plan.truncated).toBe(401 - 300);
  });
});

/** Store giả chỉ đủ cho cấu hình và thêm thành viên. */
function fixture(options: {
  units?: unknown;
  directory?: () => Promise<DirectoryResponse>;
  roles?: string[];
  addFails?: boolean;
  members?: string[];
} = {}) {
  const calls: { members: { userId: string; role: string }[]; notice?: unknown }[] = [];
  const saved: Record<string, unknown> = {};
  const existing = new Set(options.members ?? ['creator']);
  const store = {
    settings: {
      get: async (_t: string, key: string) => (key === 'auto_project_units' ? (saved[key] ?? options.units) : undefined),
      set: async (_t: string, key: string, value: unknown) => {
        saved[key] = value;
      },
    },
    member: {
      addMissing: async (_t: string, _p: string, _a: string, members: { userId: string; role: string }[], notice?: unknown) => {
        if (options.addFails) throw new Error('db');
        calls.push({ members, notice });
        return members.filter((m) => !existing.has(m.userId)).map((m) => m.userId);
      },
    },
  } as unknown as WorkspaceStore;
  const directory = {
    list: options.directory ?? (async () => snapshot()),
    isOrgUnit: async (_t: string, unitId: string) => [KE_TOAN, GIAM_DOC, KE_TOAN_CON].includes(unitId),
  } as unknown as DirectoryService;
  const roleKeys = options.roles ?? ['manager', 'member', 'viewer'];
  const roles = {
    exists: async (_t: string, role: string) => roleKeys.includes(role),
    permissionsOf: async (_t: string, role: string) => (role === 'manager' ? ['a', 'b', 'c'] : ['a']),
  } as unknown as ProjectRoleService;
  return { service: new ProjectService(store, directory, roles), calls, saved };
}

const project = { id: 'p1', code: 'DA-1', name: 'Dự án A' };
const cfg = (...units: Partial<AutoProjectUnit>[]) => ({
  units: units.map((u) => ({ unitId: KE_TOAN, projectRoleId: 'member', includeChildren: false, ...u })),
});

describe('ProjectService.applyAutoUnits', () => {
  it('tenant chưa cấu hình thì không làm gì', async () => {
    const { service, calls } = fixture();
    expect(await service.applyAutoUnits(actor, project)).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it('thêm nhân sự của phòng ban đã cấu hình với vai đã chọn, kèm thông báo', async () => {
    const { service, calls } = fixture({ units: cfg({ includeChildren: true }) });
    const result = await service.applyAutoUnits(actor, project);
    expect(result).toEqual({ added: 2, truncated: false });
    expect(calls[0].members).toEqual([
      { userId: 'ketoan1', role: 'member' },
      { userId: 'thue1', role: 'member' },
    ]);
    expect(calls[0].notice).toEqual({ code: 'DA-1', name: 'Dự án A' });
  });

  it('người tạo không bị thêm lại; người đã là thành viên giữ nguyên vai (store không ghi đè)', async () => {
    const people = [{ userId: 'creator', displayName: 'Người tạo', unitNames: [], orgNodeIds: [KE_TOAN] }];
    const { service, calls } = fixture({
      units: cfg({ projectRoleId: 'viewer' }),
      directory: async () => snapshot(people),
      members: ['creator', 'ketoan1'],
    });
    const result = await service.applyAutoUnits(actor, project);
    expect(calls[0].members.map((m) => m.userId)).toEqual(['ketoan1']);
    expect(result).toBeUndefined();
  });

  it('vượt ngưỡng thông báo thì không kèm thông báo; vượt trần thì cắt và báo truncated', async () => {
    const many = Array.from({ length: 320 }, (_, n) => ({
      userId: `u${n}`,
      displayName: `Người ${String(n).padStart(3, '0')}`,
      unitNames: [],
      orgNodeIds: [GIAM_DOC],
    }));
    const { service, calls } = fixture({
      units: cfg({ unitId: GIAM_DOC }),
      directory: async () => snapshot(many),
    });
    const result = await service.applyAutoUnits(actor, project);
    expect(calls[0].members).toHaveLength(300);
    expect(calls[0].notice).toBeUndefined();
    expect(result).toEqual({ added: 300, truncated: true });
  });

  it('danh bạ lỗi hoặc suy giảm thì bỏ qua êm, không ném lỗi', async () => {
    const down = fixture({ units: cfg(), directory: async () => { throw new Error('mạng'); } });
    await expect(down.service.applyAutoUnits(actor, project)).resolves.toBeUndefined();
    const degraded = fixture({ units: cfg(), directory: async () => ({ people: [], degraded: true }) });
    await expect(degraded.service.applyAutoUnits(actor, project)).resolves.toBeUndefined();
    expect(degraded.calls).toHaveLength(0);
  });

  it('lỗi ghi thành viên không ném ra ngoài', async () => {
    const { service } = fixture({ units: cfg(), addFails: true });
    await expect(service.applyAutoUnits(actor, project)).resolves.toBeUndefined();
  });

  it('vai đã bị xoá khỏi tenant thì bỏ phòng ban đó, các phòng ban khác vẫn chạy', async () => {
    const { service, calls } = fixture({ units: cfg({ projectRoleId: 'da-xoa' }, { unitId: GIAM_DOC }) });
    await service.applyAutoUnits(actor, project);
    expect(calls[0].members).toEqual([{ userId: 'gd1', role: 'member' }]);
  });
});

describe('createProjectWithInitialTasks với tự thêm phòng ban', () => {
  const workItems = { create: async () => ({ id: 'w' }) } as unknown as WorkItemService;
  it('lỗi tự thêm KHÔNG làm hỏng việc tạo dự án', async () => {
    const projects = {
      create: async () => project,
      applyAutoUnits: async () => {
        throw new Error('boom');
      },
      defaultTaskSettings: async () => ({ defaultTasksEnabled: false, defaultTaskTitles: [] }),
    } as unknown as ProjectService;
    const created = await createProjectWithInitialTasks(projects, workItems, actor, { name: 'Dự án A' });
    expect(created.id).toBe('p1');
    expect(created.autoMembers).toBeUndefined();
  });
  it('trả autoMembers khi có người được thêm, chạy sau khi dự án đã tạo', async () => {
    const order: string[] = [];
    const projects = {
      create: async () => (order.push('create'), project),
      applyAutoUnits: async () => (order.push('auto'), { added: 3, truncated: false }),
      defaultTaskSettings: async () => ({ defaultTasksEnabled: false, defaultTaskTitles: [] }),
    } as unknown as ProjectService;
    const created = await createProjectWithInitialTasks(projects, workItems, actor, { name: 'Dự án A' });
    expect(order).toEqual(['create', 'auto']);
    expect(created.autoMembers).toEqual({ added: 3, truncated: false });
  });
});

describe('lưu cấu hình tự thêm phòng ban', () => {
  const input = [{ unitId: KE_TOAN, projectRoleId: 'member', includeChildren: true }];
  it('chỉ quản trị được lưu; lưu xong đọc lại thấy cấu hình', async () => {
    const { service, saved } = fixture();
    await expect(service.saveArchiveSettings(actor, { autoProjectUnits: input })).rejects.toMatchObject({ statusCode: 403 });
    const result = await service.saveArchiveSettings(admin, { autoProjectUnits: input });
    expect(saved['auto_project_units']).toEqual({ units: input });
    expect(result.autoProjectUnits).toEqual(input);
  });
  it('lưu danh sách rỗng để tắt', async () => {
    const { service, saved } = fixture({ units: cfg() });
    const result = await service.saveArchiveSettings(admin, { autoProjectUnits: [] });
    expect(saved['auto_project_units']).toEqual({ units: [] });
    expect(result.autoProjectUnits).toEqual([]);
  });
  it('từ chối phòng ban không có trong cây, vai không có, vai chủ nhiệm', async () => {
    const { service } = fixture();
    await expect(
      service.saveArchiveSettings(admin, { autoProjectUnits: [{ ...input[0], unitId: id(99) }] }),
    ).rejects.toThrow('cây tổ chức');
    await expect(
      service.saveArchiveSettings(admin, { autoProjectUnits: [{ ...input[0], projectRoleId: 'la' }] }),
    ).rejects.toThrow('không hợp lệ');
    await expect(
      service.saveArchiveSettings(admin, { autoProjectUnits: [{ ...input[0], projectRoleId: 'owner' }] }),
    ).rejects.toThrow('chủ nhiệm');
  });
});

describe('previewAutoMembers (xem trước)', () => {
  const rank = (role: string) => (role === 'manager' ? 5 : role === 'member' ? 2 : 0);
  const both = { userId: 'both', displayName: 'Cả hai', unitNames: ['Kế toán', 'Giám đốc'], positionName: 'Kiêm nhiệm', orgNodeIds: [KE_TOAN, GIAM_DOC] };

  it('không gồm / có gồm đơn vị con, kèm tên, chức danh, đơn vị', () => {
    const snap = snapshot([{ ...both }]);
    const no = previewAutoMembers(snap, [{ unitId: KE_TOAN, projectRoleId: 'member', includeChildren: false }], { rank });
    expect(no.units[0].members.map((m) => m.userId)).toEqual(['ketoan1', 'both']);
    expect(no.units[0].count).toBe(2);
    expect(no.units[0].name).toBe('Kế toán');
    const yes = previewAutoMembers(snap, [{ unitId: KE_TOAN, projectRoleId: 'member', includeChildren: true }], { rank });
    expect(yes.units[0].members.map((m) => m.userId)).toEqual(['ketoan1', 'thue1', 'both']);
    expect(yes.units[0].members.find((m) => m.userId === 'both')).toMatchObject({
      positionTitle: 'Kiêm nhiệm',
      orgUnitName: 'Kế toán, Giám đốc',
    });
    expect(yes.uniqueTotal).toBe(3);
  });

  it('người thuộc nhiều dòng: đánh dấu cũng thuộc, vai mạnh hơn thắng, hoà thì phòng ban trước; đếm một lần', () => {
    const snap = snapshot([{ ...both }]);
    const preview = previewAutoMembers(
      snap,
      [
        { unitId: KE_TOAN, projectRoleId: 'member', includeChildren: false },
        { unitId: GIAM_DOC, projectRoleId: 'manager', includeChildren: false },
      ],
      { rank },
    );
    const inKt = preview.units[0].members.find((m) => m.userId === 'both');
    expect(inKt).toMatchObject({ effectiveRoleId: 'manager', effectiveFromUnitId: GIAM_DOC });
    expect(inKt?.alsoIn).toEqual([{ unitId: GIAM_DOC, name: 'Giám đốc' }]);
    expect(preview.units[1].members.find((m) => m.userId === 'both')?.alsoIn).toEqual([{ unitId: KE_TOAN, name: 'Kế toán' }]);
    expect(preview.uniqueTotal).toBe(3);
    const tie = previewAutoMembers(
      snap,
      [
        { unitId: GIAM_DOC, projectRoleId: 'member', includeChildren: false },
        { unitId: KE_TOAN, projectRoleId: 'member', includeChildren: false },
      ],
      { rank },
    );
    expect(tie.units[0].members.find((m) => m.userId === 'both')?.effectiveFromUnitId).toBe(GIAM_DOC);
  });

  it('trần 300: đếm đủ, đánh dấu và nêu tên người bị cắt, cảnh báo', () => {
    const many = Array.from({ length: 320 }, (_, n) => ({
      userId: `u${n}`,
      displayName: `Người ${String(n).padStart(3, '0')}`,
      unitNames: [],
      orgNodeIds: [GIAM_DOC],
    }));
    const preview = previewAutoMembers(snapshot(many), [{ unitId: GIAM_DOC, projectRoleId: 'member', includeChildren: false }]);
    expect(preview.uniqueTotal).toBe(321);
    expect(preview.addedTotal).toBe(300);
    expect(preview.truncated).toBe(true);
    expect(preview.truncatedCount).toBe(21);
    expect(preview.cutMembers).toHaveLength(20);
    expect(preview.units[0].count).toBe(321);
    expect(preview.units[0].members).toHaveLength(300);
    expect(preview.units[0].listTruncated).toBe(true);
    expect(preview.warnings.join(' ')).toContain('tối đa 300');
    const cutNames = new Set(preview.cutMembers.map((m) => m.userId));
    expect(preview.units[0].members.every((m) => m.cut === cutNames.has(m.userId) || !m.cut)).toBe(true);
  });

  it('phòng ban rỗng, không còn trên cây, vai bị bỏ qua đều có cảnh báo', () => {
    const snap = snapshot();
    const empty = id(50);
    const rich = { ...snap, orgNodes: [...(snap.orgNodes ?? []), { id: empty, name: 'Phòng trống', kind: 'unit' as const }] };
    const preview = previewAutoMembers(
      rich,
      [
        { unitId: empty, projectRoleId: 'member', includeChildren: true },
        { unitId: id(99), projectRoleId: 'member', includeChildren: true },
        { unitId: GIAM_DOC, projectRoleId: 'da-xoa', includeChildren: false },
      ],
      { unusable: new Map([[GIAM_DOC, 'vai không còn']]) },
    );
    expect(preview.units[0].count).toBe(0);
    expect(preview.units[2]).toMatchObject({ usable: false, count: 0 });
    expect(preview.warnings.some((w) => w.includes('Phòng trống') && w.includes('không có ai'))).toBe(true);
    expect(preview.warnings.some((w) => w.includes('không còn trên cây'))).toBe(true);
    expect(preview.warnings.some((w) => w.includes('Giám đốc') && w.includes('bỏ qua'))).toBe(true);
    expect(preview.uniqueTotal).toBe(0);
  });

  it('người nghỉ việc (formerPeople) không có trong danh sách', () => {
    const snap = { ...snapshot(), formerPeople: [{ userId: 'nghi', displayName: 'Đã nghỉ' }] };
    const preview = previewAutoMembers(snap, [{ unitId: KE_TOAN, projectRoleId: 'member', includeChildren: true }]);
    expect(preview.units[0].members.map((m) => m.userId)).not.toContain('nghi');
  });

  it('danh bạ lớn (5000 người, 50 phòng ban) tính nhanh', () => {
    const units = Array.from({ length: 50 }, (_, n) => ({ id: id(1000 + n), name: `PB ${n}`, kind: 'unit' as const, parentId: n > 0 ? id(1000) : undefined }));
    const people = Array.from({ length: 5000 }, (_, n) => ({
      userId: `p${n}`,
      displayName: `Người ${n}`,
      unitNames: [],
      orgNodeIds: [units[n % 50].id, ...(n % 50 > 0 ? [id(1000)] : [])],
    }));
    const started = Date.now();
    const preview = previewAutoMembers(
      { orgNodes: units, people },
      units.map((u) => ({ unitId: u.id, projectRoleId: 'member', includeChildren: true })),
    );
    expect(Date.now() - started).toBeLessThan(2000);
    expect(preview.uniqueTotal).toBe(5000);
    expect(preview.units.every((u) => u.members.length <= 300)).toBe(true);
  });
});

describe('ProjectService.previewAutoUnits', () => {
  const draft = (...units: Partial<AutoProjectUnit>[]) => ({ units: cfg(...units).units });

  it('chỉ quản trị xem trước được; người thường 403', async () => {
    const { service } = fixture();
    await expect(service.previewAutoUnits(actor, draft({}))).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.previewAutoUnits(admin, draft({}))).resolves.toMatchObject({ uniqueTotal: 1 });
  });

  it('chỉ đọc: không ghi cấu hình hay thành viên', async () => {
    const { service, calls, saved } = fixture();
    await service.previewAutoUnits(admin, draft({ includeChildren: true }));
    expect(calls).toHaveLength(0);
    expect(saved).toEqual({});
  });

  it('cấu hình rỗng và dữ liệu hỏng', async () => {
    const { service } = fixture();
    expect((await service.previewAutoUnits(admin, { units: [] })).units).toEqual([]);
    await expect(service.previewAutoUnits(admin, { units: 'x' })).rejects.toThrow('không hợp lệ');
    await expect(service.previewAutoUnits(admin, { units: [{ unitId: KE_TOAN, projectRoleId: 'owner' }] })).rejects.toThrow('chủ nhiệm');
  });

  it('danh bạ suy giảm thì báo degraded, không ném lỗi', async () => {
    const { service } = fixture({ directory: async () => ({ people: [], degraded: true }) });
    const result = await service.previewAutoUnits(admin, draft({}));
    expect(result).toMatchObject({ degraded: true, units: [] });
    expect(result.warnings[0]).toContain('danh bạ');
  });

  it('vai đã xoá: phòng ban hiện nhưng không dùng được', async () => {
    const { service } = fixture();
    const result = await service.previewAutoUnits(admin, draft({ projectRoleId: 'da-xoa' }));
    expect(result.units[0]).toMatchObject({ usable: false, count: 0 });
  });

  describe('trùng với applyAutoUnits thật', () => {
    const both = { userId: 'both', displayName: 'Cả hai', unitNames: [], orgNodeIds: [KE_TOAN, GIAM_DOC] };
    const many = Array.from({ length: 330 }, (_, n) => ({
      userId: `u${n}`,
      displayName: `Người ${String(n).padStart(3, '0')}`,
      unitNames: [],
      orgNodeIds: [GIAM_DOC],
    }));
    const scenarios: [string, Partial<AutoProjectUnit>[], DirectoryResponse['people']][] = [
      ['một phòng ban, không gồm con', [{}], []],
      ['gồm đơn vị con', [{ includeChildren: true }], []],
      ['trùng nhiều dòng, vai mạnh/yếu', [{ projectRoleId: 'member' }, { unitId: GIAM_DOC, projectRoleId: 'manager' }], [both]],
      ['hoà vai thì phòng ban trước', [{ unitId: GIAM_DOC, projectRoleId: 'viewer' }, { projectRoleId: 'viewer' }], [both]],
      ['vượt trần 300', [{ unitId: GIAM_DOC }], many],
      ['vai đã xoá ở một dòng', [{ projectRoleId: 'da-xoa' }, { unitId: GIAM_DOC }], [both]],
    ];
    it.each(scenarios)('%s', async (_name, rows, extra) => {
      const directory = async () => snapshot(extra);
      const { service, calls } = fixture({ units: cfg(...rows), directory });
      const preview = await service.previewAutoUnits(admin, draft(...rows));
      await service.applyAutoUnits(actor, project);
      const applied = calls[0]?.members ?? [];
      // Danh sách thật sự được thêm = những người không bị cắt, với đúng vai áp dụng.
      const fromPreview = new Map<string, string>();
      for (const unit of preview.units) {
        for (const member of unit.members) if (!member.cut) fromPreview.set(member.userId, member.effectiveRoleId);
      }
      expect(new Map(applied.map((m) => [m.userId, m.role]))).toEqual(fromPreview);
      expect(applied).toHaveLength(preview.addedTotal);
      expect(preview.truncatedCount).toBe(Math.max(0, preview.uniqueTotal - 300));
    });
  });
});
