import { StreamableFile } from '@nestjs/common';
import { CRM_DOCUMENT_CONTENT_MAX_BYTES, type DocumentService } from '../application/document.service.js';
import { CrmNotFoundError } from '../domain/crm.error.js';
import { DocumentsController } from './documents.controller.js';

describe('GET /v1/documents/:id/content', () => {
  const file = {
    body: new Uint8Array([7, 8]),
    fileName: 'Hợp đồng số 1.docx',
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    versionNo: 3,
    entityType: 'contract',
    entityId: 'contract-1',
  };
  const setup = () => {
    const documents = { content: jest.fn(async () => file) } as unknown as jest.Mocked<DocumentService>;
    const headers: Record<string, string> = {};
    const response = { setHeader: (name: string, value: string) => (headers[name] = value) };
    return { controller: new DocumentsController(documents), documents, headers, response };
  };
  const request = { crmActor: { tenantId: 't', userId: 'u' } } as never;

  it('trả byte, header đối tượng gốc, tên tệp mã hoá; trần dung lượng không vượt 25 MB', async () => {
    const { controller, documents, headers, response } = setup();
    const result = await controller.content(request, response, 'doc-1', '999999999');
    expect(result).toBeInstanceOf(StreamableFile);
    expect(documents.content).toHaveBeenCalledWith(expect.anything(), 'doc-1', CRM_DOCUMENT_CONTENT_MAX_BYTES);
    expect(headers).toMatchObject({ 'x-crm-entity-type': 'contract', 'x-crm-entity-id': 'contract-1', 'x-crm-version-no': '3' });
    expect(result.getHeaders()).toMatchObject({ length: 2, disposition: expect.stringContaining(encodeURIComponent('Hợp đồng số 1.docx')) });
    await controller.content(request, response, 'doc-1', '1000');
    expect(documents.content).toHaveBeenLastCalledWith(expect.anything(), 'doc-1', 1000);
  });

  it('maxBytes sai thì 400; lỗi nghiệp vụ đổi thành HTTP; chưa đăng nhập thì 401', async () => {
    const { controller, documents, response } = setup();
    await expect(controller.content(request, response, 'doc-1', 'abc')).rejects.toMatchObject({ status: 400 });
    documents.content.mockRejectedValueOnce(new CrmNotFoundError('x'));
    await expect(controller.content(request, response, 'doc-1')).rejects.toMatchObject({ status: 404 });
    await expect(controller.content({} as never, response, 'doc-1')).rejects.toMatchObject({ status: 401 });
  });
});
