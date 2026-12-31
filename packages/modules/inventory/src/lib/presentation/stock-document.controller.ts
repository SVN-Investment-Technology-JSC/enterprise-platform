import { Body, Controller, Get, HttpCode, HttpException, Param, Patch, Post, Query, Req } from '@nestjs/common';
import type {
  CreateStockDocumentRequest,
  RejectIssueRequestRequest,
  RejectStockDocumentRequest,
  StockDocumentStatus,
  StockDocumentType,
  UpdateStockDocumentRequest,
} from '@enterprise-platform/contracts-inventory';
import type { InventoryActor } from '../application/inventory.application.js';
import { StockDocumentService } from '../application/stock-document.service.js';
import { toInventoryError } from '../domain/inventory.error.js';

interface InventoryRequest {
  inventoryActor?: InventoryActor;
}

/**
 * Chứng từ kho (`v1/stock-documents`). Quyền theo đường dẫn ở guard của
 * inventory-api: ghi cần `inventory.transaction.write`, duyệt và từ chối cần
 * `inventory.document.approve`; service kiểm lại lần nữa trên actor.
 */
@Controller('v1/stock-documents')
export class StockDocumentController {
  constructor(private readonly documents: StockDocumentService) {}

  @Get()
  list(
    @Req() request: InventoryRequest,
    @Query('docType') docType?: string,
    @Query('status') status?: string,
    @Query('warehouseCode') warehouseCode?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('docTypes') docTypes?: string,
    @Query('sourceType') sourceType?: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
  ) {
    return this.execute(() =>
      this.documents.list(this.actor(request), {
        docType: (docType || undefined) as StockDocumentType | undefined,
        // Danh sách loại cách nhau bằng dấu phẩy, ví dụ ISSUE_SALES,ISSUE_WARRANTY.
        docTypes: docTypes
          ? (docTypes.split(',').map((item) => item.trim()).filter(Boolean) as StockDocumentType[])
          : undefined,
        status: (status || undefined) as StockDocumentStatus | undefined,
        warehouseCode: warehouseCode || undefined,
        sourceType: sourceType || undefined,
        fromDate: fromDate || undefined,
        toDate: toDate || undefined,
        limit: limit ? Number(limit) : undefined,
        offset: offset ? Number(offset) : undefined,
      }),
    );
  }

  /** Tình trạng hàng của các phiếu yêu cầu xuất (`?ids=a,b`, tối đa 100); khai báo trước `:id` để không bị bắt nhầm. */
  @Get('issue-readiness')
  issueReadiness(@Req() request: InventoryRequest, @Query('ids') ids?: string) {
    const list = (ids ?? '').split(',').map((item) => item.trim()).filter(Boolean);
    return this.execute(() => this.documents.issueReadiness(this.actor(request), list));
  }

  @Get(':id')
  get(@Req() request: InventoryRequest, @Param('id') id: string) {
    return this.execute(() => this.documents.get(this.actor(request), id));
  }

  @Post()
  @HttpCode(201)
  create(@Req() request: InventoryRequest, @Body() body: CreateStockDocumentRequest) {
    return this.execute(() => this.documents.create(this.actor(request), body));
  }

  @Patch(':id')
  update(
    @Req() request: InventoryRequest,
    @Param('id') id: string,
    @Body() body: UpdateStockDocumentRequest,
  ) {
    return this.execute(() => this.documents.update(this.actor(request), id, body));
  }

  @Post(':id/submit')
  @HttpCode(200)
  submit(@Req() request: InventoryRequest, @Param('id') id: string) {
    return this.execute(() => this.documents.submit(this.actor(request), id));
  }

  /** Người lập thu hồi chứng từ đang Chờ duyệt về Nháp để sửa. */
  @Post(':id/withdraw')
  @HttpCode(200)
  withdraw(@Req() request: InventoryRequest, @Param('id') id: string) {
    return this.execute(() => this.documents.withdraw(this.actor(request), id));
  }

  @Post(':id/approve')
  @HttpCode(200)
  approve(@Req() request: InventoryRequest, @Param('id') id: string) {
    return this.execute(() => this.documents.approve(this.actor(request), id));
  }

  @Post(':id/reject')
  @HttpCode(200)
  reject(
    @Req() request: InventoryRequest,
    @Param('id') id: string,
    @Body() body: RejectStockDocumentRequest,
  ) {
    return this.execute(() => this.documents.reject(this.actor(request), id, body));
  }

  /** Thủ kho từ chối phiếu yêu cầu xuất do phân hệ khác gửi sang; lý do bắt buộc, quyền ghi phát sinh kho. */
  @Post(':id/reject-request')
  @HttpCode(200)
  rejectRequest(@Req() request: InventoryRequest, @Param('id') id: string, @Body() body: RejectIssueRequestRequest) {
    return this.execute(() => this.documents.rejectIssueRequest(this.actor(request), id, body));
  }

  @Post(':id/post')
  @HttpCode(200)
  post(@Req() request: InventoryRequest, @Param('id') id: string) {
    return this.execute(() => this.documents.post(this.actor(request), id));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@Req() request: InventoryRequest, @Param('id') id: string) {
    return this.execute(() => this.documents.cancel(this.actor(request), id));
  }

  /** Tạo chứng từ đảo của chứng từ đã ghi sổ và ghi sổ ngay. */
  @Post(':id/reverse')
  @HttpCode(201)
  reverse(@Req() request: InventoryRequest, @Param('id') id: string) {
    return this.execute(() => this.documents.reverse(this.actor(request), id));
  }

  private actor(request: InventoryRequest): InventoryActor {
    if (!request.inventoryActor) {
      throw new HttpException(
        { statusCode: 401, code: 'UNAUTHENTICATED', message: 'Thiếu trusted inventory context.' },
        401,
      );
    }
    return request.inventoryActor;
  }

  private async execute<TValue>(operation: () => Promise<TValue>): Promise<TValue> {
    try {
      return await operation();
    } catch (error) {
      // Trùng serial ở tầng DB (23505) cũng trả 409 thay vì 500.
      const known = toInventoryError(error);
      if (!known) throw error;
      throw new HttpException(
        {
          ...known.details,
          statusCode: known.statusCode,
          code: known.code,
          message: known.message,
        },
        known.statusCode,
      );
    }
  }
}
