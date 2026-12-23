import type {
  CrmConnectDashboard,
  CrmConnectProfile,
  CrmPortalCardData,
  CrmPortalCustomer,
  CrmPortalOrderDetail,
  CrmPortalOrderPage,
  CrmPortalPhoneMatch,
  CrmPortalPromotion,
  CrmPortalRef,
  CrmPortalRefSource,
  SaveCrmOrderNoticeRequest,
} from '@enterprise-platform/contracts-integration';
import { CRM_PORTAL_REF_SOURCES } from '@enterprise-platform/contracts-integration';
import { Body, Controller, Get, HttpCode, Inject, Param, Put, Query, Req } from '@nestjs/common';
import { ConnectPortalService } from '../application/connect-portal.service.js';
import { crmActor, runCrm, type CrmRequest } from './crm-http.js';

function sourcesOf(value: unknown): CrmPortalRefSource[] | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  return value.split(',').map((s) => s.trim()).filter((s): s is CrmPortalRefSource => (CRM_PORTAL_REF_SOURCES as readonly string[]).includes(s));
}

function idsOf(value: unknown): string[] | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  return value.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 100);
}

/**
 * Route NỘI BỘ cho SVN Connect (W4): Connect gọi thay mặt KHÁCH đã gắn với khách hàng CRM `:customerId` (Connect tự kiểm khách và quyền cổng).
 * `/v1/internal/` nên `CrmAccessGuard` xác thực `x-service-token` + `x-tenant-id`, actor là hệ thống. Chỉ đọc; mọi kết quả lọc theo `:customerId` và là
 * DTO danh sách trắng (`crm-connect-portal.ts`): không giá vốn, không ghi chú nội bộ, chứng từ chỉ loại hướng ra khách.
 */
@Controller('v1/internal/connect')
export class InternalConnectPortalController {
  constructor(@Inject(ConnectPortalService) private readonly portal: ConnectPortalService) {}

  @Get('customers/by-phone')
  matchPhone(@Req() request: CrmRequest, @Query('phone') phone?: string): Promise<{ items: CrmPortalPhoneMatch[] }> {
    return runCrm(async () => ({ items: await this.portal.matchPhone(crmActor(request).tenantId, phone) }));
  }

  @Get('customer-groups/customers')
  groupCustomers(@Req() request: CrmRequest, @Query('groupIds') groupIds?: string, @Query('limit') limit?: string): Promise<{ items: string[] }> {
    return runCrm(async () => ({ items: await this.portal.groupCustomerIds(crmActor(request).tenantId, idsOf(groupIds) ?? [], Number(limit) || 5000) }));
  }

  @Get('promotions/:id')
  promotion(@Req() request: CrmRequest, @Param('id') id: string): Promise<CrmPortalPromotion> {
    return runCrm(() => this.portal.promotion(crmActor(request).tenantId, id));
  }

  @Get('customers/:customerId')
  customer(@Req() request: CrmRequest, @Param('customerId') customerId: string): Promise<CrmPortalCustomer> {
    return runCrm(() => this.portal.customer(crmActor(request).tenantId, customerId));
  }

  @Get('customers/:customerId/orders')
  orders(@Req() request: CrmRequest, @Param('customerId') customerId: string, @Query('ids') ids?: string): Promise<CrmPortalOrderPage> {
    return runCrm(async () => ({ items: await this.portal.orders(crmActor(request).tenantId, customerId, { ids: idsOf(ids) }) }));
  }

  @Get('customers/:customerId/orders/:orderId')
  order(@Req() request: CrmRequest, @Param('customerId') customerId: string, @Param('orderId') orderId: string): Promise<CrmPortalOrderDetail> {
    return runCrm(() => this.portal.order(crmActor(request).tenantId, customerId, orderId));
  }

  @Get('customers/:customerId/documents/:documentId/download')
  download(@Req() request: CrmRequest, @Param('customerId') customerId: string, @Param('documentId') documentId: string): Promise<{ url: string; fileName: string }> {
    return runCrm(() => this.portal.documentDownload(crmActor(request).tenantId, customerId, documentId));
  }

  @Get('customers/:customerId/refs')
  refs(@Req() request: CrmRequest, @Param('customerId') customerId: string, @Query('q') q?: string, @Query('sources') sources?: string): Promise<{ items: CrmPortalRef[] }> {
    return runCrm(async () => ({ items: await this.portal.refs(crmActor(request).tenantId, customerId, { q, sources: sourcesOf(sources) }) }));
  }

  @Get('customers/:customerId/cards/:source/:recordId')
  card(@Req() request: CrmRequest, @Param('customerId') customerId: string, @Param('source') source: string, @Param('recordId') recordId: string): Promise<CrmPortalCardData> {
    return runCrm(() => this.portal.card(crmActor(request).tenantId, customerId, source, recordId));
  }
}

/**
 * Route NHÂN VIÊN cho SVN Connect (W4): Connect chuyển tiếp thẻ đăng nhập của chính nhân viên (Bearer), nên áp đúng quyền `crm.read`, phạm vi dữ liệu
 * Bán hàng và quyền xem công nợ của người đó. Dùng cho "Hồ sơ ERP", bảng điều khiển đa đơn (màn 28), ô chọn khách CRM khi gắn, gõ `#` và gửi thẻ.
 */
@Controller('v1/connect-panel')
export class ConnectPanelController {
  constructor(@Inject(ConnectPortalService) private readonly portal: ConnectPortalService) {}

  @Get('customers')
  customers(@Req() request: CrmRequest, @Query('q') q?: string) {
    return runCrm(async () => ({ items: await this.portal.staffCustomers(crmActor(request), q) }));
  }

  @Get('customer-groups')
  groups(@Req() request: CrmRequest) {
    return runCrm(async () => ({ items: await this.portal.staffGroups(crmActor(request)) }));
  }

  @Get('promotions')
  promotions(@Req() request: CrmRequest) {
    return runCrm(async () => ({ items: await this.portal.staffPromotions(crmActor(request)) }));
  }

  @Get('customers/:customerId')
  customer(@Req() request: CrmRequest, @Param('customerId') customerId: string): Promise<CrmPortalCustomer> {
    return runCrm(() => this.portal.staffCustomer(crmActor(request), customerId));
  }

  @Get('customers/:customerId/profile')
  profile(@Req() request: CrmRequest, @Param('customerId') customerId: string): Promise<CrmConnectProfile> {
    return runCrm(() => this.portal.staffProfile(crmActor(request), customerId));
  }

  @Get('customers/:customerId/dashboard')
  dashboard(@Req() request: CrmRequest, @Param('customerId') customerId: string): Promise<CrmConnectDashboard> {
    return runCrm(() => this.portal.staffDashboard(crmActor(request), customerId));
  }

  @Get('customers/:customerId/orders/:orderId')
  order(@Req() request: CrmRequest, @Param('customerId') customerId: string, @Param('orderId') orderId: string): Promise<CrmPortalOrderDetail> {
    return runCrm(() => this.portal.staffOrder(crmActor(request), customerId, orderId));
  }

  @Get('customers/:customerId/refs')
  refs(@Req() request: CrmRequest, @Param('customerId') customerId: string, @Query('q') q?: string): Promise<{ items: CrmPortalRef[] }> {
    return runCrm(async () => ({ items: await this.portal.staffRefs(crmActor(request), customerId, q) }));
  }

  @Get('customers/:customerId/cards/:source/:recordId')
  card(@Req() request: CrmRequest, @Param('customerId') customerId: string, @Param('source') source: string, @Param('recordId') recordId: string): Promise<CrmPortalCardData> {
    return runCrm(() => this.portal.staffCard(crmActor(request), customerId, source, recordId));
  }

  @Put('orders/:orderId/customer-notice')
  @HttpCode(204)
  notice(@Req() request: CrmRequest, @Param('orderId') orderId: string, @Body() body: SaveCrmOrderNoticeRequest): Promise<void> {
    return runCrm(() => this.portal.saveNotice(crmActor(request), orderId, body));
  }
}
