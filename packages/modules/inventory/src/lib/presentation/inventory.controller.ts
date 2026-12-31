import { Body, Controller, Delete, Get, HttpCode, HttpException, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { canSeeCost } from '../application/inventory-insight.service.js';
import type {
  AddAssetBomRequest,
  CreateAssetDocumentRequest,
  CreateAssetRequest,
  CreateMaterialRequest,
  ImportMaterialsRequest,
  CreateStockReservationRequest,
  CreateWarehouseRequest,
  InstallItemRequest,
  InventorySettingsKey,
  IssueStockRequest,
  MovementBatchRequest,
  RegisterSerialsRequest,
  AssignSerialsRequest,
  EnableSerialTrackingRequest,
  ReturnItemToStockRequest,
  StockDocumentLotInput,
  TransferStockRequest,
  UninstallMaterialRequest,
  UpdateAssetRequest,
  UpdateMaterialRequest,
  UpdateSerialRequest,
  UpdateSettingsRequest,
  UpdateWarehouseRequest,
  MovementCounterparty,
  CreateAssetTestRecordRequest,
  AssignCustodyRequest,
} from '@enterprise-platform/contracts-inventory';
import { AssetDocumentService } from '../application/asset-document.service.js';
import { InventoryApplication, type InventoryActor } from '../application/inventory.application.js';
import { toInventoryError } from '../domain/inventory.error.js';

interface InventoryRequest {
  inventoryActor?: InventoryActor;
}

@Controller('v1')
export class InventoryController {
  constructor(
    private readonly app: InventoryApplication,
    private readonly documents: AssetDocumentService,
  ) {}

  @Get('warehouses')
  listWarehouses(@Req() request: InventoryRequest) {
    return this.execute(() => this.app.listWarehouses(this.actor(request)));
  }

  @Get('capabilities')
  capabilities(@Req() request: InventoryRequest) {
    const actor = this.actor(request);
    return {
      canManage: actor.canManage,
      canDeleteMaterial: actor.canManage && actor.canDeleteMaterial === true,
      canWriteTransactions: actor.canManage || actor.canWriteTransactions === true,
      canWriteQuality: actor.canWriteQuality ?? actor.canManage,
      canApproveDocuments: actor.canApproveDocuments ?? actor.canManage,
      canReadCost: canSeeCost(actor),
      canWriteCost: actor.canWriteCost ?? actor.canManage,
      canReverseDocuments: (actor.canApproveDocuments ?? actor.canManage) && actor.canReverseDocuments === true,
      canCreateStocktake: actor.canCreateStocktake ?? actor.canManage,
      canApproveStocktake: actor.canApproveStocktake ?? actor.canManage,
    };
  }

  /** Danh sách ứng viên tham gia tổ kiểm đếm kèm cờ phân quyền hasWarehouseAccess */
  @Get('auditor-candidates')
  listAuditorCandidates(@Req() request: InventoryRequest) {
    return this.execute(() => this.app.listAuditorCandidates(this.actor(request)));
  }

  /** Gồm cả kho đã ngừng dùng — cho màn Cài đặt. */
  @Get('warehouses/all')
  listAllWarehouses(@Req() request: InventoryRequest) {
    return this.execute(() => this.app.listAllWarehouses(this.actor(request)));
  }

  @Post('warehouses')
  createWarehouse(@Req() request: InventoryRequest, @Body() body: CreateWarehouseRequest) {
    return this.execute(() => this.app.createWarehouse(this.actor(request), body));
  }

  @Patch('warehouses/:code')
  updateWarehouse(
    @Req() request: InventoryRequest,
    @Param('code') code: string,
    @Body() body: UpdateWarehouseRequest,
  ) {
    return this.execute(() => this.app.updateWarehouse(this.actor(request), code, body));
  }

  @Get('warehouses/:code')
  getWarehouse(@Req() request: InventoryRequest, @Param('code') code: string) {
    return this.execute(() => this.app.getWarehouse(this.actor(request), code));
  }

  @Get('warehouses/:code/stock')
  listStock(@Req() request: InventoryRequest, @Param('code') code: string) {
    return this.execute(() => this.app.listStockByWarehouse(this.actor(request), code));
  }

  @Get('materials')
  listMaterials(
    @Req() request: InventoryRequest,
    @Query('all') all?: string,
    @Query('locationText') locationText?: string,
  ) {
    const includeInactive = all === 'true' || all === '1';
    return this.execute(() =>
      this.app.listMaterials(this.actor(request), includeInactive, { locationText }),
    );
  }

  /** Mã dự kiến cho mặt hàng sắp tạo. Khai báo trước `materials/:code` để không bị route theo mã nuốt. */
  @Get('materials/next-code')
  previewMaterialCode(@Req() request: InventoryRequest, @Query('group') group?: string) {
    return this.execute(() => this.app.previewMaterialCode(this.actor(request), group));
  }

  @Get('materials/:code')
  getMaterial(@Req() request: InventoryRequest, @Param('code') code: string) {
    return this.execute(() => this.app.getMaterial(this.actor(request), code));
  }

  @Post('materials')
  createMaterial(@Req() request: InventoryRequest, @Body() input: CreateMaterialRequest) {
    return this.execute(() => this.app.createMaterial(this.actor(request), input));
  }

  @Post('materials/import')
  importMaterials(@Req() request: InventoryRequest, @Body() input: ImportMaterialsRequest) {
    return this.execute(() => this.app.importMaterials(this.actor(request), input));
  }

  @Patch('materials/:code')
  updateMaterial(
    @Req() request: InventoryRequest,
    @Param('code') code: string,
    @Body() input: UpdateMaterialRequest,
  ) {
    return this.execute(() => this.app.updateMaterial(this.actor(request), code, input));
  }

  /** Ngừng dùng vật tư: chỉ hạ cờ hoạt động, lịch sử giữ nguyên. */
  @Delete('materials/:code')
  retireMaterial(@Req() request: InventoryRequest, @Param('code') code: string) {
    return this.execute(() => this.app.retireMaterial(this.actor(request), code));
  }

  /** Xoá hẳn vật tư chưa có liên kết nào (dữ liệu rác, tạo nhầm); còn liên kết thì từ chối. */
  @Delete('materials/:code/permanent')
  deleteMaterial(@Req() request: InventoryRequest, @Param('code') code: string) {
    return this.execute(() => this.app.deleteMaterial(this.actor(request), code));
  }

  /** Lịch sử nhập/xuất của một mã vật tư, cho màn chi tiết. */
  /** Danh mục hợp nhất: vật tư kho và thiết bị chung một danh sách. */
  @Get('items')
  listItems(@Req() request: InventoryRequest) {
    return this.execute(() => this.app.listItems(this.actor(request)));
  }

  /** Lắp vật tư từ kho vào một thiết bị — một lệnh xuất. */
  @Post('items/:code/install')
  @HttpCode(200)
  installItem(
    @Req() request: InventoryRequest,
    @Param('code') code: string,
    @Body() body: InstallItemRequest,
  ) {
    return this.execute(() => this.app.installItem(this.actor(request), code, body));
  }

  /** Hồ sơ đầy đủ của một mã bất kỳ — kho hay đã lắp đều mở được. */
  @Get('items/:code')
  getItemProfile(@Req() request: InventoryRequest, @Param('code') code: string) {
    return this.execute(() => this.app.getItemProfile(this.actor(request), code));
  }

  @Patch('items/:code')
  updateItemProfile(
    @Req() request: InventoryRequest,
    @Param('code') code: string,
    @Body() body: UpdateAssetRequest,
  ) {
    return this.execute(() => this.app.updateItemProfile(this.actor(request), code, body));
  }

  /** Vật tư đang lắp trên từng thiết bị, suy từ sổ cái. */
  @Get('installations')
  listInstalled(@Req() request: InventoryRequest) {
    return this.execute(() => this.app.listInstalled(this.actor(request)));
  }

  /** Tháo một đơn vị đang lắp khỏi cây, nhập ngược về kho. */
  @Post('items/:code/uninstall')
  @HttpCode(200)
  uninstallMaterial(
    @Req() request: InventoryRequest,
    @Param('code') code: string,
    @Body() body: UninstallMaterialRequest,
  ) {
    return this.execute(() => this.app.uninstallMaterial(this.actor(request), code, body));
  }

  /** Thanh lý: tháo khỏi cây và nhập về kho được chọn. */
  @Post('items/:code/return')
  @HttpCode(200)
  returnItem(
    @Req() request: InventoryRequest,
    @Param('code') code: string,
    @Body() body: ReturnItemToStockRequest,
  ) {
    return this.execute(() => this.app.returnItemToStock(this.actor(request), code, body));
  }

  @Get('materials/:code/history')
  listMaterialHistory(
    @Req() request: InventoryRequest,
    @Param('code') code: string,
    @Query('limit') limit?: string,
  ) {
    return this.execute(() =>
      this.app.listMaterialHistory(this.actor(request), code, Number(limit) || 50),
    );
  }

  @Get('materials/:code/stock')
  getStockLevel(
    @Req() request: InventoryRequest,
    @Param('code') code: string,
    @Query('warehouseCode') warehouseCode: string,
  ) {
    return this.execute(() => this.app.getStockLevel(this.actor(request), code, warehouseCode));
  }

  @Get('assets')
  listAssets(@Req() request: InventoryRequest) {
    return this.execute(() => this.app.listAssets(this.actor(request)));
  }

  @Get('assets/:code')
  getAsset(@Req() request: InventoryRequest, @Param('code') code: string) {
    return this.execute(() => this.app.getAsset(this.actor(request), code));
  }

  @Post('assets')
  createAsset(@Req() request: InventoryRequest, @Body() input: CreateAssetRequest) {
    return this.execute(() => this.app.createAsset(this.actor(request), input));
  }

  /** Thanh lý thiết bị: xoá hẳn nếu chưa có thiết bị con, ngược lại đánh dấu DISPOSED. */
  @Delete('assets/:code')
  retireAsset(@Req() request: InventoryRequest, @Param('code') code: string) {
    return this.execute(() => this.app.retireAsset(this.actor(request), code));
  }

  @Patch('assets/:code')
  updateAsset(
    @Req() request: InventoryRequest,
    @Param('code') code: string,
    @Body() input: UpdateAssetRequest,
  ) {
    return this.execute(() => this.app.updateAsset(this.actor(request), code, input));
  }

  @Post('receipts')
  @HttpCode(201)
  receiveStock(
    @Req() request: InventoryRequest,
    @Body()
    body: {
      warehouseCode: string;
      materialCode: string;
      quantity: number;
      unitCost?: number;
      referenceType?: string;
      referenceId?: string;
      note?: string;
      /** Lô nhận vào: tạo lô mới hoặc cộng vào lô cùng số lô. */
      lot?: StockDocumentLotInput;
      /** Serial nhận vào cùng phiếu, số phần tử bằng số lượng. */
      serials?: readonly string[];
      counterparty?: MovementCounterparty;
    },
  ) {
    return this.execute(() => this.app.receiveStock(this.actor(request), body));
  }

  @Post('issues')
  @HttpCode(201)
  issueStock(
    @Req() request: InventoryRequest,
    @Body() body: IssueStockRequest,
  ) {
    return this.execute(() => this.app.issueStock(this.actor(request), body));
  }

  @Post('movements/batch')
  @HttpCode(201)
  recordMovementLines(
    @Req() request: InventoryRequest,
    @Body() body: MovementBatchRequest,
  ) {
    return this.execute(() => this.app.recordMovementLines(this.actor(request), body));
  }

  @Post('transfers')
  @HttpCode(201)
  transferStock(
    @Req() request: InventoryRequest,
    @Body() body: TransferStockRequest,
  ) {
    return this.execute(() => this.app.requestTransfer(this.actor(request), body));
  }

  @Post('reservations')
  @HttpCode(201)
  createReservation(
    @Req() request: InventoryRequest,
    @Body() body: CreateStockReservationRequest,
  ) {
    return this.execute(() => this.app.createStockReservation(this.actor(request), body));
  }

  @Get('transactions')
  listTransactions(@Req() request: InventoryRequest, @Query('limit') limit?: string) {
    return this.execute(() =>
      this.app.listRecentTransactions(this.actor(request), Number(limit) || 50),
    );
  }

  @Get('reservations')
  listReservations(@Req() request: InventoryRequest) {
    return this.execute(() => this.app.listReservations(this.actor(request)));
  }

  @Get('serials')
  listSerials(@Req() request: InventoryRequest, @Query('materialCode') materialCode?: string) {
    return this.execute(() => this.app.listSerials(this.actor(request), materialCode));
  }

  /** Khai sê-ri cho một mã vật tư — làm lúc nhập kho, khi còn cầm hiện vật. */
  @Post('serials')
  @HttpCode(200)
  registerSerials(@Req() request: InventoryRequest, @Body() body: RegisterSerialsRequest) {
    return this.execute(() => this.app.registerSerials(this.actor(request), body));
  }

  /** Mức phủ serial theo kho của một mã. */
  @Get('serials/coverage')
  serialCoverage(@Req() request: InventoryRequest, @Query('materialCode') materialCode: string) {
    return this.execute(() => this.app.serialCoverage(this.actor(request), materialCode));
  }

  /** Gắn serial cho hàng đã có trong tồn của một kho. */
  @Post('serials/assign')
  @HttpCode(200)
  assignSerials(@Req() request: InventoryRequest, @Body() body: AssignSerialsRequest) {
    return this.execute(() => this.app.assignSerialsToStock(this.actor(request), body));
  }

  /** Bật theo dõi serial cho mặt hàng đang có tồn, kèm serial cho tồn ở mọi kho. */
  @Post('serials/enable')
  @HttpCode(200)
  enableSerialTracking(@Req() request: InventoryRequest, @Body() body: EnableSerialTrackingRequest) {
    return this.execute(() => this.app.enableSerialTracking(this.actor(request), body));
  }

  /** Xoá serial khai ở danh mục mà chưa phát sinh. */
  @Delete('serials/:materialCode/:serialNumber')
  deleteSerial(
    @Req() request: InventoryRequest,
    @Param('materialCode') materialCode: string,
    @Param('serialNumber') serialNumber: string,
  ) {
    return this.execute(() => this.app.deleteSerial(this.actor(request), materialCode, serialNumber));
  }

  /** Sửa tình trạng / vị trí sử dụng của MỘT cá thể. */
  @Patch('serials/:materialCode/:serialNumber')
  updateSerial(
    @Req() request: InventoryRequest,
    @Param('materialCode') materialCode: string,
    @Param('serialNumber') serialNumber: string,
    @Body() body: UpdateSerialRequest,
  ) {
    return this.execute(() =>
      this.app.updateSerial(this.actor(request), materialCode, serialNumber, body),
    );
  }

  @Get('reservations/:code')
  getReservation(@Req() request: InventoryRequest, @Param('code') code: string) {
    return this.execute(() => this.app.getReservation(this.actor(request), code));
  }

  /** Called by Maintenance to build the equipment maintenance matrix. */
  @Get('internal/assets')
  async listAssetsForServices(@Req() request: InventoryRequest) {
    return this.execute(async () => {
      const assets = await this.app.listAssets(this.actor(request));
      const codeById = new Map(assets.map((asset) => [asset.id, asset.code]));
      return {
        assets: assets.map((asset) => ({
          code: asset.code,
          name: asset.name,
          type: asset.type,
          parentCode: asset.parentId ? codeById.get(asset.parentId) : undefined,
          orgUnitId: asset.orgUnitId,
          taskCount: asset.taskTemplate?.length ?? 0,
        })),
      };
    });
  }

  // `GET internal/materials` (danh mục cho phân hệ khác) ở InternalCatalogController.

  /** Gọi bởi Quy trình khi công bố: kiểm mã vật tư có thật và lấy tên/đơn vị để đóng băng. */
  @Get('internal/materials/:code')
  async getMaterialForServices(@Req() request: InventoryRequest, @Param('code') code: string) {
    return this.execute(async () => {
      const material = await this.app.getMaterial(this.actor(request), code);
      return {
        code: material.code,
        name: material.name,
        unit: material.unit,
        isActive: material.isActive,
      };
    });
  }

  @Post('reservations/:code/release')
  @HttpCode(200)
  releaseReservation(@Req() request: InventoryRequest, @Param('code') code: string) {
    return this.execute(() => this.app.releaseReservation(this.actor(request), code));
  }

  /** Quy trình giữ chỗ vật tư cho một bước; gọi service-to-service. */
  @Post('internal/reservations')
  @HttpCode(200)
  createReservationForServices(
    @Req() request: InventoryRequest,
    @Body() input: CreateStockReservationRequest,
  ) {
    return this.execute(() => this.app.createStockReservation(this.actor(request), input));
  }

  /** Quy trình nhả giữ chỗ khi bước xong, hồ sơ huỷ, hoặc bước bị trả lại. */
  @Post('internal/reservations/:code/release')
  @HttpCode(200)
  releaseReservationForServices(@Req() request: InventoryRequest, @Param('code') code: string) {
    return this.execute(() => this.app.releaseReservation(this.actor(request), code));
  }

  /** Gọi bởi Quy trình lúc chạy: bước có đủ vật tư để làm không. */
  @Get('internal/materials/:code/availability')
  getAvailabilityForServices(@Req() request: InventoryRequest, @Param('code') code: string) {
    return this.execute(() => this.app.getAvailability(this.actor(request), code));
  }

  /** Called by Procedure when a Role E step sources its task list from an asset. */
  @Get('internal/assets/:code/task-template')
  async getAssetTaskTemplate(@Req() request: InventoryRequest, @Param('code') code: string) {
    return this.execute(async () => ({
      taskTemplate: await this.app.resolveAssetTaskTemplate(this.actor(request), code),
    }));
  }

  /**
   * Tài liệu đính kèm của thiết bị.
   *
   * Đường dẫn dùng `documents`, tránh mọi chuỗi mà InventoryAccessGuard đang dò
   * (`receipts`/`issues`/`transfers`/`reservations`), nên quyền ghi rơi đúng vào
   * nhánh mặc định `inventory.manage`.
   */
  @Get('assets/:code/documents')
  listDocuments(@Req() request: InventoryRequest, @Param('code') code: string) {
    return this.execute(() => this.documents.list(this.actor(request), code));
  }

  @Post('assets/:code/documents')
  createDocument(
    @Req() request: InventoryRequest,
    @Param('code') code: string,
    @Body() body: CreateAssetDocumentRequest,
  ) {
    return this.execute(() => this.documents.create(this.actor(request), code, body));
  }

  @Get('assets/:code/documents/:documentId/download')
  downloadDocument(
    @Req() request: InventoryRequest,
    @Param('code') code: string,
    @Param('documentId') documentId: string,
  ) {
    return this.execute(async () => ({
      url: await this.documents.downloadUrl(this.actor(request), code, documentId),
    }));
  }

  @Delete('assets/:code/documents/:documentId')
  @HttpCode(204)
  removeDocument(
    @Req() request: InventoryRequest,
    @Param('code') code: string,
    @Param('documentId') documentId: string,
  ) {
    return this.execute(() => this.documents.remove(this.actor(request), code, documentId));
  }

  /** Phụ tùng tiêu chuẩn của thiết bị; đường dẫn rơi vào quyền `inventory.manage` khi ghi. */
  @Get('assets/:code/spare-parts')
  listSpareParts(@Req() request: InventoryRequest, @Param('code') code: string) {
    return this.execute(() => this.app.listAssetBom(this.actor(request), code));
  }

  @Post('assets/:code/spare-parts')
  addSparePart(
    @Req() request: InventoryRequest,
    @Param('code') code: string,
    @Body() body: AddAssetBomRequest,
  ) {
    return this.execute(() => this.app.addAssetBom(this.actor(request), code, body));
  }

  @Delete('assets/:code/spare-parts/:bomId')
  @HttpCode(204)
  removeSparePart(
    @Req() request: InventoryRequest,
    @Param('code') code: string,
    @Param('bomId') bomId: string,
  ) {
    return this.execute(() => this.app.removeAssetBom(this.actor(request), code, bomId));
  }

  /**
   * Cấu hình module.
   *
   * Đường dẫn cố ý không chứa `receipts`/`issues`/`transfers`/`reservations`:
   * InventoryAccessGuard suy quyền bằng `path.includes(...)`, trúng một trong
   * các chuỗi đó thì quyền ghi bị hạ xuống `inventory.transaction.write` thay
   * vì `inventory.manage`. Với đường dẫn hiện tại, GET rơi vào quyền đọc sẵn có
   * và PUT rơi vào nhánh mặc định `inventory.manage` — không phải sửa guard.
   */
  @Get('settings')
  getSettings(@Req() request: InventoryRequest) {
    return this.execute(() => this.app.getSettings(this.actor(request)));
  }

  /**
   * Nhà cung cấp chữ tự do trong dữ liệu cũ, để quản trị viên duyệt rồi thêm vào danh mục. Đường dẫn nằm dưới
   * `settings/` nên guard xếp vào quyền đọc; quyền quản lý kiểm ở tầng ứng dụng.
   */
  @Get('settings/suppliers/legacy-candidates')
  listLegacySupplierCandidates(@Req() request: InventoryRequest) {
    return this.execute(() => this.app.listLegacySupplierCandidates(this.actor(request)));
  }

  @Get('settings-approval-positions')
  approvalPositions(@Req() request: InventoryRequest) {
    return this.execute(() => this.app.listApprovalPositions(this.actor(request)));
  }

  /**
   * Quy trình đã công bố để chọn làm quy trình duyệt (Cài đặt Kho, mục Duyệt). Đường dẫn `approval/...` nằm ngoài các
   * chuỗi quyền ghi của guard; guard xếp vào quyền quản lý.
   */
  @Get('approval/procedures')
  approvalProcedures(@Req() request: InventoryRequest & { headers?: Record<string, string | string[] | undefined> }) {
    const header = (name: string) => {
      const value = request.headers?.[name];
      return typeof value === 'string' ? value : undefined;
    };
    return this.execute(() =>
      this.app.listApprovalProcedures(this.actor(request), { cookie: header('cookie'), authorization: header('authorization') }),
    );
  }

  @Get('settings-approval-policy-log')
  approvalPolicyLog(@Req() request: InventoryRequest) {
    return this.execute(() => this.app.listApprovalPolicyLog(this.actor(request)));
  }

  @Put('settings/:key')
  putSetting(
    @Req() request: InventoryRequest,
    @Param('key') key: string,
    @Body() body: UpdateSettingsRequest<unknown>,
  ) {
    return this.execute(() =>
      this.app.updateSetting(this.actor(request), key as InventorySettingsKey, body),
    );
  }

  // --- Cấp phát trang thiết bị nhân sự (HRM Custody) ---
  @Get('custody')
  listAssignedCustody(@Req() request: InventoryRequest) {
    return this.execute(() => this.app.listAssignedCustody(this.actor(request)));
  }

  /** Sổ tài sản của tab Tài sản: tất cả tài sản, để thấy cả cái tồn kho và đang bảo trì. */
  @Get('custody/assets')
  listCustodyAssets(@Req() request: InventoryRequest) {
    return this.execute(() => this.app.listCustodyAssets(this.actor(request)));
  }

  @Get('custody/employees/:employeeId')
  listEmployeeCustody(
    @Req() request: InventoryRequest,
    @Param('employeeId') employeeId: string,
  ) {
    return this.execute(() => this.app.listEmployeeCustody(this.actor(request), employeeId));
  }

  @Post('custody/assign')
  assignCustody(
    @Req() request: InventoryRequest,
    @Body() body: { materialCode: string; employeeId: string | null },
  ) {
    return this.execute(() => this.app.assignCustody(this.actor(request), body.materialCode, body.employeeId));
  }

  /**
   * Cấp phát cho phân hệ HRM (service token). Trả bản rút gọn `CustodyAsset`: không kèm giá, kho hay lịch sử.
   * Quyền cấp và thu hồi do HRM kiểm (`hrm.custody.manage`); Kho tự kiểm trạng thái tài sản và người đang giữ.
   */
  @Get('internal/custody/employees/:employeeId')
  getEmployeeCustodyInternal(@Req() request: InventoryRequest, @Param('employeeId') employeeId: string) {
    return this.execute(() => this.app.listEmployeeCustodyAssets(this.actor(request), employeeId));
  }

  @Get('internal/custody/assignable')
  listAssignableCustodyInternal(@Req() request: InventoryRequest) {
    return this.execute(() => this.app.listAssignableCustody(this.actor(request)));
  }

  @Post('internal/custody/assign')
  assignCustodyInternal(@Req() request: InventoryRequest, @Body() body: AssignCustodyRequest) {
    return this.execute(async () => {
      await this.app.assignCustody(this.actor(request), body.materialCode, body.employeeId);
      return { ok: true };
    });
  }

  // --- Nhật ký thí nghiệm / đo kiểm tài sản ---
  @Get('assets/:id/tests')
  listAssetTests(@Req() request: InventoryRequest, @Param('id') id: string) {
    return this.execute(() => this.app.listAssetTests(this.actor(request), id));
  }

  @Post('assets/tests')
  createAssetTest(
    @Req() request: InventoryRequest,
    @Body() body: CreateAssetTestRecordRequest,
  ) {
    return this.execute(() => this.app.createAssetTest(this.actor(request), body));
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
