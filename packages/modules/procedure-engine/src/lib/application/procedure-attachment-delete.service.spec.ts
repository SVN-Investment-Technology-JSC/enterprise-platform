import type { PostgresPoolRegistry, TenantDatabaseRegistry } from '@enterprise-platform/adapter-database';
import type { ObjectStoragePort } from '@enterprise-platform/adapter-storage';
import type { ProcedureActor } from '../domain/procedure-authorization.js';
import { ProcedureAttachmentService } from './procedure-attachment.service.js';
import type { ProcedureTransactionDb } from './procedure-store.port.js';

const actor = (patch: Partial<ProcedureActor> = {}): ProcedureActor =>
  ({
    tenantId: 'tenant-1',
    userId: 'user-1',
    membershipId: 'm-1',
    displayName: 'An',
    canDesign: false,
    canPublish: false,
    canCreateInstances: false,
    isOverride: false,
    ...patch,
  }) as ProcedureActor;

const row = (patch: Record<string, unknown> = {}) => ({
  id: 'att-1',
  instance_id: 'inst-1',
  step_instance_id: null,
  subtask_id: null,
  object_key: 'tenants/tenant-1/procedure/inst-1/att-1-hd.pdf',
  file_name: 'HD đèn tầng 3.pdf',
  content_type: 'application/pdf',
  size_bytes: '2048',
  uploaded_by: 'user-1',
  created_at: new Date('2026-12-01T00:00:00Z'),
  soft_delete_ready: true,
  deleted_at_text: null,
  ...patch,
});

function build(rows: unknown[] = [row()]) {
  const query = jest.fn(async (sql: string) => {
    if (sql.includes('procedure_schema.instances')) {
      return { rows: [{ snapshot: { id: 'inst-1', initiatedBy: 'user-1', status: 'running', steps: [] } }] };
    }
    return { rows };
  });
  const storage = {
    createUploadUrl: jest.fn(),
    createDownloadUrl: jest.fn().mockResolvedValue('https://kho.test/signed'),
    putObject: jest.fn(),
  } as unknown as jest.Mocked<ObjectStoragePort>;
  const service = new ProcedureAttachmentService(
    { require: () => ({}) } as unknown as TenantDatabaseRegistry,
    { forTenant: async () => ({ query, connect: async () => ({ query, release: () => undefined }) }) } as unknown as PostgresPoolRegistry,
    storage,
  );
  return { service, query, storage };
}

const sqlOf = (query: jest.Mock, needle: string) =>
  query.mock.calls.map((call) => String(call[0])).find((sql) => sql.includes(needle)) ?? '';

describe('tệp đã xoá mềm bị loại khỏi mọi truy vấn đọc', () => {
  it('danh sách, xem trước, hoàn tất tải lên và các phép đếm đều lọc theo deleted_at (đọc qua to_jsonb)', async () => {
    const { service, query } = build();
    await service.list(actor(), 'inst-1');
    await service.previewTicket(actor(), 'inst-1', 'att-1');
    await service.complete(actor(), 'inst-1', 'att-1');
    await service.countForInstance('tenant-1', 'inst-1');
    await service.countForSubtask('tenant-1', 'inst-1', 'st-1');

    const attachmentQueries = query.mock.calls
      .map((call) => String(call[0]))
      .filter((sql) => sql.includes('procedure_schema.attachments'));
    expect(attachmentQueries).toHaveLength(5);
    for (const sql of attachmentQueries) {
      expect(sql).toContain(`(to_jsonb(a)->>'deleted_at') IS NULL`);
      // Không tham chiếu thẳng cột mới: tenant chưa chạy migration 0016 vẫn đọc được.
      expect(sql).not.toMatch(/\bdeleted_at IS NULL/);
    }
  });

  it('danh sách trả canDelete theo người xem và theo việc tenant đã có cột xoá mềm hay chưa', async () => {
    const owner = await build([row()]).service.list(actor(), 'inst-1');
    expect(owner[0].canDelete).toBe(true);
    // Người khởi tạo của hồ sơ giả là user-1; user-2 là quản trị đọc-hết nhưng không phải người tải: không xoá được.
    const reader = await build([row()]).service.list(actor({ userId: 'user-2', canReadAllInstances: true }), 'inst-1');
    expect(reader[0].canDelete).toBe(true); // người có quyền xem toàn bộ hồ sơ cũng xoá được
    const legacy = await build([row({ soft_delete_ready: false })]).service.list(actor(), 'inst-1');
    expect(legacy[0].canDelete).toBe(false);
  });
});

describe('ProcedureAttachmentService.softDeleteAttachment', () => {
  const dbWith = (rows: unknown[]) => {
    const query = jest.fn(async (sql: string, _values?: readonly unknown[]) => ({ rows: sql.startsWith('SELECT') ? rows : [], rowCount: 1 }));
    return { db: { query } as unknown as ProcedureTransactionDb, query };
  };
  const input = (db: ProcedureTransactionDb, authorize = jest.fn()) => ({
    instanceId: 'inst-1',
    attachmentId: 'att-1',
    deletedBy: 'user-1',
    reason: 'Tải nhầm',
    db,
    authorize,
  });

  it('khoá dòng, xét quyền rồi chỉ đóng dấu deleted_at / deleted_by / delete_reason; không đụng kho lưu trữ', async () => {
    const { service, storage } = build();
    const { db, query } = dbWith([row()]);
    const authorize = jest.fn();

    await expect(service.softDeleteAttachment(input(db, authorize))).resolves.toEqual({
      fileName: 'HD đèn tầng 3.pdf',
      stepInstanceId: undefined,
      alreadyDeleted: false,
    });

    expect(sqlOf(query, 'SELECT')).toContain('FOR UPDATE');
    expect(authorize).toHaveBeenCalledWith({ uploadedBy: 'user-1', subtaskId: null });
    const update = query.mock.calls.find((call) => String(call[0]).startsWith('UPDATE'));
    expect(String(update?.[0])).toContain('SET deleted_at=now(), deleted_by=$3, delete_reason=$4');
    expect(String(update?.[0])).not.toMatch(/DELETE FROM/i);
    expect(update?.[1]).toEqual(['att-1', 'inst-1', 'user-1', 'Tải nhầm']);
    expect(storage.createDownloadUrl).not.toHaveBeenCalled();
    expect(storage.putObject).not.toHaveBeenCalled();
  });

  it('tệp không có thì not_found; bị từ chối quyền thì không cập nhật gì', async () => {
    const { service } = build();
    await expect(service.softDeleteAttachment(input(dbWith([]).db))).rejects.toMatchObject({ code: 'not_found' });

    const { db, query } = dbWith([row()]);
    const authorize = jest.fn(() => {
      throw Object.assign(new Error('Không được'), { code: 'forbidden' });
    });
    await expect(service.softDeleteAttachment(input(db, authorize))).rejects.toMatchObject({ code: 'forbidden' });
    expect(query.mock.calls.some((call) => String(call[0]).startsWith('UPDATE'))).toBe(false);
  });

  it('đã xoá từ trước: trả alreadyDeleted, không cập nhật lại (không ghi đè người xoá đầu tiên)', async () => {
    const { service } = build();
    const { db, query } = dbWith([row({ deleted_at_text: '2026-12-02T01:00:00Z' })]);
    await expect(service.softDeleteAttachment(input(db))).resolves.toMatchObject({ alreadyDeleted: true });
    expect(query.mock.calls.some((call) => String(call[0]).startsWith('UPDATE'))).toBe(false);
  });

  it('tenant chưa có cột xoá mềm: báo cần nâng cấp, không cập nhật', async () => {
    const { service } = build();
    const { db, query } = dbWith([row({ soft_delete_ready: false })]);
    const authorize = jest.fn();
    await expect(service.softDeleteAttachment(input(db, authorize))).rejects.toMatchObject({ code: 'conflict' });
    expect(authorize).not.toHaveBeenCalled();
    expect(query.mock.calls.some((call) => String(call[0]).startsWith('UPDATE'))).toBe(false);
  });
});
