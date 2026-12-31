import { TenantDatabaseRegistry } from '@enterprise-platform/adapter-database';
import type { InventoryActor } from '@enterprise-platform/module-inventory';
import { isTenantAdmin, tenantActionHeld } from '@enterprise-platform/contracts-identity';
import { ModuleAccess } from '@enterprise-platform/platform-module-access';
import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import type { Request } from 'express';

/** Id của bên gọi dịch vụ; các cột `created_by` là uuid nên không nhận chuỗi tự do. */
const INVENTORY_SYSTEM_ACTOR_ID = '00000000-0000-4000-8000-000000000002';

interface InventoryRequest extends Request {
  inventoryActor?: InventoryActor;
}

/**
 * Quyền cần cho một request, tách theo *loại thao tác* chứ không theo HTTP method.
 *
 * Ghi một dòng xuất kho và xoá một mã vật tư đều là POST/DELETE, nhưng hậu quả
 * khác hẳn nhau: thủ kho phải làm được cái đầu mà không được đụng cái sau. Gộp
 * cả hai vào `inventory.manage` buộc phải cấp quyền quản lý cho mọi thủ kho.
 */
function requiredInventoryPermission(request: Request): string | undefined {
  const path = request.path;
  // Danh sách người có thể vào tổ kiểm đếm (họ tên, email, mã nhân viên, phòng ban, ai có quyền Kho) là danh bạ nhân sự:
  // chỉ người lập đợt kiểm kê cần, nên không mở cho mọi người chỉ có quyền xem kho.
  if (request.method === 'GET' && /\/auditor-candidates\/?$/.test(path)) return 'inventory.stocktake.create';
  if (request.method === 'GET') return undefined;
  // Gửi ý kiến vào chứng từ: ai vào được Kho đều góp ý được (người duyệt có thể không phải thủ kho). Nội dung chỉ ghi thêm.
  if (/\/v1\/comments\/?$/.test(path)) return undefined;

  // Đổi trạng thái chất lượng lô, serial (Cách ly, Lỗi, Chờ kiểm định): quyền
  // riêng của người kiểm định, không đi theo quyền ghi phát sinh tồn kho.
  if (/\/(lots|serials)\/[^/]+\/quality\/?$/.test(path)) {
    return 'inventory.quality.write';
  }

  // Duyệt, từ chối chứng từ kho: quyền riêng, người duyệt không nhất thiết là thủ kho.
  if (/\/stock-documents\/[^/]+\/reverse\/?$/.test(path)) {
    return 'inventory.document.reverse';
  }
  if (/\/stock-documents\/[^/]+\/(approve|reject)\/?$/.test(path)) {
    return 'inventory.document.approve';
  }

  // Phiếu nhập khác, xuất khác nhiều dòng chỉ tạo chứng từ Chờ duyệt, nên thủ kho
  // gửi được bằng quyền ghi phát sinh (ISS-BE-046), không cần quyền quản lý.
  if (/\/movements\/batch\/?$/.test(path)) {
    return 'inventory.transaction.write';
  }

  // Cấp vật tư theo yêu cầu đã duyệt của Quy trình (ISS-BE-031): việc của thủ kho,
  // khai tường minh để không rơi xuống quyền quản lý danh mục. Xem trạng thái là GET (quyền đọc).
  if (/\/requisitions\/[^/]+\/fulfil\/?$/.test(path)) {
    return 'inventory.transaction.write';
  }
  // Thủ kho lập đề xuất vật tư (từ phiếu yêu cầu xuất thiếu hàng, hoặc tự lập): quyền ghi phát sinh, không cần quản lý.
  // Đóng, huỷ, gắn hồ sơ mua là route con nên vẫn theo quyền quản lý.
  // Sửa nội dung đề xuất Bị từ chối (PATCH /material-proposals/:id) cũng là việc của người lập.
  if (/\/material-proposals(\/[^/]+)?\/?$/.test(path)) {
    return 'inventory.transaction.write';
  }
  // Duyệt, từ chối đề xuất vật tư: quyền duyệt chứng từ; gửi duyệt và thu hồi là việc của người lập (thủ kho).
  if (/\/material-proposals\/[^/]+\/(approve|reject)\/?$/.test(path)) {
    return 'inventory.document.approve';
  }
  if (/\/material-proposals\/[^/]+\/(submit|withdraw)\/?$/.test(path)) {
    return 'inventory.transaction.write';
  }
  // Duyệt, từ chối đơn mua: quyền duyệt chứng từ như phiếu kho (người duyệt không nhất thiết là thủ kho); service còn
  // kiểm người đó có phải người duyệt được chỉ định (cài đặt purchase.approval) hay không.
  if (/\/purchase-orders\/[^/]+\/(approve|reject)\/?$/.test(path)) {
    return 'inventory.document.approve';
  }
  // Mua hàng của Kho (nhà cung cấp, đơn mua kể cả gửi duyệt, thu hồi và huỷ): việc của thủ kho, quyền ghi phát sinh. Xem là GET (quyền đọc).
  if (/\/(suppliers|purchase-orders)(\/|$)/.test(path)) {
    return 'inventory.transaction.write';
  }
  // Vị trí lưu trữ (kho, ngăn kệ) của mặt hàng là việc của tồn kho: thủ kho sửa bằng quyền ghi phát sinh. Tên cấp của kho
  // (`location-levels`) là cấu trúc kho nên vẫn theo quyền quản lý.
  if (/\/(materials\/[^/]+\/storage-locations\/[^/]+|storage-locations\/bulk)\/?$/.test(path)) {
    return 'inventory.transaction.write';
  }
  // Nhập mua theo hồ sơ mua đã duyệt của Quy trình: việc của thủ kho như cấp vật tư. Xem danh sách là GET (quyền đọc).
  if (/\/purchase-receipts\/[^/]+\/receive\/?$/.test(path)) {
    return 'inventory.transaction.write';
  }

  // Kiểm kê kho: duyệt, trả về đếm lại, ghi sổ cân kho là quyền của người duyệt;
  // lập đợt, ghi số đếm, gửi duyệt, huỷ là quyền của người kiểm kê.
  if (/\/stocktakes\/[^/]+\/(approve|reject|post)\/?$/.test(path)) {
    return 'inventory.stocktake.approve';
  }
  if (path.includes('/stocktakes')) {
    return 'inventory.stocktake.create';
  }

  // Phát sinh tồn kho: nhập, xuất, chuyển kho, giữ chỗ vật tư, chứng từ kho.
  if (
    path.includes('/stock-documents') ||
    path.includes('/receipts') ||
    path.includes('/issues') ||
    path.includes('/transfers') ||
    path.includes('/reservations')
  ) {
    return 'inventory.transaction.write';
  }

  // Còn lại là sửa danh mục (vật tư, thiết bị) — vẫn đòi quyền quản lý.
  return 'inventory.manage';
}

/**
 * JWT, CSRF, access-decision và service token nằm ở `ModuleAccess` dùng chung;
 * guard này chỉ giữ phần riêng của Inventory — ánh xạ quyền và dựng actor.
 */
@Injectable()
export class InventoryAccessGuard implements CanActivate {
  private readonly access = new ModuleAccess({ moduleKey: 'inventory' });

  constructor(private readonly databases: TenantDatabaseRegistry) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<InventoryRequest>();
    if (this.access.isHealthCheck(request)) return true;
    // Service-to-service routes (Procedure resolving a Role E task template) carry
    // no browser session, so CSRF and the user access-decision do not apply.
    if (this.access.isInternal(request)) return this.authorizeService(request);

    this.access.requireCsrfForMutation(request);
    const principal = await this.access.tenantUser(request);

    // Phân giải database bằng quyền đọc — ai dùng được module cũng phải có nó.
    // Quyền chi tiết cho từng loại thao tác kiểm ở dưới, trên danh sách quyền mà
    // access-decision trả về, nên `manage` bao hàm quyền hẹp mà không cần cấp
    // thêm dòng nào cho quản trị.
    const decision = await this.access.decision(principal, 'inventory.read');
    if (!decision.allowed || !decision.database || !decision.principal) {
      throw new ForbiddenException({
        code: decision.code ?? 'ACCESS_DENIED',
        message: 'Không được phép truy cập Inventory.',
      });
    }

    const held = decision.principal.permissions;
    const tenantAdmin = isTenantAdmin(decision.principal.roles);
    const required = requiredInventoryPermission(request);
    if (required && !tenantActionHeld(held, required)) {
      throw new ForbiddenException({
        code: 'ACCESS_DENIED',
        message:
          required === 'inventory.transaction.write'
            ? 'Bạn không có quyền ghi phát sinh tồn kho.'
            : required === 'inventory.document.approve'
              ? 'Bạn không có quyền duyệt chứng từ kho.'
              : required === 'inventory.quality.write'
                ? 'Bạn không có quyền đổi trạng thái chất lượng hàng.'
                : required === 'inventory.stocktake.create'
                  ? 'Bạn không có quyền lập và kiểm đếm đợt kiểm kê.'
                  : required === 'inventory.stocktake.approve'
                    ? 'Bạn không có quyền duyệt và ghi sổ kiểm kê kho.'
                    : required === 'inventory.document.reverse'
                      ? 'Bạn không có quyền đảo chứng từ kho.'
                      : 'Bạn không có quyền sửa danh mục kho.',
      });
    }

    this.databases.register(decision.database);
    request.inventoryActor = {
      tenantId: decision.principal.tenantId,
      userId: decision.principal.userId,
      displayName: decision.principal.displayName,
      canManage: tenantActionHeld(held, 'inventory.manage'),
      canDeleteMaterial: tenantActionHeld(held, 'inventory.material.delete'),
      canWriteTransactions: tenantActionHeld(held, 'inventory.transaction.write'),
      canApproveDocuments: tenantActionHeld(held, 'inventory.document.approve'),
      canReadCost: tenantAdmin || tenantActionHeld(held, 'inventory.cost.read'),
      canWriteCost: tenantAdmin || tenantActionHeld(held, 'inventory.cost.write'),
      canReverseDocuments: tenantActionHeld(held, 'inventory.document.reverse'),
      canWriteQuality: tenantActionHeld(held, 'inventory.quality.write'),
      canCreateStocktake: tenantActionHeld(held, 'inventory.stocktake.create'),
      canApproveStocktake: tenantActionHeld(held, 'inventory.stocktake.approve'),
    };
    return true;
  }

  private async authorizeService(request: InventoryRequest): Promise<boolean> {
    const caller = await this.access.authorizeService(request);
    this.databases.register(caller.database);

    // Bên gọi nội bộ (Quy trình giữ chỗ vật tư cho một bước) được ghi phát sinh
    // tồn kho, nhưng KHÔNG được sửa danh mục — không dịch vụ nào có lý do xoá
    // một mã vật tư.
    request.inventoryActor = {
      tenantId: caller.tenantId,
      // created_by là cột uuid, nên actor dịch vụ cần một id thật. Cùng cách
      // Procedure giải bằng PROCEDURE_SYSTEM_ACTOR_ID.
      userId: INVENTORY_SYSTEM_ACTOR_ID,
      displayName: 'Hệ thống',
      canManage: false,
      canWriteTransactions: true,
      // Dịch vụ không duyệt thay người: chứng từ cần duyệt phải có người duyệt thật.
      canApproveDocuments: false,
      // Đổi chất lượng cần người kiểm định thật, có lý do và người chịu trách nhiệm.
      canWriteQuality: false,
      // Kiểm kê là việc của người kho: dịch vụ không lập, duyệt hay ghi sổ cân kho.
      canCreateStocktake: false,
      canApproveStocktake: false,
    };
    return true;
  }
}
