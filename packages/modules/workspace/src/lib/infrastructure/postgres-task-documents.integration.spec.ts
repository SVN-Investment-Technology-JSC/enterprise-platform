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
const MIGRATION = 'tenant/workspace/0043-document-links-standalone-task.sql';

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
 * Tài liệu gắn Công việc khác (migration 0043): ràng buộc loại liên kết, bộ lọc SQL theo người xem được việc (cùng luật
 * cây việc với màn Công việc khác) và thư mục cấp đơn vị bị ẩn (PostgreSQL thật).
 *
 * Dữ liệu: việc gốc R (owner giao, alice phụ trách) có việc con C (bob theo dõi C, nên bob xem được cả cây R); việc O
 * (owner giao và tự làm). carol không liên quan. Thư mục cấp đơn vị "Công việc khác" chứa "GV-R", "GV-O", "GV-X";
 * "Chung" chứa tài liệu không gắn việc. Tài liệu dX gắn một việc đã xoá.
 */
integration('Workspace: tài liệu của Công việc khác (PostgreSQL)', () => {
  const databaseName = 'ws_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const [owner, alice, bob, carol] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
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
  const ids = {
    taskR: randomUUID(),
    taskC: randomUUID(),
    taskO: randomUUID(),
    root: randomUUID(),
    folderR: randomUUID(),
    folderO: randomUUID(),
    folderX: randomUUID(),
    common: randomUUID(),
    docR: randomUUID(),
    docO: randomUUID(),
    docX: randomUUID(),
    docShared: randomUUID(),
  };
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let store: PostgresWorkspaceStore;
  let documents: DocumentService;
  let migrationSql: string;

  beforeAll(async () => {
    const url = new URL(adminUrl as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    const paths = await registeredMigrations();
    expect(paths).toContain(MIGRATION);
    for (const path of paths) await pool.query(await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8'));
    migrationSql = await readFile(resolve(process.cwd(), '../../../migrations', MIGRATION), 'utf8');
    store = new PostgresWorkspaceStore(
      { require: () => ({}) } as never,
      { forTenant: async () => pool } as never,
    );
    const storage = {
      createDownloadUrl: async (key: string) => `https://s3.test/${key}`,
    } as unknown as ObjectStoragePort;
    documents = new DocumentService(store, new ProjectService(store), storage);

    await pool.query(
      `INSERT INTO workspace_schema.standalone_tasks (id, parent_id, root_id, depth, code, title, assignee_user_id, created_by)
       VALUES ($1, NULL, $1, 0, 'GV-R', 'Việc R', $4, $5),
              ($2, $1, $1, 1, 'GV-C', 'Việc con C', $4, $4),
              ($3, NULL, $3, 0, 'GV-O', 'Việc O', $5, $5)`,
      [ids.taskR, ids.taskC, ids.taskO, alice, owner],
    );
    await pool.query(
      `INSERT INTO workspace_schema.standalone_task_members (task_id, user_id, role, created_by) VALUES ($1, $2, 'follower', $3)`,
      [ids.taskC, bob, alice],
    );
    await pool.query(
      `INSERT INTO workspace_schema.document_folders (id, project_id, parent_id, name, depth, created_by)
       VALUES ($1, NULL, NULL, 'Công việc khác', 0, $7),
              ($2, NULL, $1, 'GV-R · Việc R', 1, $7),
              ($3, NULL, $1, 'GV-O · Việc O', 1, $7),
              ($4, NULL, $1, 'GV-X · Việc đã xoá', 1, $7),
              ($5, NULL, NULL, 'Chung', 0, $7),
              ($6, NULL, NULL, 'Thư mục rỗng', 0, $7)`,
      [ids.root, ids.folderR, ids.folderO, ids.folderX, ids.common, randomUUID(), owner],
    );
    const addDocument = async (documentId: string, folderId: string, name: string, taskId?: string) => {
      const versionId = randomUUID();
      // Mỗi lệnh tự commit, nên khoá ngoại (hoãn) của current_version_id phải có phiên bản trước khi gán.
      await pool.query(
        `INSERT INTO workspace_schema.documents (id, folder_id, project_id, name, created_by)
         VALUES ($1, $2, NULL, $3, $4)`,
        [documentId, folderId, name, owner],
      );
      await pool.query(
        `INSERT INTO workspace_schema.document_versions
           (id, document_id, version_no, storage_key, file_name, content_type, size_bytes, uploaded_by)
         VALUES ($1, $2, 1, $3, $4, 'application/pdf', 1024, $5)`,
        [versionId, documentId, `tenants/${tenantId}/workspace/shared/${versionId}/v1-${name}`, name, owner],
      );
      await pool.query(`UPDATE workspace_schema.documents SET current_version_id = $2 WHERE id = $1`, [
        documentId,
        versionId,
      ]);
      if (taskId) {
        await pool.query(
          `INSERT INTO workspace_schema.document_links (document_id, entity_type, entity_id, created_by)
           VALUES ($1, 'standalone_task', $2, $3)`,
          [documentId, taskId, owner],
        );
      }
    };
    await addDocument(ids.docR, ids.folderR, 'r.pdf', ids.taskR);
    await addDocument(ids.docO, ids.folderO, 'o.pdf', ids.taskO);
    await addDocument(ids.docX, ids.folderX, 'x.pdf', randomUUID());
    await addDocument(ids.docShared, ids.common, 'chung.pdf');
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^ws_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  const listedIds = async (viewerUserId?: string) =>
    (
      await store.document.list(tenantId, {
        status: 'active',
        scope: viewerUserId ? { viewerUserId, allProjects: true, allTaskDocuments: false } : undefined,
      })
    )
      .map((item) => item.id)
      .sort();
  const sorted = (...values: string[]) => [...values].sort();

  it('ràng buộc nhận standalone_task, vẫn chặn loại lạ, và migration chạy lại được', async () => {
    await pool.query(migrationSql);
    await pool.query(migrationSql);
    await expect(
      pool.query(
        `INSERT INTO workspace_schema.document_links (document_id, entity_type, entity_id, created_by)
         VALUES ($1, 'invoice', $2, $3)`,
        [ids.docShared, randomUUID(), owner],
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'document_links_entity_type_check' });
  });

  it('danh sách: người trong cây việc thấy tệp của việc; người ngoài chỉ thấy tài liệu chung; liên kết mồ côi thì ẩn', async () => {
    expect(await listedIds(alice)).toEqual(sorted(ids.docR, ids.docShared));
    expect(await listedIds(bob)).toEqual(sorted(ids.docR, ids.docShared));
    expect(await listedIds(owner)).toEqual(sorted(ids.docR, ids.docO, ids.docShared));
    expect(await listedIds(carol)).toEqual([ids.docShared]);
    expect(await listedIds()).toEqual(sorted(ids.docR, ids.docO, ids.docX, ids.docShared));
  });

  it('thư mục ẩn: chỉ thư mục mà mọi tài liệu là của việc người xem không liên quan; thư mục gốc và rỗng vẫn hiện', async () => {
    const hidden = async (userId: string) => [...(await store.document.hiddenTaskFolderIds(tenantId, userId))].sort();
    expect(await hidden(carol)).toEqual(sorted(ids.folderR, ids.folderO, ids.folderX));
    expect(await hidden(bob)).toEqual(sorted(ids.folderO, ids.folderX));
    expect(await hidden(owner)).toEqual([ids.folderX]);

    const names = (await documents.folders(actorOf(carol))).map((folder) => folder.name);
    // Thư mục cha chỉ còn con bị ẩn thì ẩn luôn (không lộ tên qua cha); thư mục chung và thư mục rỗng thật vẫn hiện.
    expect(names).toEqual(expect.arrayContaining(['Chung', 'Thư mục rỗng']));
    expect(names).not.toContain('Công việc khác');
    expect(names.some((name) => name.startsWith('GV-'))).toBe(false);
    const forBob = (await documents.folders(actorOf(bob))).map((folder) => folder.name);
    expect(forBob).toEqual(expect.arrayContaining(['Công việc khác', 'GV-R · Việc R']));
    expect(forBob).not.toContain('GV-O · Việc O');
  });

  it('dịch vụ: tài liệu của việc và tải xuống theo đúng luật xem việc; quản trị Workspace thấy hết', async () => {
    const forTask = await documents.listForStandaloneTask(actorOf(bob), ids.taskR);
    expect(forTask.map((item) => item.id)).toEqual([ids.docR]);
    expect(forTask[0]?.currentVersion?.sizeBytes).toBe(1024);
    await expect(documents.listForStandaloneTask(actorOf(carol), ids.taskR)).rejects.toMatchObject({
      code: 'STANDALONE_TASK_NOT_FOUND',
    });

    await expect(documents.download(actorOf(bob), ids.docR)).resolves.toMatchObject({ fileName: 'r.pdf' });
    await expect(documents.download(actorOf(carol), ids.docR)).rejects.toMatchObject({ code: 'DOCUMENT_NOT_FOUND' });
    await expect(documents.download(actorOf(owner), ids.docX)).rejects.toMatchObject({ code: 'DOCUMENT_NOT_FOUND' });

    const all = await documents.list(actorOf(carol, { canManage: true }), {});
    expect(all.map((item) => item.id).sort()).toEqual(sorted(ids.docR, ids.docO, ids.docX, ids.docShared));
  });
});
