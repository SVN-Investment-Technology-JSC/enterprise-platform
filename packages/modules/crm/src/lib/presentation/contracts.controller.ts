import type {
  CompleteContractStepRequest,
  ContractActionRequest,
  ContractDetail,
  ContractListQuery,
  ContractQuotePreview,
  ContractSummary,
  CrmPage,
  ReopenContractStepRequest,
  SaveContractRequest,
  SavePaymentTermsRequest,
} from '@enterprise-platform/contracts-crm';
import { Body, Controller, Get, Inject, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ContractService } from '../application/contract.service.js';
import { CrmNotFoundError } from '../domain/crm.error.js';
import { crmActor, runCrm, type CrmRequest } from './crm-http.js';

type Payload<T> = T | undefined;
const body = <T>(value: Payload<T>): T => value ?? ({} as T);

/**
 * Hợp đồng ba loại, giá khung, đợt thanh toán (T4-02, T4-03). Đọc với
 * `crm.read` trong phạm vi dữ liệu; ghi và chuyển trạng thái với
 * `crm.contract.write`, kiểm ở `ContractService`. Thao tác gửi `revision` để
 * không ghi đè người khác.
 */
@Controller('v1')
export class ContractsController {
  constructor(@Inject(ContractService) private readonly contracts: ContractService) {}

  @Get('contracts')
  list(@Req() request: CrmRequest, @Query() query: ContractListQuery): Promise<CrmPage<ContractSummary>> {
    return runCrm(() => this.contracts.list(crmActor(request), query));
  }

  /** Dòng, giá trị hợp đồng sẽ lấy từ báo giá khi lập hợp đồng gắn báo giá. */
  @Get('contracts/quote-preview/:quoteId')
  quotePreview(@Req() request: CrmRequest, @Param('quoteId') quoteId: string): Promise<ContractQuotePreview> {
    return runCrm(() => this.contracts.quotePreview(crmActor(request), quoteId));
  }

  @Post('contracts')
  create(@Req() request: CrmRequest, @Body() payload: Payload<SaveContractRequest>): Promise<ContractDetail> {
    return runCrm(() => this.contracts.create(crmActor(request), body(payload)));
  }

  @Get('contracts/:id')
  get(@Req() request: CrmRequest, @Param('id') id: string): Promise<ContractDetail> {
    return runCrm(() => this.contracts.view(crmActor(request), id));
  }

  @Patch('contracts/:id')
  update(@Req() request: CrmRequest, @Param('id') id: string, @Body() payload: Payload<Partial<SaveContractRequest>>): Promise<ContractDetail> {
    return runCrm(() => this.contracts.update(crmActor(request), id, body(payload)));
  }

  @Put('contracts/:id/payment-terms')
  savePaymentTerms(
    @Req() request: CrmRequest,
    @Param('id') id: string,
    @Body() payload: Payload<SavePaymentTermsRequest>,
  ): Promise<ContractDetail> {
    return runCrm(() => this.contracts.savePaymentTerms(crmActor(request), id, body(payload)));
  }

  /** Đánh dấu xong một bước chuẩn bị hợp đồng (người được giao bước, hoặc quyền ghi hợp đồng). */
  @Post('contracts/:id/process-steps/:stepId/complete')
  completeStep(
    @Req() request: CrmRequest,
    @Param('id') id: string,
    @Param('stepId') stepId: string,
    @Body() payload: Payload<CompleteContractStepRequest>,
  ): Promise<ContractDetail> {
    return runCrm(() => this.contracts.completeStep(crmActor(request), id, stepId, body(payload)));
  }

  @Post('contracts/:id/process-steps/:stepId/reopen')
  reopenStep(
    @Req() request: CrmRequest,
    @Param('id') id: string,
    @Param('stepId') stepId: string,
    @Body() payload: Payload<ReopenContractStepRequest>,
  ): Promise<ContractDetail> {
    return runCrm(() => this.contracts.reopenStep(crmActor(request), id, stepId, body(payload)));
  }

  /** `confirm`, `cancel`, `complete`, `liquidate`, `submit-approval` (trình duyệt), `withdraw-approval` (thu hồi). */
  @Post('contracts/:id/:action')
  act(
    @Req() request: CrmRequest,
    @Param('id') id: string,
    @Param('action') action: string,
    @Body() payload: Payload<ContractActionRequest>,
  ): Promise<ContractDetail> {
    return runCrm(() => {
      const actor = crmActor(request);
      const input = body(payload);
      switch (action) {
        case 'confirm':
          return this.contracts.confirm(actor, id, input);
        case 'cancel':
          return this.contracts.cancel(actor, id, input);
        case 'complete':
          return this.contracts.complete(actor, id, input);
        case 'liquidate':
          return this.contracts.liquidate(actor, id, input);
        case 'submit-approval':
          return this.contracts.submitApproval(actor, id);
        case 'withdraw-approval':
          return this.contracts.withdrawApproval(actor, id);
        default:
          return Promise.reject(new CrmNotFoundError());
      }
    });
  }
}
