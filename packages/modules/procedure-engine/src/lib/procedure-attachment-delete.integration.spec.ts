/**
 * Xoá (mềm) tài liệu đính kèm của hồ sơ trên PostgreSQL thật.
 *
 * Chạy khi đặt `PROCEDURE_TEST_ADMIN_URL` (PostgreSQL cục bộ dùng xong bỏ, chỉ nhận localhost); không có thì bỏ qua cả
 * file. Test tạo DB tạm `procedure_test_<uuid>`, chạy migration nền và mọi file `tenant/procedure`, rồi xoá DB khi xong.
 */
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  createPostgresPool,
  type PostgresPoolRegistry,
  type TenantDatabaseRegistry,
} from '@enterprise-platform/adapter-database';
import type { ObjectStoragePort } from '@enterprise-platform/adapter-storage';
import type { CreateProcedureDefinitionRequest, ProcedureAttachment } from '@enterprise-platform/contracts-procedure-engine';
import type { Pool } from 'pg';
import { ProcedureAttachmentService } from './application/procedure-attachment.service.js';
import { ProcedureEngineApplication } from './application/procedure-engine.application.js';
import type { ProcedureActor } from './domain/procedure-authorization.js';
import { PostgresProcedureStore } from './infrastructure/postgres-procedure-store.js';

/** Hồ sơ người dùng tự mở phải gắn dự án (luật bắt buộc chọn dự án). */
const TEST_WORKSPACE_LINK = { projectId: '0a0a0a0a-0000-4000-8000-00000000d001', projectCode: 'DA-TEST' };

const ADMIN_URL_ENV = 'PROCEDURE_TEST_ADMIN_URL';
const integration = process.env[ADMIN_URL_ENV] ? describe : describe.skip;

const MIGRATIONS = resolve(process.cwd(), '../../../migrations');
const SOFT_DELETE_MIGRATION = resolve(MIGRATIONS, 'tenant/procedure/0016-attachment-soft-delete.sql');
const CORE_PREREQUISITES = [
  'tenant/core/0001-core-schema.sql',
  'tenant/core/0002-organization-soft-delete.sql',
  'tenant/core/0003-organization-tree-layout.sql',
  'tenant/core/0004-organization-category.sql',
  'tenant/core/0005-organization-head-position.sql',
];

const TENANT = randomUUID();
const SELLER = randomUUID();
const WORKER = randomUUID();
const APPROVER = randomUUID();
const VIEWER = randomUUID();
const STRANGER = randomUUID();

const person = (userId: string, overrides: Partial<ProcedureActor> = {}): ProcedureActor => ({
  tenantId: TENANT,
  userId,
  displayName: `Người ${userId.slice(0, 4)}`,
  membershipId: userId,
  canDesign: false,
  canPublish: false,
  canCreateInstances: true,
  isOverride: false,
  organizationUnitIds: [],
  positionIds: [],
  ...overrides,
});
const admin = person(randomUUID(), { canDesign: true, canPublish: true, isOverride: true });
const seller = person(SELLER);
const worker = person(WORKER);
const approver = person(APPROVER);
const viewer = person(VIEWER);
const stranger = person(STRANGER);

const definitionInput = (): CreateProcedureDefinitionRequest => ({
  code: 'IT-XTL',
  name: 'Duyệt đèn tầng 3',
  kind: 'process',
  category: 'technical',
  steps: [
    {
      key: 'SUBMIT',
      order: 1,
      name: 'Trình duyệt',
      assignments: [
        { role: 'S', subjectType: 'user', subjectId: SELLER },
        { role: 'I', subjectType: 'user', subjectId: VIEWER },
      ],
    },
    { key: 'WORK', order: 2, name: 'Thực hiện', assignments: [{ role: 'R', subjectType: 'user', subjectId: WORKER }] },
    { key: 'APPROVE', order: 3, name: 'Duyệt', assignments: [{ role: 'A', subjectType: 'user', subjectId: APPROVER }] },
  ],
});

integration('Xoá tài liệu đính kèm của hồ sơ (PostgreSQL)', () => {
  let adminPool: Pool;
  let pool: Pool;
  let databaseName: string;
  let application: ProcedureEngineApplication;
  let attachments: ProcedureAttachmentService;
  let definitionId: string;
  const storage: jest.Mocked<ObjectStoragePort> = {
    createUploadUrl: jest.fn(async (input) => `https://kho.test/upload/${input.key}`),
    createDownloadUrl: jest.fn(async (key: string) => `https://kho.test/download/${key}`),
    putObject: jest.fn(),
  } as unknown as jest.Mocked<ObjectStoragePort>;

  const newInstance = async () =>
    application.startInstance(seller, {
      workspaceLink: TEST_WORKSPACE_LINK,
      definitionId,
      title: 'Hồ sơ xoá tài liệu',
      idempotencyKey: randomUUID(),
    });

  /** Tải một tệp (bổ sung hoặc ở bước hiện tại) như người dùng thật, qua `create`. */
  const upload = async (
    actor: ProcedureActor,
    instanceId: string,
    fileName: string,
    supplement: boolean,
  ): Promise<ProcedureAttachment> =>
    (
      await attachments.create(actor, instanceId, {
        fileName,
        contentType: 'application/pdf',
        sizeBytes: 1024,
        supplement,
      })
    ).attachment;

  const listed = async (actor: ProcedureActor, instanceId: string) => attachments.list(actor, instanceId);
  const deleteRow = async (id: string) =>
    (
      await pool.query<{ deleted_at: Date | null; deleted_by: string | null; delete_reason: string | null }>(
        'SELECT deleted_at, deleted_by, delete_reason FROM procedure_schema.attachments WHERE id = $1',
        [id],
      )
    ).rows[0];
  const deletionLog = async (instanceId: string) =>
    (await application.getInstance(admin, instanceId)).activity.filter((entry) => entry.action === 'attachment_delete');

  beforeAll(async () => {
    const url = new URL(process.env[ADMIN_URL_ENV] ?? '');
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    databaseName = 'procedure_test_' + randomUUID().replace(/-/g, '');
    adminPool = createPostgresPool(url.toString());
    await adminPool.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    await pool.query(await readFile(resolve(MIGRATIONS, 'tenant/0001-integration.sql'), 'utf8'));
    for (const file of CORE_PREREQUISITES) await pool.query(await readFile(resolve(MIGRATIONS, file), 'utf8'));
    const directory = resolve(MIGRATIONS, 'tenant/procedure');
    for (const file of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()) {
      await pool.query(await readFile(resolve(directory, file), 'utf8'));
    }

    const references = { require: () => ({ tenantId: TENANT }) } as unknown as TenantDatabaseRegistry;
    const pools = { forTenant: async () => pool } as unknown as PostgresPoolRegistry;
    attachments = new ProcedureAttachmentService(references, pools, storage);
    application = new ProcedureEngineApplication(
      new PostgresProcedureStore(references, pools),
      { now: () => new Date() },
      { next: () => randomUUID() },
      undefined,
      attachments,
    );
    const draft = await application.createDefinition(admin, definitionInput());
    definitionId = (await application.publishDefinition(admin, draft.id)).id;
  }, 60_000);

  afterAll(async () => {
    if (pool) await pool.end();
    if (adminPool) {
      if (/^procedure_test_[a-f0-9]{32}$/.test(databaseName ?? '')) {
        await adminPool.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      }
      await adminPool.end();
    }
  }, 60_000);

  it('người tải tệp xoá được tệp của mình: biến khỏi danh sách, đếm, xem trước; dòng DB chỉ đóng dấu; có nhật ký kèm lý do', async () => {
    const instance = await newInstance();
    const mine = await upload(worker, instance.id, 'HD đèn tầng 3.pdf', true);
    const other = await upload(seller, instance.id, 'Bao-gia.pdf', true);
    expect((await listed(worker, instance.id)).map((file) => file.id).sort()).toEqual([mine.id, other.id].sort());
    expect(await attachments.countForInstance(TENANT, instance.id)).toBe(2);
    storage.createUploadUrl.mockClear();
    storage.createDownloadUrl.mockClear();
    storage.putObject.mockClear();

    const done = await application.deleteAttachment(worker, instance.id, mine.id, { reason: '  Tải nhầm tệp  ' });
    expect(done).toEqual({ attachmentId: mine.id, alreadyDeleted: false });

    expect((await listed(worker, instance.id)).map((file) => file.id)).toEqual([other.id]);
    expect(await attachments.countForInstance(TENANT, instance.id)).toBe(1);
    await expect(attachments.previewTicket(worker, instance.id, mine.id)).rejects.toMatchObject({ code: 'not_found' });
    await expect(attachments.complete(worker, instance.id, mine.id)).rejects.toMatchObject({ code: 'not_found' });

    // Xoá mềm: dòng và đối tượng trong kho còn nguyên (kho không bị gọi gì).
    const row = await deleteRow(mine.id);
    expect(row.deleted_at).toBeInstanceOf(Date);
    expect(row.deleted_by).toBe(WORKER);
    expect(row.delete_reason).toBe('Tải nhầm tệp');
    expect(storage.putObject).not.toHaveBeenCalled();

    const log = await deletionLog(instance.id);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      actorId: WORKER,
      actorName: worker.displayName,
      summary: 'Đã xoá tài liệu “HD đèn tầng 3.pdf”.',
      comment: 'Tải nhầm tệp',
    });
    const audit = await pool.query(
      `SELECT action, comment FROM procedure_schema.actions WHERE instance_id = $1 AND action = 'attachment_delete'`,
      [instance.id],
    );
    expect(audit.rows).toEqual([{ action: 'attachment_delete', comment: 'Tải nhầm tệp' }]);
    // Nhật ký xoá tài liệu không làm hồ sơ rời trạng thái đang chạy ở bước 1.
    const reread = await application.getInstance(admin, instance.id);
    expect(reread.status).toBe('running');
    expect(reread.currentStepId).toBe(instance.currentStepId);
  });

  it('xoá lại tệp đã xoá không lỗi và không ghi thêm nhật ký; hai lần xoá đồng thời chỉ ghi một dòng', async () => {
    const instance = await newInstance();
    const file = await upload(seller, instance.id, 'Trung-lap.pdf', true);

    const [first, second] = await Promise.all([
      application.deleteAttachment(seller, instance.id, file.id),
      application.deleteAttachment(seller, instance.id, file.id),
    ]);
    expect([first.alreadyDeleted, second.alreadyDeleted].sort()).toEqual([false, true]);
    await expect(application.deleteAttachment(seller, instance.id, file.id)).resolves.toEqual({
      attachmentId: file.id,
      alreadyDeleted: true,
    });
    expect(await deletionLog(instance.id)).toHaveLength(1);
  });

  it('người không có mặt trong hồ sơ bị 403; người chỉ xem (vai I) và người khác bước không xoá được tệp người khác', async () => {
    const instance = await newInstance();
    const file = await upload(seller, instance.id, 'Cua-nguoi-khoi-tao.pdf', true);

    await expect(application.deleteAttachment(stranger, instance.id, file.id)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(application.deleteAttachment(viewer, instance.id, file.id)).rejects.toMatchObject({ code: 'forbidden' });
    // WORKER giữ vai R ở bước 2 (chưa tới lượt) và không phải người tải: không xoá được.
    await expect(application.deleteAttachment(worker, instance.id, file.id)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(application.deleteAttachment(seller, instance.id, randomUUID())).rejects.toMatchObject({ code: 'not_found' });
    await expect(application.deleteAttachment(seller, randomUUID(), file.id)).rejects.toMatchObject({ code: 'not_found' });

    expect((await deleteRow(file.id)).deleted_at).toBeNull();
    expect(await deletionLog(instance.id)).toHaveLength(0);
    expect(await listed(seller, instance.id)).toHaveLength(1);
  });

  it('cờ canDelete trong danh sách đúng theo từng người, kể cả người chỉ xem (không có nút)', async () => {
    const instance = await newInstance();
    const file = await upload(worker, instance.id, 'Cua-worker.pdf', true);

    expect((await listed(worker, instance.id))[0].canDelete).toBe(true);
    expect((await listed(seller, instance.id))[0].canDelete).toBe(true); // người khởi tạo
    expect((await listed(approver, instance.id))[0].canDelete).toBe(true); // người duyệt (vai A)
    expect((await listed(admin, instance.id))[0].canDelete).toBe(true);
    expect((await listed(viewer, instance.id))[0].canDelete).toBe(false);
    expect(file.id).toBeTruthy();
  });

  it('người khởi tạo, người duyệt và người đang xử lý bước hiện tại xoá được tệp của người khác', async () => {
    const instance = await newInstance();
    const byWorker = await upload(worker, instance.id, 'A.pdf', true);
    await application.deleteAttachment(seller, instance.id, byWorker.id);
    expect((await deleteRow(byWorker.id)).deleted_by).toBe(SELLER);

    const bySeller = await upload(seller, instance.id, 'B.pdf', true);
    await application.deleteAttachment(approver, instance.id, bySeller.id, { reason: 'Không đúng hồ sơ' });
    expect((await deleteRow(bySeller.id)).deleted_by).toBe(APPROVER);

    // Chuyển sang bước 2: WORKER là người đang xử lý bước hiện tại.
    const another = await upload(seller, instance.id, 'C.pdf', true);
    await application.applyAction(seller, instance.id, { action: 'complete', idempotencyKey: randomUUID() });
    await application.deleteAttachment(worker, instance.id, another.id);
    expect((await deleteRow(another.id)).deleted_by).toBe(WORKER);
    expect(await deletionLog(instance.id)).toHaveLength(3);
  });

  it('tệp ở bước (nhãn "Bước 1") xoá được; tệp trùng ở "Bổ sung" còn nguyên', async () => {
    const instance = await newInstance();
    const supplement = await upload(seller, instance.id, 'HD đèn tầng 3.pdf', true);
    const atStep = await upload(seller, instance.id, 'HD đèn tầng 3.pdf', false);
    expect(supplement.origin).toBe('supplement');
    expect(atStep.origin).toBe('step');

    await application.deleteAttachment(seller, instance.id, atStep.id, { reason: 'Tải trùng' });
    expect((await listed(seller, instance.id)).map((file) => file.id)).toEqual([supplement.id]);
    const log = await deletionLog(instance.id);
    expect(log[0].stepInstanceId).toBe(atStep.stepInstanceId);
  });

  it('tệp đã đưa sang tài liệu Workspace (cùng object_key): xoá bên Quy trình không làm hỏng tài liệu bên Workspace và không đụng tới kho', async () => {
    // Bản rút gọn của workspace_schema.document_versions: Workspace giữ bản của riêng nó trỏ vào CÙNG đối tượng trong kho.
    await pool.query('CREATE SCHEMA IF NOT EXISTS workspace_schema');
    await pool.query(
      'CREATE TABLE IF NOT EXISTS workspace_schema.document_versions (id uuid PRIMARY KEY, object_key text NOT NULL, file_name text NOT NULL)',
    );
    const instance = await newInstance();
    const file = await upload(seller, instance.id, 'HD đèn tầng 3.pdf', true);
    const objectKey = (
      await pool.query<{ object_key: string }>('SELECT object_key FROM procedure_schema.attachments WHERE id = $1', [file.id])
    ).rows[0].object_key;
    await pool.query('INSERT INTO workspace_schema.document_versions (id, object_key, file_name) VALUES ($1, $2, $3)', [
      randomUUID(),
      objectKey,
      'HD đèn tầng 3.pdf',
    ]);
    storage.putObject.mockClear();
    storage.createUploadUrl.mockClear();

    await application.deleteAttachment(seller, instance.id, file.id);

    expect(await listed(seller, instance.id)).toHaveLength(0);
    // Dòng Quy trình còn trong bảng (chỉ đóng dấu) nên object_key vẫn được tham chiếu; bản Workspace không đổi.
    expect(
      (await pool.query('SELECT count(*)::int AS n FROM procedure_schema.attachments WHERE object_key = $1', [objectKey])).rows[0].n,
    ).toBe(1);
    expect(
      (await pool.query('SELECT file_name FROM workspace_schema.document_versions WHERE object_key = $1', [objectKey])).rows,
    ).toEqual([{ file_name: 'HD đèn tầng 3.pdf' }]);
    expect(storage.putObject).not.toHaveBeenCalled();
    expect(storage.createUploadUrl).not.toHaveBeenCalled();
  });

  it('hồ sơ đã hoàn thành: người khởi tạo, người duyệt bị từ chối; quản trị (override) xoá được', async () => {
    const instance = await newInstance();
    const file = await upload(seller, instance.id, 'Chung-tu.pdf', true);
    await application.applyAction(seller, instance.id, { action: 'complete', idempotencyKey: randomUUID() });
    await application.applyAction(worker, instance.id, { action: 'complete', idempotencyKey: randomUUID() });
    const done = await application.applyAction(approver, instance.id, { action: 'approve', idempotencyKey: randomUUID() });
    expect(done.status).toBe('completed');

    expect((await listed(seller, instance.id))[0].canDelete).toBe(false);
    for (const actor of [seller, approver, worker]) {
      await expect(application.deleteAttachment(actor, instance.id, file.id)).rejects.toMatchObject({ code: 'forbidden' });
    }
    expect((await deleteRow(file.id)).deleted_at).toBeNull();

    expect((await listed(admin, instance.id))[0].canDelete).toBe(true);
    await application.deleteAttachment(admin, instance.id, file.id, { reason: 'Quản trị dọn tệp' });
    expect(await listed(seller, instance.id)).toHaveLength(0);
    const log = await deletionLog(instance.id);
    expect(log).toHaveLength(1);
    expect((await application.getInstance(admin, instance.id)).status).toBe('completed');
  });

  it('tệp hệ thống sinh ra chỉ quản trị xoá được; lý do dài quá 500 ký tự bị từ chối', async () => {
    const instance = await newInstance();
    const generated = await attachments.attachGenerated(TENANT, instance.id, {
      fileName: 'Bang-ke.csv',
      contentType: 'text/csv',
      body: 'a,b',
    });
    await expect(application.deleteAttachment(seller, instance.id, generated.id)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      application.deleteAttachment(admin, instance.id, generated.id, { reason: 'x'.repeat(501) }),
    ).rejects.toMatchObject({ code: 'validation' });
    await application.deleteAttachment(admin, instance.id, generated.id, { reason: 'x'.repeat(500) });
    expect(await listed(seller, instance.id)).toHaveLength(0);
  });

  it('đếm bằng chứng của đầu việc bỏ qua tệp đã xoá', async () => {
    const instance = await newInstance();
    const subtaskId = randomUUID();
    const file = await upload(seller, instance.id, 'Bang-chung.pdf', true);
    await pool.query('UPDATE procedure_schema.attachments SET subtask_id = $2 WHERE id = $1', [file.id, subtaskId]);
    expect(await attachments.countForSubtask(TENANT, instance.id, subtaskId)).toBe(1);
    await application.deleteAttachment(seller, instance.id, file.id);
    expect(await attachments.countForSubtask(TENANT, instance.id, subtaskId)).toBe(0);
  });

  it('tenant chưa có cột xoá mềm: đọc, xem trước, đếm vẫn chạy; nút xoá ẩn; gọi xoá báo cần nâng cấp; chạy lại migration thì xoá được', async () => {
    const instance = await newInstance();
    const file = await upload(seller, instance.id, 'Truoc-nang-cap.pdf', true);
    await pool.query('DROP INDEX IF EXISTS procedure_schema.idx_procedure_attachments_deleted');
    await pool.query(
      'ALTER TABLE procedure_schema.attachments DROP COLUMN deleted_at, DROP COLUMN deleted_by, DROP COLUMN delete_reason',
    );
    try {
      const [row] = await listed(seller, instance.id);
      expect(row.id).toBe(file.id);
      expect(row.canDelete).toBe(false);
      await expect(attachments.previewTicket(seller, instance.id, file.id)).resolves.toMatchObject({ fileName: 'Truoc-nang-cap.pdf' });
      expect(await attachments.countForInstance(TENANT, instance.id)).toBe(1);
      await expect(application.deleteAttachment(seller, instance.id, file.id)).rejects.toMatchObject({ code: 'conflict' });
      expect(await deletionLog(instance.id)).toHaveLength(0);
    } finally {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(await readFile(SOFT_DELETE_MIGRATION, 'utf8'));
        // Chạy lại lần hai: idempotent.
        await client.query(await readFile(SOFT_DELETE_MIGRATION, 'utf8'));
        await client.query('COMMIT');
      } finally {
        client.release();
      }
    }
    expect((await listed(seller, instance.id))[0].canDelete).toBe(true);
    await application.deleteAttachment(seller, instance.id, file.id);
    expect(await listed(seller, instance.id)).toHaveLength(0);
  });
});
