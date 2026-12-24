import type { ReportCenterParams, SaveReportCenterSettingsRequest } from '@enterprise-platform/contracts-workspace';
import { Body, Controller, Get, Header, HttpException, Param, Put, Query, Req, StreamableFile } from '@nestjs/common';
import { ReportCenterService } from '../application/report-center/report-center.service.js';
import type { WorkspaceActor } from '../application/workspace.application.js';
import { WorkspaceError } from '../domain/workspace.error.js';

interface WorkspaceRequest {
  workspaceActor?: WorkspaceActor;
  headers?: Record<string, string | string[] | undefined>;
  cookies?: Record<string, string | undefined>;
}

/** Access token của chính người gọi (header `Authorization: Bearer` hoặc cookie `ep_access`), để đọc module khác dưới danh nghĩa họ. */
function accessTokenOf(request: WorkspaceRequest): string | undefined {
  const header = request.headers?.['authorization'];
  const bearer = Array.isArray(header) ? header[0] : header;
  if (bearer?.startsWith('Bearer ')) return bearer.slice(7);
  return request.cookies?.['ep_access'];
}

/** Chỉ nhận chuỗi; mảng hay đối tượng trong query bị bỏ (tránh `?projectIds[]=` làm hỏng phép tách). */
function paramsOf(query: Record<string, unknown>): ReportCenterParams {
  const text = (name: string): string | undefined => (typeof query[name] === 'string' ? (query[name] as string) : undefined);
  const pick = <K extends keyof ReportCenterParams>(name: K) => {
    const value = text(name);
    return value === undefined ? {} : { [name]: value };
  };
  return {
    ...pick('from'),
    ...pick('to'),
    ...pick('projectId'),
    ...pick('projectIds'),
    ...pick('unitIds'),
    ...pick('userId'),
    ...pick('statuses'),
    ...pick('taskStatuses'),
    ...pick('groups'),
    ...pick('customerIds'),
    ...pick('granularity'),
    ...pick('hide'),
  };
}

/**
 * Trung tâm báo cáo (Dự án & Công việc): thư viện báo cáo dựng sẵn, xem và xuất Excel / PDF / CSV. Hợp đồng ở
 * `contracts-workspace/report-center.ts`. Controller riêng để không đụng `WorkspaceController`.
 */
@Controller('v1/report-center')
export class ReportCenterController {
  constructor(private readonly center: ReportCenterService) {}

  /** Báo cáo người gọi được dùng (theo vai trò và cài đặt của tenant). */
  @Get('catalog')
  catalog(@Req() request: WorkspaceRequest) {
    return this.execute(() => this.center.catalog(this.actor(request)));
  }

  /** Đặt TRƯỚC `reports/:key` để không bị nuốt. */
  @Get('settings')
  settings(@Req() request: WorkspaceRequest) {
    return this.execute(() => this.center.settings(this.actor(request)));
  }

  @Put('settings')
  saveSettings(@Req() request: WorkspaceRequest, @Body() body: SaveReportCenterSettingsRequest) {
    return this.execute(() => this.center.saveSettings(this.actor(request), body ?? ({} as SaveReportCenterSettingsRequest)));
  }

  /** Xem báo cáo trên màn hình / ứng dụng: trả tài liệu dạng khối. */
  @Get('reports/:key')
  @Header('Cache-Control', 'no-store')
  run(@Req() request: WorkspaceRequest, @Param('key') key: string, @Query() query: Record<string, unknown>) {
    return this.execute(() => this.center.run(this.actor(request), key, paramsOf(query), accessTokenOf(request)));
  }

  /** Xuất tệp (`format=xlsx|pdf|docx|csv`), cùng tham số với xem; trả nhị phân kèm `Content-Disposition: attachment`. */
  @Get('reports/:key/export')
  @Header('Cache-Control', 'no-store')
  async export(@Req() request: WorkspaceRequest, @Param('key') key: string, @Query() query: Record<string, unknown>) {
    const file = await this.execute(() =>
      this.center.export(this.actor(request), key, paramsOf(query), typeof query['format'] === 'string' ? (query['format'] as string) : '', accessTokenOf(request)),
    );
    return new StreamableFile(file.body, {
      type: file.contentType,
      disposition: `attachment; filename="${file.fileName}"`,
      length: file.body.length,
    });
  }

  private actor(request: WorkspaceRequest): WorkspaceActor {
    if (!request.workspaceActor) {
      throw new HttpException({ statusCode: 401, code: 'UNAUTHENTICATED', message: 'Thiếu trusted workspace context.' }, 401);
    }
    return request.workspaceActor;
  }

  private async execute<TValue>(operation: () => Promise<TValue>): Promise<TValue> {
    try {
      return await operation();
    } catch (error) {
      if ((error as { code?: string } | null)?.code === '22P02') {
        throw new HttpException({ statusCode: 404, code: 'NOT_FOUND', message: 'Không tìm thấy mục được yêu cầu.' }, 404);
      }
      if (!(error instanceof WorkspaceError)) throw error;
      throw new HttpException({ statusCode: error.statusCode, code: error.code, message: error.message }, error.statusCode);
    }
  }
}
