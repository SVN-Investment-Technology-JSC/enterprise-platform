import type {
  ConnectCrmSettings,
  ConnectErpCardActionBody,
  SendConnectErpCardBody,
  SendConnectPromotionBody,
  SetConnectCrmLinkBody,
} from '@enterprise-platform/contracts-connect';
import type { SaveCrmOrderNoticeRequest } from '@enterprise-platform/contracts-integration';
import { TenantCoreAccess } from '@enterprise-platform/platform-identity';
import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ConnectAuthService } from './connect-auth.service.js';
import { staffForwardFrom } from './connect-crm-client.js';
import { ConnectCrmService } from './connect-crm.service.js';
import { customerViewer } from './connect-customer.service.js';
import { ConnectPromotions } from './connect-promotions.js';
import { ConnectStaffService } from './connect-staff.service.js';

const NO_STORE = 'no-store';

/**
 * Route KHÁCH của phần Connect ↔ CRM (`/api/connect/v1`, thẻ theo tenant; ghi cần `x-connect-csrf` khi dùng cookie): tab "Đơn hàng" (quyền cổng
 * `orders.view`), "Hỏi nhà máy", gõ `#`, gửi thẻ đơn/hợp đồng của mình, bấm nút trên thẻ (xác nhận đợt thanh toán cần `documents.approve`), tắt khuyến mãi.
 * Mã khách hàng CRM luôn lấy từ tài khoản của thẻ, không bao giờ từ tham số.
 */
@Controller('connect/v1')
export class ConnectCrmCustomerController {
  constructor(
    @Inject(ConnectAuthService) private readonly auth: ConnectAuthService,
    @Inject(ConnectCrmService) private readonly crm: ConnectCrmService,
  ) {}

  private async writer(request: Request) {
    const principal = await this.auth.principal(request);
    this.auth.requireCsrf(request);
    return principal;
  }

  @Get('orders')
  @Header('Cache-Control', NO_STORE)
  async orders(@Req() request: Request) {
    return this.crm.customerOrders(await this.auth.principal(request));
  }

  @Get('orders/:orderId')
  @Header('Cache-Control', NO_STORE)
  async order(@Req() request: Request, @Param('orderId') orderId: string) {
    return this.crm.customerOrder(await this.auth.principal(request), orderId);
  }

  @Get('orders/:orderId/documents/:documentId/url')
  @Header('Cache-Control', NO_STORE)
  async documentUrl(@Req() request: Request, @Param('orderId') orderId: string, @Param('documentId') documentId: string) {
    return this.crm.customerDocumentUrl(await this.auth.principal(request), orderId, documentId);
  }

  /** "[Hỏi nhà máy]" / 💬: mở hoặc tạo chat của đơn. */
  @Post('orders/:orderId/chat')
  @HttpCode(200)
  async orderChat(@Req() request: Request, @Param('orderId') orderId: string) {
    return this.crm.customerOrderChat(await this.writer(request), orderId);
  }

  /** Tab Thanh toán: [Xác nhận] / [Yêu cầu chỉnh sửa] một đợt (cần `documents.approve`); cùng đường với nút trên thẻ chat. */
  @Post('orders/:orderId/payment-terms/:termId/ack')
  @HttpCode(200)
  async ackTerm(@Req() request: Request, @Param('orderId') orderId: string, @Param('termId') termId: string, @Body() body: ConnectErpCardActionBody) {
    return this.crm.ackPaymentTerm(await this.writer(request), orderId, termId, body);
  }

  @Get('chat/erp-refs')
  @Header('Cache-Control', NO_STORE)
  async refs(@Req() request: Request, @Query() query: { q?: string; conversationId?: string }) {
    const principal = await this.auth.principal(request);
    return this.crm.refs(principal.tenantId, customerViewer(principal), query, null);
  }

  @Post('chat/conversations/:id/erp-cards')
  @HttpCode(201)
  async sendCard(@Req() request: Request, @Param('id') id: string, @Body() body: SendConnectErpCardBody) {
    const principal = await this.writer(request);
    return this.crm.sendCard(principal.tenantId, customerViewer(principal), id, body, null);
  }

  @Post('chat/conversations/:id/messages/:messageId/card-action')
  @HttpCode(200)
  async cardAction(@Req() request: Request, @Param('id') id: string, @Param('messageId') messageId: string, @Body() body: ConnectErpCardActionBody) {
    const principal = await this.writer(request);
    return this.crm.cardAction(principal.tenantId, customerViewer(principal), id, messageId, body);
  }

  @Get('me/promotions')
  @Header('Cache-Control', NO_STORE)
  async promotionPrefs(@Req() request: Request) {
    return this.crm.promotionPrefs(await this.auth.principal(request));
  }

  @Put('me/promotions')
  async setPromotionPrefs(@Req() request: Request, @Body() body: { enabled?: unknown }) {
    return this.crm.setPromotionPrefs(await this.writer(request), body?.enabled);
  }
}

/**
 * Route NHÂN VIÊN của phần Connect ↔ CRM (`/api/platform/v1/connect`): gắn khách với CRM, quyền cổng của khách, "Hồ sơ ERP", bảng điều khiển đa đơn (màn 28),
 * gõ `#`, gửi thẻ, bấm nút thẻ, cài đặt, thông báo khuyến mãi. Đọc CRM chuyển tiếp thẻ của chính nhân viên nên áp đúng quyền/phạm vi Bán hàng của người đó.
 */
@Controller('platform/v1/connect')
export class ConnectCrmStaffController {
  constructor(
    @Inject(TenantCoreAccess) private readonly access: TenantCoreAccess,
    @Inject(ConnectStaffService) private readonly staff: ConnectStaffService,
    @Inject(ConnectCrmService) private readonly crm: ConnectCrmService,
    @Inject(ConnectPromotions) private readonly promotions: ConnectPromotions,
  ) {}

  private reader(request: Request) {
    return this.access.authorizedPrincipal(request);
  }

  private async writer(request: Request) {
    const principal = await this.access.authorizedPrincipal(request);
    this.access.requireCsrf(request);
    return principal;
  }

  /** Nút nào của phần CRM hiện cho người xem: CRM bật chưa, gắn khách, gửi khuyến mãi, cài đặt. */
  @Get('crm/capabilities')
  @Header('Cache-Control', NO_STORE)
  async capabilities(@Req() request: Request) {
    return this.crm.capabilities(await this.reader(request));
  }

  /* ----------------------------- Gắn khách ↔ CRM ----------------------------- */

  @Get('customers/:id/crm-link')
  @Header('Cache-Control', NO_STORE)
  async link(@Req() request: Request, @Param('id') id: string) {
    return this.crm.linkView(await this.reader(request), id, staffForwardFrom(request));
  }

  @Put('customers/:id/crm-link')
  async setLink(@Req() request: Request, @Param('id') id: string, @Body() body: SetConnectCrmLinkBody) {
    return this.crm.setLink(await this.writer(request), staffForwardFrom(request), id, body);
  }

  @Delete('customers/:id/crm-link')
  @HttpCode(204)
  async clearLink(@Req() request: Request, @Param('id') id: string): Promise<void> {
    await this.crm.clearLink(await this.writer(request), id);
  }

  @Put('customers/:id/portal-permissions')
  async setPermissions(@Req() request: Request, @Param('id') id: string, @Body() body: { permissions?: unknown }) {
    return this.crm.setPermissions(await this.writer(request), id, body?.permissions, staffForwardFrom(request));
  }

  /* ----------------------------- CRM (theo phạm vi của nhân viên) ----------------------------- */

  @Get('crm/customers')
  @Header('Cache-Control', NO_STORE)
  async crmCustomers(@Req() request: Request, @Query('q') q?: string) {
    return this.crm.crmCustomers(await this.reader(request), staffForwardFrom(request), q);
  }

  @Get('crm/customer-groups')
  @Header('Cache-Control', NO_STORE)
  async crmGroups(@Req() request: Request) {
    return this.crm.crmGroups(await this.reader(request), staffForwardFrom(request));
  }

  @Get('crm/promotions')
  @Header('Cache-Control', NO_STORE)
  async crmPromotions(@Req() request: Request) {
    return this.crm.crmPromotions(await this.reader(request), staffForwardFrom(request));
  }

  @Get('crm/customers/:crmCustomerId/contacts')
  @Header('Cache-Control', NO_STORE)
  async crmContacts(@Req() request: Request, @Param('crmCustomerId') crmCustomerId: string) {
    return this.crm.crmContacts(await this.reader(request), staffForwardFrom(request), crmCustomerId);
  }

  @Get('crm/customers/:crmCustomerId/profile')
  @Header('Cache-Control', NO_STORE)
  async profile(@Req() request: Request, @Param('crmCustomerId') crmCustomerId: string) {
    return this.crm.profile(await this.reader(request), staffForwardFrom(request), crmCustomerId);
  }

  @Get('crm/customers/:crmCustomerId/dashboard')
  @Header('Cache-Control', NO_STORE)
  async dashboard(@Req() request: Request, @Param('crmCustomerId') crmCustomerId: string) {
    return this.crm.dashboard(await this.reader(request), staffForwardFrom(request), crmCustomerId);
  }

  @Get('crm/customers/:crmCustomerId/projects')
  @Header('Cache-Control', NO_STORE)
  async projects(@Req() request: Request, @Param('crmCustomerId') crmCustomerId: string) {
    return this.crm.projects(await this.reader(request), staffForwardFrom(request), crmCustomerId);
  }

  @Put('crm/orders/:orderId/notice')
  @HttpCode(204)
  async notice(@Req() request: Request, @Param('orderId') orderId: string, @Body() body: SaveCrmOrderNoticeRequest): Promise<void> {
    await this.crm.saveNotice(await this.writer(request), staffForwardFrom(request), orderId, body);
  }

  @Post('crm/orders/:orderId/chat')
  @HttpCode(200)
  async orderChat(@Req() request: Request, @Param('orderId') orderId: string, @Body() body: { crmCustomerId?: unknown }) {
    return this.crm.staffOrderChat(await this.writer(request), staffForwardFrom(request), orderId, body?.crmCustomerId);
  }

  @Get('crm/settings')
  @Header('Cache-Control', NO_STORE)
  async settings(@Req() request: Request) {
    return this.crm.settings(await this.reader(request));
  }

  @Put('crm/settings')
  async saveSettings(@Req() request: Request, @Body() body: Partial<ConnectCrmSettings>) {
    return this.crm.saveSettings(await this.writer(request), body);
  }

  /* ----------------------------- Thẻ ERP trong chat ----------------------------- */

  @Get('chat/erp-refs')
  @Header('Cache-Control', NO_STORE)
  async refs(@Req() request: Request, @Query() query: { q?: string; conversationId?: string }) {
    const { tenantId, viewer } = await this.staff.chatFor(await this.reader(request));
    return this.crm.refs(tenantId, viewer, query, staffForwardFrom(request));
  }

  @Post('chat/conversations/:id/erp-cards')
  @HttpCode(201)
  async sendCard(@Req() request: Request, @Param('id') id: string, @Body() body: SendConnectErpCardBody) {
    const { tenantId, viewer } = await this.staff.chatFor(await this.writer(request));
    return this.crm.sendCard(tenantId, viewer, id, body, staffForwardFrom(request));
  }

  @Post('chat/conversations/:id/messages/:messageId/card-action')
  @HttpCode(200)
  async cardAction(@Req() request: Request, @Param('id') id: string, @Param('messageId') messageId: string, @Body() body: ConnectErpCardActionBody) {
    const { tenantId, viewer } = await this.staff.chatFor(await this.writer(request));
    return this.crm.cardAction(tenantId, viewer, id, messageId, body);
  }

  /* ----------------------------- Thông báo khuyến mãi ----------------------------- */

  @Get('promotions')
  @Header('Cache-Control', NO_STORE)
  async promotionList(@Req() request: Request) {
    return this.promotions.list(await this.reader(request));
  }

  @Post('promotions/preview')
  @HttpCode(200)
  async promotionPreview(@Req() request: Request, @Body() body: { audience?: unknown }) {
    return this.promotions.preview(await this.writer(request), body?.audience);
  }

  @Post('promotions')
  @HttpCode(201)
  async sendPromotion(@Req() request: Request, @Body() body: SendConnectPromotionBody) {
    return this.promotions.send(await this.writer(request), body);
  }
}
