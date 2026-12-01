import type { PostgresPoolRegistry, TenantDatabaseRegistry } from '@enterprise-platform/adapter-database';
import type { ObjectStoragePort } from '@enterprise-platform/adapter-storage';
import { ProcedureEngineError } from '../domain/procedure-engine.error.js';
import type { ProcedureActor } from '../domain/procedure-authorization.js';
import { ProcedureAttachmentService, isInlinePreviewContentType } from './procedure-attachment.service.js';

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
  object_key: 'tenants/tenant-1/procedure/inst-1/att-1-bao-gia.xlsx',
  file_name: 'Báo giá.xlsx',
  content_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  size_bytes: '2048',
  uploaded_by: 'user-1',
  created_at: new Date('2026-12-01T00:00:00Z'),
  ...patch,
});

function build(options: { instance?: unknown; attachment?: unknown } = {}) {
  const instance = options.instance === undefined ? { id: 'inst-1', initiatedBy: 'user-1', steps: [] } : options.instance;
  const query = jest.fn(async (sql: string, params?: unknown[]) => {
    if (sql.includes('procedure_schema.instances')) {
      return { rows: instance ? [{ snapshot: instance }] : [] };
    }
    if (sql.includes('procedure_schema.attachments')) {
      const found = options.attachment === undefined ? row() : options.attachment;
      expect(params).toEqual(['att-1', 'inst-1']);
      return { rows: found ? [found] : [] };
    }
    throw new Error(`Câu lệnh không mong đợi: ${sql}`);
  });
  const storage: jest.Mocked<ObjectStoragePort> = {
    createUploadUrl: jest.fn(),
    createDownloadUrl: jest.fn().mockResolvedValue('https://kho.test/signed'),
    putObject: jest.fn(),
  };
  const service = new ProcedureAttachmentService(
    { require: () => ({}) } as unknown as TenantDatabaseRegistry,
    { forTenant: async () => ({ query }) } as unknown as PostgresPoolRegistry,
    storage,
  );
  return { service, storage, query };
}

describe('ProcedureAttachmentService.previewTicket', () => {
  it('người tham gia hồ sơ nhận URL inline kèm đúng Content-Type và tên tệp', async () => {
    const { service, storage } = build();

    const ticket = await service.previewTicket(actor(), 'inst-1', 'att-1');

    expect(ticket).toEqual({
      downloadUrl: 'https://kho.test/signed',
      expiresInSeconds: 300,
      fileName: 'Báo giá.xlsx',
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    expect(storage.createDownloadUrl).toHaveBeenCalledWith(
      'tenants/tenant-1/procedure/inst-1/att-1-bao-gia.xlsx',
      300,
      {
        inline: true,
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        fileName: 'Báo giá.xlsx',
      },
    );
  });

  it('người không có mặt trong hồ sơ bị từ chối như danh sách tệp, không ký URL', async () => {
    const { service, storage } = build();

    await expect(service.previewTicket(actor({ userId: 'nguoi-la' }), 'inst-1', 'att-1')).rejects.toMatchObject({
      code: 'forbidden',
    });
    expect(storage.createDownloadUrl).not.toHaveBeenCalled();
  });

  it('người đọc được mọi hồ sơ (canReadAllInstances) cũng xem được', async () => {
    const { service } = build();
    await expect(
      service.previewTicket(actor({ userId: 'ke-toan', canReadAllInstances: true }), 'inst-1', 'att-1'),
    ).resolves.toMatchObject({ fileName: 'Báo giá.xlsx' });
  });

  it('hồ sơ đã xoá hoặc không có thì không tìm thấy', async () => {
    const deleted = build({ instance: { id: 'inst-1', initiatedBy: 'user-1', steps: [], deletion: { at: 'x' } } });
    await expect(deleted.service.previewTicket(actor(), 'inst-1', 'att-1')).rejects.toMatchObject({ code: 'not_found' });
    const missing = build({ instance: null });
    await expect(missing.service.previewTicket(actor(), 'inst-1', 'att-1')).rejects.toBeInstanceOf(ProcedureEngineError);
  });

  it('tệp không thuộc hồ sơ này (hoặc không có) thì không tìm thấy', async () => {
    const { service, storage } = build({ attachment: null });
    await expect(service.previewTicket(actor(), 'inst-1', 'att-1')).rejects.toMatchObject({ code: 'not_found' });
    expect(storage.createDownloadUrl).not.toHaveBeenCalled();
  });

  it('loại nội dung không an toàn để mở inline bị từ chối, không ký URL', async () => {
    const { service, storage } = build({
      attachment: row({ file_name: 'trang.html', content_type: 'text/html' }),
    });
    await expect(service.previewTicket(actor(), 'inst-1', 'att-1')).rejects.toMatchObject({ code: 'validation' });
    expect(storage.createDownloadUrl).not.toHaveBeenCalled();
  });
});

describe('isInlinePreviewContentType', () => {
  it('nhận PDF, ảnh, Office mới, văn bản, video, âm thanh', () => {
    for (const type of [
      'application/pdf',
      'image/png',
      'image/jpeg',
      'text/plain; charset=utf-8',
      'text/csv',
      'application/vnd.ms-excel',
      'video/mp4',
      'audio/mpeg',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ]) {
      expect(isInlinePreviewContentType(type)).toBe(true);
    }
  });

  it('không nhận HTML, SVG, octet-stream, tệp nén', () => {
    for (const type of ['text/html', 'image/svg+xml', 'application/octet-stream', 'application/zip', '']) {
      expect(isInlinePreviewContentType(type)).toBe(false);
    }
  });
});
