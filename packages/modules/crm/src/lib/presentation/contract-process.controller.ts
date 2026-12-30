import type { ContractProcessSettings } from '@enterprise-platform/contracts-crm';
import { Body, Controller, Get, Inject, Put, Req } from '@nestjs/common';
import { ContractProcessService } from '../application/contract-process.service.js';
import { crmActor, runCrm, type CrmRequest } from './crm-http.js';

/** Bước chuẩn bị hợp đồng và người ký (Cấu hình → Quy trình bán hàng). Đọc với `crm.read`, ghi với `crm.manage`. */
@Controller('v1')
export class ContractProcessController {
  constructor(@Inject(ContractProcessService) private readonly process: ContractProcessService) {}

  @Get('sales-process/contract')
  get(@Req() request: CrmRequest): Promise<ContractProcessSettings> {
    return runCrm(() => this.process.settings(crmActor(request)));
  }

  @Put('sales-process/contract')
  save(@Req() request: CrmRequest, @Body() payload: unknown): Promise<ContractProcessSettings> {
    return runCrm(() => this.process.saveSettings(crmActor(request), payload));
  }
}
