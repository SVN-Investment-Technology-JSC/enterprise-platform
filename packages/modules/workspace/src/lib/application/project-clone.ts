import {
  CLONE_MAX_WORK_ITEMS,
  type CloneProjectRequest,
  type CloneProjectResult,
  type CloneWorkItemRequest,
  type CloneWorkItemResult,
  type CreateWorkItemRequest,
  type ProjectMember,
  type WorkItem,
} from '@enterprise-platform/contracts-workspace';
import { WorkspaceValidationError } from '../domain/workspace.error.js';
import { canViewAllWorkItems, type ProjectService } from './project.service.js';
import type { WorkItemService } from './work-item.service.js';
import type { WorkspaceActor } from './workspace.application.js';

/**
 * Nhân bản dự án và công việc.
 *
 * Mọi thứ đi qua đúng các service tạo tay (`ProjectService.create`, `WorkItemService.create`, `setMembers`), nên mã dự án /
 * công việc, hạn mức gói, quyền, nhật ký, sự kiện và tiến độ đúng như người dùng tạo bằng tay. Bản sao KHÔNG mang dữ liệu
 * tiến hành (trạng thái, tiến độ, ngày thực tế, báo cáo, lịch sử), liên kết ra ngoài (quy trình, phương tiện, điều chỉnh) hay
 * tài liệu; xem `CloneProjectRequest`.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const COPY_SUFFIX = ' (bản sao)';

function copyName(original: string, max: number): string {
  const suffixed = `${original}${COPY_SUFFIX}`;
  return suffixed.length <= max ? suffixed : `${original.slice(0, max - COPY_SUFFIX.length)}${COPY_SUFFIX}`;
}

/** Số ngày từ ngày `from` đến ngày `to` (cùng dạng YYYY-MM-DD). */
export function daysBetween(from: string, to: string): number {
  if (!DATE_ONLY.test(from) || !DATE_ONLY.test(to)) {
    throw new WorkspaceValidationError('Ngày không hợp lệ (dạng YYYY-MM-DD).');
  }
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/** Dời một ngày (YYYY-MM-DD) hoặc thời điểm ISO đi `days` ngày, giữ nguyên dạng; vắng thì vắng. */
export function shiftDate(value: string | undefined, days: number): string | undefined {
  if (value === undefined || value === '' || days === 0) return value;
  if (DATE_ONLY.test(value)) return new Date(Date.parse(`${value}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
  const time = Date.parse(value);
  if (Number.isNaN(time)) return value;
  return new Date(time + days * DAY_MS).toISOString();
}

/** Công việc chép được: loại bỏ việc đã huỷ (kể cả huỷ hiệu lực) cùng toàn bộ nhánh con của chúng. */
export function copyableItems(items: readonly WorkItem[], rootIds: ReadonlySet<string>): { copy: WorkItem[]; skipped: number } {
  const byParent = new Map<string | undefined, WorkItem[]>();
  for (const item of items) {
    const list = byParent.get(item.parentId) ?? [];
    list.push(item);
    byParent.set(item.parentId, list);
  }
  const copy: WorkItem[] = [];
  let skipped = 0;
  const walk = (item: WorkItem): void => {
    if (item.status === 'cancelled' || item.reversal) {
      skipped += 1 + countDescendants(item.id, byParent);
      return;
    }
    copy.push(item);
    for (const child of byParent.get(item.id) ?? []) walk(child);
  };
  for (const item of items) if (rootIds.has(item.id)) walk(item);
  return { copy, skipped };
}

function countDescendants(id: string, byParent: ReadonlyMap<string | undefined, readonly WorkItem[]>): number {
  let total = 0;
  for (const child of byParent.get(id) ?? []) total += 1 + countDescendants(child.id, byParent);
  return total;
}

/** Thứ tự tạo: cha trước con, anh em giữ thứ tự gốc (`sortOrder`). */
function inCreationOrder(items: readonly WorkItem[]): WorkItem[] {
  return [...items].sort((a, b) => a.depth - b.depth || a.sortOrder - b.sortOrder);
}

interface ItemOptions {
  readonly keepAssignees: boolean;
  readonly shiftDays: number;
}

async function requestFor(
  workItems: WorkItemService,
  actor: WorkspaceActor,
  source: WorkItem,
  projectId: string,
  parentId: string | undefined,
  title: string,
  options: ItemOptions,
): Promise<CreateWorkItemRequest> {
  const progressMethod = source.progressMethod ?? 'manual';
  // Đầu việc chỉ có tác dụng khi tiến độ tính theo đầu việc; chép tên, bỏ dấu đã xong.
  const checklistTitles =
    progressMethod === 'checklist'
      ? (await workItems.checklist(actor, source.id)).map((entry) => entry.title).filter((text) => text.trim() !== '')
      : undefined;
  const completion = source.completion
    ? {
        rule: source.completion.rule,
        ...(source.completion.minRequired !== undefined ? { minRequired: source.completion.minRequired } : {}),
        conditions: source.completion.conditions.map((condition) => ({ label: condition.label })),
      }
    : undefined;
  return {
    projectId,
    ...(parentId ? { parentId } : {}),
    title,
    ...(source.description ? { description: source.description } : {}),
    itemType: source.itemType,
    // Việc "Theo quy trình" thành việc thủ công: không mở hồ sơ, không phát sự kiện sang Quy trình/Tài chính.
    executionType: 'manual',
    priority: source.priority,
    ...(options.keepAssignees && source.assigneeUserId ? { assigneeUserId: source.assigneeUserId } : {}),
    ...(options.keepAssignees && source.participantUserIds?.length ? { participantUserIds: source.participantUserIds } : {}),
    ...(source.tagIds?.length ? { tagIds: source.tagIds } : {}),
    ...(source.plannedStart ? { plannedStart: shiftDate(source.plannedStart, options.shiftDays) } : {}),
    ...(source.plannedEnd ? { plannedEnd: shiftDate(source.plannedEnd, options.shiftDays) } : {}),
    ...(source.estimateHours !== undefined ? { estimateHours: source.estimateHours } : {}),
    ...(source.weight !== undefined ? { weight: source.weight } : {}),
    progressMethod,
    ...(progressMethod === 'quantity' && source.quantityTarget !== undefined
      ? { quantityTarget: source.quantityTarget, ...(source.quantityUnit ? { quantityUnit: source.quantityUnit } : {}) }
      : {}),
    ...(source.equalChildWeight ? { equalChildWeight: true } : {}),
    ...(checklistTitles && checklistTitles.length > 0 ? { checklistTitles } : {}),
    ...(completion ? { completion } : {}),
    ...(source.reopenPolicy ? { reopenPolicy: source.reopenPolicy } : {}),
  };
}

/**
 * Tạo các bản sao theo thứ tự cha trước con. Việc nào lỗi thì bỏ cả nhánh con của nó (con không có cha để gắn) và đếm vào
 * `failed`; những việc còn lại vẫn được tạo.
 */
async function createCopies(
  workItems: WorkItemService,
  actor: WorkspaceActor,
  items: readonly WorkItem[],
  projectId: string,
  rootParentId: string | undefined,
  rootTitle: { id: string; title: string } | undefined,
  options: ItemOptions,
): Promise<{ idMap: Map<string, string>; created: number; failed: number; firstId?: string }> {
  const idMap = new Map<string, string>();
  let created = 0;
  let failed = 0;
  let firstId: string | undefined;
  const dropped = new Set<string>();
  for (const source of inCreationOrder(items)) {
    if (source.parentId && dropped.has(source.parentId)) {
      dropped.add(source.id);
      failed += 1;
      continue;
    }
    const isRoot = rootTitle?.id === source.id;
    const parentId = isRoot ? rootParentId : source.parentId ? idMap.get(source.parentId) : undefined;
    if (!isRoot && source.parentId && parentId === undefined) {
      // Cha của việc này không tạo được (hoặc không nằm trong phần chép): không gắn lên cấp gốc.
      dropped.add(source.id);
      failed += 1;
      continue;
    }
    try {
      const request = await requestFor(workItems, actor, source, projectId, parentId, isRoot ? rootTitle.title : source.title, options);
      const made = await workItems.create(actor, request);
      idMap.set(source.id, made.id);
      firstId ??= made.id;
      created += 1;
    } catch {
      dropped.add(source.id);
      failed += 1;
    }
  }
  return { idMap, created, failed, ...(firstId ? { firstId } : {}) };
}

/** Thành viên dự án mới: người gọi là chủ nhiệm; chủ nhiệm cũ (nếu khác người gọi) thành quản lý; vai khác giữ nguyên. */
export function membersForClone(
  source: readonly ProjectMember[],
  actorUserId: string,
): { userId: string; role: string }[] {
  const members: { userId: string; role: string }[] = [{ userId: actorUserId, role: 'owner' }];
  for (const member of source) {
    if (member.userId === actorUserId) continue;
    members.push({ userId: member.userId, role: member.role === 'owner' ? 'manager' : member.role });
  }
  return members;
}

export async function cloneProject(
  projects: ProjectService,
  workItems: WorkItemService,
  actor: WorkspaceActor,
  sourceId: string,
  input: CloneProjectRequest,
): Promise<CloneProjectResult> {
  const access = await projects.access(actor, sourceId);
  const source = access.project;
  const copyTasks = input.copyTasks !== false;
  const copyMembers = input.copyMembers !== false;
  const keepAssignees = input.keepAssignees === true;

  let shiftDays = 0;
  if (input.startDate) {
    if (!source.startDate) {
      throw new WorkspaceValidationError('Dự án gốc chưa có ngày bắt đầu nên không dời ngày được.');
    }
    shiftDays = daysBetween(source.startDate.slice(0, 10), input.startDate);
  }

  // Kiểm cây công việc TRƯỚC khi tạo dự án: không để lại dự án dở dang khi yêu cầu không hợp lệ.
  let items: WorkItem[] = [];
  let skipped = 0;
  if (copyTasks) {
    if (!canViewAllWorkItems(access)) {
      throw new WorkspaceValidationError('Bạn chỉ xem được một phần công việc của dự án nên không nhân bản cả cây được.');
    }
    const tree = await workItems.tree(actor, sourceId);
    const roots = new Set(tree.items.filter((item) => !item.parentId).map((item) => item.id));
    const plan = copyableItems(tree.items, roots);
    if (plan.copy.length > CLONE_MAX_WORK_ITEMS) {
      throw new WorkspaceValidationError(`Dự án có hơn ${CLONE_MAX_WORK_ITEMS} công việc, vượt giới hạn nhân bản.`);
    }
    items = plan.copy;
    skipped = plan.skipped;
  }

  const created = await projects.create(actor, {
    name: input.name?.trim() ? input.name : copyName(source.name, 180),
    ...(source.description ? { description: source.description } : {}),
    ...(source.orgUnitId ? { orgUnitId: source.orgUnitId } : {}),
    ...(source.projectType ? { projectType: source.projectType } : {}),
    ...(source.tagIds?.length ? { tagIds: source.tagIds } : {}),
    ...(source.startDate ? { startDate: input.startDate ?? source.startDate } : input.startDate ? { startDate: input.startDate } : {}),
    ...(source.endDate ? { endDate: shiftDate(source.endDate, shiftDays) } : {}),
    progressMethod: source.progressMethod,
    // Không dùng danh sách việc tạo sẵn của tenant: bản sao có cây việc của dự án gốc.
    initialTasks: [],
  });

  const result: { project: typeof created; tasks: CloneProjectResult['tasks']; members?: CloneProjectResult['members'] } = {
    project: created,
    tasks: { created: 0, skipped, failed: 0 },
  };

  if (copyMembers) {
    try {
      const sourceMembers = await projects.members(actor, sourceId);
      const wanted = membersForClone(sourceMembers, actor.userId);
      await projects.setMembers(actor, created.id, { members: wanted });
      result.members = { copied: wanted.length - 1, failed: false };
    } catch {
      result.members = { copied: 0, failed: true };
    }
  } else {
    // Như tạo tay: tenant cấu hình tự thêm phòng ban thì thêm. Không bao giờ ném lỗi.
    await projects.applyAutoUnits(actor, created).catch(() => undefined);
  }

  if (copyTasks && items.length > 0) {
    const made = await createCopies(workItems, actor, items, created.id, undefined, undefined, { keepAssignees, shiftDays });
    result.tasks = { created: made.created, skipped, failed: made.failed };
  }
  return result;
}

export async function cloneWorkItem(
  workItems: WorkItemService,
  actor: WorkspaceActor,
  sourceId: string,
  input: CloneWorkItemRequest,
): Promise<CloneWorkItemResult> {
  const source = await workItems.detail(actor, sourceId);
  if (source.status === 'cancelled' || source.reversal) {
    throw new WorkspaceValidationError('Công việc đã huỷ không nhân bản được.');
  }
  const includeChildren = input.includeChildren !== false;
  const shiftDays = input.shiftDays === undefined ? 0 : Math.trunc(Number(input.shiftDays));
  if (!Number.isFinite(shiftDays) || Math.abs(shiftDays) > 3650) {
    throw new WorkspaceValidationError('Số ngày dời không hợp lệ.');
  }

  let items: WorkItem[] = [source];
  let skipped = 0;
  if (includeChildren) {
    const tree = await workItems.tree(actor, source.projectId);
    const plan = copyableItems(tree.items, new Set([source.id]));
    items = plan.copy.length > 0 ? plan.copy : [source];
    skipped = plan.skipped;
  }
  if (items.length > CLONE_MAX_WORK_ITEMS) {
    throw new WorkspaceValidationError(`Nhánh có hơn ${CLONE_MAX_WORK_ITEMS} công việc, vượt giới hạn nhân bản.`);
  }
  const title = input.title?.trim() ? input.title : copyName(source.title, 200);
  const made = await createCopies(
    workItems,
    actor,
    items,
    source.projectId,
    source.parentId,
    { id: source.id, title },
    { keepAssignees: input.keepAssignees === true, shiftDays },
  );
  if (!made.firstId) {
    throw new WorkspaceValidationError('Không tạo được bản sao của công việc.');
  }
  return { item: await workItems.detail(actor, made.firstId), created: made.created, skipped, failed: made.failed };
}
