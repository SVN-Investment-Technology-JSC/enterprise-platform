import { HttpException } from '@nestjs/common';
import type { ProcedureAttachmentService } from '../application/procedure-attachment.service.js';
import type { ProcedureEngineApplication } from '../application/procedure-engine.application.js';
import { ProcedureEngineError } from '../domain/procedure-engine.error.js';
import { ProcedureEngineController } from './procedure-engine.controller.js';

describe('PUT internal/instances/:id/source-summary', () => {
  const update = jest.fn();
  const controller = new ProcedureEngineController(
    { updateSourceSummaryForService: update } as unknown as ProcedureEngineApplication,
    {} as ProcedureAttachmentService,
  );
  const request = { headers: { 'x-tenant-id': 'tenant-1' } };

  beforeEach(() => update.mockReset());

  const status = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      return { status: (error as HttpException).getStatus(), body: (error as HttpException).getResponse() };
    }
    throw new Error('Expected an HttpException');
  };

  it('TC-TSK-03: chuyển body cho application theo tenant ở x-tenant-id; null là xoá', async () => {
    update.mockResolvedValue({ id: 'i-1', sourceSummary: null });
    await expect(controller.internalUpdateSourceSummary(request, 'i-1', { sourceSummary: null })).resolves.toEqual({
      id: 'i-1',
      sourceSummary: null,
    });
    expect(update).toHaveBeenCalledWith('tenant-1', 'i-1', null);
  });

  it('TC-TSK-03: thiếu trường sourceSummary trả 400, không hiểu ngầm là xoá', async () => {
    const result = await status(controller.internalUpdateSourceSummary(request, 'i-1', {}));
    expect(result.status).toBe(400);
    expect(update).not.toHaveBeenCalled();
  });

  it('TC-TSK-03: lỗi kiểm thông tin nguồn thành 400, không thấy hồ sơ thành 404', async () => {
    update.mockRejectedValueOnce(new ProcedureEngineError('validation', 'Dòng 1: thiếu nhãn.'));
    expect(await status(controller.internalUpdateSourceSummary(request, 'i-1', { sourceSummary: {} }))).toEqual({
      status: 400,
      body: { statusCode: 400, message: 'Dòng 1: thiếu nhãn.', error: 'validation' },
    });
    update.mockRejectedValueOnce(new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.'));
    expect((await status(controller.internalUpdateSourceSummary(request, 'missing', { sourceSummary: null }))).status).toBe(404);
  });

  it('thiếu x-tenant-id trả 400', () => {
    expect(() => controller.internalUpdateSourceSummary({ headers: {} }, 'i-1', { sourceSummary: null })).toThrow(HttpException);
  });
});

describe('POST instances/bulk-action', () => {
  const bulk = jest.fn();
  const controller = new ProcedureEngineController(
    { bulkApplyAction: bulk } as unknown as ProcedureEngineApplication,
    {} as ProcedureAttachmentService,
  );
  const actor = { userId: 'u-1', tenantId: 't-1' };
  const request = { procedureActor: actor } as unknown as Parameters<ProcedureEngineController['bulkAction']>[0];

  it('chuyển yêu cầu cho application theo người gọi, trả nguyên kết quả', async () => {
    bulk.mockResolvedValueOnce({ done: [{ id: 'i-1', code: 'HS-1' }], skipped: [] });
    const input = { action: 'approve' as const, instanceIds: ['i-1'], idempotencyKey: 'k' };
    await expect(controller.bulkAction(request, input)).resolves.toEqual({ done: [{ id: 'i-1', code: 'HS-1' }], skipped: [] });
    expect(bulk).toHaveBeenCalledWith(actor, input);
  });

  it('không duyệt thiếu lý do trả 400', async () => {
    bulk.mockRejectedValueOnce(new ProcedureEngineError('validation', 'Cần nhập lý do không duyệt.'));
    await expect(
      controller.bulkAction(request, { action: 'reject', instanceIds: ['i-1'], idempotencyKey: 'k' }),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe('GET instances/:instanceId/attachments/:attachmentId/preview', () => {
  const previewTicket = jest.fn();
  const controller = new ProcedureEngineController(
    {} as unknown as ProcedureEngineApplication,
    { previewTicket } as unknown as ProcedureAttachmentService,
  );
  const actor = { userId: 'u-1', tenantId: 't-1' };
  const request = { procedureActor: actor } as unknown as Parameters<ProcedureEngineController['previewAttachment']>[0];

  beforeEach(() => previewTicket.mockReset());

  it('chuyển cho service theo người gọi và hồ sơ/tệp trên đường dẫn', async () => {
    const ticket = { downloadUrl: 'https://kho.test/x', expiresInSeconds: 300, fileName: 'a.pdf', contentType: 'application/pdf' };
    previewTicket.mockResolvedValueOnce(ticket);
    await expect(controller.previewAttachment(request, 'i-1', 'att-1')).resolves.toEqual(ticket);
    expect(previewTicket).toHaveBeenCalledWith(actor, 'i-1', 'att-1');
  });

  it('người ngoài hồ sơ nhận 403, tệp lạ nhận 404', async () => {
    previewTicket.mockRejectedValueOnce(new ProcedureEngineError('forbidden', 'Bạn không có mặt trong hồ sơ này.'));
    await expect(controller.previewAttachment(request, 'i-1', 'att-1')).rejects.toMatchObject({ status: 403 });
    previewTicket.mockRejectedValueOnce(new ProcedureEngineError('not_found', 'Không tìm thấy tệp đính kèm.'));
    await expect(controller.previewAttachment(request, 'i-1', 'att-x')).rejects.toMatchObject({ status: 404 });
  });
});

describe('POST instances/:instanceId/attachments/:attachmentId/delete', () => {
  const deleteAttachment = jest.fn();
  const controller = new ProcedureEngineController(
    { deleteAttachment } as unknown as ProcedureEngineApplication,
    {} as ProcedureAttachmentService,
  );
  const actor = { userId: 'u-1', tenantId: 't-1' };
  const request = { procedureActor: actor } as unknown as Parameters<ProcedureEngineController['deleteAttachment']>[0];

  beforeEach(() => deleteAttachment.mockReset());

  it('chuyển cho application theo người gọi, hồ sơ, tệp và lý do; trả nguyên kết quả', async () => {
    deleteAttachment.mockResolvedValueOnce({ attachmentId: 'att-1', alreadyDeleted: false });
    await expect(controller.deleteAttachment(request, 'i-1', 'att-1', { reason: 'Tải nhầm' })).resolves.toEqual({
      attachmentId: 'att-1',
      alreadyDeleted: false,
    });
    expect(deleteAttachment).toHaveBeenCalledWith(actor, 'i-1', 'att-1', { reason: 'Tải nhầm' });
  });

  it('không có quyền xoá trả 403, tệp lạ 404, lý do quá dài 400, đầu việc đã xong 409', async () => {
    const cases: [ProcedureEngineError, number][] = [
      [new ProcedureEngineError('forbidden', 'Chỉ người tải tệp lên … mới xoá được tài liệu.'), 403],
      [new ProcedureEngineError('not_found', 'Không tìm thấy tệp đính kèm.'), 404],
      [new ProcedureEngineError('validation', 'Lý do xoá tài liệu tối đa 500 ký tự.'), 400],
      [new ProcedureEngineError('conflict', 'Tệp là bằng chứng của đầu việc đã hoàn thành.'), 409],
    ];
    for (const [error, status] of cases) {
      deleteAttachment.mockRejectedValueOnce(error);
      await expect(controller.deleteAttachment(request, 'i-1', 'att-1', {})).rejects.toMatchObject({ status });
    }
  });
});
