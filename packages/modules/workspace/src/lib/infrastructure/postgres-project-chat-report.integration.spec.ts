import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { PostgresWorkspaceStore } from './postgres-workspace-store.js';

const adminUrl = process.env.WORKSPACE_TEST_ADMIN_URL;
const integration = adminUrl ? describe : describe.skip;

/** Migration của tenant theo thứ tự đăng ký: core, integration, rồi workspace (như khi bật phân hệ). */
async function registeredMigrations(): Promise<string[]> {
  const source = await readFile(
    resolve(process.cwd(), '../../../packages/platform/entitlement/src/lib/tenant-migrations.ts'),
    'utf8',
  );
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

/** Tin nhắn "Chung của dự án" cho báo cáo riêng: SQL thật (PostgreSQL). */
integration('Workspace: báo cáo riêng, tin nhắn chung của dự án (PostgreSQL)', () => {
  const databaseName = 'ws_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const alice = randomUUID();
  const bob = randomUUID();
  const unit = randomUUID();
  const TZ = 'Asia/Ho_Chi_Minh';
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let store: PostgresWorkspaceStore;
  const ids: Record<string, string> = {};

  /** Tạo dự án (trực tiếp bằng SQL để đặt được trạng thái, phân loại, phòng ban, giá trị hợp đồng). */
  async function project(code: string, over: { status?: string; type?: string | null; value?: number | null; unit?: string | null } = {}) {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO workspace_schema.projects (id, code, name, status, owner_user_id, project_type, contract_value, org_unit_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $5)`,
      [id, code, 'Dự án ' + code, over.status ?? 'active', alice, over.type === undefined ? 'Dịch vụ kỹ thuật' : over.type, over.value ?? null, over.unit ?? null],
    );
    ids[code] = id;
    return id;
  }
  /** Kênh chat theo loại (`project` = Chung của dự án, `work_item` = trao đổi của một công việc). */
  async function channel(projectId: string, entityType: 'project' | 'work_item', entityId = projectId) {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO workspace_schema.chat_channels (id, entity_type, entity_id, project_id, created_by) VALUES ($1, $2, $3, $4, $5)`,
      [id, entityType, entityId, projectId, alice],
    );
    return id;
  }
  async function say(channelId: string, by: string | null, body: string, at: string, over: { deleted?: boolean; attachment?: boolean } = {}) {
    await pool.query(
      `INSERT INTO workspace_schema.chat_messages (id, channel_id, body, created_by, created_at, is_deleted, attachment_document_ids)
       VALUES ($1, $2, $3, $4, $5::timestamptz, $6, $7::uuid[])`,
      [randomUUID(), channelId, body, by, at, over.deleted === true, over.attachment ? [randomUUID()] : []],
    );
  }
  const query = (over: Partial<Parameters<PostgresWorkspaceStore['report']['projectChatMessages']>[1]> = {}) =>
    store.report.projectChatMessages(tenantId, {
      projectIds: Object.values(ids),
      timezone: TZ,
      fromDay: '2026-11-01',
      toDay: '2026-12-04',
      statuses: [],
      limit: 100,
      ...over,
    });

  beforeAll(async () => {
    const url = new URL(adminUrl as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    for (const path of await registeredMigrations())
      await pool.query(await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8'));
    store = new PostgresWorkspaceStore({ require: () => ({}) } as never, { forTenant: async () => pool } as never);

    const a = await project('A-1', { value: 1_500_000, unit });
    const b = await project('B-2', { status: 'completed', type: 'Dịch vụ Thí nghiệm', value: null });
    const c = await project('C-3', { status: 'cancelled', type: null });
    const chatA = await channel(a, 'project');
    const chatB = await channel(b, 'project');
    const chatC = await channel(c, 'project');
    // Dự án A: ba tin trong kỳ (tin thứ ba lúc 00:30 giờ VN ngày 04/12 = 17:30 UTC ngày 03/12), một tin ngoài kỳ, một tin đã xoá.
    await say(chatA, alice, 'A tin 1', '2026-11-10T02:00:00Z');
    await say(chatA, bob, 'A tin 2\r\nxuống dòng', '2026-11-20T03:00:00Z');
    await say(chatA, alice, 'A tin 3 sát nửa đêm', '2026-12-03T17:30:00Z');
    await say(chatA, alice, 'A ngoài kỳ', '2026-10-20T03:00:00Z');
    await say(chatA, alice, 'A đã xoá', '2026-11-25T03:00:00Z', { deleted: true });
    // Dự án B (hoàn thành) và C (huỷ): mỗi dự án một tin; C chỉ có tệp đính kèm.
    await say(chatB, bob, 'B tin 1', '2026-11-15T03:00:00Z');
    await say(chatC, bob, '', '2026-11-16T03:00:00Z', { attachment: true });
    // Kênh trao đổi của một công việc (KHÔNG phải "Chung của dự án") không được lọt vào.
    const workItem = randomUUID();
    await say(await channel(a, 'work_item', workItem), alice, 'trao đổi của công việc', '2026-11-12T03:00:00Z');
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^ws_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  it('mỗi tin một dòng, xếp theo mã dự án rồi giờ nhắn; bỏ tin đã xoá, tin ngoài kỳ và kênh của công việc', async () => {
    const rows = await query();
    expect(rows.map((row) => [row.projectCode, row.body])).toEqual([
      ['A-1', 'A tin 1'],
      ['A-1', 'A tin 2\r\nxuống dòng'],
      ['A-1', 'A tin 3 sát nửa đêm'],
      ['B-2', 'B tin 1'],
      ['C-3', ''],
    ]);
  });

  it('thông tin dự án đi kèm: phân loại, trạng thái, giá trị hợp đồng, người tạo, phòng ban, người nhắn, tệp đính kèm', async () => {
    const [first] = await query({ projectIds: [ids['A-1']] });
    expect(first).toMatchObject({
      projectCode: 'A-1',
      projectName: 'Dự án A-1',
      projectType: 'Dịch vụ kỹ thuật',
      projectStatus: 'active',
      contractValue: 1_500_000,
      projectCreatedBy: alice,
      projectOrgUnitId: unit,
      senderUserId: alice,
      hasAttachment: false,
    });
    expect(first.createdAt).toBe('2026-11-10T02:00:00.000Z');
    const [b] = await query({ projectIds: [ids['B-2']] });
    expect(b.contractValue).toBeNull();
    expect(b.projectOrgUnitId).toBeNull();
    const [c] = await query({ projectIds: [ids['C-3']] });
    expect(c.projectType).toBe('');
    expect(c.hasAttachment).toBe(true);
  });

  it('kỳ tính theo NGÀY NHẮN ở múi giờ tenant: tin 00:30 ngày 04/12 giờ VN thuộc ngày 04/12, không phải 03/12', async () => {
    const day = async (fromDay: string, toDay: string) => (await query({ projectIds: [ids['A-1']], fromDay, toDay })).map((row) => row.body);
    expect(await day('2026-12-04', '2026-12-04')).toEqual(['A tin 3 sát nửa đêm']);
    expect(await day('2026-12-03', '2026-12-03')).toEqual([]);
    expect(await day('2026-11-20', '2026-11-20')).toEqual(['A tin 2\r\nxuống dòng']);
    // Đổi múi giờ thì đổi ngày: theo UTC, tin đó thuộc ngày 03/12.
    expect((await query({ projectIds: [ids['A-1']], fromDay: '2026-12-03', toDay: '2026-12-03', timezone: 'UTC' })).map((row) => row.body)).toEqual(['A tin 3 sát nửa đêm']);
  });

  it('lọc theo trạng thái dự án và theo người nhắn', async () => {
    expect((await query({ statuses: ['completed'] })).map((row) => row.projectCode)).toEqual(['B-2']);
    expect((await query({ statuses: ['active', 'cancelled'] })).map((row) => row.projectCode)).toEqual(['A-1', 'A-1', 'A-1', 'C-3']);
    expect((await query({ senderUserId: bob })).map((row) => [row.projectCode, row.senderUserId])).toEqual([
      ['A-1', bob],
      ['B-2', bob],
      ['C-3', bob],
    ]);
  });

  it('chỉ lấy trong tập dự án được phép (phạm vi); tập rỗng thì không truy vấn', async () => {
    expect((await query({ projectIds: [ids['B-2']] })).map((row) => row.projectCode)).toEqual(['B-2']);
    expect(await query({ projectIds: [] })).toEqual([]);
    expect(await query({ projectIds: [randomUUID()] })).toEqual([]);
  });

  it('"mới nhất": mỗi dự án đúng một dòng là tin cuối cùng trong kỳ, xếp theo mã dự án', async () => {
    const rows = await query({ latestOnly: true });
    expect(rows.map((row) => [row.projectCode, row.body])).toEqual([
      ['A-1', 'A tin 3 sát nửa đêm'],
      ['B-2', 'B tin 1'],
      ['C-3', ''],
    ]);
    // Thu kỳ lại: "mới nhất" tính trong kỳ, không phải mới nhất mọi lúc.
    expect((await query({ latestOnly: true, fromDay: '2026-11-01', toDay: '2026-11-30', projectIds: [ids['A-1']] })).map((row) => row.body)).toEqual(['A tin 2\r\nxuống dòng']);
  });

  it('giới hạn số dòng', async () => {
    expect(await query({ limit: 2 })).toHaveLength(2);
    expect(await query({ limit: 2, latestOnly: true })).toHaveLength(2);
  });
});
