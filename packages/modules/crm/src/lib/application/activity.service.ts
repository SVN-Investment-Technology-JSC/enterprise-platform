import {
  ACTIVITY_STATUSES,
  ACTIVITY_TYPES,
  type Activity,
  type ActivityListQuery,
  type CreateActivityRequest,
  type CrmPage,
  type CustomerTimelineEntry,
  type UpdateActivityRequest,
} from '@enterprise-platform/contracts-crm';
import { CrmNotFoundError, CrmValidationError } from '../domain/crm.error.js';
import {
  isUuid,
  optionalDate,
  optionalEnum,
  optionalId,
  optionalInstant,
  optionalText,
  requiredText,
  requiredVersion,
} from '../domain/fields.js';
import { decodeCursor, pageLimit, pageNumber, sortParam } from '../domain/pagination.js';
import { requireSalesWriter } from './crm-access.js';
import type { CrmActor } from './crm-actor.js';
import type { CrmDataScope, CrmDataScopeService } from './data-scope.js';
import type {
  ActivityRecord,
  ActivityStore,
  CustomerStore,
  OpportunityStore,
  TimelineStore,
} from './sales-store.port.js';

const ACTIVITY_NOT_FOUND = 'Không tìm thấy hoạt động.';

/**
 * Hoạt động chăm sóc khách hàng: gọi điện, email, gặp mặt, công việc.
 *
 * Phải gắn khách hàng hoặc cơ hội trong phạm vi của người tạo; gắn cơ hội thì
 * tự gắn luôn khách của cơ hội để hoạt động hiện trên dòng thời gian khách.
 * Người được giao là bất kỳ ai trong tổ chức; người được giao luôn thấy hoạt
 * động của mình. Nhắc trước hạn và quá hạn do notification-worker quét bảng.
 */
export class ActivityService {
  constructor(
    private readonly activities: ActivityStore,
    private readonly customers: CustomerStore,
    private readonly opportunities: OpportunityStore,
    private readonly scopes: CrmDataScopeService,
  ) {}

  /**
   * Hoạt động của một khách (`customerId`) hay một cơ hội (`opportunityId`) mở theo phạm vi xem theo nhánh của khu vực
   * tương ứng (`crm.customer`, `crm.opportunity`), như màn chi tiết của đối tượng đó. Danh sách chung (không lọc đối
   * tượng) giữ phạm vi cũ.
   */
  async list(actor: CrmActor, query: ActivityListQuery): Promise<CrmPage<Activity>> {
    const customerId = optionalId(query.customerId, 'khách hàng') ?? undefined;
    const opportunityId = optionalId(query.opportunityId, 'cơ hội') ?? undefined;
    const scope = opportunityId
      ? (await this.scopes.access(actor, 'crm.opportunity')).read
      : customerId
        ? (await this.scopes.access(actor, 'crm.customer')).read
        : await this.scopes.resolve(actor);
    return this.activities.listActivities(actor.tenantId, scope, {
      customerId,
      opportunityId,
      assigneeUserId: query.assigneeUserId === 'me' ? actor.userId : (optionalId(query.assigneeUserId, 'người được giao') ?? undefined),
      status: optionalEnum(query.status, ACTIVITY_STATUSES, 'trạng thái'),
      dueTo: optionalDate(query.dueTo, 'hạn') ?? undefined,
      cursor: decodeCursor(query.cursor),
      page: pageNumber(query.page),
      sort: sortParam(query.sort),
      limit: pageLimit(query.limit),
    });
  }

  /** Xem một hoạt động: phạm vi cũ, không có thì phạm vi xem theo nhánh của khách hàng rồi của cơ hội. */
  async get(actor: CrmActor, id: string): Promise<Activity> {
    const scope = await this.scopes.resolve(actor);
    if (!isUuid(id)) throw new CrmNotFoundError(ACTIVITY_NOT_FOUND);
    const own = await this.activities.getActivity(actor.tenantId, scope, id);
    if (own) return own;
    for (const area of ['crm.customer', 'crm.opportunity'] as const) {
      const access = await this.scopes.access(actor, area);
      if (!access.widened) continue;
      const found = await this.activities.getActivity(actor.tenantId, access.read, id);
      if (found) return found;
    }
    throw new CrmNotFoundError(ACTIVITY_NOT_FOUND);
  }

  async create(actor: CrmActor, request: CreateActivityRequest): Promise<Activity> {
    requireSalesWriter(actor);
    const scope = await this.scopes.resolve(actor);
    let customerId = optionalId(request.customerId, 'khách hàng');
    const opportunityId = optionalId(request.opportunityId, 'cơ hội');
    if (!customerId && !opportunityId) {
      throw new CrmValidationError('ACTIVITY_TARGET_REQUIRED', 'Hoạt động phải gắn khách hàng hoặc cơ hội.');
    }
    if (opportunityId) {
      const opportunity = await this.opportunities.getOpportunity(actor.tenantId, scope, opportunityId);
      if (!opportunity) {
        await this.scopes.assertNotBranchOnly(actor, 'crm.opportunity', (read) =>
          this.opportunities.getOpportunity(actor.tenantId, read, opportunityId),
        );
        throw new CrmNotFoundError('Không tìm thấy cơ hội.');
      }
      if (customerId && customerId !== opportunity.customerId) {
        throw new CrmValidationError('ACTIVITY_TARGET_MISMATCH', 'Cơ hội không thuộc khách hàng đã chọn.');
      }
      customerId = opportunity.customerId;
    } else if (customerId) {
      const customer = await this.customers.getCustomer(actor.tenantId, scope, customerId);
      if (!customer) {
        const target = customerId;
        await this.scopes.assertNotBranchOnly(actor, 'crm.customer', (read) => this.customers.getCustomer(actor.tenantId, read, target));
        throw new CrmNotFoundError('Không tìm thấy khách hàng.');
      }
    }
    const record: ActivityRecord = {
      type: requiredType(request.type),
      subject: requiredText(request.subject, 300, 'tiêu đề hoạt động'),
      description: optionalText(request.description, 4000, 'mô tả'),
      assigneeUserId: optionalId(request.assigneeUserId, 'người được giao') ?? actor.userId,
      dueAt: optionalInstant(request.dueAt, 'hạn'),
      status: 'OPEN',
      result: null,
    };
    const id = await this.activities.createActivity(
      actor.tenantId,
      { customerId, opportunityId },
      record,
      actor.userId,
    );
    return this.require(actor.tenantId, { kind: 'all' }, id);
  }

  /** Sửa, ghi kết quả, hoàn tất, huỷ hoặc mở lại. */
  async update(actor: CrmActor, id: string, request: UpdateActivityRequest): Promise<Activity> {
    requireSalesWriter(actor);
    const scope = await this.scopes.resolve(actor);
    const current = await this.requireWritable(actor, scope, id);
    const record: ActivityRecord = {
      type: request.type === undefined ? current.type : requiredType(request.type),
      subject:
        request.subject === undefined ? current.subject : requiredText(request.subject, 300, 'tiêu đề hoạt động'),
      description:
        request.description === undefined ? current.description : optionalText(request.description, 4000, 'mô tả'),
      assigneeUserId:
        request.assigneeUserId === undefined
          ? current.assigneeUserId
          : (optionalId(request.assigneeUserId, 'người được giao') ?? current.assigneeUserId),
      dueAt: request.dueAt === undefined ? current.dueAt : optionalInstant(request.dueAt, 'hạn'),
      status: optionalEnum(request.status, ACTIVITY_STATUSES, 'trạng thái') ?? current.status,
      result: request.result === undefined ? current.result : optionalText(request.result, 4000, 'kết quả'),
    };
    await this.activities.updateActivity(
      actor.tenantId,
      id,
      record,
      requiredVersion(request.version),
      actor.userId,
    );
    return this.require(actor.tenantId, { kind: 'all' }, id);
  }

  /** Hoạt động trong phạm vi ghi; chỉ thấy nhờ phạm vi nhánh (khách hay cơ hội) thì 403, không thấy thì 404. */
  private async requireWritable(actor: CrmActor, scope: CrmDataScope, id: string): Promise<Activity> {
    if (!isUuid(id)) throw new CrmNotFoundError(ACTIVITY_NOT_FOUND);
    const activity = await this.activities.getActivity(actor.tenantId, scope, id);
    if (activity) return activity;
    for (const area of ['crm.customer', 'crm.opportunity'] as const) {
      await this.scopes.assertNotBranchOnly(actor, area, (read) => this.activities.getActivity(actor.tenantId, read, id));
    }
    throw new CrmNotFoundError(ACTIVITY_NOT_FOUND);
  }

  private async require(tenantId: string, scope: CrmDataScope, id: string): Promise<Activity> {
    if (!isUuid(id)) throw new CrmNotFoundError(ACTIVITY_NOT_FOUND);
    const activity = await this.activities.getActivity(tenantId, scope, id);
    if (!activity) throw new CrmNotFoundError(ACTIVITY_NOT_FOUND);
    return activity;
  }
}

function requiredType(value: unknown) {
  const type = optionalEnum(value, ACTIVITY_TYPES, 'loại hoạt động');
  if (!type) throw new CrmValidationError('ACTIVITY_TYPE_REQUIRED', 'Vui lòng chọn loại hoạt động.');
  return type;
}

/**
 * Dòng thời gian khách hàng: hợp nhất cơ hội (tạo, chuyển giai đoạn) và hoạt
 * động, mới nhất trước, phân trang keyset. Khách phải trong phạm vi; từng mục
 * còn lọc theo phạm vi riêng của nó (cơ hội của người ngoài phạm vi không hiện).
 * Giai đoạn sau thêm loại mục ở `TimelineStore` và union `CustomerTimelineEntry`.
 */
export class CustomerTimelineService {
  constructor(
    private readonly timeline: TimelineStore,
    private readonly customers: CustomerStore,
    private readonly scopes: CrmDataScopeService,
  ) {}

  async list(
    actor: CrmActor,
    customerId: string,
    query: { cursor?: unknown; limit?: unknown },
  ): Promise<CrmPage<CustomerTimelineEntry>> {
    // Dòng thời gian là một phần màn xem khách: mở theo phạm vi xem theo nhánh `crm.customer` (chỉ đọc).
    const { read: scope } = await this.scopes.access(actor, 'crm.customer');
    const customer = isUuid(customerId)
      ? await this.customers.getCustomer(actor.tenantId, scope, customerId)
      : undefined;
    if (!customer) throw new CrmNotFoundError('Không tìm thấy khách hàng.');
    const page = await this.timeline.customerTimeline(
      actor.tenantId,
      scope,
      customerId,
      decodeCursor(query.cursor),
      pageLimit(query.limit),
    );
    // Số tiền nợ, lần thu, điều chỉnh công nợ là dữ liệu của `crm.receivable.read`: mở được khách không có nghĩa là xem được chúng.
    // Lọc sau khi lấy trang (con trỏ giữ nguyên) nên trang có thể ngắn hơn, vẫn đi tiếp được.
    if (actor.canReadReceivable === true || actor.isTenantAdmin) return page;
    return { ...page, items: page.items.filter((entry) => entry.kind !== 'receivable') };
  }
}
