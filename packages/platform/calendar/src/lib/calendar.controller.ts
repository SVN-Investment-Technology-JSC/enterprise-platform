import type {
  ApproveCalendarFleetRequest,
  CalendarDispatchReasonRequest,
  SetCalendarFleetPermissionRequest,
  ApproveCalendarFleetRequestsBatch,
  DecideCalendarFleetRequest,
  SaveCalendarFleetRequest,
  UpdateCalendarFleetRequestSettings,
  RespondCalendarEventRequest,
  SaveCalendarDispatchBatchRequest,
  SaveCalendarDispatchRequest,
  SaveCalendarDriverRequest,
  SaveCalendarVehicleRequest,
  SaveCalendarAttendeeGroupRequest,
  SaveCalendarEventRequest,
  SaveCalendarEventTypeRequest,
  SaveCalendarRoomRequest,
  SaveCalendarToolRequest,
  UpdateCalendarSettingsRequest,
} from '@enterprise-platform/contracts-calendar';
import { TenantCoreAccess } from '@enterprise-platform/platform-identity';
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { CalendarFleetRequestService } from './calendar-fleet-requests.service.js';
import { CalendarFleetService } from './calendar-fleet.service.js';
import { CalendarService } from './calendar.service.js';

/**
 * Lịch biểu của core. Mọi người dùng doanh nghiệp đăng nhập đều dùng được; phạm vi xem và quyền sửa do
 * `CalendarService` kiểm ở server (`core.calendar.*`, quan hệ quản lý). Request ghi
 * phải có mã CSRF (client dùng Bearer thì miễn, như chat).
 */
@Controller('platform/v1/calendar')
export class CalendarController {
  constructor(
    private readonly access: TenantCoreAccess,
    @Inject(CalendarService) private readonly calendar: CalendarService,
    @Inject(CalendarFleetService) private readonly fleet: CalendarFleetService,
    @Inject(CalendarFleetRequestService) private readonly fleetRequests: CalendarFleetRequestService,
  ) {}

  @Get('scope')
  async scope(@Req() request: Request) {
    return this.calendar.scope(await this.access.authorizedPrincipal(request));
  }

  @Get('people-tree')
  async peopleTree(@Req() request: Request) {
    return this.calendar.peopleTree(await this.access.authorizedPrincipal(request));
  }

  @Get('items')
  async items(
    @Req() request: Request,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('userIds') userIds?: string,
    @Query('sources') sources?: string,
    @Query('typeIds') typeIds?: string,
  ) {
    return this.calendar.items(await this.access.authorizedPrincipal(request), { from, to, userIds, sources, typeIds });
  }

  /** Cột "Chờ duyệt" cạnh lịch: đơn nghỉ và công tác chưa duyệt của những người đang xem (cùng tham số với `items`). Chỉ đọc. */
  @Get('pending')
  async pending(
    @Req() request: Request,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('userIds') userIds?: string,
    @Query('sources') sources?: string,
  ) {
    return this.calendar.pending(await this.access.authorizedPrincipal(request), { from, to, userIds, sources });
  }

  @Get('rooms/bookings')
  async roomBookings(
    @Req() request: Request,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('roomIds') roomIds?: string,
  ) {
    return this.calendar.roomBookings(await this.access.authorizedPrincipal(request), { from, to, roomIds });
  }

  @Post('events')
  async createEvent(@Req() request: Request, @Body() body: SaveCalendarEventRequest) {
    return this.calendar.createEvent(await this.writer(request), body);
  }

  @Get('events/:id')
  async event(@Req() request: Request, @Param('id') id: string) {
    return this.calendar.event(await this.access.authorizedPrincipal(request), id);
  }

  @Put('events/:id')
  async updateEvent(@Req() request: Request, @Param('id') id: string, @Body() body: SaveCalendarEventRequest) {
    return this.calendar.updateEvent(await this.writer(request), id, body);
  }

  @Delete('events/:id')
  @HttpCode(204)
  async deleteEvent(@Req() request: Request, @Param('id') id: string, @Query('occurrenceStart') occurrenceStart?: string) {
    await this.calendar.deleteEvent(await this.writer(request), id, occurrenceStart);
  }

  @Post('events/:id/respond')
  @HttpCode(200)
  async respond(@Req() request: Request, @Param('id') id: string, @Body() body: RespondCalendarEventRequest) {
    return this.calendar.respond(await this.writer(request), id, body);
  }

  @Get('settings')
  async settings(@Req() request: Request) {
    return this.calendar.settings(await this.access.authorizedPrincipal(request));
  }

  @Put('settings')
  async updateSettings(@Req() request: Request, @Body() body: UpdateCalendarSettingsRequest) {
    return this.calendar.updateSettings(await this.writer(request), body);
  }

  @Post('settings/event-types')
  async createEventType(@Req() request: Request, @Body() body: SaveCalendarEventTypeRequest) {
    return this.calendar.saveEventType(await this.writer(request), { ...body, id: undefined });
  }

  @Put('settings/event-types')
  async saveEventType(@Req() request: Request, @Body() body: SaveCalendarEventTypeRequest) {
    return this.calendar.saveEventType(await this.writer(request), body);
  }

  @Put('settings/event-types/:id')
  async updateEventType(@Req() request: Request, @Param('id') id: string, @Body() body: SaveCalendarEventTypeRequest) {
    return this.calendar.saveEventType(await this.writer(request), body, id);
  }

  @Delete('settings/event-types/:id')
  @HttpCode(204)
  async deleteEventType(@Req() request: Request, @Param('id') id: string) {
    await this.calendar.deleteEventType(await this.writer(request), id);
  }

  /* ------------------------------- điều xe ------------------------------- */

  @Get('fleet')
  async fleetCatalog(@Req() request: Request) {
    return this.fleet.fleet(await this.access.authorizedPrincipal(request));
  }

  @Post('fleet/vehicles')
  async createVehicle(@Req() request: Request, @Body() body: SaveCalendarVehicleRequest) {
    return this.fleet.saveVehicle(await this.writer(request), body);
  }

  @Put('fleet/vehicles/:id')
  async updateVehicle(@Req() request: Request, @Param('id') id: string, @Body() body: SaveCalendarVehicleRequest) {
    return this.fleet.saveVehicle(await this.writer(request), body, id);
  }

  @Delete('fleet/vehicles/:id')
  @HttpCode(204)
  async deleteVehicle(@Req() request: Request, @Param('id') id: string) {
    await this.fleet.deleteVehicle(await this.writer(request), id);
  }

  @Post('fleet/drivers')
  async createDriver(@Req() request: Request, @Body() body: SaveCalendarDriverRequest) {
    return this.fleet.saveDriver(await this.writer(request), body);
  }

  @Put('fleet/drivers/:id')
  async updateDriver(@Req() request: Request, @Param('id') id: string, @Body() body: SaveCalendarDriverRequest) {
    return this.fleet.saveDriver(await this.writer(request), body, id);
  }

  @Delete('fleet/drivers/:id')
  @HttpCode(204)
  async deleteDriver(@Req() request: Request, @Param('id') id: string) {
    await this.fleet.deleteDriver(await this.writer(request), id);
  }

  /* ---- Đăng ký xe và duyệt (Điều xe). Khai báo `fleet/requests/...` trước `fleet/dispatches/:id`; đường dẫn cố định trước `:id`. ---- */

  /** Người giữ quyền Duyệt đăng ký xe và Điều chỉnh lịch điều xe (cần quyền cấu hình Lịch biểu để xem). */
  @Get('fleet/permission-holders')
  async fleetPermissionHolders(@Req() request: Request) {
    return this.fleetRequests.permissionHolders(await this.access.authorizedPrincipal(request));
  }

  /** Cấp hoặc gỡ quyền bổ sung gán thẳng (chỉ quản trị tenant): đi đúng đường phân quyền, có audit. */
  @Put('fleet/permission-holders')
  async setFleetPermission(@Req() request: Request, @Body() body: SetCalendarFleetPermissionRequest) {
    return this.fleetRequests.setPermission(await this.writer(request), body);
  }

  @Get('fleet/request-settings')
  async fleetRequestSettings(@Req() request: Request) {
    return this.fleetRequests.settings(await this.access.authorizedPrincipal(request));
  }

  @Put('fleet/request-settings')
  async updateFleetRequestSettings(@Req() request: Request, @Body() body: UpdateCalendarFleetRequestSettings) {
    return this.fleetRequests.updateSettings(await this.writer(request), body);
  }

  @Get('fleet/requests')
  async fleetRequestList(
    @Req() request: Request,
    @Query('view') view?: string,
    @Query('status') status?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.fleetRequests.list(await this.access.authorizedPrincipal(request), { view, status, from, to });
  }

  @Post('fleet/requests')
  async createFleetRequest(@Req() request: Request, @Body() body: SaveCalendarFleetRequest) {
    return this.fleetRequests.create(await this.writer(request), body);
  }

  @Post('fleet/requests/approve-batch')
  async approveFleetRequests(@Req() request: Request, @Body() body: ApproveCalendarFleetRequestsBatch) {
    return this.fleetRequests.approveBatch(await this.writer(request), body);
  }

  @Get('fleet/requests/:id')
  async fleetRequest(@Req() request: Request, @Param('id') id: string) {
    return this.fleetRequests.get(await this.access.authorizedPrincipal(request), id);
  }

  @Put('fleet/requests/:id')
  async updateFleetRequest(@Req() request: Request, @Param('id') id: string, @Body() body: SaveCalendarFleetRequest) {
    return this.fleetRequests.update(await this.writer(request), id, body);
  }

  @Post('fleet/requests/:id/cancel')
  @HttpCode(200)
  async cancelFleetRequest(@Req() request: Request, @Param('id') id: string) {
    return this.fleetRequests.cancel(await this.writer(request), id);
  }

  @Post('fleet/requests/:id/approve')
  @HttpCode(200)
  async approveFleetRequest(@Req() request: Request, @Param('id') id: string, @Body() body: ApproveCalendarFleetRequest) {
    return this.fleetRequests.approve(await this.writer(request), id, body);
  }

  @Post('fleet/requests/:id/reject')
  @HttpCode(200)
  async rejectFleetRequest(@Req() request: Request, @Param('id') id: string, @Body() body: DecideCalendarFleetRequest) {
    return this.fleetRequests.reject(await this.writer(request), id, body);
  }

  @Post('fleet/requests/:id/return')
  @HttpCode(200)
  async returnFleetRequest(@Req() request: Request, @Param('id') id: string, @Body() body: DecideCalendarFleetRequest) {
    return this.fleetRequests.returnBack(await this.writer(request), id, body);
  }

  @Get('fleet/dispatches')
  async dispatches(@Req() request: Request, @Query('from') from?: string, @Query('to') to?: string, @Query('vehicleIds') vehicleIds?: string) {
    return this.fleet.dispatches(await this.access.authorizedPrincipal(request), { from, to, vehicleIds });
  }

  @Post('fleet/dispatches')
  async createDispatch(@Req() request: Request, @Body() body: SaveCalendarDispatchRequest) {
    return this.fleet.createDispatch(await this.writer(request), body);
  }

  /** Điều xe cho nhiều khoảng thời gian một lượt. Khai báo trước `fleet/dispatches/:id`. */
  @Post('fleet/dispatches/batch')
  async createDispatches(@Req() request: Request, @Body() body: SaveCalendarDispatchBatchRequest) {
    return this.fleet.createDispatches(await this.writer(request), body);
  }

  @Put('fleet/dispatches/:id')
  async updateDispatch(@Req() request: Request, @Param('id') id: string, @Body() body: SaveCalendarDispatchRequest) {
    return this.fleet.updateDispatch(await this.writer(request), id, body);
  }

  /** Huỷ chuyến; chuyến đã duyệt từ đăng ký phải kèm `reason` trong thân yêu cầu (lịch sử điều chỉnh). */
  @Delete('fleet/dispatches/:id')
  @HttpCode(204)
  async cancelDispatch(@Req() request: Request, @Param('id') id: string, @Body() body?: CalendarDispatchReasonRequest) {
    await this.fleet.cancelDispatch(await this.writer(request), id, body);
  }

  /** Khôi phục chuyến đã huỷ. */
  @Post('fleet/dispatches/:id/restore')
  @HttpCode(200)
  async restoreDispatch(@Req() request: Request, @Param('id') id: string, @Body() body?: CalendarDispatchReasonRequest) {
    return this.fleet.restoreDispatch(await this.writer(request), id, body);
  }

  /** Lịch sử điều chỉnh của một chuyến (mức đầy đủ hoặc cơ bản theo người xem). */
  @Get('fleet/dispatches/:id/history')
  async dispatchHistory(@Req() request: Request, @Param('id') id: string) {
    return this.fleet.dispatchHistory(await this.access.authorizedPrincipal(request), id);
  }

  @Post('settings/rooms')
  async createRoom(@Req() request: Request, @Body() body: SaveCalendarRoomRequest) {
    return this.calendar.saveRoom(await this.writer(request), { ...body, id: undefined });
  }

  @Put('settings/rooms')
  async saveRoom(@Req() request: Request, @Body() body: SaveCalendarRoomRequest) {
    return this.calendar.saveRoom(await this.writer(request), body);
  }

  @Put('settings/rooms/:id')
  async updateRoom(@Req() request: Request, @Param('id') id: string, @Body() body: SaveCalendarRoomRequest) {
    return this.calendar.saveRoom(await this.writer(request), body, id);
  }

  @Delete('settings/rooms/:id')
  @HttpCode(204)
  async deleteRoom(@Req() request: Request, @Param('id') id: string) {
    await this.calendar.deleteRoom(await this.writer(request), id);
  }

  @Post('settings/tools')
  async createTool(@Req() request: Request, @Body() body: SaveCalendarToolRequest) {
    return this.calendar.saveTool(await this.writer(request), { ...body, id: undefined });
  }

  @Put('settings/tools')
  async saveTool(@Req() request: Request, @Body() body: SaveCalendarToolRequest) {
    return this.calendar.saveTool(await this.writer(request), body);
  }

  @Put('settings/tools/:id')
  async updateTool(@Req() request: Request, @Param('id') id: string, @Body() body: SaveCalendarToolRequest) {
    return this.calendar.saveTool(await this.writer(request), body, id);
  }

  @Delete('settings/tools/:id')
  @HttpCode(204)
  async deleteTool(@Req() request: Request, @Param('id') id: string) {
    await this.calendar.deleteTool(await this.writer(request), id);
  }

  @Get('attendee-groups')
  async groups(@Req() request: Request) {
    return this.calendar.groups(await this.access.authorizedPrincipal(request));
  }

  @Post('attendee-groups')
  async createGroup(@Req() request: Request, @Body() body: SaveCalendarAttendeeGroupRequest) {
    return this.calendar.saveGroup(await this.writer(request), { ...body, id: undefined });
  }

  @Put('attendee-groups')
  async saveGroup(@Req() request: Request, @Body() body: SaveCalendarAttendeeGroupRequest) {
    return this.calendar.saveGroup(await this.writer(request), body);
  }

  @Put('attendee-groups/:id')
  async updateGroup(@Req() request: Request, @Param('id') id: string, @Body() body: SaveCalendarAttendeeGroupRequest) {
    return this.calendar.saveGroup(await this.writer(request), body, id);
  }

  @Delete('attendee-groups/:id')
  @HttpCode(204)
  async deleteGroup(@Req() request: Request, @Param('id') id: string) {
    await this.calendar.deleteGroup(await this.writer(request), id);
  }

  private async writer(request: Request) {
    const principal = await this.access.authorizedPrincipal(request);
    this.access.requireCsrf(request);
    return principal;
  }
}
