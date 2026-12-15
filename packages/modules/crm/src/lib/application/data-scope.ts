import type { CrmDataScopeArea } from '@enterprise-platform/contracts-crm';
import { CrmForbiddenError } from '../domain/crm.error.js';
import { computeSubordinateUserIds } from '../domain/reporting-line.js';
import { crmSeesEverything, type CrmActor } from './crm-actor.js';
import type { ReportingLineReader } from './organization-scope.port.js';

/**
 * Phạm vi dữ liệu của một người ở Bán hàng (mục 6.3 kế hoạch):
 *
 * - `all`: `crm.read.all`, `crm.manage` hoặc quản trị tenant — không lọc.
 * - `users`: chính mình cộng cấp dưới theo chuỗi "Báo cáo cho" ở Tenant Core.
 *   Người không có cấp dưới thì danh sách chỉ có chính mình ("của tôi").
 *
 * Lọc theo `owner_user_id` (người phụ trách) ở tầng store, xem
 * `ownerScopeSql`. Đối tượng ngoài phạm vi trả 404 như không có.
 */
export type CrmDataScope =
  | { readonly kind: 'all' }
  | {
      readonly kind: 'users';
      readonly userIds: readonly string[];
      /**
       * Chính người gọi. Cơ hội (và báo giá, tài liệu của cơ hội) có giai đoạn ACTIVE hoặc PENDING giao
       * cho người này cũng nằm trong phạm vi, dù chủ cơ hội ngoài `userIds` (ASG-02). Không có thì không mở rộng.
       */
      readonly selfUserId?: string;
    };

/** Token DI của `CrmBranchScopeReader`. */
export const CRM_BRANCH_SCOPE_READER = Symbol('CRM_BRANCH_SCOPE_READER');

/**
 * Phạm vi xem theo nhánh sơ đồ tổ chức (cấp ở màn Phân quyền → Phạm vi xem, khu vực trong `CRM_DATA_SCOPE`).
 * Trả tài khoản thuộc nhánh; `null` khi không có phạm vi. Lỗi thì trả `null` (đóng lại, không mở rộng).
 */
export interface CrmBranchScopeReader {
  branchUserIds(tenantId: string, userId: string, area: CrmDataScopeArea): Promise<readonly string[] | null>;
}

/** Phạm vi đọc và ghi của một người ở một khu vực. */
export interface CrmScopeAccess {
  /** Phạm vi ghi (quy tắc cũ ∪ cấp dưới) cộng người trong nhánh được xem. */
  readonly read: CrmDataScope;
  /** Phạm vi ghi: đúng quy tắc cũ, không bao giờ mở rộng theo nhánh. */
  readonly write: CrmDataScope;
  /** Đọc rộng hơn ghi: có người trong nhánh nằm ngoài phạm vi ghi. */
  readonly widened: boolean;
}

export const CRM_BRANCH_READ_ONLY_MESSAGE =
  'Bạn chỉ được xem bản ghi này theo phạm vi xem theo nhánh, không được sửa hay thao tác.';

/**
 * Phạm vi dữ liệu Bán hàng. `resolve` là phạm vi GHI và phạm vi đọc mặc định (quy tắc "Báo cáo cho"); lối đọc nào mở
 * theo nhánh thì gọi `access(actor, area).read` một cách tường minh. Lối ghi giữ `resolve`, nên phạm vi nhánh không bao
 * giờ mở quyền sửa; bản ghi chỉ thấy nhờ nhánh thì lối ghi trả 403 (`assertNotBranchOnly`) thay vì 404.
 */
export class CrmDataScopeService {
  constructor(
    private readonly reportingLines: ReportingLineReader,
    private readonly branches?: CrmBranchScopeReader,
  ) {}

  /**
   * Phạm vi của actor. Tenant Core lỗi và chưa có bản đã biết thì để
   * `CrmOrganizationUnavailableError` (503) đi ra: không mở rộng phạm vi.
   */
  async resolve(actor: CrmActor): Promise<CrmDataScope> {
    if (crmSeesEverything(actor)) return { kind: 'all' };
    const snapshot = await this.reportingLines.snapshot(actor.tenantId);
    const subordinates = computeSubordinateUserIds(snapshot, actor.userId);
    return { kind: 'users', userIds: [actor.userId, ...[...subordinates].sort()], selfUserId: actor.userId };
  }

  /** Phạm vi đọc (ghi ∪ nhánh) và phạm vi ghi ở một khu vực. Không có phạm vi nhánh thì đọc = ghi. */
  async access(actor: CrmActor, area: CrmDataScopeArea): Promise<CrmScopeAccess> {
    const write = await this.resolve(actor);
    if (write.kind === 'all' || !this.branches) return { read: write, write, widened: false };
    const branch = await this.branches.branchUserIds(actor.tenantId, actor.userId, area);
    const known = new Set(write.userIds);
    const extra = [...new Set(branch ?? [])].filter((id) => !known.has(id)).sort();
    if (!extra.length) return { read: write, write, widened: false };
    return {
      read: { kind: 'users', userIds: [...write.userIds, ...extra], ...(write.selfUserId ? { selfUserId: write.selfUserId } : {}) },
      write,
      widened: true,
    };
  }

  /**
   * Phạm vi cho danh sách: chỉ mở theo nhánh khi màn duyệt danh sách xin rõ (`includeBranch=true`). Ô chọn, ô tìm để gắn
   * đối tượng (lập báo giá, hợp đồng...) và phân hệ khác không gửi cờ nên giữ phạm vi cũ: không chọn được bản ghi mình
   * không được ghi.
   */
  async listAccess(actor: CrmActor, area: CrmDataScopeArea, includeBranch: unknown): Promise<CrmScopeAccess> {
    if (includeBranch === true || includeBranch === 'true') return this.access(actor, area);
    const write = await this.resolve(actor);
    return { read: write, write, widened: false };
  }

  /**
   * Lối ghi không thấy bản ghi trong phạm vi ghi: nếu bản ghi thấy được nhờ phạm vi nhánh (`visible(read)` trả giá trị)
   * thì 403 "chỉ được xem"; còn lại để bên gọi trả 404 như cũ.
   */
  async assertNotBranchOnly(
    actor: CrmActor,
    area: CrmDataScopeArea,
    visible: (read: CrmDataScope) => Promise<unknown>,
  ): Promise<void> {
    const access = await this.access(actor, area);
    if (!access.widened) return;
    if (await visible(access.read)) throw new CrmForbiddenError(CRM_BRANCH_READ_ONLY_MESSAGE);
  }
}

/**
 * Bản ghi chỉ thấy nhờ phạm vi nhánh (người phụ trách ngoài phạm vi ghi). Đối tượng gắn cơ hội còn thấy được nhờ giai
 * đoạn giao cho chính mình hay theo dõi báo giá: bên gọi kiểm thêm bằng phạm vi ghi khi hàm này trả `true`.
 */
export function branchOnlyOwner(access: CrmScopeAccess, ownerUserId: string | null | undefined): boolean {
  return access.widened && !scopeIncludes(access.write, ownerUserId);
}

/** Người phụ trách `ownerUserId` có nằm trong phạm vi không (kiểm một bản ghi đã đọc). */
export function scopeIncludes(scope: CrmDataScope, ownerUserId: string | null | undefined): boolean {
  if (scope.kind === 'all') return true;
  return !!ownerUserId && scope.userIds.includes(ownerUserId);
}

/** Phần của `CrmDataScopeService` mà các service dùng (đọc, ghi, danh sách, chặn ghi bản ghi chỉ xem). */
export type CrmScopes = Pick<CrmDataScopeService, 'resolve' | 'access' | 'listAccess' | 'assertNotBranchOnly'>;

/** Phạm vi "thấy hết" cho tác vụ nền, lời gọi hệ thống (không có người gọi thật, không có phạm vi nhánh). */
export function everythingScopes(): CrmScopes {
  const all: CrmDataScope = { kind: 'all' };
  const access: CrmScopeAccess = { read: all, write: all, widened: false };
  return {
    resolve: async () => all,
    access: async () => access,
    listAccess: async () => access,
    assertNotBranchOnly: async () => undefined,
  };
}
