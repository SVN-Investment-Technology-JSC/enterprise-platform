import type { BusinessPlanProcessSettings } from '@enterprise-platform/contracts-crm';
import { Body, Controller, Get, Inject, Put, Req } from '@nestjs/common';
import { BusinessPlanService } from '../application/business-plan.service.js';
import { crmActor, runCrm, type CrmRequest } from './crm-http.js';

/**
 * Quy định của công ty về phương án kinh doanh (Cấu hình → Quy trình bán hàng). Xem: vào được CRM (guard); sửa: quản trị
 * bán hàng, kiểm ở `BusinessPlanService`.
 */
@Controller('v1')
export class BusinessPlanProcessController {
  constructor(@Inject(BusinessPlanService) private readonly plans: BusinessPlanService) {}

  @Get('sales-process/business-plan')
  get(@Req() request: CrmRequest): Promise<BusinessPlanProcessSettings> {
    return runCrm(() => this.plans.processSettings(crmActor(request)));
  }

  @Put('sales-process/business-plan')
  save(@Req() request: CrmRequest, @Body() payload: unknown): Promise<BusinessPlanProcessSettings> {
    return runCrm(() => this.plans.saveProcessSettings(crmActor(request), payload));
  }
}
