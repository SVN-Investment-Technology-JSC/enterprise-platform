import type { ConnectWorkSettings, CreateConnectWorkBody } from '@enterprise-platform/contracts-connect';
import { TenantCoreAccess } from '@enterprise-platform/platform-identity';
import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { moduleViewerOf } from './connect-work-modules.js';
import { ConnectWork } from './connect-work.service.js';

const NO_STORE = 'no-store';

/**
 * "⚡ Biến thành…" và Hub "Liên kết từ chat" của NHÂN VIÊN (`/api/platform/v1/connect`, W5). Người dùng giải quyền từ DB như mọi route nhân viên;
 * ghi cần CSRF (web) hoặc Bearer (app). Phiên của người dùng được chuyển tiếp cho phân hệ gốc khi tạo/đọc bản ghi.
 */
@Controller('platform/v1/connect')
export class ConnectWorkController {
  constructor(
    @Inject(TenantCoreAccess) private readonly access: TenantCoreAccess,
    @Inject(ConnectWork) private readonly work: ConnectWork,
  ) {}

  private reader(request: Request) {
    return this.access.authorizedPrincipal(request);
  }

  private async writer(request: Request) {
    const principal = await this.access.authorizedPrincipal(request);
    this.access.requireCsrf(request);
    return principal;
  }

  /** Loại tạo được (theo quyền + phân hệ đang bật), loại xem được ở Hub, cài đặt (từ khoá gợi ý, dự án nhận việc), tên công ty. */
  @Get('work/capabilities')
  @Header('Cache-Control', NO_STORE)
  async capabilities(@Req() request: Request) {
    return this.work.capabilities(await this.reader(request));
  }

  @Get('work/settings')
  @Header('Cache-Control', NO_STORE)
  async settings(@Req() request: Request) {
    return this.work.settings(await this.reader(request));
  }

  /** Chỉ quản trị công ty. */
  @Put('work/settings')
  async updateSettings(@Req() request: Request, @Body() body: Partial<ConnectWorkSettings>) {
    return this.work.updateSettings(await this.writer(request), body ?? {});
  }

  /** Dự án đang thực hiện (chọn "Dự án nhận việc từ khách" / dự án của công việc), lọc theo quyền ở Workspace. */
  @Get('work/projects')
  @Header('Cache-Control', NO_STORE)
  async projects(@Req() request: Request, @Query('q') q?: string) {
    const principal = await this.reader(request);
    return this.work.projects(principal, moduleViewerOf(request, principal.tenantId), q);
  }

  /** Nhân viên đang hoạt động để giao việc / người xử lý. */
  @Get('work/people')
  @Header('Cache-Control', NO_STORE)
  async people(@Req() request: Request, @Query('q') q?: string) {
    return this.work.people(await this.reader(request), q);
  }

  /** Form điền sẵn cho một loại từ tin `messageId` (vắng: tin khách gần nhất — nút "Tạo ticket từ chat"). */
  @Get('chat/conversations/:id/work/draft')
  @Header('Cache-Control', NO_STORE)
  async draft(@Req() request: Request, @Param('id') id: string, @Query('kind') kind?: string, @Query('messageId') messageId?: string) {
    const principal = await this.reader(request);
    return this.work.draft(principal, moduleViewerOf(request, principal.tenantId), id, { kind, messageId });
  }

  /** Đợt thanh toán của hợp đồng (form Invoice). */
  @Get('work/contracts/:id/payment-terms')
  @Header('Cache-Control', NO_STORE)
  async paymentTerms(@Req() request: Request, @Param('id') id: string) {
    const principal = await this.reader(request);
    return this.work.paymentTerms(principal, moduleViewerOf(request, principal.tenantId), id);
  }

  /** Tạo bản ghi ở phân hệ gốc + liên kết (+ chat phiếu, thẻ). Trả `ConnectWorkCreated`. */
  @Post('work')
  @HttpCode(201)
  async create(@Req() request: Request, @Body() body: CreateConnectWorkBody) {
    const principal = await this.writer(request);
    return this.work.create(principal, moduleViewerOf(request, principal.tenantId), body ?? ({} as CreateConnectWorkBody));
  }

  /** Hub "Liên kết từ chat": `?kind=&q=&before=&limit=` → `ConnectWorkLinkPage`. */
  @Get('work-links')
  @Header('Cache-Control', NO_STORE)
  async links(@Req() request: Request, @Query() query: { kind?: string; q?: string; before?: string; limit?: string }) {
    const principal = await this.reader(request);
    return this.work.links(principal, moduleViewerOf(request, principal.tenantId), query ?? {});
  }

  @Get('work-links/:id')
  @Header('Cache-Control', NO_STORE)
  async link(@Req() request: Request, @Param('id') id: string) {
    return this.work.link(await this.reader(request), id);
  }

  /** Liên kết của một hội thoại (chip dưới tin gốc, mục Ticket ở cột thông tin). */
  @Get('chat/conversations/:id/work-links')
  @Header('Cache-Control', NO_STORE)
  async conversationLinks(@Req() request: Request, @Param('id') id: string) {
    return this.work.conversationLinks(await this.reader(request), id);
  }
}
