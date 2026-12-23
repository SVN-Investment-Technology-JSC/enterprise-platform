import type {
  AssignMaintenanceOccurrenceRequest,
  CheckInMaintenanceOccurrenceRequest,
  MaintenanceAcceptanceRequest,
  CompleteMaintenanceOccurrenceRequest,
  CreateMaintenanceIncidentRequest,
  CreateMaintenanceScheduleRequest,
  CreateOccurrenceAttachmentRequest,
  MaintenanceOccurrenceKind,
  MaintenanceOccurrenceStatus,
  MaintenanceSettingsKey,
  ResubmitMaintenanceOccurrenceRequest,
  SaveMaintenanceMatrixRequest,
  SetOccurrenceTransportRequest,
  UpdateMaintenanceScheduleRequest,
  UpdateMaintenanceSettingsRequest,
} from '@enterprise-platform/contracts-maintenance';
import { Body, Controller, Delete, Get, HttpCode, HttpException, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { MaintenanceApplication } from '../application/maintenance.application.js';
import { OccurrenceAttachmentService } from '../application/occurrence-attachment.service.js';
import type { MaintenanceActor } from '../application/maintenance-store.port.js';
import { MaintenanceError } from '../domain/maintenance.error.js';

interface MaintenanceRequest { maintenanceActor?: MaintenanceActor }

@Controller('v1')
export class MaintenanceController {
  constructor(
    private readonly maintenance: MaintenanceApplication,
    private readonly attachments: OccurrenceAttachmentService,
  ) {}

  @Get('workspace') workspace(@Req() request: MaintenanceRequest) {
    return this.execute(() => this.maintenance.workspace(this.actor(request)));
  }

  @Get('schedules') async schedules(@Req() request: MaintenanceRequest) {
    return (await this.maintenance.workspace(this.actor(request))).schedules;
  }

  @Post('schedules') createSchedule(@Req() request: MaintenanceRequest, @Body() input: CreateMaintenanceScheduleRequest) {
    return this.execute(() => this.maintenance.createSchedule(this.actor(request), input));
  }

  /** Bỏ qua đúng một lần bảo trì; lịch vẫn chạy tiếp. */
  @Post('schedules/:id/skip')
  @HttpCode(200)
  skipNextOccurrence(@Req() request: MaintenanceRequest, @Param('id') id: string) {
    return this.execute(() => this.maintenance.skipNextOccurrence(this.actor(request), id));
  }

  /** Xoá thật một lịch chưa sinh phiếu nào; đã sinh phiếu thì 409 (hãy tạm dừng lịch). Quyền sửa cấu hình bảo trì. */
  @Delete('schedules/:id')
  @HttpCode(204)
  deleteSchedule(@Req() request: MaintenanceRequest, @Param('id') id: string) {
    return this.execute(() => this.maintenance.deleteSchedule(this.actor(request), id));
  }

  @Patch('schedules/:id') updateSchedule(@Req() request: MaintenanceRequest, @Param('id') id: string, @Body() input: UpdateMaintenanceScheduleRequest) {
    return this.execute(() => this.maintenance.updateSchedule(this.actor(request), id, input));
  }

  @Get('matrix') matrix(@Req() request: MaintenanceRequest) {
    return this.execute(() => this.maintenance.getMatrix(this.actor(request)));
  }

  @Post('matrix') @HttpCode(200)
  saveMatrix(@Req() request: MaintenanceRequest, @Body() input: SaveMaintenanceMatrixRequest) {
    return this.execute(() => this.maintenance.saveMatrix(this.actor(request), input));
  }

  @Get('occurrences') async occurrences(@Req() request: MaintenanceRequest) {
    return (await this.maintenance.workspace(this.actor(request))).occurrences;
  }

  @Get('occurrences/history')
  history(
    @Req() request: MaintenanceRequest,
    @Query('assetCode') assetCode?: string,
    @Query('kind') kind?: MaintenanceOccurrenceKind,
    @Query('status') status?: MaintenanceOccurrenceStatus,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('q') q?: string,
    @Query('limit') limit?: string,
    @Query('cursor') cursor?: string,
  ) {
    return this.execute(() =>
      this.maintenance.readHistory(this.actor(request), {
        assetCode, kind, status, from, to, cursor,
        // `?q=a&q=b` ra mảng: chỉ nhận chuỗi.
        q: typeof q === 'string' ? q : undefined,
        limit: limit ? Number(limit) : undefined,
      }),
    );
  }

  /**
   * Dữ liệu form sự cố từ chat khách (SVN Connect gọi bằng phiên của nhân viên): thiết bị, số phiếu chưa đóng của từng người, SLA mặc định.
   * Khai báo TRƯỚC `occurrences/:id` để không bị route đó nuốt.
   */
  @Get('occurrences/incident-options')
  incidentOptions(@Req() request: MaintenanceRequest) {
    return this.execute(() => this.maintenance.incidentOptions(this.actor(request)));
  }

  /** Người được giao (hoặc quản lý Bảo trì) báo đã tới hiện trường. Đường dẫn chứa `/occurrences` nên cần quyền xử lý phiếu. */
  @Post('occurrences/:id/check-in')
  @HttpCode(200)
  checkIn(@Req() request: MaintenanceRequest, @Param('id') id: string, @Body() input: CheckInMaintenanceOccurrenceRequest) {
    return this.execute(() => this.maintenance.checkInOccurrence(this.actor(request), id, input ?? {}));
  }

  /**
   * Khách nghiệm thu qua thẻ "Báo cáo xử lý" trong chat (chỉ dịch vụ gọi dịch vụ: `x-service-token` + `x-tenant-id`; SVN Connect đã kiểm khách
   * thuộc chat phiếu). `rejected` mở lại phiếu.
   */
  @Post('internal/occurrences/:id/acceptance')
  @HttpCode(200)
  acceptance(@Req() request: MaintenanceRequest, @Param('id') id: string, @Body() input: MaintenanceAcceptanceRequest) {
    return this.execute(() => this.maintenance.recordAcceptance(this.actor(request), id, input ?? ({} as MaintenanceAcceptanceRequest)));
  }

  @Post('occurrences/incidents')
  @HttpCode(201)
  createIncident(
    @Req() request: MaintenanceRequest,
    @Body() input: CreateMaintenanceIncidentRequest,
  ) {
    return this.execute(() => this.maintenance.createIncident(this.actor(request), input));
  }

  /**
   * Xe và tài xế còn trống (kèm khoảng bận) trong một khung giờ, để form sự cố không cho chọn trùng.
   * Dữ liệu do HRM trả lời; `excludeIncidentId` bỏ qua lịch của chính phiếu đang sửa.
   */
  @Get('fleet/availability')
  fleetAvailability(
    @Req() request: MaintenanceRequest,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('excludeIncidentId') excludeIncidentId?: string,
  ) {
    return this.execute(async () => ({
      data: await this.maintenance.fleetAvailability(this.actor(request), { from, to, excludeIncidentId }),
    }));
  }

  /** Phương tiện hiện có của một phiếu sự cố (`null` nếu chưa chọn). */
  @Get('occurrences/:id/transport')
  incidentTransport(@Req() request: MaintenanceRequest, @Param('id') id: string) {
    return this.execute(async () => ({ data: await this.maintenance.incidentTransport(this.actor(request), id) }));
  }

  /** Đổi hoặc bỏ (`transport: null`) phương tiện của phiếu sự cố; xe công ty được giữ chỗ trên Lịch xe của HRM. */
  @Put('occurrences/:id/transport')
  setIncidentTransport(
    @Req() request: MaintenanceRequest,
    @Param('id') id: string,
    @Body() input: SetOccurrenceTransportRequest,
  ) {
    return this.execute(async () => ({
      data: await this.maintenance.setIncidentTransport(this.actor(request), id, input?.transport ?? null),
    }));
  }

  @Post('occurrences/:id/complete')
  @HttpCode(200)
  completeOccurrence(
    @Req() request: MaintenanceRequest,
    @Param('id') id: string,
    @Body() input: CompleteMaintenanceOccurrenceRequest,
  ) {
    return this.execute(() =>
      this.maintenance.completeOccurrence(
        this.actor(request),
        id,
        input?.note,
        // Chỉ `true` thật mới là đóng tay có lý do; giá trị khác bị coi là không có cờ.
        input?.override === true ? { override: true } : undefined,
      ),
    );
  }

  /**
   * Gửi lại Quy trình cho phiếu có hồ sơ bị từ chối hoặc huỷ (body `{ note }` bắt buộc). Đường dẫn chứa `/occurrences`
   * nên cần quyền xử lý phiếu như đóng phiếu.
   */
  @Post('occurrences/:id/resubmit')
  @HttpCode(200)
  resubmitOccurrence(
    @Req() request: MaintenanceRequest,
    @Param('id') id: string,
    @Body() input: ResubmitMaintenanceOccurrenceRequest,
  ) {
    return this.execute(() => this.maintenance.resubmitOccurrence(this.actor(request), id, input));
  }

  /** Lịch sử từng thao tác của phiếu (cũ trước). Quyền xem như `GET occurrences/:id`. */
  @Get('occurrences/:id/events')
  occurrenceEvents(@Req() request: MaintenanceRequest, @Param('id') id: string) {
    return this.execute(() => this.maintenance.getOccurrenceEvents(this.actor(request), id));
  }

  /** Tiến độ đầy đủ của hồ sơ Quy trình gắn với phiếu; Quy trình lỗi thì trả bản chiếu đã lưu (200). Phiếu không gắn hồ sơ: 404. */
  @Get('occurrences/:id/procedure')
  occurrenceProcedure(@Req() request: MaintenanceRequest, @Param('id') id: string) {
    return this.execute(() => this.maintenance.getProcedureProgress(this.actor(request), id));
  }

  /**
   * Giao, đổi hoặc bỏ (`assigneeId: null`) người phụ trách của phiếu chưa đóng. Đường dẫn chứa `/occurrences` nên cần
   * quyền xử lý phiếu như đóng phiếu.
   */
  @Patch('occurrences/:id/assignee')
  assignOccurrence(
    @Req() request: MaintenanceRequest,
    @Param('id') id: string,
    @Body() input: AssignMaintenanceOccurrenceRequest,
  ) {
    return this.execute(() => this.maintenance.assignOccurrence(this.actor(request), id, input));
  }

  /** Gửi lại phiếu báo lỗi sang Quy trình. Đường dẫn chứa `/occurrences` nên cần quyền xử lý phiếu. */
  @Post('occurrences/:id/redispatch')
  @HttpCode(200)
  retryDispatch(@Req() request: MaintenanceRequest, @Param('id') id: string) {
    return this.execute(() => this.maintenance.retryDispatch(this.actor(request), id));
  }

  @Get('occurrences/:id')
  getOccurrence(@Req() request: MaintenanceRequest, @Param('id') id: string) {
    return this.execute(() => this.maintenance.getOccurrence(this.actor(request), id));
  }

  @Get('occurrences/:id/attachments')
  listAttachments(@Req() request: MaintenanceRequest, @Param('id') id: string) {
    return this.execute(() => this.attachments.list(this.actor(request), id));
  }

  @Post('occurrences/:id/attachments')
  createAttachment(
    @Req() request: MaintenanceRequest,
    @Param('id') id: string,
    @Body() body: CreateOccurrenceAttachmentRequest,
  ) {
    return this.execute(() => this.attachments.create(this.actor(request), id, body));
  }

  @Get('occurrences/:id/attachments/:attachmentId/download')
  downloadAttachment(
    @Req() request: MaintenanceRequest,
    @Param('id') id: string,
    @Param('attachmentId') attachmentId: string,
  ) {
    return this.execute(async () => ({
      url: await this.attachments.downloadUrl(this.actor(request), id, attachmentId),
    }));
  }

  @Delete('occurrences/:id/attachments/:attachmentId')
  @HttpCode(204)
  removeAttachment(
    @Req() request: MaintenanceRequest,
    @Param('id') id: string,
    @Param('attachmentId') attachmentId: string,
  ) {
    return this.execute(() => this.attachments.remove(this.actor(request), id, attachmentId));
  }

  /** Đầu việc của một thiết bị, đọc từ Kho để hiển thị ngay trong Bảo trì. */
  @Get('assets/:code/tasks')
  assetTasks(@Req() request: MaintenanceRequest, @Param('code') code: string) {
    return this.execute(() => this.maintenance.getAssetTasks(this.actor(request), code));
  }

  /**
   * Service-driven scheduler tick. The in-process 60s timer only covers tenants
   * already registered by a user request, so tenants with no active user would
   * never generate occurrences without this route.
   */
  @Post('internal/scheduler/run') @HttpCode(200)
  runSchedulerForService(@Req() request: MaintenanceRequest) {
    const actor = this.actor(request);
    return this.execute(async () => ({
      generated: await this.maintenance.generateDueOccurrences(actor.tenantId),
    }));
  }

  /** Retries occurrences stranded in 'dispatch_pending'; safe to call repeatedly. */
  @Post('internal/scheduler/reconcile') @HttpCode(200)
  reconcileForService(@Req() request: MaintenanceRequest) {
    const actor = this.actor(request);
    return this.execute(async () => ({
      recovered: await this.maintenance.reconcileStuckDispatches(actor.tenantId),
    }));
  }

  @Post('scheduler/run') @HttpCode(200)
  runScheduler(@Req() request: MaintenanceRequest) {
    const actor = this.actor(request);
    if (!actor.canManage) throw new HttpException({ statusCode: 403, code: 'FORBIDDEN' }, 403);
    return this.execute(async () => ({ generated: await this.maintenance.generateDueOccurrences(actor.tenantId) }));
  }

  /**
   * Cấu hình module.
   *
   * Đường dẫn cố ý không chứa `/occurrences`: MaintenanceAccessGuard suy quyền
   * bằng path, trúng chuỗi đó thì quyền ghi rơi xuống
   * `maintenance.occurrence.manage` thay vì `maintenance.manage`. Với đường dẫn
   * hiện tại, GET dùng quyền đọc sẵn có và PUT rơi vào nhánh mặc định
   * `maintenance.manage` — không phải sửa guard.
   */
  /** Gỡ thiết bị khỏi ma trận. Đường dẫn chứa `/matrix`, quyền rơi vào `maintenance.manage`. */
  @Delete('matrix/:assetCode') removeFromMatrix(
    @Req() request: MaintenanceRequest,
    @Param('assetCode') assetCode: string,
  ) {
    return this.execute(() =>
      this.maintenance.removeAssetFromMatrix(this.actor(request), assetCode),
    );
  }

  /** Bảo trì ngay: đẩy hạn về hiện tại rồi chạy đúng đường sinh phiếu thường ngày. */
  @Post('matrix/:assetCode/run') @HttpCode(200)
  runNow(
    @Req() request: MaintenanceRequest,
    @Param('assetCode') assetCode: string,
    @Body() body?: { frequency?: string },
  ) {
    return this.execute(() =>
      this.maintenance.runMaintenanceNow(this.actor(request), assetCode, body?.frequency),
    );
  }

  @Get('settings') getSettings(@Req() request: MaintenanceRequest) {
    return this.execute(() => this.maintenance.getSettings(this.actor(request)));
  }

  @Put('settings/:key') putSetting(
    @Req() request: MaintenanceRequest,
    @Param('key') key: string,
    @Body() body: UpdateMaintenanceSettingsRequest<unknown>,
  ) {
    return this.execute(() =>
      this.maintenance.updateSetting(this.actor(request), key as MaintenanceSettingsKey, body),
    );
  }

  /** Thẻ Tổng quan riêng của người đang đăng nhập; ai xem được module đều tự đổi được cho mình. */
  @Get('me/dashboard-cards') getMyDashboardCards(@Req() request: MaintenanceRequest) {
    return this.execute(() => this.maintenance.getMyDashboardCards(this.actor(request)));
  }

  @Put('me/dashboard-cards') putMyDashboardCards(
    @Req() request: MaintenanceRequest,
    @Body() body: { cardIds: string[] | null },
  ) {
    return this.execute(() => this.maintenance.setMyDashboardCards(this.actor(request), body));
  }

  private actor(request: MaintenanceRequest): MaintenanceActor {
    if (!request.maintenanceActor) throw new HttpException({ statusCode: 401, code: 'UNAUTHENTICATED', message: 'Thiếu trusted maintenance context.' }, 401);
    return request.maintenanceActor;
  }

  private async execute<T>(operation: () => Promise<T>): Promise<T> {
    try { return await operation(); }
    catch (error) {
      if (!(error instanceof MaintenanceError)) throw error;
      const status = { validation: 400, forbidden: 403, not_found: 404, conflict: 409, unavailable: 503 }[error.code];
      throw new HttpException({ statusCode: status, code: error.detailCode ?? error.code.toUpperCase(), message: error.message }, status);
    }
  }
}
