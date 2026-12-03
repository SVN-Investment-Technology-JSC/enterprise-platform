import { PostgresPoolRegistry, TenantDatabaseRegistry } from '@enterprise-platform/adapter-database';
import { DirectoryService } from './application/directory.service.js';
import { DocumentService } from './application/document.service.js';
import { WorkItemDeletionService } from './application/work-item-deletion.service.js';
import { FinanceService } from './application/finance.service.js';
import { WorkspaceProcedureEvents } from './application/procedure-link-events.js';
import { ProjectRoleService } from './application/project-role.service.js';
import { ProjectService } from './application/project.service.js';
import { WorkItemService } from './application/work-item.service.js';
import { HttpOrganizationDirectory } from './infrastructure/http-organization-directory.js';
import { PostgresWorkspaceStore } from './infrastructure/postgres-workspace-store.js';
import type { WorkspaceStore } from './application/workspace-store.port.js';

/** Bộ xử lý sự kiện liên kết mà worker chạy cho một module. */
export interface LinkEventHandler {
  /** Bảng của module đã có ở tenant này chưa (migration đã chạy). */
  ready(tenantId: string): Promise<boolean>;
  handle(tenantId: string, type: string, payload: unknown): Promise<void>;
}

/**
 * Nối các service của Workspace cho worker, giống `WorkspaceModule`. QUAN TRỌNG: `ProjectService` phải có `ProjectRoleService`,
 * để quyền của từng vai đọc từ cấu hình vai của tenant (ví dụ vai "Thành viên" được cấp `project.update_all`). Thiếu nó thì worker
 * rơi về quyền mặc định trong code và từ chối việc người dùng làm được trên giao diện (giao việc cho chủ nhiệm → "cần vai trò manager").
 */
export function wireWorkspaceProcedureEvents(
  store: WorkspaceStore,
  directory: DirectoryService = new DirectoryService(new HttpOrganizationDirectory()),
) {
  const projects = new ProjectService(store, directory, new ProjectRoleService(store));
  const events = new WorkspaceProcedureEvents(
    store,
    new WorkItemService(store, projects),
    new FinanceService(store, projects),
    new DocumentService(store, projects),
    new WorkItemDeletionService(store, projects),
    projects,
  );
  return { projects, events };
}

/**
 * Dựng bộ xử lý sự kiện Quy trình ngoài Nest (worker), cùng cách
 * `WorkspaceModule` nối các service, dùng chung registry DB của worker.
 * Worker chỉ gọi qua đây, không tự đọc bảng nào của Workspace.
 */
export function createWorkspaceProcedureEvents(
  references: TenantDatabaseRegistry,
  pools: PostgresPoolRegistry,
): LinkEventHandler {
  const store = new PostgresWorkspaceStore(references, pools);
  const { events } = wireWorkspaceProcedureEvents(store);
  return {
    ready: async (tenantId) => {
      const pool = await pools.forTenant(references.require(tenantId));
      const result = await pool.query<{ relation: string | null }>(
        `SELECT to_regclass('workspace_schema.work_item_procedure_requests')::text AS relation`,
      );
      return Boolean(result.rows[0]?.relation);
    },
    handle: (tenantId, type, payload) => events.handle(tenantId, type, payload),
  };
}
