import { PayloadTooLargeException } from '@nestjs/common';
import type { ProjectProposalService } from '../application/project-proposal.service.js';
import { WorkspaceError } from '../domain/workspace.error.js';
import { ContractUploadTooLargeFilter, decodeUploadName, ProjectProposalsController } from './project-proposals.controller.js';

const request = { workspaceActor: { tenantId: 't', userId: 'u' }, headers: { authorization: 'Bearer tok' } } as never;

function setup() {
  const proposals = {
    propose: jest.fn(async () => ({ items: [] })),
    createFromProposal: jest.fn(async () => ({ id: 'p1' })),
  } as unknown as jest.Mocked<ProjectProposalService>;
  return { controller: new ProjectProposalsController(proposals), proposals };
}

describe('ProjectProposalsController (BE-51, BE-52)', () => {
  it('chuyển tệp (tên tiếng Việt đọc lại UTF-8), id CRM và token của người gọi', async () => {
    const { controller, proposals } = setup();
    const latin1Name = Buffer.from('Hợp đồng.docx', 'utf8').toString('latin1');
    const buffer = Buffer.from([1, 2]);
    await controller.propose(request, { originalname: latin1Name, size: 2, buffer }, { crmContractId: 'c1' });
    expect(proposals.propose).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u' }), 'tok', {
      file: { buffer, fileName: 'Hợp đồng.docx' },
      crmContractId: 'c1',
    });
    await controller.propose(request, undefined, undefined);
    expect(proposals.propose).toHaveBeenLastCalledWith(expect.anything(), 'tok', {});
  });

  it('lỗi nghiệp vụ thành HTTP { statusCode, code, message }; thiếu actor thì 401', async () => {
    const { controller, proposals } = setup();
    for (const [code, status] of [['CONTRACT_EMPTY', 422], ['AI_BUSY', 429], ['AI_UNAVAILABLE', 503]] as const) {
      proposals.propose.mockRejectedValueOnce(new WorkspaceError(code, 'Câu tiếng Việt', status));
      await expect(controller.propose(request, undefined, {})).rejects.toMatchObject({
        status,
        response: { statusCode: status, code, message: 'Câu tiếng Việt' },
      });
    }
    await expect(controller.createFromProposal({} as never, {} as never)).rejects.toMatchObject({ status: 401 });
  });

  it('tệp quá giới hạn multer trả 413 tiếng Việt', () => {
    const json = jest.fn();
    const status = jest.fn(() => ({ json }));
    new ContractUploadTooLargeFilter().catch(new PayloadTooLargeException(), {
      switchToHttp: () => ({ getResponse: () => ({ status }) }),
    } as never);
    expect(status).toHaveBeenCalledWith(413);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ code: 'CONTRACT_TOO_LARGE', message: expect.stringContaining('20 MB') }));
  });

  it('decodeUploadName giữ nguyên tên đã đúng', () => {
    expect(decodeUploadName('hop-dong.docx')).toBe('hop-dong.docx');
  });
});
