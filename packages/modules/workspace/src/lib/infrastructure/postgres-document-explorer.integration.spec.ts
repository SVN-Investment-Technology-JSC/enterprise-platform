import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import type { ObjectStoragePort } from '@enterprise-platform/adapter-storage';
import { DocumentService } from '../application/document.service.js';
import { ProjectService } from '../application/project.service.js';
import type { WorkspaceActor } from '../application/workspace.application.js';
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

/**
 * Màn Tài liệu theo dự án (PostgreSQL thật): tên dự án trên nhóm, phân quyền xem ở cây/đếm/tìm/tải, phân trang.
 *
 * Dữ liệu: dự án P1 (alice là thành viên, có hai thư mục cấp dự án), P2 (bob), P3 (không ai); kho đơn vị có "Công việc
 * khác" (GV-A của alice, GV-B của bob) và "Hợp đồng" (chứa thư mục dự án của P1 và một tài liệu chung). carol không thuộc gì.
 */
integration('Workspace: tài liệu theo dự án, phân quyền và phân trang (PostgreSQL)', () => {
  const databaseName = 'ws_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const [alice, bob, carol, boss, pAdmin, clerk] = [1, 2, 3, 4, 5, 6].map(() => randomUUID());
  const actorOf = (userId: string, extra: Partial<WorkspaceActor> = {}): WorkspaceActor => ({
    tenantId,
    userId,
    displayName: userId,
    isTenantAdmin: false,
    canManage: false,
    canWriteTasks: true,
    canWriteDocuments: true,
    canDeleteDocuments: false,
    ...extra,
  });
  const admin = () => actorOf(boss, { isTenantAdmin: true });
  const ids = {
    p1: randomUUID(),
    p2: randomUUID(),
    p3: randomUUID(),
    taskA: randomUUID(),
    taskB: randomUUID(),
    work: randomUUID(),
    gv: randomUUID(),
    gvA: randomUUID(),
    gvB: randomUUID(),
    contracts: randomUUID(),
    p1Nested: randomUUID(),
    p1Root: randomUUID(),
    p1Records: randomUUID(),
    p1Sub: randomUUID(),
    p2Root: randomUUID(),
    p3Root: randomUUID(),
    docP1: randomUUID(),
    docP2: randomUUID(),
    docA: randomUUID(),
    docB: randomUUID(),
    docShared: randomUUID(),
  };
  let adminPool: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let store: PostgresWorkspaceStore;
  let documents: DocumentService;

  const addDocument = async (documentId: string, folderId: string, projectId: string | null, name: string, extra = '') => {
    await pool.query(
      `INSERT INTO workspace_schema.documents (id, folder_id, project_id, name, created_by) VALUES ($1, $2, $3, $4, $5)`,
      [documentId, folderId, projectId, name, boss],
    );
    const versionId = randomUUID();
    await pool.query(
      `INSERT INTO workspace_schema.document_versions
         (id, document_id, version_no, storage_key, file_name, content_type, size_bytes, uploaded_by)
       VALUES ($1, $2, 1, $3, $4, 'application/pdf', 10, $5)`,
      [versionId, documentId, `k/${versionId}${extra}`, `${name}.pdf`, boss],
    );
    await pool.query(`UPDATE workspace_schema.documents SET current_version_id = $2 WHERE id = $1`, [documentId, versionId]);
  };

  beforeAll(async () => {
    const url = new URL(adminUrl as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    adminPool = createPostgresPool(url.toString());
    await adminPool.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    for (const path of await registeredMigrations()) {
      await pool.query(await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8'));
    }
    store = new PostgresWorkspaceStore({ require: () => ({}) } as never, { forTenant: async () => pool } as never);
    const storage = { createDownloadUrl: async (key: string) => `https://s3.test/${key}` } as unknown as ObjectStoragePort;
    documents = new DocumentService(store, new ProjectService(store), storage);

    await pool.query(
      `INSERT INTO workspace_schema.projects (id, code, name, owner_user_id, created_by)
       VALUES ($1, 'DA-1', 'Alpha', $4, $4), ($2, 'DA-2', 'Beta', $4, $4), ($3, 'DA-3', 'Gamma', $4, $4)`,
      [ids.p1, ids.p2, ids.p3, boss],
    );
    await pool.query(
      `INSERT INTO workspace_schema.project_members (project_id, user_id, role, created_by)
       VALUES ($1, $3, 'member', $5), ($2, $4, 'member', $5)`,
      [ids.p1, ids.p2, alice, bob, boss],
    );
    await pool.query(
      `INSERT INTO workspace_schema.standalone_tasks (id, parent_id, root_id, depth, code, title, assignee_user_id, created_by)
       VALUES ($1, NULL, $1, 0, 'GV-A', 'Việc A', $3, $5), ($2, NULL, $2, 0, 'GV-B', 'Việc B', $4, $5)`,
      [ids.taskA, ids.taskB, alice, bob, boss],
    );
    await pool.query(
      `INSERT INTO workspace_schema.document_folders (id, project_id, parent_id, name, depth, created_by) VALUES
         ($1, NULL, NULL, 'Công việc khác', 0, $14),
         ($2, NULL, $1, 'GV-A · Việc A', 1, $14),
         ($3, NULL, $1, 'GV-B · Việc B', 1, $14),
         ($4, NULL, NULL, 'Hợp đồng', 0, $14),
         ($5, $9, $4, 'DA-1 · Alpha', 1, $14),
         ($6, $9, NULL, 'DA-1 · Alpha', 0, $14),
         ($7, $9, NULL, 'Hồ sơ dự án', 0, $14),
         ($8, $9, $7, 'Bản vẽ', 1, $14),
         ($10, $11, NULL, 'DA-2 · Beta', 0, $14),
         ($12, $13, NULL, 'DA-3 · Gamma', 0, $14)`,
      [
        ids.gv, ids.gvA, ids.gvB, ids.contracts, ids.p1Nested, ids.p1Root, ids.p1Records, ids.p1Sub,
        ids.p1, ids.p2Root, ids.p2, ids.p3Root, ids.p3, boss,
      ],
    );
    await addDocument(ids.docP1, ids.p1Root, ids.p1, 'Hợp đồng Alpha');
    await addDocument(ids.docP2, ids.p2Root, ids.p2, 'Báo cáo Beta');
    await addDocument(ids.docA, ids.gvA, null, 'Biên bản A');
    await addDocument(ids.docB, ids.gvB, null, 'Biên bản B');
    await addDocument(ids.docShared, ids.contracts, null, 'Mẫu hợp đồng chung');
    await pool.query(
      `INSERT INTO workspace_schema.document_links (document_id, entity_type, entity_id, created_by)
       VALUES ($1, 'standalone_task', $3, $5), ($2, 'standalone_task', $4, $5)`,
      [ids.docA, ids.docB, ids.taskA, ids.taskB, boss],
    );
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (adminPool) {
      if (!/^ws_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await adminPool.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await adminPool.end();
    }
  }, 60_000);

  const rootNames = async (actor: WorkspaceActor) =>
    (await documents.folderTree(actor, {})).items.map((node) => `${node.kind}:${node.name}`);

  it('nhóm dự án mang đúng "MÃ · Tên", không phải nhãn chung "Dự án"', async () => {
    const tree = await documents.folderTree(admin(), {});
    const groups = tree.items.filter((node) => node.kind === 'project');
    expect(groups.map((node) => node.name)).toEqual(['DA-1 · Alpha', 'DA-2 · Beta', 'DA-3 · Gamma']);
    expect(groups[0]).toMatchObject({ projectCode: 'DA-1', projectName: 'Alpha', childCount: 3, documentCount: 1 });
    expect(groups[0]?.onlyFolderId).toBeUndefined();
    expect(groups[1]?.onlyFolderId).toBe(ids.p2Root);
  });

  it('cây gốc: thành viên chỉ thấy dự án của mình; người ngoài không thấy dự án và cả "Công việc khác"', async () => {
    expect(await rootNames(actorOf(alice))).toEqual([
      'folder:Công việc khác',
      'folder:Hợp đồng',
      'project:DA-1 · Alpha',
    ]);
    expect(await rootNames(actorOf(bob))).toEqual(['folder:Công việc khác', 'folder:Hợp đồng', 'project:DA-2 · Beta']);
    expect(await rootNames(actorOf(carol))).toEqual(['folder:Hợp đồng']);
    // Quản trị dự án thấy mọi dự án; người quản lý kho (workspace.manage) thấy cả thư mục việc nhưng không thêm dự án.
    expect(await rootNames(actorOf(pAdmin, { canAdminProjects: true }))).toHaveLength(2 + 3);
    expect(await rootNames(actorOf(clerk, { canManage: true }))).toEqual(['folder:Công việc khác', 'folder:Hợp đồng']);
  });

  it('đếm thư mục con và tài liệu chỉ tính phần người xem được thấy', async () => {
    const tasks = async (actor: WorkspaceActor) =>
      (await documents.folderTree(actor, {})).items.find((node) => node.name === 'Công việc khác');
    expect(await tasks(actorOf(alice))).toMatchObject({ childCount: 1, documentCount: 0 });
    expect(await tasks(actorOf(bob))).toMatchObject({ childCount: 1 });
    expect(await tasks(admin())).toMatchObject({ childCount: 2 });
    const contracts = async (actor: WorkspaceActor) =>
      (await documents.folderTree(actor, {})).items.find((node) => node.name === 'Hợp đồng');
    // Thư mục dự án P1 nằm trong "Hợp đồng": chỉ alice đếm được nó.
    expect(await contracts(actorOf(alice))).toMatchObject({ childCount: 1, documentCount: 1 });
    expect(await contracts(actorOf(carol))).toMatchObject({ childCount: 0, documentCount: 1 });
  });

  it('mở nhánh: con của thư mục việc chỉ gồm việc của mình; người ngoài nhận 404, không lộ tên', async () => {
    const children = async (actor: WorkspaceActor, parentId: string) =>
      (await documents.folderTree(actor, { parentId })).items.map((node) => node.name);
    expect(await children(actorOf(alice), ids.gv)).toEqual(['GV-A · Việc A']);
    expect(await children(actorOf(bob), ids.gv)).toEqual(['GV-B · Việc B']);
    await expect(documents.folderTree(actorOf(carol), { parentId: ids.gvA })).rejects.toMatchObject({ code: 'FOLDER_NOT_FOUND' });
    await expect(documents.folderTree(actorOf(carol), { parentId: ids.gv })).rejects.toMatchObject({ code: 'FOLDER_NOT_FOUND' });
    await expect(documents.folderTree(actorOf(bob), { parentId: ids.p1Root })).rejects.toMatchObject({ code: 'FOLDER_NOT_FOUND' });
    expect((await children(actorOf(alice), ids.p1Root)).length).toBe(0);
  });

  it('nhóm dự án: thư mục cấp dự án chỉ mở được với thành viên', async () => {
    const tops = await documents.folderTree(actorOf(alice), { projectId: ids.p1 });
    expect(tops.items.map((node) => node.name).sort()).toEqual(['DA-1 · Alpha', 'DA-1 · Alpha', 'Hồ sơ dự án'].sort());
    await expect(documents.folderTree(actorOf(alice), { projectId: ids.p2 })).rejects.toMatchObject({ code: 'PROJECT_FORBIDDEN' });
    await expect(documents.folderTree(actorOf(carol), { projectId: ids.p1 })).rejects.toMatchObject({ code: 'PROJECT_FORBIDDEN' });
  });

  it('duyệt: tài liệu và đường dẫn theo phạm vi; người ngoài nhận 404 ở thư mục, tài liệu và tải xuống', async () => {
    const page = await documents.browse(actorOf(alice), { parentId: ids.p1Root });
    expect(page.documents.map((item) => item.id)).toEqual([ids.docP1]);
    // Thư mục cấp dự án mang đúng tên dự án thì chỉ hiện ở bước dự án.
    expect(page.path.map((step) => `${step.kind}:${step.name}`)).toEqual(['project:DA-1 · Alpha']);
    const sub = await documents.browse(actorOf(alice), { parentId: ids.p1Sub });
    expect(sub.path.map((step) => `${step.kind}:${step.name}`)).toEqual([
      'project:DA-1 · Alpha',
      'folder:Hồ sơ dự án',
      'folder:Bản vẽ',
    ]);
    await expect(documents.browse(actorOf(bob), { parentId: ids.p1Root })).rejects.toMatchObject({ code: 'FOLDER_NOT_FOUND' });
    await expect(documents.browse(actorOf(carol), { parentId: ids.gvA })).rejects.toMatchObject({ code: 'FOLDER_NOT_FOUND' });
    await expect(documents.browse(actorOf(carol), { projectId: ids.p1 })).rejects.toMatchObject({ code: 'PROJECT_FORBIDDEN' });
    await expect(documents.detail(actorOf(carol), ids.docP1)).rejects.toMatchObject({ code: 'PROJECT_FORBIDDEN' });
    await expect(documents.download(actorOf(bob), ids.docP1)).rejects.toMatchObject({ code: 'PROJECT_FORBIDDEN' });
    await expect(documents.download(actorOf(alice), ids.docB)).rejects.toMatchObject({ code: 'DOCUMENT_NOT_FOUND' });
    await expect(documents.download(actorOf(alice), ids.docP1)).resolves.toMatchObject({ fileName: 'Hợp đồng Alpha.pdf' });
  });

  it('tìm kiếm và danh sách phẳng chỉ trả tài liệu trong phạm vi; tổng khớp', async () => {
    const found = async (actor: WorkspaceActor, search: string) =>
      (await documents.browse(actor, { search })).documents.map((item) => item.id).sort();
    expect(await found(actorOf(alice), 'Hợp đồng')).toEqual([ids.docP1, ids.docShared].sort());
    expect(await found(actorOf(carol), 'Hợp đồng')).toEqual([ids.docShared]);
    expect(await found(actorOf(bob), 'Báo cáo')).toEqual([ids.docP2]);
    expect(await found(actorOf(alice), 'Báo cáo')).toEqual([]);
    expect(await found(actorOf(alice), 'Biên bản')).toEqual([ids.docA]);
    expect(await found(admin(), 'Biên bản')).toEqual([ids.docA, ids.docB].sort());
    const all = await documents.browse(actorOf(carol), { search: '%' });
    expect(all.total).toBe(0);
    const list = await documents.listPaged(actorOf(alice), { limit: 2 });
    expect(list.total).toBe(3);
    expect(list.items).toHaveLength(2);
    expect((await documents.list(actorOf(carol), {})).map((item) => item.id)).toEqual([ids.docShared]);
  });

  it('lọc loại tệp và "của tôi" ở máy chủ', async () => {
    expect((await documents.browse(admin(), { kind: 'pdf' })).total).toBe(5);
    expect((await documents.browse(admin(), { kind: 'image' })).total).toBe(0);
    expect((await documents.browse(admin(), { kind: 'other' })).total).toBe(0);
    expect((await documents.browse(admin(), { mine: 'true' })).total).toBe(5);
    expect((await documents.browse(actorOf(alice), { mine: 'true' })).total).toBe(0);
  });

  it('hộp chọn: tìm thư mục theo tên/dự án trong phạm vi, loại nhánh đang chuyển, kèm đường dẫn', async () => {
    const hits = async (actor: WorkspaceActor, query: Parameters<DocumentService['searchFolders']>[1]) =>
      (await documents.searchFolders(actor, query)).map((hit) => hit.path);
    expect(await hits(actorOf(alice), { search: 'Alpha' })).toEqual(
      expect.arrayContaining(['DA-1 · Alpha', 'Hợp đồng / DA-1 · Alpha']),
    );
    expect(await hits(actorOf(carol), { search: 'Alpha' })).toEqual([]);
    expect(await hits(actorOf(alice), { search: 'Bản vẽ' })).toEqual(['DA-1 · Alpha / Hồ sơ dự án / Bản vẽ']);
    expect(await hits(actorOf(alice), { search: 'dự án', excludeBranchOf: ids.p1Records })).toEqual([]);
    expect(await hits(actorOf(alice), { sharedOnly: true, maxDepth: 0 })).toEqual(['Công việc khác', 'Hợp đồng']);
    expect(await hits(actorOf(carol), { search: 'GV' })).toEqual([]);
  });

  it('danh sách thư mục của tab dự án: chỉ thư mục của dự án và đường dẫn tới chúng, có tên dự án', async () => {
    const folders = await documents.folders(actorOf(alice), ids.p1);
    const names = folders.map((folder) => folder.name);
    expect(names).toEqual(expect.arrayContaining(['Hợp đồng', 'Công việc khác', 'Hồ sơ dự án', 'Bản vẽ']));
    expect(names.some((name) => name.startsWith('GV-'))).toBe(false);
    expect(folders.find((folder) => folder.name === 'Bản vẽ')).toMatchObject({ projectCode: 'DA-1', projectName: 'Alpha' });
    await expect(documents.folders(actorOf(carol), ids.p1)).rejects.toMatchObject({ code: 'PROJECT_FORBIDDEN' });
    expect((await documents.folders(actorOf(carol))).map((folder) => folder.name).sort()).toEqual(['Hợp đồng']);
  });

  it('phân trang: thư mục con trước, tài liệu sau; tổng, trang giữa và trang cuối', async () => {
    const folder = randomUUID();
    await pool.query(
      `INSERT INTO workspace_schema.document_folders (id, project_id, parent_id, name, depth, created_by)
       VALUES ($1, $2, NULL, 'Kho lớn', 0, $3)`,
      [folder, ids.p1, boss],
    );
    await pool.query(
      `INSERT INTO workspace_schema.document_folders (project_id, parent_id, name, depth, created_by)
       SELECT $2, $1, 'Con ' || g, 1, $3 FROM generate_series(1, 3) g`,
      [folder, ids.p1, boss],
    );
    await pool.query(
      `INSERT INTO workspace_schema.documents (folder_id, project_id, name, created_by, updated_at)
       SELECT $1, $2, 'Tệp ' || lpad(g::text, 3, '0'), $3, timestamptz '2026-01-01' + g * interval '1 minute'
         FROM generate_series(1, 120) g`,
      [folder, ids.p1, boss],
    );
    const first = await documents.browse(actorOf(alice), { parentId: folder, limit: 50 });
    expect(first.total).toBe(123);
    expect(first.foldersTotal).toBe(3);
    expect(first.documentsTotal).toBe(120);
    expect(first.folders).toHaveLength(3);
    expect(first.documents).toHaveLength(47);
    expect(first.documents[0]?.name).toBe('Tệp 120');
    const middle = await documents.browse(actorOf(alice), { parentId: folder, limit: 50, offset: 50 });
    expect(middle.folders).toHaveLength(0);
    expect(middle.documents).toHaveLength(50);
    expect(middle.documents[0]?.name).toBe('Tệp 073');
    const last = await documents.browse(actorOf(alice), { parentId: folder, limit: 50, offset: 100 });
    expect(last.documents).toHaveLength(23);
    expect(last.documents.at(-1)?.name).toBe('Tệp 001');
    const beyond = await documents.browse(actorOf(alice), { parentId: folder, limit: 50, offset: 500 });
    expect(beyond.documents).toHaveLength(0);
    expect(beyond.total).toBe(123);
    const byName = await documents.browse(actorOf(alice), { parentId: folder, limit: 5, offset: 3, sort: 'name' });
    expect(byName.documents.map((item) => item.name)).toEqual(['Tệp 001', 'Tệp 002', 'Tệp 003', 'Tệp 004', 'Tệp 005']);
    const filtered = await documents.browse(actorOf(alice), { search: 'Tệp 1', limit: 10 });
    expect(filtered.total).toBe(21);
    expect(filtered.documents).toHaveLength(10);
    // Người ngoài dự án: cùng truy vấn không thấy gì.
    expect((await documents.browse(actorOf(bob), { search: 'Tệp', limit: 10 })).total).toBe(0);
  });

  it('nhiều dự án và nhiều thư mục việc: trang gốc cắt đúng, tổng đúng, vẫn nhanh', async () => {
    await pool.query(
      `INSERT INTO workspace_schema.projects (code, name, owner_user_id, created_by)
       SELECT 'PX-' || lpad(g::text, 4, '0'), 'Dự án mẫu ' || g, $1::uuid, $1::uuid FROM generate_series(1, 400) g`,
      [boss],
    );
    await pool.query(
      `INSERT INTO workspace_schema.document_folders (project_id, parent_id, name, depth, created_by)
       SELECT id, NULL, code || ' · ' || name, 0, $1::uuid FROM workspace_schema.projects WHERE code LIKE 'PX-%'`,
      [boss],
    );
    await pool.query(
      `INSERT INTO workspace_schema.document_folders (project_id, parent_id, name, depth, created_by)
       SELECT NULL, $1::uuid, 'GV' || lpad(g::text, 5, '0') || ' · Báo cáo ngày', 1, $2::uuid FROM generate_series(1, 800) g`,
      [ids.gv, boss],
    );
    const started = Date.now();
    const first = await documents.folderTree(admin(), { limit: 100 });
    const second = await documents.folderTree(admin(), { limit: 100, offset: 100 });
    const nodes = await documents.folderTree(admin(), { parentId: ids.gv, limit: 100 });
    const elapsed = Date.now() - started;
    expect(first.total).toBe(2 + 3 + 400);
    expect(first.items).toHaveLength(100);
    expect(second.items).toHaveLength(100);
    expect(new Set([...first.items, ...second.items].map((node) => node.id)).size).toBe(200);
    expect(nodes.total).toBe(802);
    expect(nodes.items).toHaveLength(100);
    expect(elapsed).toBeLessThan(5000);
    // Thành viên một dự án thấy đúng nhóm của mình, không đụng 400 nhóm kia.
    const mine = await documents.folderTree(actorOf(alice), { limit: 100 });
    expect(mine.total).toBe(3);
    const filter = await documents.folderTree(admin(), { search: 'PX-0007' });
    expect(filter.items.map((node) => node.name)).toEqual(['PX-0007 · Dự án mẫu 7']);
  });
});
