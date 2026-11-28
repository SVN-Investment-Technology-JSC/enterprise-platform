import { Body, Controller, Get, HttpCode, HttpException, Param, Post, Query, Req } from '@nestjs/common';
import type {
  InternalCancelIssueRequest,
  InternalChangeQualityRequest,
  InternalIssueRequest,
  InternalIssueReturnRequest,
  InternalReturnReceiptRequest,
  InternalStockDocumentRequest,
} from '@enterprise-platform/contracts-inventory';
import type { InventoryActor } from '../application/inventory.application.js';
import { AssetDocumentService } from '../application/asset-document.service.js';
import { QualityService } from '../application/quality.service.js';
import { StockDocumentService } from '../application/stock-document.service.js';
import { toInventoryError } from '../domain/inventory.error.js';

interface InventoryRequest {
  inventoryActor?: InventoryActor;
}

/**
 * Chứng từ kho do Bán hàng yêu cầu (T1-25, T1-26), gọi service-to-service qua
 * route `internal/`. Các API tạo chứng từ bắt buộc `idempotencyKey`: cùng khoá
 * cùng nội dung trả chứng từ đã tạo, khác nội dung thì 409. Bảo hành (T6-05)
 * thêm điều chuyển, xuất khác và đổi chất lượng thay người kiểm định.
 */
@Controller('v1/internal')
export class InternalDocumentsController {
  constructor(
    private readonly documents: StockDocumentService,
    private readonly quality: QualityService,
    private readonly assetDocuments: AssetDocumentService,
  ) {}

  /** Tài liệu của thiết bị (chỉ đọc) cho Bảo hành; siêu dữ liệu và URL tải ký 5 phút. */
  @Get('materials/:materialId/documents')
  listMaterialDocuments(@Req() request: InventoryRequest, @Param('materialId') materialId: string) {
    return this.execute(() => this.assetDocuments.listForService(this.actor(request), materialId));
  }

  /** Chứng từ xuất nháp (xuất bán hoặc xuất bảo hành) gắn giữ hàng và nguồn. */
  @Post('issue-requests')
  @HttpCode(200)
  createIssueRequest(@Req() request: InventoryRequest, @Body() body: InternalIssueRequest) {
    return this.execute(() => this.documents.createIssueRequest(this.actor(request), body));
  }

  /**
   * Trạng thái chứng từ của các nguồn (`?sourceType=crm_delivery&sourceIds=a,b`) để phân hệ nguồn đối soát khi lỡ
   * sự kiện; chứng từ đã ghi sổ kèm dòng như `inventory.stock.issued`.
   */
  @Get('issue-requests')
  listIssueRequests(
    @Req() request: InventoryRequest,
    @Query('sourceType') sourceType?: string,
    @Query('sourceIds') sourceIds?: string,
  ) {
    return this.execute(() => this.documents.issueRequestStatuses(this.actor(request), { sourceType, sourceIds }));
  }

  /**
   * Phân hệ nguồn huỷ yêu cầu xuất Kho chưa ghi sổ (Nháp, Chờ duyệt, Đã duyệt, Từ chối) của mình; gọi lại khi đã huỷ
   * trả chứng từ đã huỷ; đã ghi sổ thì 409 `ISSUE_REQUEST_POSTED`.
   */
  @Post('issue-requests/:id/cancel')
  @HttpCode(200)
  cancelIssueRequest(
    @Req() request: InventoryRequest,
    @Param('id') id: string,
    @Body() body: InternalCancelIssueRequest,
  ) {
    return this.execute(() => this.documents.cancelIssueRequest(this.actor(request), id, body));
  }

  /**
   * Phân hệ nguồn yêu cầu nhập trả phần còn lại của chứng từ xuất đã ghi sổ (đơn bán huỷ sau khi xuất): phiếu nhập trả
   * hàng bán NHÁP cùng kho, cùng nguồn; thủ kho sửa số lượng, kho rồi ghi sổ. Khác `return-receipts` (bảo hành: ghi sổ
   * ngay vào kho cách ly).
   */
  @Post('issue-requests/:id/return')
  @HttpCode(200)
  createIssueReturn(
    @Req() request: InventoryRequest,
    @Param('id') id: string,
    @Body() body: InternalIssueReturnRequest,
  ) {
    return this.execute(() => this.documents.createIssueReturn(this.actor(request), id, body));
  }

  /** Nhập trả vào kho cách ly, ghi sổ ngay, hàng Chờ kiểm định. */
  @Post('return-receipts')
  @HttpCode(200)
  createReturnReceipt(@Req() request: InventoryRequest, @Body() body: InternalReturnReceiptRequest) {
    return this.execute(() => this.documents.receiveReturn(this.actor(request), body));
  }

  /** Điều chuyển (ghi sổ ngay) hoặc xuất khác (gửi duyệt) có nguồn. */
  @Post('stock-documents')
  @HttpCode(200)
  createStockDocument(@Req() request: InventoryRequest, @Body() body: InternalStockDocumentRequest) {
    return this.execute(() => this.documents.createInternalDocument(this.actor(request), body));
  }

  /** Đổi chất lượng serial; lý do bắt buộc, `actorUserId` ghi vào lịch sử. */
  @Post('serials/:serial/quality')
  @HttpCode(200)
  changeSerialQuality(
    @Req() request: InventoryRequest,
    @Param('serial') serial: string,
    @Body() body: InternalChangeQualityRequest,
  ) {
    return this.execute(() => this.quality.changeSerialForService(this.actor(request), serial, body));
  }

  /** Đổi chất lượng lô (hàng nhập trả không theo serial). */
  @Post('lots/:id/quality')
  @HttpCode(200)
  changeLotQuality(@Req() request: InventoryRequest, @Param('id') id: string, @Body() body: InternalChangeQualityRequest) {
    return this.execute(() => this.quality.changeLotForService(this.actor(request), id, body));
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
        { ...known.details, statusCode: known.statusCode, code: known.code, message: known.message },
        known.statusCode,
      );
    }
  }
}
