import { createHash, timingSafeEqual } from 'node:crypto';
import { TenantDatabaseRegistry } from '@enterprise-platform/adapter-database';
import { isTenantAdmin, tenantActionHeld } from '@enterprise-platform/contracts-identity';
import { SHARED_ASSISTANT_READER_NAME } from '@enterprise-platform/contracts-shared';
import { TenantStorageRouter, type SharedActor } from '@enterprise-platform/module-shared';
import { ModuleAccess } from '@enterprise-platform/platform-module-access';
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';

/** Định danh actor của lời gọi nội bộ; không phải người dùng thật. */
const SHARED_SYSTEM_ACTOR_ID = '00000000-0000-0000-0000-000000000000';

/** Route chuyển tiếp tệp (`/v1/files/<phiếu>`): GET tải xuống, PUT tải lên. */
const FILE_PROXY_ROUTE = /\/v1\/files\/[^/]+$/;
const FOLDER_SHARES_ROUTE = /\/folders\/[^/]+\/shares\/?$/;
const STORAGE_SETTINGS_ROUTE = /\/settings\/(storage|nas)\b/;
/**
 * Google Drive cá nhân: thao tác trên kết nối và lối tắt của CHÍNH người dùng (kết nối, ngắt kết nối, thêm lối tắt...) chỉ cần `shared.read`;
 * quyền ghi/tải tài liệu của thao tác cụ thể (nhập vào thư mục, xuất tệp, đặt lối tắt vào thư mục dùng chung) kiểm ở tầng application.
 */
const GOOGLE_DRIVE_ROUTE = /^(?:\/api\/shared)?\/v1\/google-drive(?:\/|$)/;
/**
 * Route đọc sẵn của Trợ lý. Không phân biệt hoa thường như bộ định tuyến Express, để
 * đường dẫn viết hoa không lọt sang nhánh token chung mà vẫn tới đúng controller.
 */
const ASSISTANT_INDEX_ROUTE = /^(?:\/api\/shared)?\/v1\/internal\/assistant-index(?:\/|$)/i;

interface SharedRequest extends Request {
  sharedActor?: SharedActor;
  /** Route callback của Google: tenant lấy từ `state`, đã mở DB của tenant đó. Không kèm danh tính. */
  googleCallbackTenant?: string;
}

/** `GET /v1/google-drive/callback`: Google chuyển trình duyệt về, có thể không có cookie (di động mở bằng trình duyệt trong app). */
const GOOGLE_DRIVE_CALLBACK_ROUTE = /^(?:\/api\/shared)?\/v1\/google-drive\/callback\/?$/;
/** `state` do ERP sinh: `<tenantId>.<chuỗi ngẫu nhiên dài>`. */
const GOOGLE_STATE = /^([A-Za-z0-9_-]{8,64})\.[A-Za-z0-9_-]{32,}$/;

/**
 * JWT, CSRF, access-decision nằm ở `ModuleAccess` dùng chung; guard này chỉ
 * giữ phần riêng của Hệ dùng chung — ánh xạ quyền và dựng actor.
 *
 * Mọi lời gọi cần `shared.read` (ghi, xoá, quản trị kho đều kéo theo quyền này
 * — xem TENANT_ACTION_IMPLIES); lời gọi thay đổi dữ liệu cần thêm quyền ghi
 * hoặc quyền xoá. Riêng PUT chia sẻ thư mục nhận quyền chia sẻ độc lập.
 * Quyền xoá không kéo theo quyền ghi nên người chỉ có quyền xoá
 * vẫn dọn được tài liệu. Thao tác cụ thể cần quyền nào, và quyền dựng khung
 * kho, kiểm tiếp ở tầng application, nơi biết thao tác đó là gì.
 *
 * Route nội bộ `/v1/internal/*` (service-to-service) không đi qua cookie người
 * dùng: guard tự xác thực service token ở `authorizeService`, và bên gọi chỉ
 * nhận một actor hệ thống không có quyền nào, nên route nội bộ không dùng được
 * để đọc hay ghi tài liệu của người dùng. Gồm `POST /v1/internal/storage/capacity-check`
 * và `/v1/internal/filings/*`: phân hệ khác (Văn thư) lưu tệp, chỉ trong thư mục
 * gốc do chính phân hệ đó dựng (`FilingService`).
 *
 * Route đọc sẵn của Trợ lý `/v1/internal/assistant-index/*` dùng token riêng
 * `ASSISTANT_INDEX_TOKEN`, không dùng token nội bộ chung: token chung không mở được
 * các route này, và token riêng không mở được route nội bộ nào khác. Chỉ đọc thư mục
 * quản trị kho đã đánh dấu, tài liệu "Nội bộ" (`AssistantIndexService`).
 *
 * Route chuyển tiếp tệp `/v1/files/<phiếu>` (kho ngoài ở chế độ `proxy`) không đi
 * qua phiên người dùng: phiếu do service ký lúc người dùng đã qua guard xin URL,
 * như URL ký sẵn của S3. Guard kiểm chữ ký, hạn, thao tác của phiếu rồi mở DB của
 * tenant trong phiếu; không gắn actor nào, nên route này không gọi được API khác.
 */
@Injectable()
export class SharedAccessGuard implements CanActivate {
  private readonly access = new ModuleAccess({ moduleKey: 'shared' });
  private readonly logger = new Logger(SharedAccessGuard.name);

  constructor(
    private readonly databases: TenantDatabaseRegistry,
    private readonly storages: TenantStorageRouter,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<SharedRequest>();
    if (this.access.isHealthCheck(request)) return true;
    // Xét trước nhánh nội bộ chung: route đọc sẵn chỉ nhận token riêng.
    if (ASSISTANT_INDEX_ROUTE.test(request.path)) return this.authorizeAssistantIndex(request);
    if (this.access.isInternal(request)) return this.authorizeService(request);
    if (FILE_PROXY_ROUTE.test(request.path)) return this.authorizeFileTicket(request);
    if (request.method === 'GET' && GOOGLE_DRIVE_CALLBACK_ROUTE.test(request.path)) return this.authorizeGoogleCallback(request);

    this.access.requireCsrfForMutation(request);
    const principal = await this.access.tenantUser(request);
    const decision = await this.access.decision(principal, 'shared.read');
    if (!decision.allowed || !decision.database || !decision.principal) {
      throw new ForbiddenException({
        code: decision.code ?? 'ACCESS_DENIED',
        message: 'Không được phép truy cập Hệ dùng chung.',
      });
    }

    const held = decision.principal.permissions;
    const tenantAdmin = isTenantAdmin(decision.principal.roles);
    const canManage = tenantAdmin || tenantActionHeld(held, 'shared.manage');
    const canWriteDocuments = tenantAdmin || tenantActionHeld(held, 'shared.document.write');
    // Như Workspace: quyền xoá không đi kèm `manage`, chỉ từ quản trị tenant
    // hoặc được cấp đích danh.
    const canDeleteDocuments = tenantAdmin || held.includes('shared.document.delete');
    const canShareFolders = tenantAdmin || tenantActionHeld(held, 'shared.folder.share');
    const canReadConfidential = tenantAdmin || tenantActionHeld(held, 'shared.document.confidential');
    const canConfigureStorage = tenantAdmin || tenantActionHeld(held, 'shared.storage.configure');
    const canUpdateFolderShares =
      canShareFolders && request.method === 'PUT' && FOLDER_SHARES_ROUTE.test(request.path);
    const canUpdateStorageSettings =
      canConfigureStorage && STORAGE_SETTINGS_ROUTE.test(request.path);

    if (
      request.method !== 'GET' &&
      request.method !== 'HEAD' &&
      !canWriteDocuments &&
      !canDeleteDocuments &&
      !GOOGLE_DRIVE_ROUTE.test(request.path) &&
      !canUpdateFolderShares &&
      !canUpdateStorageSettings
    ) {
      throw new ForbiddenException({
        code: 'ACCESS_DENIED',
        message: 'Bạn chỉ có quyền xem tài liệu công ty.',
      });
    }

    this.databases.register(decision.database);
    request.sharedActor = {
      tenantId: decision.principal.tenantId,
      userId: decision.principal.userId,
      displayName: decision.principal.displayName,
      isTenantAdmin: tenantAdmin,
      canManage,
      canWriteDocuments,
      canDeleteDocuments,
      canShareFolders,
      canReadConfidential,
      canConfigureStorage,
      canDownloadDocuments: tenantAdmin || tenantActionHeld(held, 'shared.document.download'),
      canPurgeTrash: tenantAdmin || held.includes('shared.trash.purge'),
      canDeleteNas: tenantAdmin || held.includes('shared.nas.delete'),
    };
    return true;
  }

  /** Phiếu hợp lệ thì bảo đảm DB của tenant đã đăng ký; phiếu hỏng trả 403. */
  private async authorizeFileTicket(request: SharedRequest): Promise<boolean> {
    const token = request.path.split('/').pop() ?? '';
    const operation = request.method === 'PUT' ? 'put' : request.method === 'GET' || request.method === 'HEAD' ? 'get' : undefined;
    const ticket = operation ? this.storages.verifyTicket(token, operation) : undefined;
    if (!ticket) {
      throw new ForbiddenException({
        code: 'FILE_TICKET_INVALID',
        message: 'Liên kết tệp không hợp lệ hoặc đã hết hạn.',
      });
    }
    try {
      this.databases.require(ticket.t);
    } catch {
      this.databases.register(await this.access.tenantDatabase(ticket.t));
    }
    return true;
  }

  /**
   * Google gọi lại sau khi người dùng đồng ý. Không đòi phiên đăng nhập: danh tính nằm trong `state` bí mật đã lưu ở DB tenant. Guard chỉ mở
   * DB của tenant ghi trong `state`; không gắn actor nào nên route này không dùng được cho việc khác. `state` sai dạng hoặc tenant không
   * phân giải được thì không gắn tenant, controller chuyển người dùng về trang Tài liệu kèm thông báo lỗi.
   */
  private async authorizeGoogleCallback(request: SharedRequest): Promise<boolean> {
    const state = typeof request.query?.state === 'string' ? request.query.state : '';
    const tenantId = GOOGLE_STATE.exec(state)?.[1];
    if (!tenantId) return true;
    try {
      try {
        this.databases.require(tenantId);
      } catch {
        this.databases.register(await this.access.tenantDatabase(tenantId));
      }
      request.googleCallbackTenant = tenantId;
    } catch (error) {
      this.logger.warn(`Callback Google: không mở được DB tenant ${tenantId}: ${error instanceof Error ? error.message : String(error)}`);
    }
    return true;
  }

  /**
   * Trợ lý đọc sẵn: `x-service-token` phải bằng `ASSISTANT_INDEX_TOKEN`. Chưa đặt (hay đặt
   * rỗng) thì từ chối hết; đặt trùng `INTERNAL_SERVICE_TOKEN` cũng từ chối, vì khi đó một
   * token mở được cả hai loại route. DB của tenant phân giải như lời gọi nội bộ khác.
   */
  private async authorizeAssistantIndex(request: SharedRequest): Promise<boolean> {
    const expected = process.env.ASSISTANT_INDEX_TOKEN;
    const general = process.env.INTERNAL_SERVICE_TOKEN;
    if (expected && general && expected === general) {
      this.logger.error('ASSISTANT_INDEX_TOKEN trùng INTERNAL_SERVICE_TOKEN: route đọc sẵn của Trợ lý đóng cho tới khi đổi token.');
    }
    const presented = headerValue(request, 'x-service-token');
    if (!expected || expected === general || !presented || !sameToken(presented, expected)) {
      throw new UnauthorizedException({
        code: 'SERVICE_IDENTITY_INVALID',
        message: 'Service identity không hợp lệ.',
      });
    }
    const tenantId = headerValue(request, 'x-tenant-id')?.trim();
    if (!tenantId) {
      throw new ForbiddenException({
        code: 'MISSING_TENANT',
        message: 'X-Tenant-ID là bắt buộc cho lời gọi nội bộ.',
      });
    }
    this.databases.register(await this.access.tenantDatabase(tenantId));
    request.sharedActor = {
      tenantId,
      userId: SHARED_SYSTEM_ACTOR_ID,
      displayName: SHARED_ASSISTANT_READER_NAME,
      isTenantAdmin: false,
      canManage: false,
      canWriteDocuments: false,
      canDeleteDocuments: false,
      assistantIndex: true,
    };
    return true;
  }

  /**
   * Lời gọi service-to-service: xác thực `x-service-token` (fail closed khi chưa
   * cấu hình) và `x-tenant-id`. Actor hệ thống không phải quản trị, không có
   * quyền ghi hay xoá tài liệu.
   */
  private async authorizeService(request: SharedRequest): Promise<boolean> {
    const caller = await this.access.authorizeService(request);
    this.databases.register(caller.database);
    request.sharedActor = {
      tenantId: caller.tenantId,
      userId: SHARED_SYSTEM_ACTOR_ID,
      displayName: 'Hệ thống',
      isTenantAdmin: false,
      canManage: false,
      canWriteDocuments: false,
      canDeleteDocuments: false,
    };
    return true;
  }
}

function headerValue(request: Request, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/** So hai token trong thời gian không đổi theo nội dung (băm trước để cùng độ dài). */
function sameToken(presented: string, expected: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(presented), digest(expected));
}
