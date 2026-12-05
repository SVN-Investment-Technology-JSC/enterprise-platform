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

/** Báo cáo riêng "tin nhắn Chung của dự án theo dự án": SQL thật (PostgreSQL). */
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

  /** Tạo dự án (trực tiếp bằng SQL để đặt được trạng thái, phân loại, phòng ban, giá trị hợp đồng, thời gian thực hiện). */
  async function project(
    code: string,
    over: { status?: string; type?: string | null; value?: number | null; unit?: string | null; start?: string | null; end?: string | null } = {},
  ) {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO workspace_schema.projects (id, code, name, status, owner_user_id, project_type, contract_value, org_unit_id, start_date, end_date, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::date, $10::date, $5)`,
      [
        id,
        code,
        'Dự án ' + code,
        over.status ?? 'active',
        alice,
        over.type === undefined ? 'Dịch vụ kỹ thuật' : over.type,
        over.value ?? null,
        over.unit ?? null,
        over.start ?? null,
        over.end ?? null,
      ],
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
  /** `[mã dự án, nội dung tin]` — dòng không có tin thì nội dung là `∅`. */
  const view = (rows: Awaited<ReturnType<typeof query>>) => rows.map((row) => [row.projectCode, row.messageId ? row.body : '∅']);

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

    const a = await project('A-1', { value: 1_500_000, unit, start: '2026-01-01', end: '2026-12-31' });
    const b = await project('B-2', { status: 'completed', type: 'Dịch vụ Thí nghiệm', value: null, start: '2025-01-01', end: '2025-12-31' });
    const c = await project('C-3', { status: 'cancelled', type: null });
    await project('D-4', { start: '2026-06-01', end: null }); // đang chạy, chưa có tin nào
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
    await say(await channel(a, 'work_item', randomUUID()), alice, 'trao đổi của công việc', '2026-11-12T03:00:00Z');
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^ws_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  it('gốc là tập dự án: mọi dự án đều có mặt, mỗi tin trong kỳ một dòng; dự án không có tin trong kỳ là một dòng trống', async () => {
    expect(view(await query())).toEqual([
      ['A-1', 'A tin 1'],
      ['A-1', 'A tin 2\r\nxuống dòng'],
      ['A-1', 'A tin 3 sát nửa đêm'],
      ['B-2', 'B tin 1'],
      ['C-3', ''],
      ['D-4', '∅'],
    ]);
  });

  it('kỳ chỉ chọn TIN, không chọn dự án: thu kỳ lại thì dự án hết tin vẫn hiện dòng trống', async () => {
    expect(view(await query({ fromDay: '2026-12-04', toDay: '2026-12-04' }))).toEqual([
      ['A-1', 'A tin 3 sát nửa đêm'],
      ['B-2', '∅'],
      ['C-3', '∅'],
      ['D-4', '∅'],
    ]);
    // Kỳ không có tin nào: mọi dự án đều là dòng trống.
    expect(view(await query({ fromDay: '2026-09-01', toDay: '2026-09-30' }))).toEqual([
      ['A-1', '∅'],
      ['B-2', '∅'],
      ['C-3', '∅'],
      ['D-4', '∅'],
    ]);
  });

  it('bỏ tin đã xoá, tin ngoài kỳ và kênh của công việc; không dòng nào lọt tin đó', async () => {
    const all = (await query({ fromDay: '2020-01-01', toDay: '2030-12-31' })).map((row) => row.body);
    expect(all).not.toContain('A đã xoá');
    expect(all).not.toContain('trao đổi của công việc');
    expect(all).toContain('A ngoài kỳ');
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
    // Dòng trống: không có thông tin tin nhắn.
    const [d] = await query({ projectIds: [ids['D-4']] });
    expect(d).toMatchObject({ projectCode: 'D-4', messageId: null, createdAt: null, senderUserId: null, body: '', hasAttachment: false });
  });

  it('kỳ tính theo NGÀY NHẮN ở múi giờ tenant: tin 00:30 ngày 04/12 giờ VN thuộc ngày 04/12, không phải 03/12', async () => {
    const day = async (fromDay: string, toDay: string, timezone = TZ) =>
      view(await query({ projectIds: [ids['A-1']], fromDay, toDay, timezone }));
    expect(await day('2026-12-04', '2026-12-04')).toEqual([['A-1', 'A tin 3 sát nửa đêm']]);
    expect(await day('2026-12-03', '2026-12-03')).toEqual([['A-1', '∅']]);
    expect(await day('2026-11-20', '2026-11-20')).toEqual([['A-1', 'A tin 2\r\nxuống dòng']]);
    // Đổi múi giờ thì đổi ngày: theo UTC, tin đó thuộc ngày 03/12.
    expect(await day('2026-12-03', '2026-12-03', 'UTC')).toEqual([['A-1', 'A tin 3 sát nửa đêm']]);
  });

  it('lọc theo trạng thái dự án (chọn DỰ ÁN, kể cả dự án không có tin)', async () => {
    expect(view(await query({ statuses: ['active'] }))).toEqual([
      ['A-1', 'A tin 1'],
      ['A-1', 'A tin 2\r\nxuống dòng'],
      ['A-1', 'A tin 3 sát nửa đêm'],
      ['D-4', '∅'],
    ]);
    expect(view(await query({ statuses: ['completed'] }))).toEqual([['B-2', 'B tin 1']]);
    expect((await query({ statuses: ['active', 'cancelled'] })).map((row) => row.projectCode)).toEqual(['A-1', 'A-1', 'A-1', 'C-3', 'D-4']);
  });

  it('kỳ thực hiện của DỰ ÁN: lấy dự án có [bắt đầu, kết thúc] giao với khoảng chọn; thiếu ngày thì mở về phía đó', async () => {
    const codes = async (projectFromDay?: string, projectToDay?: string) =>
      [...new Set((await query({ ...(projectFromDay ? { projectFromDay } : {}), ...(projectToDay ? { projectToDay } : {}) })).map((row) => row.projectCode))];
    // Năm 2026: A (cả năm), C (không có ngày → mở), D (từ 06/2026, chưa kết thúc); B thuộc 2025 nên loại.
    expect(await codes('2026-01-01', '2026-12-31')).toEqual(['A-1', 'C-3', 'D-4']);
    // Năm 2025: chỉ B và C (không ngày); A bắt đầu 2026, D bắt đầu 06/2026 nên loại.
    expect(await codes('2025-01-01', '2025-12-31')).toEqual(['B-2', 'C-3']);
    // Từ 2027 trở đi: A đã kết thúc; còn C (mở) và D (chưa kết thúc).
    expect(await codes('2027-01-01')).toEqual(['C-3', 'D-4']);
    // Chỉ chặn trên: dự án bắt đầu sau mốc bị loại.
    expect(await codes(undefined, '2026-03-01')).toEqual(['A-1', 'B-2', 'C-3']);
    // Không chọn kỳ dự án: toàn bộ dự án từ trước đến giờ.
    expect(await codes()).toEqual(['A-1', 'B-2', 'C-3', 'D-4']);
  });

  it('lọc theo nhân viên (người nhắn): chỉ tin của họ và chỉ dự án CÓ tin của họ — không còn dòng trống', async () => {
    expect(view(await query({ senderUserId: bob }))).toEqual([
      ['A-1', 'A tin 2\r\nxuống dòng'],
      ['B-2', 'B tin 1'],
      ['C-3', ''],
    ]);
    expect(await query({ senderUserId: randomUUID() })).toEqual([]);
  });

  it('chỉ lấy trong tập dự án được phép (phạm vi); tập rỗng thì không truy vấn', async () => {
    expect(view(await query({ projectIds: [ids['B-2']] }))).toEqual([['B-2', 'B tin 1']]);
    expect(await query({ projectIds: [] })).toEqual([]);
    expect(await query({ projectIds: [randomUUID()] })).toEqual([]);
  });

  it('"mới nhất": mỗi dự án đúng một dòng là tin cuối trong kỳ (dự án không có tin: dòng trống), xếp theo mã dự án', async () => {
    expect(view(await query({ latestOnly: true }))).toEqual([
      ['A-1', 'A tin 3 sát nửa đêm'],
      ['B-2', 'B tin 1'],
      ['C-3', ''],
      ['D-4', '∅'],
    ]);
    // "Mới nhất" tính trong kỳ, không phải mới nhất mọi lúc.
    expect(view(await query({ latestOnly: true, fromDay: '2026-11-01', toDay: '2026-11-30', projectIds: [ids['A-1']] }))).toEqual([
      ['A-1', 'A tin 2\r\nxuống dòng'],
    ]);
    // Có lọc người nhắn thì chỉ dự án có tin của họ.
    expect(view(await query({ latestOnly: true, senderUserId: alice }))).toEqual([['A-1', 'A tin 3 sát nửa đêm']]);
  });

  it('giới hạn số dòng', async () => {
    expect(await query({ limit: 2 })).toHaveLength(2);
    expect(await query({ limit: 2, latestOnly: true })).toHaveLength(2);
  });
});
