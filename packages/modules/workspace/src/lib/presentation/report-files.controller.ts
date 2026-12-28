import { Controller, Get, Header, Param, Query, Req } from '@nestjs/common';
import { ReportFileService } from '../application/report-center/report-file.service.js';
import { actorOf, execute, fileResponse, type WorkspaceRequest } from './report-http.js';

const STANDARD_PARAMS = ['from', 'to', 'projectIds', 'groups', 'tagIds', 'userId', 'hide'] as const;
const CUSTOM_PARAMS = ['from', 'to', 'projectIds', 'groups', 'statuses', 'latest', 'projectFrom', 'projectTo', 'userId', 'hide'] as const;

/** Chỉ nhận tham số đã khai và là chuỗi; mảng hay đối tượng trong query bị bỏ. */
function pick<K extends string>(query: Record<string, unknown>, names: readonly K[]): Partial<Record<K, string>> {
  return Object.fromEntries(names.flatMap((name) => (typeof query[name] === 'string' ? [[name, query[name]]] : []))) as Partial<Record<K, string>>;
}

const formatOf = (query: Record<string, unknown>): string => (typeof query['format'] === 'string' ? query['format'] : '');

/**
 * Xuất tệp (`format=xlsx|pdf|docx|csv`) của báo cáo chuẩn và báo cáo riêng theo tenant. Tham số lọc giống `GET v1/reports` và
 * `GET v1/custom-reports/:key`, thêm `hide` là các phần, trường không đưa vào tệp.
 */
@Controller('v1/report-files')
export class ReportFilesController {
  constructor(private readonly files: ReportFileService) {}

  @Get('standard/sections')
  @Header('Cache-Control', 'no-store')
  sections(@Req() request: WorkspaceRequest, @Query() query: Record<string, unknown>) {
    return execute(() => this.files.standardSections(actorOf(request), pick(query, STANDARD_PARAMS)));
  }

  @Get('standard/export')
  @Header('Cache-Control', 'no-store')
  async standard(@Req() request: WorkspaceRequest, @Query() query: Record<string, unknown>) {
    return fileResponse(await execute(() => this.files.exportStandard(actorOf(request), pick(query, STANDARD_PARAMS), formatOf(query))));
  }

  @Get('custom/:key/export')
  @Header('Cache-Control', 'no-store')
  async custom(@Req() request: WorkspaceRequest, @Param('key') key: string, @Query() query: Record<string, unknown>) {
    return fileResponse(await execute(() => this.files.exportCustom(actorOf(request), key, pick(query, CUSTOM_PARAMS), formatOf(query))));
  }
}
