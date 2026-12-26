import {
  PROJECT_PROPOSAL_ERRORS,
  PROJECT_PROPOSAL_LIMITS,
  type CreateProjectFromProposalRequest,
  type ProjectFromProposalResponse,
  type ProjectProposal,
  type ProjectProposalFormFields,
  type ProjectProposalSettingsResponse,
} from '@enterprise-platform/contracts-workspace';
import {
  Body,
  Catch,
  Controller,
  Get,
  HttpCode,
  HttpException,
  Inject,
  PayloadTooLargeException,
  Post,
  Put,
  Req,
  UploadedFile,
  UseFilters,
  UseInterceptors,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ProjectProposalService } from '../application/project-proposal.service.js';
import type { WorkspaceActor } from '../application/workspace.application.js';
import { WorkspaceError } from '../domain/workspace.error.js';

interface WorkspaceRequest {
  workspaceActor?: WorkspaceActor;
  headers?: Record<string, string | string[] | undefined>;
  cookies?: Record<string, string | undefined>;
}

/** Tệp multer giữ trong bộ nhớ (không ghi đĩa). */
export interface UploadedContractFile {
  readonly originalname: string;
  readonly size: number;
  readonly buffer: Buffer;
}

/** Access token của chính người gọi, chuyển tiếp khi đọc Kinh doanh (cùng cách `WorkspaceController`). */
function accessTokenOf(request: WorkspaceRequest): string | undefined {
  const header = request.headers?.['authorization'];
  const bearer = Array.isArray(header) ? header[0] : header;
  if (bearer?.startsWith('Bearer ')) return bearer.slice(7);
  return request.cookies?.['ep_access'];
}

/**
 * Tên tệp multipart: busboy đọc tên theo latin1 nên tên tiếng Việt UTF-8 bị vỡ chữ. Đọc lại theo UTF-8; không hợp lệ thì
 * giữ nguyên.
 */
export function decodeUploadName(name: string): string {
  const decoded = Buffer.from(name, 'latin1').toString('utf8');
  return decoded.includes('\uFFFD') ? name : decoded;
}

/** Tệp vượt giới hạn của multer: trả câu tiếng Việt và mã máy như mọi lỗi của tính năng. */
@Catch(PayloadTooLargeException)
export class ContractUploadTooLargeFilter implements ExceptionFilter {
  catch(_exception: PayloadTooLargeException, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<{ status(code: number): { json(body: unknown): void } }>();
    response.status(413).json({ statusCode: 413, code: 'CONTRACT_TOO_LARGE', message: PROJECT_PROPOSAL_ERRORS.CONTRACT_TOO_LARGE });
  }
}

/**
 * "Tạo dự án từ hợp đồng". Controller riêng để tính năng mới không đụng `WorkspaceController`; đi qua cùng guard toàn cục
 * của workspace-api (JWT, CSRF cho POST, `workspace.task.write`). Quyền tạo dự án kiểm ở service.
 */
@Controller('v1')
export class ProjectProposalsController {
  constructor(@Inject(ProjectProposalService) private readonly proposals: ProjectProposalService) {}

  /**
   * Bản nháp khung dự án (không ghi gì). Multipart: `file` (DOCX, DOC, PDF có chữ; tối đa 20 MB), `crmContractId`,
   * `crmDocumentId`. Chờ đồng bộ, có thể tới vài phút với hợp đồng dài.
   */
  @Post('project-proposals')
  @HttpCode(200)
  @UseFilters(ContractUploadTooLargeFilter)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: PROJECT_PROPOSAL_LIMITS.maxFileBytes, files: 1, fields: 10 } }))
  propose(
    @Req() request: WorkspaceRequest,
    @UploadedFile() file: UploadedContractFile | undefined,
    @Body() body: ProjectProposalFormFields | undefined,
  ): Promise<ProjectProposal> {
    return this.execute(() =>
      this.proposals.propose(this.actor(request), accessTokenOf(request), {
        ...(file ? { file: { buffer: file.buffer, fileName: decodeUploadName(file.originalname) } } : {}),
        ...(typeof body?.crmContractId === 'string' ? { crmContractId: body.crmContractId } : {}),
        ...(typeof body?.crmDocumentId === 'string' ? { crmDocumentId: body.crmDocumentId } : {}),
      }),
    );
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
