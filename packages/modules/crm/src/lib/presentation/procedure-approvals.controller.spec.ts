import { HttpException } from '@nestjs/common';
import type { ProcedureApprovalService } from '../application/procedure-approval.service.js';
import { CrmForbiddenError } from '../domain/crm.error.js';
import { ProcedureApprovalsController } from './procedure-approvals.controller.js';

const actor = { tenantId: 't1', userId: 'u1' } as never;

describe('Route duyệt tại chỗ hồ sơ Quy trình', () => {
  it('lấy người đăng nhập từ request đã qua guard', async () => {
    const approvals = { options: jest.fn(async () => ({})), decide: jest.fn(async () => ({})) };
    const controller = new ProcedureApprovalsController(approvals as unknown as ProcedureApprovalService);
    await controller.options({ crmActor: actor }, 'i1');
    await controller.decide({ crmActor: actor }, 'i1', undefined);
    expect(approvals.options).toHaveBeenCalledWith(actor, 'i1');
    expect(approvals.decide).toHaveBeenCalledWith(actor, 'i1', {});
  });

  it('chưa đăng nhập thì 401; lỗi nghiệp vụ giữ mã và câu', async () => {
    const approvals = { options: jest.fn(async () => Promise.reject(new CrmForbiddenError('Không được.'))) };
    const controller = new ProcedureApprovalsController(approvals as unknown as ProcedureApprovalService);
    await expect(controller.options({}, 'i1')).rejects.toMatchObject({ status: 401 });
    const error = await controller.options({ crmActor: actor }, 'i1').catch((cause: unknown) => cause as HttpException);
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(403);
    expect((error as HttpException).getResponse()).toMatchObject({ message: 'Không được.' });
  });
});
