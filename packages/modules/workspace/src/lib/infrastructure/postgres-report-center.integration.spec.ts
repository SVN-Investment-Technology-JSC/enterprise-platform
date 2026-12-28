import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import type { ReportBlock, ReportCenterKey, ReportDocument } from '@enterprise-platform/contracts-workspace';
import { ReportCenterService } from '../application/report-center/report-center.service.js';
import { ReportService } from '../application/report.service.js';
import type { WorkspaceActor } from '../application/workspace.application.js';
import { PostgresReportCenterStore } from './postgres-report-center.store.js';
import { PostgresWorkspaceStore } from './postgres-workspace-store.js';

const adminUrl = process.env.WORKSPACE_TEST_ADMIN_URL;
const integration = adminUrl ? describe : describe.skip;

/** Migration của tenant theo thứ tự đăng ký: core, integration, rồi workspace (như khi bật phân hệ). */
async function registeredMigrations(): Promise<string[]> {
  const source = await readFile(resolve(process.cwd(), '../../../packages/platform/entitlement/src/lib/tenant-migrations.ts'), 'utf8');
  const pathsBetween = (from: string, to: string) => {
    const start = source.indexOf(from);
    const end = source.indexOf(to, start + 1);
    return [...source.slice(start, end === -1 ? undefined : end).matchAll(/path:\s*'([^']+)'/g)].map((m) => m[1]);
  };
  return [
    ...pathsBetween('export const TENANT_CORE_MIGRATIONS', 'export const TENANT_MODULE_MIGRATIONS'),
    'tenant/0001-integration.sql',
    ...pathsBetween('  workspace: [', '  shared: ['),
  ];
}

type Table = Extract<ReportBlock, { type: 'table' }>;

/**
 * Trung tâm báo cáo trên PostgreSQL thật: kho đọc, hàng rào phạm vi theo vai trò, số tiền theo quyền, và cả 12 báo cáo dựng được từ
 * câu SQL thật. Chạy khi có `WORKSPACE_TEST_ADMIN_URL` (PostgreSQL cục bộ dùng một lần).
 */
integration('Workspace: Trung tâm báo cáo (PostgreSQL)', () => {
  const databaseName = 'ws_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const boss = randomUUID();
  const lead = randomUUID();
  const worker = randomUUID();
  const outsider = randomUUID();
  const unit = randomUUID();
  const TODAY = '2026-12-06';
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let store: PostgresWorkspaceStore;
  let data: PostgresReportCenterStore;
  let service: ReportCenterService;
  let p1 = '';
  let p2 = '';
  let p3 = '';
  let item1 = '';

  const actor = (userId: string, over: Partial<WorkspaceActor> = {}): WorkspaceActor =>
    ({ tenantId, userId, displayName: 'Người dùng', isTenantAdmin: false, canManage: false, canWriteTasks: true, ...over }) as WorkspaceActor;

  async function project(code: string, over: { status?: string; owner?: string; value?: number | null; budget?: number | null; customer?: string | null } = {}) {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO workspace_schema.projects (id, code, name, status, owner_user_id, org_unit_id, project_type, contract_value, budget, start_date, end_date, progress_percent, customer_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,'Thí nghiệm',$7,$8,'2026-02-01','2027-01-31',40,$9,$5)`,
      [id, code, `Dự án ${code}`, over.status ?? 'active', over.owner ?? lead, unit, over.value ?? null, over.budget ?? null, over.customer ?? null],
    );
    await pool.query(`INSERT INTO workspace_schema.project_members (project_id, user_id, role, created_by) VALUES ($1,$2,'owner',$2)`, [id, over.owner ?? lead]);
    return id;
  }
  async function task(projectId: string, code: string, over: Record<string, unknown> = {}) {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO workspace_schema.work_items (id, project_id, parent_id, code, title, item_type, status, priority, assignee_user_id, planned_start, planned_end, progress_percent, estimate_hours, estimated_cost, actual_cost, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date,$11::date,$12,$13,$14,$15,$16)`,
      [id, projectId, over.parent ?? null, code, `Việc ${code}`, over.type ?? 'task', over.status ?? 'in_progress', over.priority ?? 'normal', over.assignee ?? worker, over.start === undefined ? '2026-11-01' : over.start, over.end === undefined ? '2026-12-20' : over.end, over.percent ?? 30, over.hours === undefined ? 8 : over.hours, over.estimated === undefined ? 10_000_000 : over.estimated, over.actual ?? 4_000_000, lead],
    );
    return id;
  }

  beforeAll(async () => {
    const url = new URL(adminUrl as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    for (const path of await registeredMigrations()) await pool.query(await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8'));
    const poolFor = async () => pool;
    store = new PostgresWorkspaceStore({ require: () => ({}) } as never, { forTenant: poolFor } as never);
    data = new PostgresReportCenterStore(poolFor);

    const customer = randomUUID();
    await pool.query(`INSERT INTO workspace_schema.customers (id, code, name, created_by) VALUES ($1,'KH1','Công ty CP Thăng Hải',$2)`, [customer, lead]);
    p1 = await project('P1', { value: 2_400_000_000, budget: 1_800_000_000, customer });
    p2 = await project('P2', { owner: boss, value: 900_000_000 });
    p3 = await project('P3', { status: 'cancelled', value: 1 });
    await pool.query(`INSERT INTO workspace_schema.project_members (project_id, user_id, role, created_by) VALUES ($1,$2,'member',$3),($4,$2,'member',$3)`, [p1, worker, lead, p2]);
    await pool.query(`INSERT INTO workspace_schema.contracts (customer_id, code, name, status, value, signed_date, created_by, project_id) VALUES ($1,'HD1','Hợp đồng P1','active',2400000000,'2026-01-20',$2,$3)`, [customer, lead, p1]);

    const phase = await task(p1, 'GD1', { type: 'phase', assignee: lead, status: 'in_progress', percent: 50, start: '2026-02-01', end: '2026-12-31', hours: null, estimated: null, actual: 0 });
    item1 = await task(p1, 'CV1', { parent: phase, end: '2026-11-20' }); // quá hạn
    await task(p1, 'CV2', { parent: phase, status: 'done', percent: 100, start: '2026-09-01', end: '2026-10-01' });
    await task(p1, 'CV3', { parent: phase, status: 'blocked', priority: 'urgent', end: '2026-12-10' });
    await task(p1, 'CV4', { parent: phase, assignee: lead, status: 'todo', percent: 0, end: null, start: null });
    await task(p2, 'CV5', { assignee: boss, end: '2026-12-01' });
    await task(p3, 'CV6', { assignee: worker });
    await pool.query(`INSERT INTO workspace_schema.work_item_participants (work_item_id, user_id, created_by) VALUES ($1,$2,$3)`, [item1, lead, lead]);
    await pool.query(
      `INSERT INTO workspace_schema.work_item_progress_reports (work_item_id, project_id, reported_on, reported_by, percent, description) VALUES ($1,$2,'2026-12-03',$3,60,'Đã lấy mẫu'),($1,$2,'2026-11-10',$3,30,'Khởi động'),($1,$2,'2026-12-04',$4,70,'Người khác')`,
      [item1, p1, worker, lead],
    );
    await pool.query(
      `INSERT INTO workspace_schema.work_item_status_history (work_item_id, project_id, from_status, to_status, created_by, created_at) VALUES ($1,$2,'todo','in_progress',$3,'2026-12-02T03:00:00Z')`,
      [item1, p1, worker],
    );
    const folder = randomUUID();
    await pool.query(`INSERT INTO workspace_schema.document_folders (id, project_id, name, created_by) VALUES ($1,$2,'Hồ sơ',$3)`, [folder, p1, lead]);
    await pool.query(`INSERT INTO workspace_schema.documents (folder_id, project_id, name, created_by) VALUES ($1,$2,'a.pdf',$3),($1,$2,'b.pdf',$3)`, [folder, p1, lead]);
    await pool.query(
      `INSERT INTO workspace_schema.external_references (entity_type, entity_id, project_id, module_key, external_id, external_code, launch_url, cached_label, cached_status, created_by)
       VALUES ('project',$1,$1,'procedure-engine','i-1','QT-001','/x','Đề nghị mua vật tư','completed',$2), ('project',$1,$1,'maintenance','m-1','BT-1','/y','Bảo trì','open',$2)`,
      [p1, lead],
    );
    await pool.query(
      `INSERT INTO workspace_schema.related_objects (entity_type, entity_id, project_id, kind, module_key, kind_label, module_label, object_id, object_code, label, status, launch_url, created_by)
       VALUES ('project',$1,$1,'crm.contract','crm','Hợp đồng bán hàng','Bán hàng','c-1','HD-BH-1','HD-BH-1 · Thăng Hải','Hiệu lực','/z',$2)`,
      [p1, lead],
    );
    await pool.query(
      `INSERT INTO workspace_schema.standalone_tasks (id, root_id, code, title, status, priority, assignee_user_id, due_date, created_by)
       SELECT g, g, 'VL-1', 'Việc giao lẻ', 'in_progress', 'high', $1, '2026-12-08', $2 FROM gen_random_uuid() g`,
      [worker, boss],
    );

    const reports = new ReportService(store);
    const directory = {
      list: async () => ({
        people: [boss, lead, worker, outsider].map((userId, index) => ({ userId, displayName: ['Giám đốc', 'Chủ nhiệm', 'Nhân viên', 'Người ngoài'][index] as string, unitNames: ['Phòng Thí nghiệm'], orgNodeIds: [unit] })),
        orgNodes: [{ id: unit, name: 'Phòng Thí nghiệm', kind: 'unit' as const }],
        degraded: false,
      }),
    };
    const labels = {
      settings: async () => ({
        workItemStatuses: [{ key: 'in_progress', label: 'Đang làm', color: '#000' }],
        projectStatuses: [{ key: 'active', label: 'Đang chạy', color: '#000' }],
        priorities: [{ key: 'normal', label: 'Bình thường', color: '#000' }],
      }),
    };
    service = new ReportCenterService(
      store,
      data,
      reports,
      directory as never,
      labels as never,
      { xlsx: async () => Buffer.alloc(0), pdf: async () => Buffer.alloc(0), docx: async () => Buffer.alloc(0), csv: () => Buffer.alloc(0) },
      undefined,
      () => new Date(`${TODAY}T08:30:00.000Z`),
    );
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^ws_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  describe('kho đọc', () => {
    it('dự án: thông tin, khách hàng, tiền, đúng ngày', async () => {
      const rows = await data.projects(tenantId, [p1]);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ code: 'P1', customerName: 'Công ty CP Thăng Hải', contractValue: 2_400_000_000, budget: 1_800_000_000, startDate: '2026-02-01', endDate: '2027-01-31', orgUnitId: unit, archivedAt: null });
      expect(await data.projects(tenantId, [])).toEqual([]);
    });

    it('công việc: có người cùng làm; lọc "của tôi" gồm cả việc được tham gia, chỉ trong tập dự án cho phép', async () => {
      const all = await data.workItems(tenantId, [p1, p2]);
      expect(all.rows.map((row) => row.code).sort()).toEqual(['CV1', 'CV2', 'CV3', 'CV4', 'CV5', 'GD1']);
      expect(all.rows.find((row) => row.code === 'CV1')?.participantIds).toEqual([lead]);
      const mine = await data.workItems(tenantId, [p1, p2], lead);
      expect(mine.rows.map((row) => row.code).sort()).toEqual(['CV1', 'CV4', 'GD1']);
      // Việc ở dự án ngoài tập truyền vào không bao giờ lọt (CV6 thuộc P3).
      expect((await data.workItems(tenantId, [p1], worker)).rows.map((row) => row.code).sort()).toEqual(['CV1', 'CV2', 'CV3']);
      expect(all.rows.find((row) => row.code === 'CV4')?.plannedEnd).toBeNull();
      expect(all.rows.find((row) => row.code === 'CV1')?.plannedEnd).toBe('2026-11-20');
    });

    it('báo cáo tiến độ: đúng người, đúng kỳ, mới nhất trước', async () => {
      const mine = await data.progressReports(tenantId, { projectIds: [p1], fromDay: '2026-11-01', toDay: '2026-12-06', timezone: 'Asia/Ho_Chi_Minh', userId: worker, limit: 10 });
      expect(mine.rows.map((row) => [row.reportedOn, row.percent])).toEqual([['2026-12-03', 60], ['2026-11-10', 30]]);
      expect(mine.rows[0]).toMatchObject({ projectCode: 'P1', workItemCode: 'CV1' });
      const narrow = await data.progressReports(tenantId, { projectIds: [p1], fromDay: '2026-12-01', toDay: '2026-12-06', timezone: 'Asia/Ho_Chi_Minh', userId: worker, limit: 10 });
      expect(narrow.rows).toHaveLength(1);
      const cut = await data.progressReports(tenantId, { projectIds: [p1], fromDay: '2026-11-01', toDay: '2026-12-06', timezone: 'Asia/Ho_Chi_Minh', limit: 2 });
      expect(cut).toMatchObject({ truncated: true });
      expect(cut.rows).toHaveLength(2);
    });

    it('thành viên, hợp đồng, tài liệu, hồ sơ quy trình (chỉ module Quy trình), đối tượng liên quan, hoạt động, việc giao lẻ', async () => {
      expect((await data.members(tenantId, [p1])).map((row) => [row.userId, row.role]).sort()).toEqual([[lead, 'owner'], [worker, 'member']].sort());
      expect(await data.contracts(tenantId, [p1])).toEqual([{ projectId: p1, code: 'HD1', name: 'Hợp đồng P1', status: 'active', value: 2_400_000_000, signedDate: '2026-01-20' }]);
      expect((await data.documentStats(tenantId, [p1]))[0]).toMatchObject({ projectId: p1, count: 2 });
      const refs = await data.procedureRefs(tenantId, [p1], 50);
      expect(refs.rows.map((row) => row.code)).toEqual(['QT-001']);
      expect((await data.relatedObjects(tenantId, [p1], 50)).rows[0]).toMatchObject({ kind: 'crm.contract', code: 'HD-BH-1', status: 'Hiệu lực' });
      const activity = await data.activity(tenantId, [p1], 10);
      expect(activity.map((entry) => entry.kind).sort()).toEqual(['progress', 'progress', 'progress', 'status']);
      expect(activity[0]?.at >= (activity[activity.length - 1]?.at ?? '')).toBe(true);
      expect((await data.standaloneTasks(tenantId, worker))[0]).toMatchObject({ code: 'VL-1', dueDate: '2026-12-08', status: 'in_progress' });
      expect(await data.standaloneTasks(tenantId, outsider)).toEqual([]);
    });
  });

  describe('hàng rào phạm vi và số tiền trên dữ liệu thật', () => {
    it('chủ nhiệm P1: thấy P1 (không thấy P2 của người khác, không thấy P3 đã huỷ); tiền chỉ của dự án mình quản lý', async () => {
      const doc = await service.run(actor(lead), 'budget-cost', {}, 'tok');
      const rows = (doc.blocks.find((block): block is Table => block.type === 'table' && block.title === 'Ngân sách và chi phí theo dự án') as Table).rows;
      expect(rows.map((row) => row['code'])).toEqual(['P1']);
      expect(JSON.stringify(doc)).not.toContain('900000000');
    });

    it('nhân viên thường: báo cáo quản lý bị từ chối ở server; báo cáo cá nhân chỉ có việc của mình', async () => {
      await expect(service.run(actor(worker), 'budget-cost', {})).rejects.toThrow();
      await expect(service.run(actor(worker), 'portfolio', {})).rejects.toThrow();
      const doc = await service.run(actor(worker), 'my-tasks', {});
      const list = doc.blocks.find((block): block is Table => block.type === 'table' && block.title === 'Danh sách công việc') as Table;
      expect(list.rows.map((row) => row['code']).sort()).toEqual(['CV1', 'CV2', 'CV3', 'VL-1']);
    });

    it('người ngoài dự án đích danh: không xem được báo cáo chi tiết dự án của người khác', async () => {
      await expect(service.run(actor(outsider), 'project-detail', { projectId: p1 })).rejects.toThrow();
      await expect(service.run(actor(worker), 'project-detail', { projectId: p1 })).rejects.toThrow();
    });

    it('quản trị tenant thấy cả P1 và P2 (không có P3 đã huỷ), tiền của cả hai', async () => {
      const doc = await service.run(actor(boss, { isTenantAdmin: true }), 'portfolio', {}, 'tok');
      const list = doc.blocks.find((block): block is Table => block.type === 'table' && block.title === 'Danh mục dự án') as Table;
      expect(list.rows.map((row) => row['code'])).toEqual(['P1', 'P2']);
      expect(list.totals?.['value']).toBe(3_300_000_000);
    });

    it('người giữ workspace.report.all thấy mọi dự án nhưng KHÔNG thấy tiền', async () => {
      const doc = await service.run(actor(outsider, { canViewAllReports: true }), 'portfolio', {}, 'tok');
      const list = doc.blocks.find((block): block is Table => block.type === 'table' && block.title === 'Danh mục dự án') as Table;
      expect(list.rows.map((row) => row['code'])).toEqual(['P1', 'P2']);
      expect(JSON.stringify(doc)).not.toContain('2400000000');
    });
  });

  describe('mọi báo cáo dựng được từ SQL thật', () => {
    const keys: ReportCenterKey[] = ['my-tasks', 'my-progress-log', 'my-workload', 'project-detail', 'member-progress', 'overdue-upcoming', 'by-department', 'budget-cost', 'portfolio', 'project-health', 'revenue-collection', 'staffing'];
    it.each(keys)('%s', async (key) => {
      const who = actor(boss, { isTenantAdmin: true });
      const doc: ReportDocument = await service.run(who, key, key === 'project-detail' ? { projectId: p1 } : key === 'my-progress-log' ? { from: '2026-11-01', to: '2026-12-06' } : {}, 'tok');
      expect(doc.key).toBe(key);
      expect(doc.blocks.length).toBeGreaterThan(0);
      expect(doc.header.company).toBe('Phòng Thí nghiệm');
    });

    it('báo cáo chi tiết dự án: việc quá hạn, vướng mắc, hồ sơ quy trình và tài liệu từ CSDL', async () => {
      const doc = await service.run(actor(lead), 'project-detail', { projectId: p1 }, 'tok');
      const risky = doc.blocks.find((block): block is Table => block.type === 'table' && block.title === 'Công việc quá hạn và rủi ro') as Table;
      expect(risky.rows.map((row) => row['code']).sort()).toEqual(['CV1', 'CV3']);
      const refs = doc.blocks.find((block): block is Table => block.type === 'table' && block.title === 'Hồ sơ quy trình liên quan') as Table;
      expect(refs.rows.map((row) => row['code'])).toEqual(['QT-001']);
      const kpis = doc.blocks.find((block) => block.type === 'kpis');
      expect(kpis && kpis.type === 'kpis' ? kpis.items.find((entry) => entry.label === 'Tài liệu')?.value : undefined).toBe(2);
    });
  });
});
