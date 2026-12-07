import type {
  DeleteProjectRequest,
  DeletedProjectSummary,
  Paged,
  Project,
  ProjectDeletionCheck,
  ProjectDeletionIssue,
} from '@enterprise-platform/contracts-workspace';
import {
  ProjectDeletionBlockedError,
  ProjectNotFoundError,
  ProjectPermissionForbiddenError,
  WorkspaceValidationError,
} from '../domain/workspace.error.js';
import type { ExternalReferenceReader } from './external-reference.port.js';
import type { ProjectExtrasReader } from './report-center/report-center.port.js';
import { type ProjectService, requireProjectRole } from './project.service.js';
import type { WorkspaceActor } from './workspace.application.js';
import type { WorkspaceStore } from './workspace-store.port.js';

const MAX_REASON_LENGTH = 1000;
const DEFAULT_TRASH_PAGE_SIZE = 25;
const MAX_TRASH_PAGE_SIZE = 100;

/** Trạng thái hồ sơ CRM (nhãn lưu tạm của con trỏ liên module) coi là đang hiệu lực: còn ràng buộc nghiệp vụ với dự án. */
const CRM_EFFECTIVE_STATUSES: ReadonlySet<string> = new Set([
  'active',
  'approved',
  'confirmed',
  'effective',
  'signed',
  'in_progress',
  'processing',
  'delivering',
  'open',
  'running',
]);
/** Phiếu kho / phiếu tài chính tính là "đã ghi sổ". */
const POSTED_STATUSES: ReadonlySet<string> = new Set(['POSTED', 'APPROVED']);
const PENDING_VOUCHER_STATUSES: ReadonlySet<string> = new Set(['PENDING', 'SUBMITTED']);

const FAILURE_TEXT = {
  forbidden: 'bạn không có quyền xem',
  unavailable: 'module chưa bật hoặc chưa có dữ liệu',
  unreachable: 'module không trả lời',
} as const;

/**
 * Xoá mềm / khôi phục dự án ĐÃ HUỶ.
 *
 * Xoá chỉ ẩn dự án khỏi mọi truy vấn đọc (cột `deleted_at`); dòng dữ liệu, công việc, tài liệu, thành viên và tệp trong kho
 * lưu trữ đều còn nguyên, nên khôi phục là đảo lại một cột. Mã dự án nằm trên chính dòng đó nên không bao giờ được cấp lại.
 * Trước khi xoá, hỏi các module khác (chỉ đọc, dưới danh nghĩa người xoá) xem còn gì đang hiệu lực gắn với dự án không; module
 * không trả lời thì bỏ qua kèm cảnh báo chứ không chặn nhầm.
 */
export class ProjectDeletionService {
  constructor(
    private readonly store: WorkspaceStore,
    private readonly projects: ProjectService,
    private readonly extras?: ProjectExtrasReader,
    private readonly external?: ExternalReferenceReader,
  ) {}

  /** Cùng mức với huỷ dự án: người có quyền huỷ dự án và là chủ nhiệm (hoặc quản trị dự án / quản trị tenant). */
  private async requireDeleter(actor: WorkspaceActor, projectId: string) {
    if (!actor.isTenantAdmin && actor.canCancelProjects !== true) {
      throw new ProjectPermissionForbiddenError('Xoá dự án');
    }
    const access = await this.projects.access(actor, projectId);
    requireProjectRole(access, 'owner');
    return access;
  }

  /** Kiểm điều kiện xoá và nêu hậu quả; chạy được cả với dự án chưa huỷ (khi đó có lý do chặn `status`). */
  async check(
    actor: WorkspaceActor,
    projectId: string,
    accessToken?: string,
  ): Promise<ProjectDeletionCheck> {
    const access = await this.requireDeleter(actor, projectId);
    const project = access.project;
    const blockers: ProjectDeletionIssue[] = [];
    const warnings: ProjectDeletionIssue[] = [];

    if (project.status !== 'cancelled') {
      blockers.push({
        key: 'status',
        message: 'Dự án chưa huỷ. Hãy huỷ dự án trước khi xoá.',
      });
    }

    const facts = await this.store.project.deletionFacts(actor.tenantId, projectId);
    if (facts.activeContracts.length > 0) {
      blockers.push({
        key: 'contract',
        count: facts.activeContracts.length,
        message: `Còn ${facts.activeContracts.length} hợp đồng đang hiệu lực gắn với dự án (${facts.activeContracts
          .slice(0, 5)
          .map((contract) => contract.code)
          .join(', ')}).`,
      });
    }

    await this.checkExternalReferences(actor, projectId, accessToken, blockers, warnings);
    await this.checkMoneyAndStock(actor, projectId, accessToken, blockers, warnings);

    return {
      projectId,
      code: project.code,
      canDelete: blockers.length === 0,
      blockers,
      warnings,
      workItemCount: facts.workItemCount,
      memberCount: facts.memberCount,
      documentCount: facts.documentCount,
    };
  }

  async delete(
    actor: WorkspaceActor,
    projectId: string,
    input: DeleteProjectRequest,
    accessToken?: string,
  ): Promise<Project> {
    const access = await this.requireDeleter(actor, projectId);
    const reason = String(input?.reason ?? '').trim();
    if (!reason) throw new WorkspaceValidationError('Hãy nhập lý do xoá dự án.');
    if (reason.length > MAX_REASON_LENGTH) {
      throw new WorkspaceValidationError(`Lý do xoá tối đa ${MAX_REASON_LENGTH} ký tự.`);
    }
    if (String(input?.confirmCode ?? '').trim() !== access.project.code) {
      throw new WorkspaceValidationError('Mã dự án xác nhận không khớp. Hãy gõ đúng mã dự án để xoá.');
    }
    const check = await this.check(actor, projectId, accessToken);
    if (!check.canDelete) throw new ProjectDeletionBlockedError(check.blockers);
    // Kiểm lại trạng thái "đã huỷ" ngay trong transaction khoá dòng của store.
    return this.store.project.softDelete(actor.tenantId, projectId, {
      actorUserId: actor.userId,
      reason,
    });
  }

  /** Chỉ quản trị tenant hoặc người giữ `workspace.project.admin`. */
  private requireAdmin(actor: WorkspaceActor, action: string): void {
    if (!actor.isTenantAdmin && actor.canAdminProjects !== true) {
      throw new ProjectPermissionForbiddenError(action);
    }
  }

  async restore(actor: WorkspaceActor, projectId: string): Promise<Project> {
    this.requireAdmin(actor, 'Khôi phục dự án');
    const project = await this.store.project.findByIdIncludingDeleted(actor.tenantId, projectId);
    if (!project || !project.deletedAt) throw new ProjectNotFoundError(projectId);
    await this.projects.assertCanRestore(actor.tenantId, project);
    return this.store.project.restore(actor.tenantId, projectId, actor.userId);
  }

  async listDeleted(
    actor: WorkspaceActor,
    query: { readonly search?: string; readonly page?: number | string; readonly pageSize?: number | string },
  ): Promise<Paged<DeletedProjectSummary>> {
    this.requireAdmin(actor, 'Xem Thùng rác dự án');
    const page = Math.max(Math.trunc(Number(query.page) || 1), 1);
    const pageSize = Math.min(
      Math.max(Math.trunc(Number(query.pageSize) || DEFAULT_TRASH_PAGE_SIZE), 1),
      MAX_TRASH_PAGE_SIZE,
    );
    const { items, total } = await this.store.project.listDeleted(actor.tenantId, {
      search: query.search?.trim() || undefined,
      page,
      pageSize,
    });
    return { items, total, page, pageSize };
  }

  private async checkExternalReferences(
    actor: WorkspaceActor,
    projectId: string,
    accessToken: string | undefined,
    blockers: ProjectDeletionIssue[],
    warnings: ProjectDeletionIssue[],
  ): Promise<void> {
    const refs = await this.store.externalRef.listByProject(actor.tenantId, projectId);

    const crm = refs.filter(
      (ref) =>
        ref.moduleKey === 'crm' &&
        CRM_EFFECTIVE_STATUSES.has(String(ref.cachedStatus ?? '').trim().toLowerCase()),
    );
    if (crm.length > 0) {
      blockers.push({
        key: 'crm',
        count: crm.length,
        message: `Còn ${crm.length} hợp đồng/đơn bán hàng (CRM) đang hiệu lực liên kết với dự án (${crm
          .slice(0, 5)
          .map((ref) => ref.externalCode ?? ref.cachedLabel ?? ref.externalId)
          .join(', ')}).`,
      });
    }

    const procedures = refs.filter((ref) => ref.moduleKey === 'procedure-engine');
    if (procedures.length === 0) return;
    const statuses = new Map<string, string | undefined>(
      procedures.map((ref) => [ref.externalId, ref.cachedStatus]),
    );
    if (accessToken && this.external) {
      try {
        const live = await this.external.read(
          { tenantId: actor.tenantId, userId: actor.userId, accessToken },
          'procedure-engine',
          [...statuses.keys()],
        );
        for (const [id, snapshot] of live) if (snapshot.status) statuses.set(id, snapshot.status);
      } catch {
        warnings.push({
          key: 'procedure',
          message: 'Không đọc được trạng thái hồ sơ Quy trình lúc này; đang dùng trạng thái lưu tạm.',
        });
      }
    } else {
      warnings.push({
        key: 'procedure',
        message: 'Không kiểm tra trực tiếp được hồ sơ Quy trình; đang dùng trạng thái lưu tạm.',
      });
    }
    const running = [...statuses.entries()].filter(
      ([, status]) => String(status ?? '').trim().toLowerCase() === 'running',
    );
    if (running.length > 0) {
      const codes = running
        .map(([id]) => procedures.find((ref) => ref.externalId === id)?.externalCode)
        .filter((code): code is string => !!code)
        .slice(0, 5);
      blockers.push({
        key: 'procedure',
        count: running.length,
        message: `Còn ${running.length} hồ sơ Quy trình đang chạy gắn với dự án${codes.length ? ` (${codes.join(', ')})` : ''}.`,
      });
    }
  }

  private async checkMoneyAndStock(
    actor: WorkspaceActor,
    projectId: string,
    accessToken: string | undefined,
    blockers: ProjectDeletionIssue[],
    warnings: ProjectDeletionIssue[],
  ): Promise<void> {
    if (!this.extras) return;
    if (!accessToken) {
      warnings.push({
        key: 'finance',
        message: 'Không kiểm tra được phiếu thu/chi (Tài chính) và phiếu xuất kho (Kho) vì thiếu phiên đăng nhập.',
      });
      return;
    }
    const viewer = { tenantId: actor.tenantId, userId: actor.userId, accessToken };
    const [vouchers, issues] = await Promise.all([
      this.extras.vouchers(viewer, [projectId]).catch(() => undefined),
      this.extras.materialIssues(viewer, [projectId]).catch(() => undefined),
    ]);

    if (!vouchers || vouchers.failure) {
      warnings.push({
        key: 'finance',
        message: `Chưa kiểm tra được phiếu thu/chi của dự án (Tài chính: ${
          FAILURE_TEXT[vouchers?.failure ?? 'unreachable']
        }).`,
      });
    } else {
      const lines = vouchers.byProject.get(projectId)?.vouchers ?? [];
      const posted = lines.filter((line) => POSTED_STATUSES.has(line.status.toUpperCase()));
      const pending = lines.filter((line) => PENDING_VOUCHER_STATUSES.has(line.status.toUpperCase()));
      if (posted.length > 0) {
        blockers.push({
          key: 'finance',
          count: posted.length,
          message: `Còn ${posted.length} phiếu thu/chi đã ghi sổ gắn với dự án (${posted
            .slice(0, 5)
            .map((line) => line.code)
            .join(', ')}).`,
        });
      }
      if (pending.length > 0) {
        blockers.push({
          key: 'finance',
          count: pending.length,
          message: `Còn ${pending.length} phiếu thu/chi đang chờ duyệt gắn với dự án.`,
        });
      }
    }

    if (!issues || issues.failure) {
      warnings.push({
        key: 'inventory',
        message: `Chưa kiểm tra được vật tư xuất kho cho dự án (Kho: ${
          FAILURE_TEXT[issues?.failure ?? 'unreachable']
        }).`,
      });
    } else {
      const open = (issues.byProject.get(projectId) ?? []).filter((issue) =>
        POSTED_STATUSES.has(issue.status.toUpperCase()),
      );
      if (open.length > 0) {
        blockers.push({
          key: 'inventory',
          count: open.length,
          message: `Còn ${open.length} phiếu xuất kho vật tư gắn với dự án chưa hoàn (${open
            .slice(0, 5)
            .map((issue) => issue.code)
            .join(', ')}). Hãy hoàn kho trước.`,
        });
      }
    }
  }
}
