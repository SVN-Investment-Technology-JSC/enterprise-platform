import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import type {
  AddDependencyRequest,
  AutoProjectUnitsPreviewRequest,
  ChangeWorkItemStatusRequest,
  CompleteUploadRequest,
  CreateCostEntryRequest,
  CreateDocumentRequest,
  CreateEventRequest,
  CreateExternalReferenceRequest,
  ChangeWorkItemProcedureRequest,
  RequestWorkItemProcedureRequest,
  CreateFolderRequest,
  UpdateFolderRequest,
  AddFolderRefRequest,
  ChangeStandaloneTaskStatusRequest,
  CreateStandaloneTaskRequest,
  ReverseStandaloneTaskRequest,
  UpdateStandaloneTaskRequest,
  CreateCustomerRequest,
  UpdateCustomerRequest,
  LinkCrmCustomerRequest,
  CreateContractRequest,
  UpdateContractRequest,
  EnsureFolderPathRequest,
  CloneProjectRequest,
  CloneWorkItemRequest,
  CreateProjectRequest,
  DeleteProjectRequest,
  CreateSavedFilterRequest,
  CreateTagRequest,
  CreateVersionRequest,
  CreateWorkItemRequest,
  LinkDocumentRequest,
  MoveWorkItemRequest,
  ReportWorkItemProgressRequest,
  ReverseWorkItemRequest,
  ReverseProjectRequestRequest,
  RespondToEventRequest,
  SaveProjectArchiveSettingsRequest,
  SaveProjectCodeRuleRequest,
  SaveCustomReportSettingsRequest,
  SaveWorkspaceLabelSettingsRequest,
  SaveProjectGroupRequest,
  SaveProjectRoleRequest,
  ReactChatMessageRequest,
  ReplyChatMessageRequest,
  SendChatMessageRequest,
  SetProjectMembersRequest,
  UpdateChatInboxPrefsRequest,
  UpdateChatMessageRequest,
  UpdateDocumentAudienceRequest,
  UpdateEventRequest,
  UpdateProjectFinanceRequest,
  UpdateProjectRequest,
  UpdateTagRequest,
  UpdateWorkItemCostRequest,
  UpdateWorkdayRulesRequest,
  UpdateWorkItemRequest,
} from '@enterprise-platform/contracts-workspace';
import { OfficePreviewError } from '@enterprise-platform/adapter-storage';
import { CHAT_FEED_PAGE_SIZE } from '@enterprise-platform/contracts-workspace';
import { WorkspaceApplication, type WorkspaceActor } from '../application/workspace.application.js';
import { cloneProject, cloneWorkItem } from '../application/project-clone.js';
import { createProjectWithInitialTasks } from '../application/project-initial-tasks.js';
import { ProjectService } from '../application/project.service.js';
import { ProjectCodeService } from '../application/project-code.service.js';
import { ProjectDeletionService } from '../application/project-deletion.service.js';
import { WorkspaceLabelService } from '../application/workspace-label.service.js';
import { ProjectGroupService } from '../application/project-group.service.js';
import { ProjectRoleService } from '../application/project-role.service.js';
import { WorkItemService } from '../application/work-item.service.js';
import { WorkItemDeletionService } from '../application/work-item-deletion.service.js';
import { CalendarService } from '../application/calendar.service.js';
import { CatalogService } from '../application/catalog.service.js';
import { ChatService } from '../application/chat.service.js';
import { ContractService } from '../application/contract.service.js';
import { CustomerService } from '../application/customer.service.js';
import { CrmCustomerLinkService } from '../application/crm-customer-link.service.js';
import { DirectoryService } from '../application/directory.service.js';
import { DocumentService } from '../application/document.service.js';
import { ExternalReferenceService } from '../application/external-reference.service.js';
import { FinanceService } from '../application/finance.service.js';
import { FleetTransportService } from '../application/fleet-transport.service.js';
import { ProjectRequestService } from '../application/project-request.service.js';
import { WorkdayRuleService } from '../application/workday-rule.service.js';
import { InternalLookupService } from '../application/internal-lookup.service.js';
import { MyWorkService } from '../application/my-work.service.js';
import { CustomReportService } from '../application/custom-report.service.js';
import { ReportService } from '../application/report.service.js';
import { StandaloneTaskService } from '../application/standalone-task.service.js';
import { WorkspaceError } from '../domain/workspace.error.js';

/**
 * Guard gắn danh tính đã xác minh vào chính đối tượng request, dưới tên
 * `workspaceActor` — cùng quy ước `request.<moduleKey>Actor` mà Inventory,
 * Maintenance và Procedure đang dùng.
 */
interface WorkspaceRequest {
  workspaceActor?: WorkspaceActor;
  headers?: Record<string, string | string[] | undefined>;
  cookies?: Record<string, string | undefined>;
}

/**
 * Access token của chính người gọi, để chuyển tiếp khi đọc module khác.
 *
 * Đọc đúng hai nguồn mà guard chấp nhận — header `Authorization: Bearer` hoặc
 * cookie `ep_access` — và không làm gì khác với nó. Guard đã xác minh token
 * trước khi request tới được đây.
 */
function accessTokenOf(request: WorkspaceRequest): string | undefined {
  const header = request.headers?.['authorization'];
  const bearer = Array.isArray(header) ? header[0] : header;
  if (bearer?.startsWith('Bearer ')) return bearer.slice(7);
  return request.cookies?.['ep_access'];
}

/**
 * Tiền tố `api/workspace` được đặt bằng `setGlobalPrefix` trong main.ts, nên
 * controller chỉ khai báo phần phiên bản.
 *
 * Controller cố ý mỏng: không có logic nghiệp vụ nào ở đây, chỉ đọc tham số,
 * gọi service và đổi lỗi nghiệp vụ thành HTTP.
 */
@Controller('v1')
export class WorkspaceController {
  constructor(
    private readonly app: WorkspaceApplication,
    private readonly projects: ProjectService,
    private readonly workItems: WorkItemService,
    private readonly calendar: CalendarService,
    private readonly chat: ChatService,
    private readonly documents: DocumentService,
    private readonly myWorkService: MyWorkService,
    private readonly reportService: ReportService,
    private readonly customReports: CustomReportService,
    private readonly externalRefs: ExternalReferenceService,
    private readonly finance: FinanceService,
    private readonly directory: DirectoryService,
    private readonly internalLookup: InternalLookupService,
    private readonly catalog: CatalogService,
    private readonly projectRequests: ProjectRequestService,
    private readonly workdayRules: WorkdayRuleService,
    private readonly projectRoles: ProjectRoleService,
    private readonly projectGroups: ProjectGroupService,
    private readonly projectCodes: ProjectCodeService,
    private readonly labels: WorkspaceLabelService,
    private readonly workItemDeletion: WorkItemDeletionService,
    private readonly fleetTransport: FleetTransportService,
    private readonly standaloneTasks: StandaloneTaskService,
    private readonly customers: CustomerService,
    private readonly contracts: ContractService,
    private readonly crmCustomers: CrmCustomerLinkService,
    private readonly projectDeletion: ProjectDeletionService,
  ) {}

  /**
   * Xe và tài xế còn trống (kèm khoảng bận) trong một khung giờ, để form công việc và lịch họp không cho chọn
   * trùng. Dữ liệu do HRM trả lời; `excludeSource*` bỏ qua lịch của chính nguồn đang sửa.
   */
  @Get('fleet/availability')
  fleetAvailability(
    @Req() request: WorkspaceRequest,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('excludeSourceType') excludeSourceType?: string,
    @Query('excludeSourceId') excludeSourceId?: string,
  ) {
    return this.execute(async () => ({
      data: await this.fleetTransport.availability(this.actor(request), {
        from,
        to,
        excludeSourceType,
        excludeSourceId,
      }),
    }));
  }

  /** Phương tiện hiện có của một công việc hoặc lịch họp (`null` nếu chưa chọn). */
  @Get('fleet/transports/:sourceType/:sourceId')
  fleetTransportOf(
    @Req() request: WorkspaceRequest,
    @Param('sourceType') sourceType: string,
    @Param('sourceId') sourceId: string,
  ) {
    return this.execute(async () => ({
      data: await this.fleetTransport.find(this.actor(request), sourceType, sourceId),
    }));
  }

  /** Trạng thái cài đặt module cho tenant đang đăng nhập. */
  @Get('status')
  status(@Req() request: WorkspaceRequest) {
    return this.execute(() => this.app.status(this.actor(request)));
  }

  /* ---------------------------------------------------------------- Dự án */

  @Get('projects')
  listProjects(
    @Req() request: WorkspaceRequest,
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('projectType') projectType?: string,
    @Query('archived') archived?: string,
  ) {
    return this.execute(() =>
      this.finance.listWithContractValue(this.actor(request), {
        search,
        status,
        projectType,
        archived,
        page,
        pageSize,
      }),
    );
  }

  /** Cài đặt đóng hồ sơ (Cài đặt > Đóng hồ sơ dự án): tự đóng khi mọi công việc đã xong. */
  @Get('project-archive-settings')
  projectArchiveSettings(@Req() request: WorkspaceRequest) {
    return this.execute(() => this.projects.archiveSettings(this.actor(request)));
  }

  @Put('project-archive-settings')
  saveProjectArchiveSettings(
    @Req() request: WorkspaceRequest,
    @Body() body: SaveProjectArchiveSettingsRequest,
  ) {
    return this.execute(() => this.projects.saveArchiveSettings(this.actor(request), body));
  }

  /** Xem trước người sẽ được tự thêm theo cấu hình đang soạn (chưa lưu). Chỉ đọc; quản trị mới gọi được. */
  @Post('project-auto-units/preview')
  @HttpCode(200)
  previewProjectAutoUnits(@Req() request: WorkspaceRequest, @Body() body: AutoProjectUnitsPreviewRequest) {
    return this.execute(() => this.projects.previewAutoUnits(this.actor(request), body));
  }

  /** Đóng hồ sơ thủ công: vào Lưu trữ, giữ nguyên trạng thái. */
  @Post('projects/:id/archive')
  archiveProject(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.projects.archive(this.actor(request), id));
  }

  /** Mở lưu trữ: dự án về danh sách đang làm; dự án đã Hoàn thành thì về "Đang chạy". */
  @Post('projects/:id/unarchive')
  @HttpCode(200)
  unarchiveProject(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.projects.unarchive(this.actor(request), id));
  }

  /** Nhóm dự án trong danh mục, kèm số dự án — để lọc và chọn khi nhập. */
  @Get('project-types')
  listProjectTypes(@Req() request: WorkspaceRequest) {
    return this.execute(async () => ({ items: await this.projects.types(this.actor(request)) }));
  }

  /* ------------------------------------------------------ Nhãn & mẫu lọc */

  @Get('tags')
  listTags(@Req() request: WorkspaceRequest) {
    return this.execute(async () => ({ items: await this.catalog.tags(this.actor(request)) }));
  }

  @Post('tags')
  @HttpCode(201)
  createTag(@Req() request: WorkspaceRequest, @Body() body: CreateTagRequest) {
    return this.execute(() =>
      this.catalog.createTag(this.actor(request), body ?? ({} as CreateTagRequest)),
    );
  }

  @Delete('tags/:id')
  @HttpCode(204)
  removeTag(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.catalog.removeTag(this.actor(request), id));
  }

  @Patch('tags/:id')
  updateTag(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: UpdateTagRequest,
  ) {
    return this.execute(() => this.catalog.updateTag(this.actor(request), id, body ?? {}));
  }

  @Get('saved-filters')
  listSavedFilters(
    @Req() request: WorkspaceRequest,
    @Query('view') view?: string,
    @Query('projectId') projectId?: string,
  ) {
    return this.execute(async () => ({
      items: await this.catalog.savedFilters(this.actor(request), { view, projectId }),
    }));
  }

  @Post('saved-filters')
  @HttpCode(201)
  createSavedFilter(@Req() request: WorkspaceRequest, @Body() body: CreateSavedFilterRequest) {
    return this.execute(() =>
      this.catalog.createSavedFilter(
        this.actor(request),
        body ?? ({} as CreateSavedFilterRequest),
      ),
    );
  }

  @Delete('saved-filters/:id')
  @HttpCode(204)
  removeSavedFilter(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.catalog.removeSavedFilter(this.actor(request), id));
  }

  @Post('projects')
  @HttpCode(201)
  createProject(@Req() request: WorkspaceRequest, @Body() body: CreateProjectRequest) {
    return this.execute(() =>
      createProjectWithInitialTasks(this.projects, this.workItems, this.actor(request), body ?? ({} as CreateProjectRequest)),
    );
  }

  /** Nhân bản dự án (kể cả đã lưu trữ): thông tin chung, cây công việc và thành viên; xem `CloneProjectRequest`. */
  @Post('projects/:id/clone')
  @HttpCode(201)
  cloneProject(@Req() request: WorkspaceRequest, @Param('id') id: string, @Body() body: CloneProjectRequest) {
    return this.execute(() =>
      cloneProject(this.projects, this.workItems, this.actor(request), id, body ?? ({} as CloneProjectRequest)),
    );
  }

  /**
   * Thùng rác dự án (chỉ quản trị): dự án đã xoá mềm, mới xoá trước. Khai báo TRƯỚC `projects/:id` để không bị
   * hiểu `trash` là một id.
   */
  @Get('projects/trash')
  listDeletedProjects(
    @Req() request: WorkspaceRequest,
    @Query('search') search?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.execute(() =>
      this.projectDeletion.listDeleted(this.actor(request), { search, page, pageSize }),
    );
  }

  /**
   * Chi tiết dự án. Trường `finance` chỉ có mặt khi người gọi được xem; với
   * `member` và `viewer` nó vắng hẳn khỏi payload.
   */
  @Get('projects/:id')
  getProject(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.finance.detailWithFinance(this.actor(request), id));
  }

  @Patch('projects/:id')
  updateProject(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: UpdateProjectRequest,
  ) {
    return this.execute(() => this.projects.update(this.actor(request), id, body ?? {}));
  }

  /** Huỷ dự án. Chuyển `status = cancelled`, không xoá dòng. */
  @Delete('projects/:id')
  cancelProject(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.projects.cancel(this.actor(request), id));
  }

  /** Điều kiện xoá dự án đã huỷ: lý do chặn, cảnh báo và hậu quả (số việc, thành viên, tài liệu sẽ ẩn). */
  @Get('projects/:id/delete-check')
  projectDeleteCheck(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() =>
      this.projectDeletion.check(this.actor(request), id, accessTokenOf(request)),
    );
  }

  /** Xoá mềm dự án ĐÃ HUỶ: cần `reason` và `confirmCode` (gõ lại mã dự án). Dữ liệu không mất, khôi phục được. */
  @Post('projects/:id/delete')
  @HttpCode(200)
  deleteProject(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: DeleteProjectRequest,
  ) {
    return this.execute(() =>
      this.projectDeletion.delete(this.actor(request), id, body ?? { reason: '', confirmCode: '' }, accessTokenOf(request)),
    );
  }

  /** Khôi phục dự án đã xoá mềm (quản trị). Dự án trở lại trạng thái "đã huỷ". */
  @Post('projects/:id/restore')
  @HttpCode(200)
  restoreProject(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.projectDeletion.restore(this.actor(request), id));
  }

  @Get('projects/:id/members')
  listMembers(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(async () => ({
      items: await this.projects.members(this.actor(request), id),
    }));
  }

  @Put('projects/:id/members')
  setMembers(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: SetProjectMembersRequest,
  ) {
    return this.execute(async () => ({
      items: await this.projects.setMembers(this.actor(request), id, body ?? { members: [] }),
    }));
  }

  @Get('projects/:id/work-items')
  projectTree(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.workItems.tree(this.actor(request), id));
  }

  /** Nhật ký hoạt động của cả dự án; nuôi tab Hoạt động. */
  @Get('projects/:id/activity')
  projectActivity(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(async () => ({
      items: await this.workItems.projectHistory(this.actor(request), id),
    }));
  }

  @Get('projects/:id/dependencies')
  projectDependencies(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(async () => ({
      items: await this.workItems.projectDependencies(this.actor(request), id),
    }));
  }

  /* ----------------------------------------------------------- Công việc */

  /** Tên công việc đã dùng, gợi ý khi gõ tên công việc mới. */
  @Get('work-item-titles')
  recentWorkItemTitles(@Req() request: WorkspaceRequest) {
    return this.execute(async () => ({
      items: await this.workItems.recentTitles(this.actor(request)),
    }));
  }

  /** Công việc của một dự án, tìm dự án theo tên hoặc mã; `state`: `open`, `overdue`, `blocked`. */
  @Get('work-items')
  searchWorkItems(
    @Req() request: WorkspaceRequest,
    @Query('project') project?: string,
    @Query('state') state?: string,
  ) {
    return this.execute(async () => {
      const actor = this.actor(request);
      const [items, directory] = await Promise.all([
        this.workItems.search(actor, { project, state }),
        this.directory.list(actor),
      ]);
      const people = [...directory.people, ...(directory.formerPeople ?? [])];
      const names = new Map(people.map((person) => [person.userId, person.displayName]));
      return { items: items.map((item) => ({ ...item, assigneeName: names.get(item.assigneeUserId ?? '') })) };
    });
  }

  @Post('work-items')
  @HttpCode(201)
  createWorkItem(@Req() request: WorkspaceRequest, @Body() body: CreateWorkItemRequest) {
    return this.execute(() =>
      this.workItems.create(this.actor(request), body ?? ({} as CreateWorkItemRequest)),
    );
  }

  /** Nhân bản công việc (kèm việc con) ngay dưới cùng cha; xem `CloneWorkItemRequest`. */
  @Post('work-items/:id/clone')
  @HttpCode(201)
  cloneWorkItem(@Req() request: WorkspaceRequest, @Param('id') id: string, @Body() body: CloneWorkItemRequest) {
    return this.execute(() =>
      cloneWorkItem(this.workItems, this.actor(request), id, body ?? ({} as CloneWorkItemRequest)),
    );
  }

  @Get('work-items/:id')
  getWorkItem(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.workItems.detail(this.actor(request), id));
  }

  /** Các bước hồ sơ Quy trình gắn với công việc; quyền xem như `GET work-items/:id`. */
  @Get('work-items/:id/procedure-steps')
  workItemProcedureSteps(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.workItems.procedureSteps(this.actor(request), id));
  }

  @Patch('work-items/:id')
  updateWorkItem(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: UpdateWorkItemRequest,
  ) {
    return this.execute(() => this.workItems.update(this.actor(request), id, body ?? {}));
  }

  /** Huỷ hiệu lực công việc đã hoàn thành — chủ nhiệm dự án hoặc quản trị. */
  @Post('work-items/:id/reverse')
  @HttpCode(200)
  reverseWorkItem(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: ReverseWorkItemRequest,
  ) {
    return this.execute(() =>
      this.workItems.reverse(this.actor(request), id, body ?? ({} as ReverseWorkItemRequest)),
    );
  }

  @Patch('work-items/:id/status')
  changeWorkItemStatus(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: ChangeWorkItemStatusRequest,
  ) {
    return this.execute(() =>
      this.workItems.changeStatus(
        this.actor(request),
        id,
        body ?? ({} as ChangeWorkItemStatusRequest),
      ),
    );
  }

  /** Báo cáo tiến độ công việc: ghi lịch sử, đưa tiến độ và trạng thái về khớp con số báo. */
  @Post('work-items/:id/progress-reports')
  reportWorkItemProgress(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: ReportWorkItemProgressRequest,
  ) {
    return this.execute(() =>
      this.workItems.reportProgress(this.actor(request), id, body ?? ({} as ReportWorkItemProgressRequest)),
    );
  }

  @Get('work-items/:id/progress-reports')
  listWorkItemProgressReports(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(async () => ({ items: await this.workItems.progressReports(this.actor(request), id) }));
  }

  /** Đầu việc của công việc tính tiến độ theo đầu việc. */
  @Get('work-items/:id/checklist')
  listWorkItemChecklist(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(async () => ({ items: await this.workItems.checklist(this.actor(request), id) }));
  }

  @Post('work-items/:id/checklist')
  addWorkItemChecklist(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: { titles?: readonly string[] },
  ) {
    return this.execute(async () => ({
      items: await this.workItems.addChecklistItems(this.actor(request), id, body?.titles ?? []),
    }));
  }

  @Patch('work-items/:id/checklist/:itemId')
  updateWorkItemChecklist(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Param('itemId') itemId: string,
    @Body() body: { title?: string; done?: boolean },
  ) {
    return this.execute(async () => ({
      items: await this.workItems.updateChecklistItem(this.actor(request), id, itemId, body ?? {}),
    }));
  }

  @Delete('work-items/:id/checklist/:itemId')
  removeWorkItemChecklist(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Param('itemId') itemId: string,
  ) {
    return this.execute(async () => ({
      items: await this.workItems.removeChecklistItem(this.actor(request), id, itemId),
    }));
  }

  @Post('work-items/:id/move')
  moveWorkItem(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: MoveWorkItemRequest,
  ) {
    return this.execute(() => this.workItems.move(this.actor(request), id, body ?? {}));
  }

  /**
   * Xoá hẳn công việc (và cả nhánh con) — chỉ chủ nhiệm dự án. Khác với "Huỷ"
   * (đổi trạng thái `cancelled`, mở lại được) ở `PATCH .../status`.
   */
  @Delete('work-items/:id')
  @HttpCode(204)
  deleteWorkItem(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.workItemDeletion.delete(this.actor(request), id));
  }

  @Get('work-items/:id/history')
  workItemHistory(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(async () => ({
      items: await this.workItems.history(this.actor(request), id),
    }));
  }

  /* ------------------------------------------------------------ Phụ thuộc */

  @Get('work-items/:id/dependencies')
  listDependencies(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(async () => ({
      items: await this.workItems.dependencies(this.actor(request), id),
    }));
  }

  @Post('work-items/:id/dependencies')
  @HttpCode(201)
  addDependency(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: AddDependencyRequest,
  ) {
    return this.execute(() =>
      this.workItems.addDependency(
        this.actor(request),
        id,
        body ?? ({} as AddDependencyRequest),
      ),
    );
  }

  @Delete('work-items/:id/dependencies/:dependencyId')
  @HttpCode(204)
  removeDependency(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Param('dependencyId') dependencyId: string,
  ) {
    return this.execute(() =>
      this.workItems.removeDependency(this.actor(request), id, dependencyId),
    );
  }

  /* --------------------------------------------------------- Lịch biểu */

  /**
   * Lịch trong một khoảng, đã khai triển chuỗi lặp.
   *
   * Không truyền `projectId` thì chỉ trả lịch của chính người gọi.
   */
  @Get('calendar')
  calendarRange(
    @Req() request: WorkspaceRequest,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('projectId') projectId?: string,
  ) {
    return this.execute(() =>
      this.calendar.range(this.actor(request), { from, to, projectId }),
    );
  }

  @Get('calendar/events/:id')
  getEvent(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.calendar.detail(this.actor(request), id));
  }

  @Post('calendar/events')
  @HttpCode(201)
  createEvent(@Req() request: WorkspaceRequest, @Body() body: CreateEventRequest) {
    return this.execute(() =>
      this.calendar.create(this.actor(request), body ?? ({} as CreateEventRequest)),
    );
  }

  @Patch('calendar/events/:id')
  updateEvent(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: UpdateEventRequest,
  ) {
    return this.execute(() => this.calendar.update(this.actor(request), id, body ?? {}));
  }

  /** `scope=single` cần thêm `occurrenceDate`; mặc định huỷ cả sự kiện. */
  @Delete('calendar/events/:id')
  cancelEvent(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Query('scope') scope?: string,
    @Query('occurrenceDate') occurrenceDate?: string,
  ) {
    return this.execute(() =>
      this.calendar.cancel(
        this.actor(request),
        id,
        scope === 'single' || scope === 'following' ? scope : 'all',
        occurrenceDate,
      ),
    );
  }

  @Post('calendar/events/:id/respond')
  respondToEvent(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: RespondToEventRequest,
  ) {
    return this.execute(() =>
      this.calendar.respond(this.actor(request), id, String(body?.responseStatus ?? '')),
    );
  }


  /* ----------------------------------------------------------- Tài liệu */

  @Get('folders')
  listFolders(@Req() request: WorkspaceRequest, @Query('projectId') projectId?: string) {
    return this.execute(async () => ({
      items: await this.documents.folders(this.actor(request), projectId),
    }));
  }

  /**
   * Cây thư mục nạp theo cấp. Không tham số: gốc (kho đơn vị rồi nhóm theo dự án). `parentId`: con của một thư mục.
   * `projectId`: thư mục cấp dự án của một dự án. `offset`/`limit` (mặc định 100, tối đa 200), `search` lọc theo tên.
   */
  @Get('folders/tree')
  folderTree(
    @Req() request: WorkspaceRequest,
    @Query('parentId') parentId?: string,
    @Query('projectId') projectId?: string,
    @Query('search') search?: string,
    @Query('offset') offset?: string,
    @Query('limit') limit?: string,
  ) {
    return this.execute(() =>
      this.documents.folderTree(this.actor(request), { parentId, projectId, search, offset, limit }),
    );
  }

  /** Tìm thư mục theo tên kèm đường dẫn (ô lọc của cây, hộp chọn thư mục). */
  @Get('folders/search')
  searchFolders(
    @Req() request: WorkspaceRequest,
    @Query('search') search?: string,
    @Query('projectId') projectId?: string,
    @Query('sharedOnly') sharedOnly?: string,
    @Query('maxDepth') maxDepth?: string,
    @Query('excludeBranchOf') excludeBranchOf?: string,
    @Query('limit') limit?: string,
  ) {
    return this.execute(async () => ({
      items: await this.documents.searchFolders(this.actor(request), {
        search,
        projectId,
        sharedOnly,
        maxDepth,
        excludeBranchOf,
        limit,
      }),
    }));
  }

  @Post('folders')
  @HttpCode(201)
  createFolder(@Req() request: WorkspaceRequest, @Body() body: CreateFolderRequest) {
    return this.execute(() =>
      this.documents.createFolder(this.actor(request), body ?? ({} as CreateFolderRequest)),
    );
  }

  /**
   * Dọn sẵn đường dẫn `<gốc>/<dự án>/<công việc>` và trả về thư mục lá.
   *
   * Gọi ngay trước khi tạo tài liệu: giao diện chỉ cần hỏi người dùng thư mục
   * gốc, phần phân loại theo dự án và công việc do server lo cho nhất quán
   * giữa mọi lối tải lên (tab Tài liệu, khung trao đổi).
   */
  @Post('folders/ensure-path')
  @HttpCode(200)
  ensureFolderPath(
    @Req() request: WorkspaceRequest,
    @Body() body: EnsureFolderPathRequest,
  ) {
    return this.execute(() =>
      this.documents.ensurePath(
        this.actor(request),
        body ?? ({} as EnsureFolderPathRequest),
      ),
    );
  }

  /** Đổi tên hoặc chuyển thư mục; thư mục dự án do thành viên dự án quản lý. */
  @Patch('folders/:id')
  updateFolder(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: UpdateFolderRequest,
  ) {
    return this.execute(() =>
      this.documents.updateFolder(this.actor(request), id, body ?? ({} as UpdateFolderRequest)),
    );
  }

  /**
   * Gỡ thư mục rỗng khỏi cây. Thư mục dự án: thành viên dự án; kho cấp đơn vị:
   * cần quyền xoá, mặc định chỉ quản trị tenant.
   */
  @Delete('folders/:id')
  @HttpCode(204)
  removeFolder(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.documents.removeFolder(this.actor(request), id));
  }

  @Get('documents')
  listDocuments(
    @Req() request: WorkspaceRequest,
    @Query('projectId') projectId?: string,
    @Query('folderId') folderId?: string,
    @Query('status') status?: string,
    @Query('audience') audience?: string,
    @Query('search') search?: string,
    @Query('linkedType') linkedType?: string,
    @Query('linkedId') linkedId?: string,
    @Query('kind') kind?: string,
    @Query('mine') mine?: string,
    @Query('sort') sort?: string,
    @Query('dir') dir?: string,
    @Query('offset') offset?: string,
    @Query('limit') limit?: string,
  ) {
    return this.execute(async () => {
      const query = {
        projectId,
        folderId,
        status,
        audience,
        search,
        linkedType,
        linkedId,
        kind,
        mine,
        sort,
        dir,
        offset,
        limit,
      };
      // Có `limit`: một trang kèm `total`. Không có: toàn bộ danh sách trong phạm vi (tab Tài liệu của dự án/công việc).
      if (limit !== undefined && limit !== '') return this.documents.listPaged(this.actor(request), query);
      const items = await this.documents.list(this.actor(request), query);
      return { items, total: items.length };
    });
  }

  /**
   * Một trang của vị trí đang mở trong màn Tài liệu: `parentId` (thư mục) hoặc `projectId` (nhóm dự án) hoặc gốc; có
   * `search`/`kind`/`mine`/`audience`/`linkedType`+`linkedId` thì chuyển sang danh sách tài liệu phẳng. Cắt trang bằng
   * `offset`/`limit` (mặc định 50, tối đa 200); `sort` = `updated` | `name`, `dir` = `asc` | `desc`.
   */
  @Get('documents/browse')
  browseDocuments(
    @Req() request: WorkspaceRequest,
    @Query('parentId') parentId?: string,
    @Query('projectId') projectId?: string,
    @Query('search') search?: string,
    @Query('kind') kind?: string,
    @Query('mine') mine?: string,
    @Query('audience') audience?: string,
    @Query('linkedType') linkedType?: string,
    @Query('linkedId') linkedId?: string,
    @Query('sort') sort?: string,
    @Query('dir') dir?: string,
    @Query('offset') offset?: string,
    @Query('limit') limit?: string,
  ) {
    return this.execute(() =>
      this.documents.browse(this.actor(request), {
        parentId,
        projectId,
        search,
        kind,
        mine,
        audience,
        linkedType,
        linkedId,
        sort,
        dir,
        offset,
        limit,
      }),
    );
  }

  /**
   * Chặng 1 của luồng tải lên ba chặng.
   *
   * Trả về `uploadUrl` ký trước; trình duyệt `PUT` thẳng tệp lên đó. Không có
   * chặng 3 — server không được kho lưu trữ báo lại.
   */
  @Post('documents')
  @HttpCode(201)
  createDocument(@Req() request: WorkspaceRequest, @Body() body: CreateDocumentRequest) {
    return this.execute(() =>
      this.documents.create(this.actor(request), body ?? ({} as CreateDocumentRequest)),
    );
  }

  @Get('documents/:id')
  getDocument(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.documents.detail(this.actor(request), id));
  }

  @Post('documents/:id/versions')
  @HttpCode(201)
  createVersion(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: CreateVersionRequest,
  ) {
    return this.execute(() =>
      this.documents.addVersion(this.actor(request), id, body ?? ({} as CreateVersionRequest)),
    );
  }

  /** Chặng 3 của luồng tải lên: trình duyệt báo đã `PUT` xong lên kho. */
  @Post('documents/:id/versions/:versionId/complete')
  completeUpload(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Param('versionId') versionId: string,
    @Body() body: CompleteUploadRequest,
  ) {
    return this.execute(() =>
      this.documents.completeUpload(this.actor(request), id, versionId, body?.sizeBytes),
    );
  }

  /**
   * `versionId` rỗng nghĩa là phiên bản hiện hành. `mode=preview` cấp URL mở
   * ngay trong trình duyệt để xem trước; `mode=pdf` là bản PDF chuyển từ tệp Office đời cũ (.doc, .xls, .ppt...).
   */
  @Get('documents/:id/download')
  downloadDocument(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Query('versionId') versionId?: string,
    @Query('mode') mode?: string,
  ) {
    return this.execute(() =>
      this.documents.download(
        this.actor(request),
        id,
        versionId,
        mode === 'preview' || mode === 'pdf' ? mode : 'download',
      ),
    );
  }

  @Post('documents/:id/lock')
  lockDocument(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.documents.lock(this.actor(request), id));
  }

  @Post('documents/:id/unlock')
  unlockDocument(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.documents.unlock(this.actor(request), id));
  }

  /** Đổi phân loại nội bộ/khách hàng của tài liệu. */
  @Patch('documents/:id/audience')
  setDocumentAudience(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: UpdateDocumentAudienceRequest,
  ) {
    return this.execute(() => this.documents.setAudience(this.actor(request), id, body?.audience));
  }

  /** Lưu trữ: chuyển `status = archived`, không xoá dòng và không xoá tệp. */
  @Delete('documents/:id')
  archiveDocument(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.documents.archive(this.actor(request), id));
  }

  /** Bỏ tệp vừa tải lên khung trao đổi mà chưa gửi (chỉ tệp của chính mình, vừa tải lên, chưa nằm trong tin nào). */
  @Post('documents/:id/discard-chat-upload')
  @HttpCode(204)
  async discardChatUpload(@Req() request: WorkspaceRequest, @Param('id') id: string): Promise<void> {
    await this.execute(() => this.documents.discardUnsentChatUpload(this.actor(request), id));
  }

  @Post('documents/:id/links')
  @HttpCode(201)
  linkDocument(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: LinkDocumentRequest,
  ) {
    return this.execute(() =>
      this.documents.link(this.actor(request), id, body ?? ({} as LinkDocumentRequest)),
    );
  }

  /** Cho tài liệu hiện thêm ở một thư mục khác, không nhân bản tệp. */
  @Post('documents/:id/folder-refs')
  @HttpCode(201)
  addFolderRef(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: AddFolderRefRequest,
  ) {
    return this.execute(() =>
      this.documents.addFolderRef(this.actor(request), id, body ?? ({} as AddFolderRefRequest)),
    );
  }

  @Delete('documents/:id/folder-refs/:refId')
  @HttpCode(204)
  removeFolderRef(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Param('refId') refId: string,
  ) {
    return this.execute(() => this.documents.removeFolderRef(this.actor(request), id, refId));
  }

  @Delete('documents/:id/links/:linkId')
  @HttpCode(204)
  unlinkDocument(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Param('linkId') linkId: string,
  ) {
    return this.execute(() => this.documents.unlink(this.actor(request), id, linkId));
  }
  /* -------------------------------------------------------- Chat theo node */

  /**
   * Luồng tin của một node.
   *
   * Node chưa từng có ai nhắn vẫn trả `200` với luồng rỗng — Drawer phải mở
   * được ở mọi node, kênh chỉ sinh khi có tin đầu tiên.
   */
  @Get('chat/:entityType/:entityId')
  chatThread(
    @Req() request: WorkspaceRequest,
    @Param('entityType') entityType: string,
    @Param('entityId') entityId: string,
    @Query('before') before?: string,
    @Query('until') until?: string,
  ) {
    return this.execute(() =>
      this.chat.thread(this.actor(request), entityType, entityId, before || undefined, until || undefined),
    );
  }

  /**
   * Tin nhắn nằm ở node nào (cho link thông báo nhắc tên). Ba đoạn đường dẫn nên không bị
   * `chat/:entityType/:entityId` bắt nhầm.
   */
  @Get('chat/messages/:id/location')
  chatMessageLocation(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.chat.locate(this.actor(request), id));
  }

  /**
   * Tìm tin trong luồng của một node (mới → cũ, từ khoá `q`, trang kế bằng `before`). Bốn đoạn đường dẫn nên không bị
   * `chat/:entityType/:entityId` bắt nhầm.
   */
  @Get('chat/:entityType/:entityId/search')
  chatThreadSearch(
    @Req() request: WorkspaceRequest,
    @Param('entityType') entityType: string,
    @Param('entityId') entityId: string,
    @Query('q') q?: string | string[],
    @Query('before') before?: string,
  ) {
    // Tham số lặp (`?q=a&q=b`) Express đưa vào dạng mảng; chỉ lấy giá trị đầu.
    const text = Array.isArray(q) ? q[0] : q;
    return this.execute(() =>
      this.chat.search(this.actor(request), entityType, entityId, text, before || undefined),
    );
  }

  /**
   * Ai cần nhận tín hiệu "đang nhập" của một node.
   *
   * Dịch vụ realtime gọi bằng cookie của người đang gõ để kiểm quyền và lấy danh
   * sách; kết quả được nó lưu tạm. Dùng tiền tố riêng `chat-typing` để không bao
   * giờ bị route `chat/:entityType/:entityId` bắt nhầm.
   */
  @Get('chat-typing/recipients')
  chatTypingRecipients(
    @Req() request: WorkspaceRequest,
    @Query('entityType') entityType: string,
    @Query('entityId') entityId: string,
  ) {
    return this.execute(() =>
      this.chat.typingRecipients(this.actor(request), entityType ?? '', entityId ?? ''),
    );
  }

  @Post('chat/messages')
  @HttpCode(201)
  sendChatMessage(@Req() request: WorkspaceRequest, @Body() body: SendChatMessageRequest) {
    return this.execute(() =>
      this.chat.send(this.actor(request), body ?? ({} as SendChatMessageRequest)),
    );
  }

  /** Trả lời một tin: kênh lấy từ chính tin đó, không nhận từ client. */
  @Post('chat/messages/:id/reply')
  @HttpCode(201)
  replyChatMessage(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: ReplyChatMessageRequest,
  ) {
    return this.execute(() =>
      this.chat.reply(this.actor(request), id, body ?? ({} as ReplyChatMessageRequest)),
    );
  }

  @Patch('chat/messages/:id')
  editChatMessage(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: UpdateChatMessageRequest,
  ) {
    return this.execute(() =>
      this.chat.edit(this.actor(request), id, body ?? ({} as UpdateChatMessageRequest)),
    );
  }

  /** Thu hồi tin: xoá mềm, dòng ở lại để các trả lời không mất ngữ cảnh. */
  @Delete('chat/messages/:id')
  deleteChatMessage(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.chat.remove(this.actor(request), id));
  }

  /** Thả (hoặc bỏ, `reaction: null`) cảm xúc của người gọi cho một tin. */
  @Put('chat/messages/:id/reaction')
  reactChatMessage(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: ReactChatMessageRequest,
  ) {
    return this.execute(() => this.chat.react(this.actor(request), id, (body ?? {}).reaction ?? null));
  }

  /** Ghim một tin vào đầu luồng; trả danh sách tin ghim. */
  @Put('chat/messages/:id/pin')
  pinChatMessage(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.chat.pin(this.actor(request), id));
  }

  /** Bỏ ghim một tin; trả danh sách tin ghim còn lại. */
  @Delete('chat/messages/:id/pin')
  unpinChatMessage(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.chat.unpin(this.actor(request), id));
  }

  @Get('projects/:id/chat-feed')
  projectChatFeed(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Query('page') page?: string | string[],
    @Query('pageSize') pageSize?: string | string[],
    @Query('q') search?: string | string[],
    @Query('hasChat') hasChat?: string | string[],
  ) {
    // Tham số lặp (`?q=a&q=b`) Express đưa vào dạng mảng; chỉ lấy giá trị đầu cho đúng một giá trị.
    const one = (value?: string | string[]) => (Array.isArray(value) ? value[0] : value);
    return this.execute(() =>
      this.chat.projectFeed(
        this.actor(request),
        id,
        one(page) === undefined || one(page) === '' ? 1 : Number(one(page)),
        one(pageSize) === undefined || one(pageSize) === '' ? CHAT_FEED_PAGE_SIZE : Number(one(pageSize)),
        { search: one(search), onlyWithChat: one(hasChat) === '1' || one(hasChat) === 'true' },
      ),
    );
  }

  /** Trao đổi của một công việc, chỉ để đọc (không đánh dấu đã đọc). */
  @Get('projects/:id/chat-feed/:workItemId')
  projectChatFeedThread(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Param('workItemId') workItemId: string,
    @Query('before') before?: string,
  ) {
    return this.execute(() =>
      this.chat.projectFeedThread(this.actor(request), id, workItemId, before || undefined),
    );
  }

  /** Tin của mọi công việc trong dự án xếp chung theo giờ, chỉ để đọc (không đánh dấu đã đọc). */
  @Get('projects/:id/chat-timeline')
  projectChatTimeline(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Query('before') before?: string,
    @Query('q') q?: string,
    @Query('authors') authors?: string,
    @Query('nodes') nodes?: string,
    @Query('mentionsMe') mentionsMe?: string,
    @Query('hasAttachment') hasAttachment?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.execute(() =>
      this.chat.projectTimeline(this.actor(request), id, before || undefined, {
        q,
        authors: authors ? authors.split(',').filter(Boolean) : undefined,
        nodes: nodes ? nodes.split(',').filter(Boolean) : undefined,
        mentionsMe: mentionsMe === '1',
        hasAttachment: hasAttachment === '1',
        from,
        to,
      }),
    );
  }

  /**
   * Số tin chưa đọc của cả cây trong MỘT lời gọi.
   *
   * Cây 200 node vẫn chỉ tốn một request để biết chỗ nào cần tô chấm đỏ.
   */
  /**
   * Hộp thư trao đổi công việc của người gọi (tab "Công việc" trong khung chat nội bộ): kênh công việc của các dự án mình tham gia, mới nhất
   * trước, kèm thông tin dự án/công việc và số chưa đọc. Tiền tố `chat-inbox` riêng để không bị `chat/:entityType/:entityId` bắt nhầm.
   */
  @Get('chat-inbox')
  chatInbox(
    @Req() request: WorkspaceRequest,
    @Query('before') before?: string,
    @Query('limit') limit?: string,
    @Query('page') page?: string,
    @Query('q') q?: string,
    @Query('filter') filter?: string,
    @Query('projectId') projectId?: string,
  ) {
    return this.execute(() =>
      this.chat.inbox(this.actor(request), {
        before: before || undefined,
        limit: limit === undefined || limit === '' ? undefined : Number(limit),
        // Có `page` thì phân trang theo số trang (tab "Dự án & Công việc" của khung chat); không thì theo mốc như cũ.
        page: page === undefined || page === '' ? undefined : Number(page),
        q,
        filter,
        projectId,
      }),
    );
  }

  /**
   * Hộp thư GOM THEO DỰ ÁN: một nhóm cho mỗi dự án (kênh chung + kênh công việc con bên trong), phân trang theo dự án. Chỉ thêm; `chat-inbox` cũ
   * không đổi. Route tĩnh, đặt trước các route `chat-inbox/:workItemId/...`.
   */
  @Get('chat-inbox/groups')
  chatInboxGroups(
    @Req() request: WorkspaceRequest,
    @Query('limit') limit?: string,
    @Query('page') page?: string,
    @Query('q') q?: string,
    @Query('filter') filter?: string,
    @Query('projectId') projectId?: string,
  ) {
    return this.execute(() =>
      this.chat.inboxGroups(this.actor(request), {
        limit: limit === undefined || limit === '' ? undefined : Number(limit),
        page: page === undefined || page === '' ? undefined : Number(page),
        q,
        filter,
        projectId,
      }),
    );
  }

  /** Dự án có trao đổi trong hộp thư của người gọi (ô lọc theo dự án của tab "Dự án & Công việc"). */
  @Get('chat-inbox/projects')
  chatInboxProjects(@Req() request: WorkspaceRequest) {
    return this.execute(async () => ({ projects: await this.chat.inboxProjects(this.actor(request)) }));
  }

  /**
   * "Đánh dấu đã đọc tất cả" mọi kênh trong hộp thư của người gọi (công việc và trao đổi chung của dự án; không phụ thuộc trang hay bộ lọc).
   * Route tĩnh, đặt trước các route `chat-inbox/:workItemId/...`.
   */
  @Post('chat-inbox/read-all')
  @HttpCode(200)
  chatInboxReadAll(@Req() request: WorkspaceRequest) {
    return this.execute(() => this.chat.markAllInboxRead(this.actor(request)));
  }

  /** Tổng chưa đọc của hộp thư trao đổi công việc, nhẹ: khung chat gọi mỗi khi có tín hiệu realtime. */
  @Get('chat-inbox/unread')
  chatInboxUnread(@Req() request: WorkspaceRequest) {
    return this.execute(() => this.chat.inboxUnread(this.actor(request)));
  }

  /**
   * Tuỳ chọn riêng của người dùng cho kênh trao đổi một công việc (ghim, tắt thông báo có hạn, chưa đọc, ẩn); trả lại dòng hộp thư.
   * Hai đường `chat-inbox/...` này đặt trước `chat/:entityType/:entityId` và chỉ ghi phía mình.
   */
  @Patch('chat-inbox/:workItemId/prefs')
  chatInboxPrefs(
    @Req() request: WorkspaceRequest,
    @Param('workItemId') workItemId: string,
    @Body() body: UpdateChatInboxPrefsRequest,
  ) {
    return this.execute(() => this.chat.updateInboxPrefs(this.actor(request), workItemId, body));
  }

  /** Xoá hội thoại công việc phía mình (mốc xoá + ẩn); người khác vẫn thấy đủ. */
  @Post('chat-inbox/:workItemId/delete')
  @HttpCode(204)
  async chatInboxDelete(@Req() request: WorkspaceRequest, @Param('workItemId') workItemId: string): Promise<void> {
    await this.execute(() => this.chat.deleteInboxConversation(this.actor(request), workItemId));
  }

  /** Đánh dấu đã đọc một trao đổi công việc từ danh sách hộp thư (không tải luồng); chỉ ghi phía mình. */
  @Post('chat-inbox/:workItemId/read')
  @HttpCode(204)
  async chatInboxRead(@Req() request: WorkspaceRequest, @Param('workItemId') workItemId: string): Promise<void> {
    await this.execute(() => this.chat.markInboxRead(this.actor(request), workItemId));
  }

  @Get('projects/:id/unread')
  projectUnread(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.chat.unread(this.actor(request), id));
  }

  /* ------------------------------------------------- Công việc của tôi */

  /**
   * Tổng hợp của riêng người đang đăng nhập.
   *
   * **Cố ý không có tham số nào.** Danh tính lấy từ `actor(request)` do guard
   * gắn vào; một `userId` gửi kèm trên query string sẽ bị bỏ qua hoàn toàn vì
   * không chỗ nào đọc tới nó. Kể cả `tenant-admin` cũng chỉ thấy việc của
   * chính mình ở đây — ngoại lệ duy nhất của cơ chế override toàn tenant.
   */
  /**
   * Danh bạ người trong tổ chức — để chọn thành viên dự án, người tham dự
   * sự kiện, và hiện tên thật. Chỉ tên và đơn vị, không có quyền.
   */
  @Get('directory')
  directoryList(@Req() request: WorkspaceRequest) {
    return this.execute(() => this.directory.list(this.actor(request)));
  }

  /* -------------------------------------------------------- Đọc nội bộ */

  /** Cài đặt `engine*` của tenant cho module Quy trình (chỉ đọc, không có dữ liệu người dùng). */
  @Get('internal/procedure-link-settings')
  internalProcedureLinkSettings(@Req() request: WorkspaceRequest) {
    return this.execute(() => this.internalLookup.procedureEngineSettings(this.actor(request)));
  }

  /**
   * Nhãn công việc cho module khác. Guard chỉ cho qua khi có service token và
   * `x-tenant-id`; payload không có tài chính, mô tả hay thành viên.
   */
  @Get('internal/work-items/:id')
  internalWorkItem(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.internalLookup.workItem(this.actor(request), id));
  }

  /** Danh sách dự án của tenant cho module khác cho chọn (Tài chính hạch toán thu chi); chỉ mã, tên, trạng thái. */
  @Get('internal/projects')
  internalProjects(
    @Req() request: WorkspaceRequest,
    @Query('search') search?: string,
    @Query('limit') limit?: string,
  ) {
    return this.execute(() => this.internalLookup.listProjects(this.actor(request), { search, limit }));
  }

  /** Công việc của một dự án cho module khác cho chọn. */
  @Get('internal/projects/:id/work-items')
  internalProjectWorkItems(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(async () => ({
      items: await this.internalLookup.projectWorkItems(this.actor(request), id),
    }));
  }

  /** Nhãn và số liệu tiến độ của dự án cho module khác; không tài chính. */
  @Get('internal/projects/:id')
  internalProject(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.internalLookup.project(this.actor(request), id));
  }

  @Get('my-work')
  myWork(@Req() request: WorkspaceRequest) {
    return this.execute(() => this.myWorkService.summary(this.actor(request)));
  }

  /** Việc người gọi đã xong trong kỳ (mặc định tuần này). */
  @Get('my-work/done')
  myWorkDone(@Req() request: WorkspaceRequest, @Query('from') from?: string, @Query('to') to?: string) {
    return this.execute(() => this.myWorkService.done(this.actor(request), from, to));
  }

  /** Tổng quan "Công việc của tôi" theo trang: số liệu và tóm tắt nhóm, không có dòng việc. */
  @Get('my-work/overview')
  myWorkOverview(
    @Req() request: WorkspaceRequest,
    @Query('status') status?: string,
    @Query('priority') priority?: string,
    @Query('projectId') projectId?: string,
    @Query('sort') sort?: string,
    @Query('q') q?: string,
    @Query('fields') fields?: string,
    @Query('personIds') personIds?: string,
    @Query('focus') focus?: string,
  ) {
    return this.execute(() =>
      this.myWorkService.overview(
        this.actor(request),
        { status, priority, projectId, focus, q, fields, personIds },
        sort,
      ),
    );
  }

  /** Số việc còn mở của người gọi theo dự án (rút gọn, cho màn Danh sách dự án). */
  @Get('my-work/project-load')
  myWorkProjectLoad(@Req() request: WorkspaceRequest) {
    return this.execute(() => this.myWorkService.projectLoad(this.actor(request)));
  }

  /** Một trang dòng việc của một dự án, trong số việc của chính người gọi. */
  @Get('my-work/projects/:projectId/items')
  myWorkGroupItems(
    @Req() request: WorkspaceRequest,
    @Param('projectId') projectId: string,
    @Query('status') status?: string,
    @Query('priority') priority?: string,
    @Query('sort') sort?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('q') q?: string,
    @Query('fields') fields?: string,
    @Query('personIds') personIds?: string,
    @Query('focus') focus?: string,
  ) {
    return this.execute(() =>
      this.myWorkService.groupItems(
        this.actor(request),
        projectId,
        { status, priority, focus, q, fields, personIds },
        sort,
        page,
        pageSize,
      ),
    );
  }

  /** Một trang việc ngoài dự án của người gọi. */
  @Get('my-work/standalone')
  myWorkStandalone(
    @Req() request: WorkspaceRequest,
    @Query('sort') sort?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('q') q?: string,
    @Query('fields') fields?: string,
    @Query('personIds') personIds?: string,
    @Query('focus') focus?: string,
  ) {
    return this.execute(() =>
      this.myWorkService.standalonePage(
        this.actor(request),
        sort,
        page,
        pageSize,
        undefined,
        { q, fields, personIds },
        focus,
      ),
    );
  }

  /* ------------------------------------------ Công việc ngoài dự án */

  /** `scope`: `assigned_to_me` (mặc định), `assigned_by_me` hoặc `following`. */
  @Get('standalone-tasks')
  listStandaloneTasks(@Req() request: WorkspaceRequest, @Query('scope') scope?: string) {
    return this.execute(() => this.standaloneTasks.list(this.actor(request), scope));
  }

  @Get('standalone-tasks/:id')
  getStandaloneTask(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.standaloneTasks.detail(this.actor(request), id));
  }

  /** Các bước hồ sơ Quy trình gắn với việc; quyền xem như `GET standalone-tasks/:id`. */
  @Get('standalone-tasks/:id/procedure-steps')
  standaloneTaskProcedureSteps(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.standaloneTasks.procedureSteps(this.actor(request), id));
  }

  /**
   * Tài liệu đang hoạt động đã gắn vào việc (`document_links.entity_type = 'standalone_task'`), cùng dạng với
   * `GET documents`. Người xem được việc và quản trị Workspace; tải xuống qua `GET documents/:id/download`.
   */
  @Get('standalone-tasks/:id/documents')
  listStandaloneTaskDocuments(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(async () => ({
      items: await this.documents.listForStandaloneTask(this.actor(request), id),
    }));
  }

  @Post('standalone-tasks')
  @HttpCode(201)
  createStandaloneTask(
    @Req() request: WorkspaceRequest,
    @Body() body: CreateStandaloneTaskRequest,
  ) {
    return this.execute(() =>
      this.standaloneTasks.create(
        this.actor(request),
        body ?? ({} as CreateStandaloneTaskRequest),
      ),
    );
  }

  @Patch('standalone-tasks/:id')
  updateStandaloneTask(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: UpdateStandaloneTaskRequest,
  ) {
    return this.execute(() => this.standaloneTasks.update(this.actor(request), id, body ?? {}));
  }

  @Patch('standalone-tasks/:id/status')
  changeStandaloneTaskStatus(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: ChangeStandaloneTaskStatusRequest,
  ) {
    return this.execute(() =>
      this.standaloneTasks.changeStatus(
        this.actor(request),
        id,
        body ?? ({} as ChangeStandaloneTaskStatusRequest),
      ),
    );
  }

  /** Báo cáo tiến độ Công việc khác: ghi lịch sử, đưa tiến độ và trạng thái về khớp con số báo. */
  @Post('standalone-tasks/:id/progress-reports')
  reportStandaloneTaskProgress(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: ReportWorkItemProgressRequest,
  ) {
    return this.execute(() =>
      this.standaloneTasks.reportProgress(this.actor(request), id, body ?? ({} as ReportWorkItemProgressRequest)),
    );
  }

  @Get('standalone-tasks/:id/progress-reports')
  listStandaloneTaskProgressReports(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(async () => ({ items: await this.standaloneTasks.progressReports(this.actor(request), id) }));
  }

  /** Đầu việc của Công việc khác: tiến độ việc không có việc con tính theo tỷ lệ đầu việc đã tích. */
  @Get('standalone-tasks/:id/checklist')
  listStandaloneTaskChecklist(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(async () => ({ items: await this.standaloneTasks.checklist(this.actor(request), id) }));
  }

  @Post('standalone-tasks/:id/checklist')
  addStandaloneTaskChecklist(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: { titles?: readonly string[] },
  ) {
    return this.execute(async () => ({
      items: await this.standaloneTasks.addChecklistItems(this.actor(request), id, body?.titles ?? []),
    }));
  }

  @Patch('standalone-tasks/:id/checklist/:itemId')
  updateStandaloneTaskChecklist(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Param('itemId') itemId: string,
    @Body() body: { title?: string; done?: boolean },
  ) {
    return this.execute(async () => ({
      items: await this.standaloneTasks.updateChecklistItem(this.actor(request), id, itemId, body ?? {}),
    }));
  }

  @Delete('standalone-tasks/:id/checklist/:itemId')
  removeStandaloneTaskChecklist(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Param('itemId') itemId: string,
  ) {
    return this.execute(async () => ({
      items: await this.standaloneTasks.removeChecklistItem(this.actor(request), id, itemId),
    }));
  }

  /** Huỷ hiệu lực việc đã hoàn thành (người giao). */
  @Post('standalone-tasks/:id/reverse')
  @HttpCode(200)
  reverseStandaloneTask(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: ReverseStandaloneTaskRequest,
  ) {
    return this.execute(() =>
      this.standaloneTasks.reverse(
        this.actor(request),
        id,
        body ?? ({} as ReverseStandaloneTaskRequest),
      ),
    );
  }

  @Delete('standalone-tasks/:id')
  @HttpCode(204)
  removeStandaloneTask(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.standaloneTasks.remove(this.actor(request), id));
  }

  /* ------------------------------------------------ Khách hàng & Hợp đồng */

  @Get('customers')
  listCustomers(@Req() request: WorkspaceRequest, @Query('query') query?: string) {
    return this.execute(() => this.customers.list(this.actor(request), { search: query }));
  }

  @Get('customers/:id')
  getCustomer(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.customers.detail(this.actor(request), id));
  }

  @Post('customers')
  @HttpCode(201)
  createCustomer(@Req() request: WorkspaceRequest, @Body() body: CreateCustomerRequest) {
    return this.execute(() =>
      this.customers.create(this.actor(request), body ?? ({} as CreateCustomerRequest)),
    );
  }

  @Patch('customers/:id')
  updateCustomer(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: UpdateCustomerRequest,
  ) {
    return this.execute(() => this.customers.update(this.actor(request), id, body ?? {}));
  }

  @Delete('customers/:id')
  @HttpCode(204)
  removeCustomer(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.customers.remove(this.actor(request), id));
  }

  /**
   * Khách hàng ở Bán hàng để chọn cho dự án (D1). Tenant không bật Bán hàng thì
   * `enabled = false`, danh sách rỗng; giao diện dùng danh mục Workspace như cũ.
   */
  @Get('crm-customers')
  searchCrmCustomers(@Req() request: WorkspaceRequest, @Query('search') search?: string) {
    return this.execute(() => this.crmCustomers.search(this.actor(request), { search }));
  }

  /** Chọn một khách Bán hàng: tạo hoặc gắn bản sao trong Workspace rồi trả bản sao để dự án trỏ tới. */
  @Post('crm-customers/:crmCustomerId/link')
  @HttpCode(200)
  linkCrmCustomer(
    @Req() request: WorkspaceRequest,
    @Param('crmCustomerId') crmCustomerId: string,
    @Body() body: LinkCrmCustomerRequest,
  ) {
    return this.execute(() => this.crmCustomers.link(this.actor(request), crmCustomerId, body ?? {}));
  }

  @Get('customers/:id/contracts')
  listCustomerContracts(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.contracts.listByCustomer(this.actor(request), id));
  }

  @Post('contracts')
  @HttpCode(201)
  createContract(@Req() request: WorkspaceRequest, @Body() body: CreateContractRequest) {
    return this.execute(() =>
      this.contracts.create(this.actor(request), body ?? ({} as CreateContractRequest)),
    );
  }

  @Patch('contracts/:id')
  updateContract(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: UpdateContractRequest,
  ) {
    return this.execute(() => this.contracts.update(this.actor(request), id, body ?? {}));
  }

  @Delete('contracts/:id')
  @HttpCode(204)
  removeContract(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.contracts.remove(this.actor(request), id));
  }

  /* ----------------------------------------------------------- Báo cáo */

  /**
   * Ba báo cáo cộng khối "Của tôi".
   *
   * Phạm vi suy từ vai trò ở phía server. `projectIds` chỉ **thu hẹp** phạm
   * vi đó, không mở rộng: lọc một dự án không tham gia trả `403`, không phải
   * mảng rỗng.
   */
  @Get('reports')
  reports(
    @Req() request: WorkspaceRequest,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('projectIds') projectIds?: string,
    @Query('groups') groups?: string,
    @Query('tagIds') tagIds?: string,
    @Query('userId') userId?: string,
  ) {
    return this.execute(() =>
      this.reportService.bundle(this.actor(request), { from, to, projectIds, groups, tagIds, userId }),
    );
  }

  /** Báo cáo riêng của công ty (đã bật cho tenant và người gọi được xem). Nội dung từng báo cáo là code ở server. */
  @Get('custom-reports')
  customReportList(@Req() request: WorkspaceRequest) {
    return this.execute(() => this.customReports.list(this.actor(request)).then((items) => ({ items })));
  }

  /** Cài đặt bật/tắt báo cáo riêng: ai cũng đọc được danh mục, quản trị sửa. Đặt TRƯỚC `custom-reports/:key` để không bị nuốt. */
  @Get('custom-report-settings')
  customReportSettings(@Req() request: WorkspaceRequest) {
    return this.execute(() => this.customReports.settings(this.actor(request)));
  }

  @Put('custom-report-settings')
  saveCustomReportSettings(@Req() request: WorkspaceRequest, @Body() body: SaveCustomReportSettingsRequest) {
    return this.execute(() => this.customReports.save(this.actor(request), body));
  }

  @Get('custom-reports/:key')
  customReport(
    @Req() request: WorkspaceRequest,
    @Param('key') key: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('projectIds') projectIds?: string,
    @Query('groups') groups?: string,
    @Query('statuses') statuses?: string,
    @Query('latest') latest?: string,
    @Query('projectFrom') projectFrom?: string,
    @Query('projectTo') projectTo?: string,
    @Query('userId') userId?: string,
  ) {
    return this.execute(() =>
      this.customReports.run(this.actor(request), key, {
        from,
        to,
        projectIds,
        groups,
        statuses,
        latest,
        projectFrom,
        projectTo,
        userId,
      }),
    );
  }

  /**
   * Danh sách việc đứng sau một con số trên báo cáo. Cùng phạm vi và bộ lọc với `GET reports`; `kind` chọn loại
   * danh sách, `assigneeUserId` / `status` / `priority` là điều kiện của ô được bấm.
   */
  @Get('reports/items')
  reportItems(
    @Req() request: WorkspaceRequest,
    @Query('kind') kind?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('projectIds') projectIds?: string,
    @Query('groups') groups?: string,
    @Query('tagIds') tagIds?: string,
    @Query('userId') userId?: string,
    @Query('assigneeUserId') assigneeUserId?: string,
    @Query('status') status?: string,
    @Query('priority') priority?: string,
  ) {
    return this.execute(() =>
      this.reportService.items(this.actor(request), {
        kind,
        from,
        to,
        projectIds,
        groups,
        tagIds,
        userId,
        assigneeUserId,
        status,
        priority,
      }),
    );
  }

  /* ------------------------------------------------------- Liên module */

  /**
   * Mọi con trỏ sang module khác của một dự án, trong MỘT lời gọi.
   *
   * Cây dùng nó để biết công việc nào chạy theo quy trình mà chưa có con
   * trỏ — đó là những việc cần badge "Chưa mở được quy trình".
   */
  @Get('projects/:id/external-references')
  projectExternalReferences(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() =>
      this.externalRefs.listForProject(this.actor(request), accessTokenOf(request), id),
    );
  }

  @Get('work-items/:id/links')
  workItemLinks(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() =>
      this.externalRefs.listForWorkItem(this.actor(request), accessTokenOf(request), id),
    );
  }

  /**
   * Gửi lại yêu cầu mở hồ sơ cho công việc "Theo quy trình" (Thử lại).
   *
   * Chỉ ghi yêu cầu và phát sự kiện; Quy trình tự mở hồ sơ rồi báo về.
   */
  @Post('work-items/:id/procedure-request')
  @HttpCode(202)
  requestWorkItemProcedure(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: RequestWorkItemProcedureRequest,
  ) {
    return this.execute(() =>
      this.workItems.requestProcedure(this.actor(request), id, String(body?.definitionId ?? '')),
    );
  }

  /** Đổi quy trình của công việc có hồ sơ mở nhầm; công việc được giữ nguyên. */
  @Post('work-items/:id/procedure/change')
  @HttpCode(200)
  changeWorkItemProcedure(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: ChangeWorkItemProcedureRequest,
  ) {
    return this.execute(() =>
      this.workItems.changeProcedure(this.actor(request), id, String(body?.definitionId ?? '')),
    );
  }

  /** Bước 5 của luồng tạo việc theo quy trình. Lặp lại được, không sinh trùng. */
  @Post('work-items/:id/links')
  @HttpCode(201)
  linkWorkItem(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: CreateExternalReferenceRequest,
  ) {
    return this.execute(() =>
      this.externalRefs.link(
        this.actor(request),
        id,
        body ?? ({} as CreateExternalReferenceRequest),
      ),
    );
  }

  /** Gỡ con trỏ. Hồ sơ gốc ở module kia không bị đụng tới. */
  @Delete('work-items/:id/links/:referenceId')
  @HttpCode(204)
  unlinkWorkItem(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Param('referenceId') referenceId: string,
  ) {
    return this.execute(() =>
      this.externalRefs.unlink(this.actor(request), id, referenceId),
    );
  }

  /* ---------------------------------------------------------- Tài chính */

  /** `member` và `viewer` nhận `403 FINANCE_FORBIDDEN`. */
  @Get('projects/:id/finance')
  projectFinance(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.finance.forProject(this.actor(request), id));
  }

  @Patch('projects/:id/finance')
  updateProjectFinance(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: UpdateProjectFinanceRequest,
  ) {
    return this.execute(() => this.finance.updateProject(this.actor(request), id, body ?? {}));
  }

  /**
   * Chi phí một công việc. Endpoint riêng, KHÔNG gộp vào `PATCH /work-items/:id`:
   * `member` sửa được công việc của mình nhưng không được đụng số tiền.
   */
  @Patch('work-items/:id/costs')
  updateWorkItemCost(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: UpdateWorkItemCostRequest,
  ) {
    return this.execute(() => this.finance.updateItemCost(this.actor(request), id, body ?? {}));
  }

  /* -------------------------------------------------------- Sổ chi phí */

  @Get('work-items/:id/cost-entries')
  workItemCostEntries(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.finance.costEntriesForWorkItem(this.actor(request), id));
  }

  /** Ghi một dòng chi phí thực tế. Chỉ ghi thêm — sai thì ghi dòng điều chỉnh. */
  @Post('work-items/:id/cost-entries')
  @HttpCode(201)
  addCostEntry(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: CreateCostEntryRequest,
  ) {
    return this.execute(() =>
      this.finance.addCostEntry(this.actor(request), id, body ?? ({} as CreateCostEntryRequest)),
    );
  }

  @Get('projects/:id/cost-entries')
  projectCostEntries(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.finance.costEntriesForProject(this.actor(request), id));
  }

  /** Thứ tự ưu tiên tính công (dùng chung toàn tenant). */
  @Get('workday-rules')
  getWorkdayRules(@Req() request: WorkspaceRequest) {
    return this.execute(() => this.workdayRules.get(this.actor(request)));
  }

  @Put('workday-rules')
  updateWorkdayRules(
    @Req() request: WorkspaceRequest,
    @Body() body: UpdateWorkdayRulesRequest,
  ) {
    return this.execute(() => this.workdayRules.update(this.actor(request), body));
  }

  /** Vai trò trong dự án (dùng chung toàn tenant) và quyền của từng vai. */
  @Get('project-roles')
  listProjectRoles(@Req() request: WorkspaceRequest) {
    return this.execute(() => this.projectRoles.list(this.actor(request)));
  }

  @Post('project-roles')
  createProjectRole(@Req() request: WorkspaceRequest, @Body() body: SaveProjectRoleRequest) {
    return this.execute(() => this.projectRoles.create(this.actor(request), body));
  }

  @Put('project-roles/:key')
  updateProjectRole(
    @Req() request: WorkspaceRequest,
    @Param('key') key: string,
    @Body() body: SaveProjectRoleRequest,
  ) {
    return this.execute(() => this.projectRoles.update(this.actor(request), key, body));
  }

  @Delete('project-roles/:key')
  removeProjectRole(@Req() request: WorkspaceRequest, @Param('key') key: string) {
    return this.execute(() => this.projectRoles.remove(this.actor(request), key));
  }

  /** Quy tắc sinh mã dự án (Cài đặt > Mã dự án): ai cũng đọc được, quản trị sửa. */
  @Get('project-code-rule')
  projectCodeRule(@Req() request: WorkspaceRequest) {
    return this.execute(() => this.projectCodes.settings(this.actor(request)));
  }

  @Put('project-code-rule')
  saveProjectCodeRule(@Req() request: WorkspaceRequest, @Body() body: SaveProjectCodeRuleRequest) {
    return this.execute(() => this.projectCodes.saveRule(this.actor(request), body));
  }

  /** Tên và màu của trạng thái, mức ưu tiên (Cài đặt > Trạng thái và ưu tiên): ai cũng đọc được, quản trị sửa. */
  @Get('label-settings')
  labelSettings(@Req() request: WorkspaceRequest) {
    return this.execute(() => this.labels.settings(this.actor(request)));
  }

  @Put('label-settings')
  saveLabelSettings(@Req() request: WorkspaceRequest, @Body() body: SaveWorkspaceLabelSettingsRequest) {
    return this.execute(() => this.labels.save(this.actor(request), body));
  }

  /** Mã dự kiến của dự án sắp tạo trong nhóm `projectType`; số thật được cấp khi lưu. */
  @Get('project-code-preview')
  projectCodePreview(@Req() request: WorkspaceRequest, @Query('projectType') projectType?: string) {
    return this.execute(() => this.projectCodes.preview(this.actor(request), projectType));
  }

  /** Danh mục nhóm dự án (dùng chung toàn tenant); quản trị thêm, đổi tên, xoá ở Cài đặt. */
  @Get('project-groups')
  listProjectGroups(@Req() request: WorkspaceRequest) {
    return this.execute(() => this.projectGroups.list(this.actor(request)));
  }

  @Post('project-groups')
  createProjectGroup(@Req() request: WorkspaceRequest, @Body() body: SaveProjectGroupRequest) {
    return this.execute(() => this.projectGroups.create(this.actor(request), body));
  }

  @Put('project-groups/:id')
  renameProjectGroup(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: SaveProjectGroupRequest,
  ) {
    return this.execute(() => this.projectGroups.rename(this.actor(request), id, body));
  }

  @Delete('project-groups/:id')
  removeProjectGroup(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.projectGroups.remove(this.actor(request), id));
  }

  /** Tab "Đơn từ": đơn module khác gửi kèm dự án này. */
  @Get('projects/:id/requests')
  projectRequestList(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.projectRequests.listForProject(this.actor(request), id));
  }

  /** Huỷ hiệu lực đơn từ đã duyệt — gửi yêu cầu sang module nguồn. */
  @Post('project-requests/:id/reverse')
  @HttpCode(200)
  reverseProjectRequest(
    @Req() request: WorkspaceRequest,
    @Param('id') id: string,
    @Body() body: ReverseProjectRequestRequest,
  ) {
    return this.execute(() =>
      this.projectRequests.reverse(this.actor(request), id, body ?? ({} as ReverseProjectRequestRequest)),
    );
  }

  /**
   * Lấy danh tính người gọi. Thiếu nghĩa là guard chưa chạy hoặc đã bị gỡ
   * khỏi route — luôn là lỗi cấu hình, không bao giờ là tình huống bình thường.
   */
  private actor(request: WorkspaceRequest): WorkspaceActor {
    if (!request.workspaceActor) {
      throw new HttpException(
        { statusCode: 401, code: 'UNAUTHENTICATED', message: 'Thiếu trusted workspace context.' },
        401,
      );
    }
    return request.workspaceActor;
  }

  /**
   * Đổi lỗi nghiệp vụ thành phản hồi HTTP có mã máy đọc được.
   *
   * Lỗi khác `WorkspaceError` được ném tiếp nguyên trạng để Nest trả 500:
   * đó là bug, che đi sẽ khó tìm.
   */
  private async execute<TValue>(operation: () => Promise<TValue>): Promise<TValue> {
    try {
      return await operation();
    } catch (error) {
      // Id trên URL không phải UUID: Postgres báo `22P02` ở câu truy vấn đầu
      // tiên. Với người gọi, id sai định dạng hay id không có đều là "không
      // tìm thấy" — không phải lỗi 500 của máy chủ.
      if ((error as { code?: string } | null)?.code === '22P02') {
        throw new HttpException(
          { statusCode: 404, code: 'NOT_FOUND', message: 'Không tìm thấy mục được yêu cầu.' },
          404,
        );
      }
      if (error instanceof OfficePreviewError) {
        throw new HttpException(
          { statusCode: error.httpStatus, code: `OFFICE_PREVIEW_${error.code.toUpperCase()}`, message: error.message },
          error.httpStatus,
        );
      }
      if (!(error instanceof WorkspaceError)) throw error;
      throw new HttpException(
        {
          statusCode: error.statusCode,
          code: error.code,
          message: error.message,
          ...(error.details === undefined ? {} : { details: error.details }),
        },
        error.statusCode,
      );
    }
  }
}
