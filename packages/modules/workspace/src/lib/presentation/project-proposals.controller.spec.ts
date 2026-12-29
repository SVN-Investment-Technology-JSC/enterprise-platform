import type { ProjectProposalRequest } from '@enterprise-platform/contracts-workspace';
import type { ProjectProposalService } from '../application/project-proposal.service.js';
import { WorkspaceError } from '../domain/workspace.error.js';
import { ProjectProposalsController } from './project-proposals.controller.js';

const request = { workspaceActor: { tenantId: 't', userId: 'u' }, headers: { authorization: 'Bearer tok' } } as never;
const body = { reading: { status: 'ready' }, crmContractId: 'c1' } as unknown as ProjectProposalRequest;

function setup() {
  const proposals = {
    outlineInput: jest.fn(async () => ({ maxItems: 25 })),
    propose: jest.fn(async () => ({ items: [] })),
    createFromProposal: jest.fn(async () => ({ id: 'p1' })),
  } as unknown as jest.Mocked<ProjectProposalService>;
  return { controller: new ProjectProposalsController(proposals), proposals };
}

describe('ProjectProposalsController (BE-51, BE-52)', () => {
  it('chuyển hợp đồng Kinh doanh, kết quả đọc và token của người gọi', async () => {
    const { controller, proposals } = setup();
    await controller.outlineInput(request, 'c1');
    expect(proposals.outlineInput).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u' }), 'tok', 'c1');
    // `?crmContractId=a&crmContractId=b` thành mảng: coi như không gửi.
    await controller.outlineInput(request, ['a', 'b'] as never);
    expect(proposals.outlineInput).toHaveBeenLastCalledWith(expect.anything(), 'tok', undefined);
    await controller.propose(request, body);
    expect(proposals.propose).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u' }), 'tok', body);
  });

  it('lỗi nghiệp vụ thành HTTP { statusCode, code, message }; thiếu actor thì 401', async () => {
    const { controller, proposals } = setup();
    for (const [code, status] of [['CONTRACT_EMPTY', 422], ['CRM_CONTRACT_NOT_ACTIVE', 409], ['CRM_UNAVAILABLE', 503]] as const) {
      proposals.propose.mockRejectedValueOnce(new WorkspaceError(code, 'Câu tiếng Việt', status));
      await expect(controller.propose(request, body)).rejects.toMatchObject({
        status,
        response: { statusCode: status, code, message: 'Câu tiếng Việt' },
      });
    }
    await expect(controller.createFromProposal({} as never, {} as never)).rejects.toMatchObject({ status: 401 });
  });
});
