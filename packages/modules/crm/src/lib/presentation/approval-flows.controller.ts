import type {
  ApprovalFlow,
  ApprovalFlowOptions,
  ApprovalFlowSummary,
  ApprovalProgress,
  ApprovalWaiting,
  SaveApprovalFlowRequest,
} from '@enterprise-platform/contracts-crm';
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ApprovalFlowService } from '../application/approval-flow.service.js';
import { ApprovalProgressService } from '../application/approval-progress.service.js';
import { ApprovalWaitingService } from '../application/approval-waiting.service.js';
import { crmActor, runCrm, type CrmRequest } from './crm-http.js';

type Payload<T> = T | undefined;
const body = <T>(value: Payload<T>): T => value ?? ({} as T);

/**
 * Quy trình duyệt của Kinh doanh (Cấu hình → Quy trình duyệt). Quyền kiểm ở `ApprovalFlowService`:
 * xem `crm.approval_flow.read`, tạo/sửa/nhân bản `.write`, kích hoạt/tạm dừng `.activate`, xoá `.delete`.
 * Tiến trình duyệt của một báo giá chỉ cần quyền xem báo giá.
 */
@Controller('v1')
export class ApprovalFlowsController {
  constructor(
    @Inject(ApprovalFlowService) private readonly flows: ApprovalFlowService,
    @Inject(ApprovalProgressService) private readonly progress: ApprovalProgressService,
    @Inject(ApprovalWaitingService) private readonly waiting: ApprovalWaitingService,
  ) {}

  @Get('approval-flows')
  list(@Req() request: CrmRequest, @Query('kind') kind?: string): Promise<ApprovalFlowSummary[]> {
    return runCrm(() => this.flows.list(crmActor(request), kind));
  }

  @Get('approval-flows/options')
  options(@Req() request: CrmRequest): Promise<ApprovalFlowOptions> {
    return runCrm(() => this.flows.options(crmActor(request)));
  }

  @Post('approval-flows')
  create(@Req() request: CrmRequest, @Body() payload: Payload<SaveApprovalFlowRequest>): Promise<ApprovalFlow> {
    return runCrm(() => this.flows.create(crmActor(request), body(payload)));
  }

  @Post('approval-flows/from-policy')
  @HttpCode(201)
  fromPolicy(@Req() request: CrmRequest, @Body() payload: Payload<{ kind?: string }>): Promise<ApprovalFlow> {
    return runCrm(() => this.flows.createFromCurrentPolicy(crmActor(request), body(payload).kind));
  }

  @Get('approval-flows/:id')
  get(@Req() request: CrmRequest, @Param('id') id: string): Promise<ApprovalFlow> {
    return runCrm(() => this.flows.get(crmActor(request), id));
  }

  @Put('approval-flows/:id')
  update(@Req() request: CrmRequest, @Param('id') id: string, @Body() payload: Payload<SaveApprovalFlowRequest>): Promise<ApprovalFlow> {
    return runCrm(() => this.flows.update(crmActor(request), id, body(payload)));
  }

  @Put('approval-flows/:id/status')
  setStatus(@Req() request: CrmRequest, @Param('id') id: string, @Body() payload: Payload<{ status?: string }>): Promise<ApprovalFlow> {
    return runCrm(() => this.flows.setStatus(crmActor(request), id, body(payload).status));
  }

  @Post('approval-flows/:id/clone')
  clone(@Req() request: CrmRequest, @Param('id') id: string): Promise<ApprovalFlow> {
    return runCrm(() => this.flows.clone(crmActor(request), id));
  }

  @Delete('approval-flows/:id')
  @HttpCode(204)
  async remove(@Req() request: CrmRequest, @Param('id') id: string): Promise<void> {
    await runCrm(() => this.flows.remove(crmActor(request), id));
  }

  /** Tiến trình duyệt của hợp đồng bán (xem được hợp đồng là xem được tiến trình). */
  @Get('contracts/:id/approval-progress')
  contractProgress(@Req() request: CrmRequest, @Param('id') id: string): Promise<{ progress: ApprovalProgress | null }> {
    return runCrm(async () => ({ progress: await this.progress.forObject(crmActor(request), 'CONTRACT', id) }));
  }

  /** Tiến trình duyệt của đơn bán. */
  @Get('orders/:id/approval-progress')
  orderProgress(@Req() request: CrmRequest, @Param('id') id: string): Promise<{ progress: ApprovalProgress | null }> {
    return runCrm(async () => ({ progress: await this.progress.forObject(crmActor(request), 'ORDER', id) }));
  }

  /** Tiến trình duyệt của báo giá theo luồng duyệt; rỗng khi báo giá không duyệt theo luồng hoặc luồng ẩn sơ đồ. */
  @Get('quotes/:id/approval-progress')
  quoteProgress(@Req() request: CrmRequest, @Param('id') id: string, @Query('versionNo') versionNo?: string): Promise<{ progress: ApprovalProgress | null }> {
    return runCrm(async () => ({ progress: await this.progress.forQuote(crmActor(request), id, versionNo) }));
  }

  /** Đang chờ ai duyệt; rỗng khi không chờ duyệt hoặc không xác định được. Xem được đối tượng là xem được. */
  @Get('contracts/:id/approval-waiting')
  contractWaiting(@Req() request: CrmRequest, @Param('id') id: string): Promise<{ waiting: ApprovalWaiting | null }> {
    return runCrm(async () => ({ waiting: await this.waiting.forObject(crmActor(request), 'CONTRACT', id) }));
  }

  @Get('orders/:id/approval-waiting')
  orderWaiting(@Req() request: CrmRequest, @Param('id') id: string): Promise<{ waiting: ApprovalWaiting | null }> {
    return runCrm(async () => ({ waiting: await this.waiting.forObject(crmActor(request), 'ORDER', id) }));
  }

  @Get('quotes/:id/approval-waiting')
  quoteWaiting(@Req() request: CrmRequest, @Param('id') id: string, @Query('versionNo') versionNo?: string): Promise<{ waiting: ApprovalWaiting | null }> {
    return runCrm(async () => ({ waiting: await this.waiting.forQuote(crmActor(request), id, versionNo) }));
  }
}
