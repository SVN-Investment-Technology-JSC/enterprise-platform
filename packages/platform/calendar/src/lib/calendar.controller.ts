import type {
  RespondCalendarEventRequest,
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
