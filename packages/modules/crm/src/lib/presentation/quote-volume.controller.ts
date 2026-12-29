import type { QuoteVolumeFiles, SaveQuoteVolumePartRequest, SetQuoteVolumeIgnoredRequest } from '@enterprise-platform/contracts-crm';
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Req } from '@nestjs/common';
import { QuoteVolumeService } from '../application/quote-volume.service.js';
import { crmActor, runCrm, type CrmRequest } from './crm-http.js';

/** Khối lượng thí nghiệm đọc từ tệp đính kèm báo giá. Quyền kiểm ở `QuoteVolumeService`. */
@Controller('v1/quotes/:id/volume-files')
export class QuoteVolumeController {
  constructor(@Inject(QuoteVolumeService) private readonly volumes: QuoteVolumeService) {}

  @Get()
  files(@Req() request: CrmRequest, @Param('id') id: string): Promise<QuoteVolumeFiles> {
    return runCrm(() => this.volumes.files(crmActor(request), id));
  }

  /** Một phần Trợ lý vừa đọc; trả lại danh sách với lượt đọc tiếp theo. */
  @Post(':documentId/parts')
  @HttpCode(200)
  savePart(
    @Req() request: CrmRequest,
    @Param('id') id: string,
    @Param('documentId') documentId: string,
    @Body() body: SaveQuoteVolumePartRequest,
  ): Promise<QuoteVolumeFiles> {
    return runCrm(() => this.volumes.savePart(crmActor(request), id, documentId, body));
  }

  @Put(':documentId/ignored')
  setIgnored(
    @Req() request: CrmRequest,
    @Param('id') id: string,
    @Param('documentId') documentId: string,
    @Body() body: SetQuoteVolumeIgnoredRequest,
  ): Promise<QuoteVolumeFiles> {
    return runCrm(() => this.volumes.setIgnored(crmActor(request), id, documentId, body));
  }
}
