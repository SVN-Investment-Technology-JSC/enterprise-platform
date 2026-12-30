import type {
  ApplyProcedureActionRequest,
  ExportProcedureInstancesRequest,
  ReverseProcedureInstanceRequest,
  DeleteProcedureInstanceRequest,
  RelinkProcedureWorkspaceRequest,
  CreateProcedureAttachmentRequest,
  DeleteProcedureAttachmentRequest,
  CreateManagedProcedureDefinitionRequest,
  CreateProcedureDefinitionRequest,
  CreateProcedureDelegationRequest,
  CreateProcedureInstanceRequest,
  DeleteProcedureCommentRequest,
  EditProcedureCommentRequest,
  PostProcedureCommentRequest,
  ProcedureBulkActionRequest,
  ProcedureDecisionOptionsRequest,
  ProcedureDecisionRequest,
  ProcedureDefinitionBulkActions,
  ProcedureFinanceStepCanActRequest,
  ProcedureHistoryQuery,
  ProcedureSettingsKey,
  RequestProcedureMaterialsRequest,
  SaveProcedureAttributeValuesRequest,
  SaveProcedureProjectAllocationsRequest,
  SetProcedureSubtasksRequest,
  UpdateProcedureDefinitionRequest,
  UpdateProcedureSettingsRequest,
} from '@enterprise-platform/contracts-procedure-engine';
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
import {
  ProcedureEngineApplication,
  type StartProcedureInstanceInput,
} from '../application/procedure-engine.application.js';
import { ProcedureAttachmentService } from '../application/procedure-attachment.service.js';
import type { ProcedureActor } from '../domain/procedure-authorization.js';
import { ProcedureEngineError } from '../domain/procedure-engine.error.js';
import type { ReplaceWorkItemInstanceRequest } from '../domain/procedure-workspace-link.js';

interface ProcedureRequest {
  procedureActor?: ProcedureActor;
}

/**
 * Đầu vào mở hồ sơ từ người dùng (`POST v1/instances`). Hồ sơ người dùng tự mở luôn là nguồn `manual`: nguồn khác (đơn HRM, Bán
 * hàng, bảo trì, công việc Workspace...) chỉ do module đó mở qua `internal/instances`. Bỏ `sourceType`/`sourceId` client gửi lên
 * để không ai lách luật bắt buộc chọn dự án bằng cách tự khai một nguồn khác.
 */
export function userStartInput(input: StartProcedureInstanceInput): StartProcedureInstanceInput {
  if (!input || typeof input !== 'object') return input;
  const { sourceType, sourceId, ...rest } = input as StartProcedureInstanceInput & { sourceType?: string; sourceId?: string };
  void sourceId;
  return (sourceType === undefined || sourceType === 'manual' ? { ...rest, ...(sourceType ? { sourceType } : {}) } : rest) as StartProcedureInstanceInput;
}

@Controller('v1')
export class ProcedureEngineController {
  constructor(
    private readonly procedures: ProcedureEngineApplication,
    private readonly attachments: ProcedureAttachmentService,
  ) {}

  /**
   * Cấu hình module.
   *
   * Khác Kho và Bảo trì: ProcedureAccessGuard không suy quyền theo method+path
   * mà chỉ quyết định `module.access` một lần, nên quyền ghi được gác ở tầng
   * application bằng `canDesign` — cùng cổng với việc sửa định nghĩa quy trình.
   */
  @Get('settings')
  getSettings(@Req() request: ProcedureRequest) {
    return this.execute(() => this.procedures.getSettings(this.actor(request)));
  }

  @Put('settings/:key')
  putSetting(
    @Req() request: ProcedureRequest,
    @Param('key') key: string,
    @Body() body: UpdateProcedureSettingsRequest<unknown>,
  ) {
    return this.execute(() =>
      this.procedures.updateSetting(this.actor(request), key as ProcedureSettingsKey, body),
    );
  }

  @Post('instances/export')
  @HttpCode(200)
  exportInstances(@Req() request: ProcedureRequest, @Body() input: ExportProcedureInstancesRequest) {
    return this.execute(async () => ({
      data: await this.procedures.exportInstances(this.actor(request), input),
    }));
  }

  @Get('workspace')
  workspace(@Req() request: ProcedureRequest) {
    return this.execute(() =>
      this.procedures.getWorkspace(this.actor(request)),
    );
  }

  /** Quy trình người gọi khởi tạo được (`ProcedureStartableDefinitionsResponse`), không kèm hồ sơ. */
  @Get('definitions/startable')
  startableDefinitions(@Req() request: ProcedureRequest) {
    return this.execute(async () => ({
      data: await this.procedures.listStartableDefinitions(this.actor(request)),
    }));
  }

  @Post('definitions')
  createDefinition(
    @Req() request: ProcedureRequest,
    @Body() input: CreateProcedureDefinitionRequest,
  ) {
    return this.execute(() =>
      this.procedures.createDefinition(this.actor(request), input),
    );
  }

  @Patch('definitions/:definitionId')
  updateDefinition(
    @Req() request: ProcedureRequest,
    @Param('definitionId') definitionId: string,
    @Body() input: UpdateProcedureDefinitionRequest,
  ) {
    return this.execute(() =>
      this.procedures.updateDefinition(this.actor(request), definitionId, input),
    );
  }

  /** Đổi nhóm quy trình. Chạy được cả trên bản đã công bố — xem application. */
  @Patch('definitions/:definitionId/category')
  setDefinitionCategory(
    @Req() request: ProcedureRequest,
    @Param('definitionId') definitionId: string,
    @Body() input: { category?: string },
  ) {
    return this.execute(() =>
      this.procedures.setDefinitionCategory(this.actor(request), definitionId, input?.category),
    );
  }

  /** Bật / tắt duyệt và không duyệt hàng loạt. Chạy được cả trên bản đã công bố — xem application. */
  @Patch('definitions/:definitionId/bulk-actions')
  setDefinitionBulkActions(
    @Req() request: ProcedureRequest,
    @Param('definitionId') definitionId: string,
    @Body() input: { bulkActions?: ProcedureDefinitionBulkActions | null },
  ) {
    return this.execute(() =>
      this.procedures.setDefinitionBulkActions(this.actor(request), definitionId, input?.bulkActions),
    );
  }

  @Post('definitions/:definitionId/revise')
  @HttpCode(200)
  reviseDefinition(
    @Req() request: ProcedureRequest,
    @Param('definitionId') definitionId: string,
  ) {
    return this.execute(() =>
      this.procedures.reviseDefinition(this.actor(request), definitionId),
    );
  }

  @Post('definitions/:definitionId/publish')
  @HttpCode(200)
  publishDefinition(
    @Req() request: ProcedureRequest,
    @Param('definitionId') definitionId: string,
  ) {
    return this.execute(() =>
      this.procedures.publishDefinition(this.actor(request), definitionId),
    );
  }

  /** Kiểm tra trước khi công bố: trả lỗi và cảnh báo, không đổi gì. */
  @Post('definitions/:definitionId/validate')
  @HttpCode(200)
  validateDefinition(
    @Req() request: ProcedureRequest,
    @Param('definitionId') definitionId: string,
  ) {
    return this.execute(() =>
      this.procedures.inspectDefinition(this.actor(request), definitionId),
    );
  }

  @Put('instances/:instanceId/attribute-values')
  saveAttributeValues(
    @Req() request: ProcedureRequest,
    @Param('instanceId') instanceId: string,
    @Body() input: SaveProcedureAttributeValuesRequest,
  ) {
    return this.execute(() =>
      this.procedures.saveAttributeValues(this.actor(request), instanceId, input),
    );
  }

  /** Hồ sơ nhiều dự án: sửa bảng phân bổ theo dự án (trước bước Tài chính, hoặc khi bị kế toán trả về). */
  @Put('instances/:instanceId/project-allocations')
  saveProjectAllocations(
    @Req() request: ProcedureRequest,
    @Param('instanceId') instanceId: string,
    @Body() input: SaveProcedureProjectAllocationsRequest,
  ) {
    return this.execute(() =>
      this.procedures.saveProjectAllocations(this.actor(request), instanceId, input),
    );
  }

  @Post('definitions/:definitionId/archive')
  @HttpCode(200)
  archiveDefinition(
    @Req() request: ProcedureRequest,
    @Param('definitionId') definitionId: string,
  ) {
    return this.execute(() =>
      this.procedures.archiveDefinition(this.actor(request), definitionId),
    );
  }

  @Post('instances')
  startInstance(
    @Req() request: ProcedureRequest,
    @Body() input: StartProcedureInstanceInput,
  ) {
    return this.execute(() =>
      this.procedures.startInstance(this.actor(request), userStartInput(input)),
    );
  }

  @Post('internal/instances')
  @HttpCode(201)
  createInstanceFromExternal(
    @Req() request: any,
    @Body() input: CreateProcedureInstanceRequest,
  ) {
    // Internal endpoint for Maintenance module to create procedure instances
    // Gets tenantId from X-Tenant-ID header
    const tenantId = request.headers['x-tenant-id'] as string;
    if (!tenantId?.trim()) {
      throw new HttpException(
        { statusCode: 400, code: 'MISSING_TENANT', message: 'X-Tenant-ID header is required' },
        400,
      );
    }
    return this.execute(() => this.procedures.createInstance(tenantId, input));
  }

  /**
   * Dựng và công bố định nghĩa do phân hệ khác quản lý (luồng duyệt của Kinh doanh...). Service token; xem
   * `createManagedDefinition`.
   */
  @Post('internal/managed-definitions')
  @HttpCode(201)
  createManagedDefinition(@Req() request: any, @Body() input: CreateManagedProcedureDefinitionRequest) {
    const tenantId = this.internalTenant(request);
    return this.execute(() => this.procedures.createManagedDefinition(tenantId, input));
  }

  /** Kiểm tra Procedure còn phục vụ tenant (service token + entitlement đã qua ở guard). */
  @Get('internal/status')
  internalStatus(@Req() request: any) {
    this.internalTenant(request);
    return { ok: true };
  }

  /** Định nghĩa đã công bố + bản chụp, cho HRM gắn quy trình mà không đọc DB của Procedure. */
  @Get('internal/definitions/:definitionId')
  internalDefinition(
    @Req() request: any,
    @Param('definitionId') definitionId: string,
  ) {
    const tenantId = this.internalTenant(request);
    return this.execute(() =>
      this.procedures.getPublishedDefinitionForService(tenantId, definitionId),
    );
  }

  /** Tiến độ một hồ sơ cho HRM (thay cho việc HRM đọc procedure_schema.*). */
  @Get('internal/instances/:instanceId/progress')
  internalInstanceProgress(
    @Req() request: any,
    @Param('instanceId') instanceId: string,
    @Query('actorUserId') actorUserId?: string,
  ) {
    const tenantId = this.internalTenant(request);
    return this.execute(() =>
      this.procedures.getInstanceProgressForService(tenantId, instanceId, actorUserId),
    );
  }

  /** Các bước đã lọc của một hồ sơ cho Workspace; Workspace tự kiểm quyền xem công việc. */
  @Get('internal/instances/:instanceId/step-overview')
  internalInstanceStepOverview(@Req() request: any, @Param('instanceId') instanceId: string) {
    const tenantId = this.internalTenant(request);
    return this.execute(() => this.procedures.getInstanceStepOverviewForService(tenantId, instanceId));
  }

  /**
   * Module nguồn cập nhật thông tin nguồn của hồ sơ (D3-31), kể cả hồ sơ đã kết thúc. Body `{ sourceSummary }`,
   * `null` là xoá. Không ghi lịch sử bước.
   */
  @Put('internal/instances/:instanceId/source-summary')
  @HttpCode(200)
  internalUpdateSourceSummary(
    @Req() request: { headers: Record<string, unknown> },
    @Param('instanceId') instanceId: string,
    @Body() input: { sourceSummary?: unknown },
  ) {
    const tenantId = this.internalTenant(request);
    return this.execute(async () => {
      // Thiếu hẳn trường thì báo lỗi, không hiểu ngầm là xoá: xoá phải gửi `null` rõ ràng.
      if (!input || typeof input !== 'object' || !('sourceSummary' in input)) {
        throw new ProcedureEngineError('validation', 'Cần trường sourceSummary (gửi null để xoá thông tin nguồn).');
      }
      return this.procedures.updateSourceSummaryForService(tenantId, instanceId, input.sourceSummary);
    });
  }

  /**
   * Phân hệ nguồn huỷ hồ sơ đang chạy khi chứng từ gốc bị xoá (CRM xoá báo giá Chờ duyệt). Body
   * `{ reason, actorUserId?, actorName? }`; gọi lại khi đã huỷ vẫn 200; hồ sơ đã kết thúc khác thì 409.
   */
  @Post('internal/instances/:instanceId/cancel')
  @HttpCode(200)
  internalCancelInstance(
    @Req() request: { headers: Record<string, unknown> },
    @Param('instanceId') instanceId: string,
    @Body() input: { reason?: unknown; actorUserId?: unknown; actorName?: unknown },
  ) {
    const tenantId = this.internalTenant(request);
    return this.execute(() => this.procedures.cancelInstanceForService(tenantId, instanceId, input));
  }

  /**
   * HRM báo quản lý trực tiếp của một người vừa đổi (lệnh điều động): giao lại bước "quản lý trực tiếp của người khởi tạo" đang
   * chờ (chưa ai quyết định) của các hồ sơ người đó khởi tạo.
   */
  @Post('internal/initiators/:userId/refresh-managers')
  @HttpCode(200)
  internalRefreshInitiatorManagers(@Req() request: { headers: Record<string, unknown> }, @Param('userId') userId: string) {
    const tenantId = this.internalTenant(request);
    return this.execute(() => this.procedures.refreshInitiatorManagersForService(tenantId, userId));
  }

  /** Workspace hỏi trước khi huỷ hiệu lực công việc gắn hồ sơ (chỉ đọc). */
  @Get('internal/instances/:instanceId/reversal-check')
  internalReversalCheck(@Req() request: any, @Param('instanceId') instanceId: string) {
    const tenantId = this.internalTenant(request);
    return this.execute(() => this.procedures.checkReversalForService(tenantId, instanceId));
  }

  /**
   * Workspace nhờ đổi quy trình của công việc (đồng bộ để giao diện biết ngay kết quả). Luôn trả 200 cho
   * kết quả nghiệp vụ: `{ ok: true, instance, previous }` hoặc `{ ok: false, reason }`; lỗi hạ tầng là 5xx.
   */
  @Post('internal/workspace/work-items/:workItemId/replace-instance')
  @HttpCode(200)
  internalReplaceWorkItemInstance(
    @Req() request: any,
    @Param('workItemId') workItemId: string,
    @Body() input: ReplaceWorkItemInstanceRequest,
  ) {
    const tenantId = this.internalTenant(request);
    return this.execute(() =>
      this.procedures.replaceWorkspaceWorkItemInstance(tenantId, workItemId, input ?? ({} as ReplaceWorkItemInstanceRequest)),
    );
  }

  /**
   * Kho đọc mọi đơn vật tư xuất kho để thủ kho xử lý (chỉ đọc, service token). `?kind=purchase`: đơn mua để Kho
   * nhập mua theo hồ sơ (kèm cờ đã đủ người duyệt); mặc định và mọi giá trị khác là đơn xuất như trước.
   */
  @Get('internal/material-orders')
  internalIssueMaterialOrders(
    @Req() request: { headers: Record<string, unknown> },
    @Query('kind') kind?: string,
  ) {
    const tenantId = this.internalTenant(request);
    return this.execute(async () => ({
      items:
        kind === 'purchase'
          ? await this.procedures.listPurchaseMaterialOrdersForService(tenantId)
          : await this.procedures.listIssueMaterialOrdersForService(tenantId),
    }));
  }

  /** Đối soát hàng loạt (tối đa 100 mã): trạng thái và bước hiện tại. */
  @Post('internal/instances/status')
  @HttpCode(200)
  internalInstanceStatuses(
    @Req() request: any,
    @Body() input: { ids?: string[] },
  ) {
    const tenantId = this.internalTenant(request);
    return this.execute(() =>
      this.procedures.getInstanceStatusesForService(tenantId, input?.ids ?? []),
    );
  }

  /**
   * Tài chính hỏi trước khi ghi sổ / trả hồ sơ ở bước Tài chính: người này có đang
   * phụ trách bước không (chỉ đọc, service token).
   */
  @Post('internal/instances/:instanceId/steps/:stepInstanceId/can-act')
  @HttpCode(200)
  internalFinanceStepCanAct(
    @Req() request: any,
    @Param('instanceId') instanceId: string,
    @Param('stepInstanceId') stepInstanceId: string,
    @Body() input: ProcedureFinanceStepCanActRequest,
  ) {
    const tenantId = this.internalTenant(request);
    return this.execute(() =>
      this.procedures.canActOnFinanceStepForService(tenantId, instanceId, stepInstanceId, input),
    );
  }

  /**
   * Tài chính hỏi trước khi huỷ ghi sổ phiếu của bước Tài chính: hồ sơ có mở lại được về bước đó không (chỉ đọc, service
   * token). Query `activation` là lần kích hoạt của bước lúc phiếu đã ghi sổ.
   */
  @Get('internal/instances/:instanceId/steps/:stepInstanceId/unpost-check')
  internalFinanceStepUnpostCheck(
    @Req() request: any,
    @Param('instanceId') instanceId: string,
    @Param('stepInstanceId') stepInstanceId: string,
    @Query('activation') activation?: string,
  ) {
    const tenantId = this.internalTenant(request);
    return this.execute(() =>
      this.procedures.checkFinanceUnpostForService(tenantId, instanceId, stepInstanceId, Number(activation)),
    );
  }

  /**
   * Phân hệ nguồn (Kinh doanh) hỏi người đang đăng nhập duyệt / từ chối được hồ sơ tại chỗ không. Service token; cố ý
   * không đòi `module.access` của Quy trình; ở đây kiểm quyền theo phân công của hồ sơ.
   */
  @Post('internal/instances/:instanceId/decision-options')
  @HttpCode(200)
  internalDecisionOptions(
    @Req() request: { headers: Record<string, unknown> },
    @Param('instanceId') instanceId: string,
    @Body() input: ProcedureDecisionOptionsRequest,
  ) {
    const tenantId = this.internalTenant(request);
    return this.execute(() => this.procedures.getDecisionOptionsForService(tenantId, instanceId, input));
  }

  /** Phân hệ nguồn duyệt / từ chối thay mặt người đang đăng nhập; xử lý như `instances/:instanceId/actions`. */
  @Post('internal/instances/:instanceId/decision')
  @HttpCode(200)
  internalDecision(
    @Req() request: { headers: Record<string, unknown> },
    @Param('instanceId') instanceId: string,
    @Body() input: ProcedureDecisionRequest,
  ) {
    const tenantId = this.internalTenant(request);
    return this.execute(() => this.procedures.applyDecisionForService(tenantId, instanceId, input));
  }

  /** HRM hỏi: trong các hồ sơ này, người dùng này đang xử lý được hồ sơ nào (tối đa 100 mã). */
  @Post('internal/instances/actionable')
  @HttpCode(200)
  internalActionableInstances(
    @Req() request: any,
    @Body() input: { actorUserId?: string; ids?: string[] },
  ) {
    const tenantId = this.internalTenant(request);
    return this.execute(async () => ({
      instanceIds: await this.procedures.getActionableInstanceIdsForService(
        tenantId,
        input?.actorUserId ?? '',
        input?.ids ?? [],
      ),
    }));
  }

  /** HRM hỏi: người dùng này tham gia hồ sơ nào (để mở luồng trao đổi của đơn cho cả người chưa/đã xử lý bước của mình). */
  @Post('internal/instances/participating')
  @HttpCode(200)
  internalParticipatingInstances(
    @Req() request: any,
    @Body() input: { actorUserId?: string; ids?: string[] },
  ) {
    const tenantId = this.internalTenant(request);
    return this.execute(async () => ({
      instanceIds: await this.procedures.getParticipatingInstanceIdsForService(
        tenantId,
        input?.actorUserId ?? '',
        input?.ids ?? [],
      ),
    }));
  }

  /**
   * Duyệt / không duyệt hàng loạt (tối đa 50 hồ sơ). Luôn 200 khi yêu cầu hợp lệ: `{ done, skipped }`, mỗi hồ sơ bỏ
   * qua có lý do; yêu cầu sai (thiếu lý do khi không duyệt, quá 50 hồ sơ…) là 400.
   */
  @Post('instances/bulk-action')
  @HttpCode(200)
  bulkAction(@Req() request: ProcedureRequest, @Body() input: ProcedureBulkActionRequest) {
    return this.execute(() => this.procedures.bulkApplyAction(this.actor(request), input));
  }

  @Post('instances/:instanceId/actions')
  @HttpCode(200)
  applyAction(
    @Req() request: ProcedureRequest,
    @Param('instanceId') instanceId: string,
    @Body() input: ApplyProcedureActionRequest,
  ) {
    return this.execute(() =>
      this.procedures.applyAction(this.actor(request), instanceId, input),
    );
  }

  /**
   * Hồ sơ lịch sử chuyển từ 1Office, theo trang: tab `status` (completed | cancelled | all), tìm `q`, ngày mở `from`/`to`
   * (YYYY-MM-DD), `sort` (newest | oldest), `offset`, `limit` (tối đa 100). Không nằm trong `/workspace`.
   */
  @Get('history')
  history(@Req() request: ProcedureRequest, @Query() query: Record<string, string | undefined>) {
    const number = (value: string | undefined) => (value === undefined || value === '' ? undefined : Number(value));
    return this.execute(() =>
      this.procedures.listHistory(this.actor(request), {
        status: (query['status'] || undefined) as ProcedureHistoryQuery['status'],
        q: query['q'],
        from: query['from'] || undefined,
        to: query['to'] || undefined,
        sort: (query['sort'] || undefined) as ProcedureHistoryQuery['sort'],
        offset: number(query['offset']),
        limit: number(query['limit']),
      }),
    );
  }

  /** Tra cứu hồ sơ (`ProcedureInstanceRowsResponse`): `status`, `q`, ngày mở `from`/`to` như `GET history`. */
  @Get('instances')
  instanceRows(@Req() request: ProcedureRequest, @Query() query: Record<string, string | undefined>) {
    return this.execute(() =>
      this.procedures.listInstanceRows(this.actor(request), {
        status: (query['status'] || undefined) as ProcedureHistoryQuery['status'],
        q: query['q'],
        from: query['from'] || undefined,
        to: query['to'] || undefined,
      }),
    );
  }

  /** Một hồ sơ của người tham gia (kể cả hồ sơ lịch sử 1Office, chỉ đọc): để mở / làm mới đúng hồ sơ đó. */
  @Get('instances/:instanceId')
  getInstance(@Req() request: ProcedureRequest, @Param('instanceId') instanceId: string) {
    return this.execute(() => this.procedures.getInstance(this.actor(request), instanceId));
  }

  /** Dịch vụ realtime hỏi (bằng cookie của người dùng) trước khi cho vào phòng của hồ sơ. */
  @Get('instances/:instanceId/chat-access')
  chatAccess(@Req() request: ProcedureRequest, @Param('instanceId') instanceId: string) {
    return this.execute(() => this.procedures.getChatAccess(this.actor(request), instanceId));
  }

  @Post('instances/:instanceId/comments')
  @HttpCode(201)
  postComment(
    @Req() request: ProcedureRequest,
    @Param('instanceId') instanceId: string,
    @Body() input: PostProcedureCommentRequest,
  ) {
    return this.execute(() =>
      this.procedures.postComment(this.actor(request), instanceId, input),
    );
  }

  /** Sửa trao đổi của chính mình trong 15 phút sau khi gửi (người nhắc tên mới nhận thông báo, người cũ không nhận lại). */
  @Patch('instances/:instanceId/comments/:commentId')
  editComment(
    @Req() request: ProcedureRequest,
    @Param('instanceId') instanceId: string,
    @Param('commentId') commentId: string,
    @Body() input: EditProcedureCommentRequest,
  ) {
    return this.execute(() =>
      this.procedures.editComment(this.actor(request), instanceId, commentId, input),
    );
  }

  /**
   * Xoá trao đổi: người viết hoặc quản trị quy trình. Dùng POST thay vì DELETE để mang lý do (tuỳ chọn) trong body. Trao đổi biến mất
   * khỏi mọi phản hồi; chỉ còn dấu vết kiểm toán không mang nội dung.
   */
  @Post('instances/:instanceId/comments/:commentId/delete')
  @HttpCode(200)
  deleteComment(
    @Req() request: ProcedureRequest,
    @Param('instanceId') instanceId: string,
    @Param('commentId') commentId: string,
    @Body() input: DeleteProcedureCommentRequest,
  ) {
    return this.execute(() =>
      this.procedures.deleteComment(this.actor(request), instanceId, commentId, input),
    );
  }

  @Post('instances/:instanceId/delegations')
  @HttpCode(201)
  delegate(
    @Req() request: ProcedureRequest,
    @Param('instanceId') instanceId: string,
    @Body() input: CreateProcedureDelegationRequest,
  ) {
    return this.execute(() =>
      this.procedures.delegate(this.actor(request), instanceId, input),
    );
  }

  /** Huỷ hiệu lực hồ sơ đã hoàn thành (chỉ admin); module liên kết tự hoàn tác. */
  @Post('instances/:instanceId/reverse')
  @HttpCode(200)
  reverseInstance(
    @Req() request: ProcedureRequest,
    @Param('instanceId') instanceId: string,
    @Body() input: ReverseProcedureInstanceRequest,
  ) {
    return this.execute(() =>
      this.procedures.reverseInstance(this.actor(request), instanceId, input),
    );
  }

  /**
   * Xoá đơn (xoá mềm): người giữ vai A của đơn hoặc quản trị, đơn chưa hoàn thành, bắt buộc lý do.
   * Dùng POST thay vì DELETE để mang lý do trong body.
   */
  @Post('instances/:instanceId/delete')
  @HttpCode(204)
  deleteInstance(
    @Req() request: ProcedureRequest,
    @Param('instanceId') instanceId: string,
    @Body() input: DeleteProcedureInstanceRequest,
  ) {
    return this.execute(() =>
      this.procedures.deleteInstance(this.actor(request), instanceId, input),
    );
  }

  /** Đổi công việc liên kết của đơn sang dự án / công việc cha khác (Workspace xử lý bất đồng bộ). */
  @Post('instances/:instanceId/workspace-relink')
  @HttpCode(200)
  relinkWorkspace(
    @Req() request: ProcedureRequest,
    @Param('instanceId') instanceId: string,
    @Body() input: RelinkProcedureWorkspaceRequest,
  ) {
    return this.execute(() =>
      this.procedures.relinkWorkspace(this.actor(request), instanceId, input),
    );
  }

  @Delete('definitions/:definitionId')
  @HttpCode(204)
  deleteDefinition(@Req() request: ProcedureRequest, @Param('definitionId') definitionId: string) {
    return this.execute(() => this.procedures.deleteDefinition(this.actor(request), definitionId));
  }

  /** Nút "Kiểm lại tồn kho": chạy lại phép kiểm vật tư cho bước hiện tại. */
  @Post('instances/:instanceId/material-check')
  @HttpCode(200)
  recheckMaterials(@Req() request: ProcedureRequest, @Param('instanceId') instanceId: string) {
    return this.execute(() =>
      this.procedures.recheckStepMaterials(this.actor(request), instanceId),
    );
  }

  @Post('instances/:instanceId/subtasks')
  @HttpCode(200)
  setSubtasks(
    @Req() request: ProcedureRequest,
    @Param('instanceId') instanceId: string,
    @Body() input: SetProcedureSubtasksRequest,
  ) {
    return this.execute(() =>
      this.procedures.setSubtasks(this.actor(request), instanceId, input),
    );
  }

  /** Vai E chọn thiết bị cho hồ sơ, ngay lúc chạy. */
  @Post('instances/:instanceId/asset')
  @HttpCode(200)
  setInstanceAsset(
    @Req() request: ProcedureRequest,
    @Param('instanceId') instanceId: string,
    @Body() input: { assetCode?: string },
  ) {
    return this.execute(() =>
      this.procedures.setInstanceAsset(this.actor(request), instanceId, input?.assetCode ?? ''),
    );
  }

  /** Mở hồ sơ xin vật tư cho một đầu việc. Không ghi sổ kho — xem application. */
  @Post('instances/:instanceId/material-requests')
  @HttpCode(201)
  requestMaterials(
    @Req() request: ProcedureRequest,
    @Param('instanceId') instanceId: string,
    @Body() input: RequestProcedureMaterialsRequest,
  ) {
    return this.execute(() =>
      this.procedures.requestSubtaskMaterials(this.actor(request), instanceId, input),
    );
  }

  @Post('instances/:instanceId/subtasks/:subtaskId/complete')
  @HttpCode(200)
  completeSubtask(
    @Req() request: ProcedureRequest,
    @Param('instanceId') instanceId: string,
    @Param('subtaskId') subtaskId: string,
  ) {
    return this.execute(() =>
      this.procedures.completeSubtask(this.actor(request), instanceId, subtaskId),
    );
  }

  @Post('instances/:instanceId/subtasks/:subtaskId/cancel')
  @HttpCode(200)
  cancelSubtask(
    @Req() request: ProcedureRequest,
    @Param('instanceId') instanceId: string,
    @Param('subtaskId') subtaskId: string,
  ) {
    return this.execute(() =>
      this.procedures.cancelSubtask(this.actor(request), instanceId, subtaskId),
    );
  }

  @Get('instances/:instanceId/attachments')
  listAttachments(@Req() request: ProcedureRequest, @Param('instanceId') instanceId: string) {
    return this.execute(() => this.attachments.list(this.actor(request), instanceId));
  }

  /** URL xem trước inline của một tệp đính kèm (cùng quyền với danh sách tệp). */
  @Get('instances/:instanceId/attachments/:attachmentId/preview')
  previewAttachment(
    @Req() request: ProcedureRequest,
    @Param('instanceId') instanceId: string,
    @Param('attachmentId') attachmentId: string,
  ) {
    return this.execute(() => this.attachments.previewTicket(this.actor(request), instanceId, attachmentId));
  }

  @Post('instances/:instanceId/attachments')
  createAttachment(
    @Req() request: ProcedureRequest,
    @Param('instanceId') instanceId: string,
    @Body() input: CreateProcedureAttachmentRequest,
  ) {
    return this.execute(() => this.attachments.create(this.actor(request), instanceId, input));
  }
  /**
   * Xoá (mềm) một tài liệu đính kèm, kèm lý do tuỳ chọn. Dùng POST thay vì DELETE để mang lý do trong body (như xoá đơn).
   * Gọi lại với tệp đã xoá trả 200 với `alreadyDeleted: true`.
   */
  @Post('instances/:instanceId/attachments/:attachmentId/delete')
  @HttpCode(200)
  deleteAttachment(
    @Req() request: ProcedureRequest,
    @Param('instanceId') instanceId: string,
    @Param('attachmentId') attachmentId: string,
    @Body() input: DeleteProcedureAttachmentRequest,
  ) {
    return this.execute(() =>
      this.procedures.deleteAttachment(this.actor(request), instanceId, attachmentId, input),
    );
  }

  /** Trình duyệt báo đã tải tệp lên xong; đơn gắn dự án thì tệp được đưa sang tài liệu dự án. */
  @Post('instances/:instanceId/attachments/:attachmentId/complete')
  @HttpCode(200)
  completeAttachment(
    @Req() request: ProcedureRequest,
    @Param('instanceId') instanceId: string,
    @Param('attachmentId') attachmentId: string,
  ) {
    return this.execute(() =>
      this.attachments.complete(this.actor(request), instanceId, attachmentId),
    );
  }


  private internalTenant(request: any): string {
    const tenantId = request.headers['x-tenant-id'] as string;
    if (!tenantId?.trim()) {
      throw new HttpException(
        { statusCode: 400, code: 'MISSING_TENANT', message: 'X-Tenant-ID header is required' },
        400,
      );
    }
    return tenantId;
  }

  private actor(request: ProcedureRequest): ProcedureActor {
    if (!request.procedureActor) {
      throw new HttpException(
        { statusCode: 401, code: 'UNAUTHENTICATED', message: 'Thiếu trusted procedure context.' },
        401,
      );
    }
    return request.procedureActor;
  }

  private async execute<TValue>(
    operation: () => Promise<TValue>,
  ): Promise<TValue> {
    try {
      return await operation();
    } catch (error) {
      if (!(error instanceof ProcedureEngineError)) throw error;
      const status = {
        validation: 400,
        forbidden: 403,
        not_found: 404,
        conflict: 409,
      }[error.code];
      throw new HttpException(
        { statusCode: status, message: error.message, error: error.code },
        status,
      );
    }
  }
}
