import type {
  CreateProjectFromProposalRequest,
  ProjectFromProposalResponse,
  ProjectProposal,
  ProjectProposalInput,
  ProjectProposalRequest,
  ProjectProposalSettingsResponse,
} from '@enterprise-platform/contracts-workspace';
import { Body, Controller, Get, HttpCode, HttpException, Inject, Post, Put, Query, Req } from '@nestjs/common';
import { ProjectProposalService } from '../application/project-proposal.service.js';
import type { WorkspaceActor } from '../application/workspace.application.js';
import { WorkspaceError } from '../domain/workspace.error.js';

interface WorkspaceRequest {
  workspaceActor?: WorkspaceActor;
  headers?: Record<string, string | string[] | undefined>;
  cookies?: Record<string, string | undefined>;
}

/** Access token của chính người gọi, chuyển tiếp khi đọc Kinh doanh (cùng cách `WorkspaceController`). */
function accessTokenOf(request: WorkspaceRequest): string | undefined {
  const header = request.headers?.['authorization'];
  const bearer = Array.isArray(header) ? header[0] : header;
  if (bearer?.startsWith('Bearer ')) return bearer.slice(7);
  return request.cookies?.['ep_access'];
}

/**
 * "Tạo dự án từ hợp đồng". Controller riêng để tính năng mới không đụng `WorkspaceController`; đi qua cùng guard toàn cục
 * của workspace-api (JWT, CSRF cho POST, `workspace.task.write`). Quyền tạo dự án kiểm ở service.
 */
@Controller('v1')
export class ProjectProposalsController {
  constructor(@Inject(ProjectProposalService) private readonly proposals: ProjectProposalService) {}

  /** Điều gửi kèm khi nhờ Trợ lý đọc hợp đồng (`POST /api/assistant/v1/outlines/workspace.project.outline`). */
  @Get('project-proposals/input')
  outlineInput(@Req() request: WorkspaceRequest, @Query('crmContractId') crmContractId?: string): Promise<ProjectProposalInput> {
    return this.execute(() =>
      this.proposals.outlineInput(this.actor(request), accessTokenOf(request), typeof crmContractId === 'string' ? crmContractId : undefined),
    );
  }

  /** Bản nháp khung dự án từ kết quả Trợ lý đọc; không ghi gì. */
  @Post('project-proposals')
  @HttpCode(200)
  propose(@Req() request: WorkspaceRequest, @Body() body: ProjectProposalRequest): Promise<ProjectProposal> {
    return this.execute(() => this.proposals.propose(this.actor(request), accessTokenOf(request), body));
  }

  /** Cài đặt "Tạo dự án từ hợp đồng": ai dùng Workspace cũng đọc được; `canEdit` cho biết có sửa được không. */
  @Get('project-proposal-settings')
  settings(@Req() request: WorkspaceRequest): Promise<ProjectProposalSettingsResponse> {
    return this.execute(() => this.proposals.getSettings(this.actor(request)));
  }

  /** Thay cả cài đặt (quản trị Workspace hoặc quản trị tenant; kiểm ở service). */
  @Put('project-proposal-settings')
  saveSettings(@Req() request: WorkspaceRequest, @Body() body: unknown): Promise<ProjectProposalSettingsResponse> {
    return this.execute(() => this.proposals.saveSettings(this.actor(request), body));
  }

  /** Tạo dự án từ bản nháp người dùng đã xem và sửa. */
  @Post('projects/from-proposal')
  @HttpCode(201)
  createFromProposal(
    @Req() request: WorkspaceRequest,
    @Body() body: CreateProjectFromProposalRequest,
  ): Promise<ProjectFromProposalResponse> {
    return this.execute(() =>
      this.proposals.createFromProposal(this.actor(request), accessTokenOf(request), body ?? ({} as CreateProjectFromProposalRequest)),
    );
  }

  private actor(request: WorkspaceRequest): WorkspaceActor {
    if (!request.workspaceActor) {
      throw new HttpException({ statusCode: 401, code: 'UNAUTHENTICATED', message: 'Thiếu trusted workspace context.' }, 401);
    }
    return request.workspaceActor;
  }

  /** Đổi lỗi nghiệp vụ thành phản hồi HTTP `{ statusCode, code, message }`; id sai định dạng UUID coi là không tìm thấy. */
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
