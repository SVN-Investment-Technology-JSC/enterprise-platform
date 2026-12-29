import { loadAssistantEnabled } from '@enterprise-platform/feature-module-shell';
import { authFetch } from '@enterprise-platform/shared-ui';
import { useCallback, useEffect, useState } from 'react';

/**
 * Dự án, công việc đang gắn một hồ sơ Kinh doanh (hợp đồng, khách hàng, cơ hội, báo giá, đơn hàng...). Gọi thẳng API Không gian làm việc bằng phiên của người dùng (`authFetch`) để phân
 * hệ đó tự kiểm quyền; Kinh doanh không lưu gì. Kiểu dưới đây chỉ là phần nhỏ của `RelatedObjectPlacement`,
 * `ProjectSummary`, `WorkItem` (`@enterprise-platform/contracts-workspace`) mà tab "Liên quan" dùng.
 */
const WORKSPACE_API_ROOT = '/api/workspace/v1';
const CONTRACT_KIND = 'crm.contract' as const;

export interface RelatedPlacementLite {
  readonly id: string;
  readonly entityType: 'project' | 'work_item';
  readonly entityId: string;
  readonly entityLabel?: string;
  readonly projectId: string;
  readonly projectCode: string;
  readonly projectName: string;
  readonly canRemove: boolean;
  readonly createdByName?: string;
  readonly createdAt: string;
}

export interface ProjectOptionLite {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

export interface WorkItemOptionLite {
  readonly id: string;
  readonly code: string;
  readonly title: string;
}

export interface WorkspaceApiError {
  readonly statusCode?: number;
  readonly message: string;
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await authFetch(`${WORKSPACE_API_ROOT}${path}`, { cache: 'no-store', ...init, headers: { 'content-type': 'application/json' } });
  } catch {
    throw { message: 'Không kết nối được Không gian làm việc. Vui lòng thử lại.' } satisfies WorkspaceApiError;
  }
  if (response.status === 401) {
    window.location.assign('/');
    throw { statusCode: 401, message: 'Phiên đăng nhập đã hết.' } satisfies WorkspaceApiError;
  }
  if (response.status === 204) return undefined as T;
  const body = (await response.json().catch(() => ({}))) as { message?: unknown };
  if (!response.ok) {
    throw {
      statusCode: response.status,
      message: typeof body.message === 'string' && body.message ? body.message : 'Không gian làm việc đang gặp sự cố. Vui lòng thử lại.',
    } satisfies WorkspaceApiError;
  }
  return body as T;
}

const id = encodeURIComponent;

/** Khoá loại của hồ sơ Kinh doanh theo hợp đồng `linkable` của CRM (`crm.contract`, `crm.customer`...). */
export type CrmLinkKind = 'crm.contract' | 'crm.customer' | 'crm.opportunity' | 'crm.quote' | 'crm.order';

export const listPlacements = (kind: CrmLinkKind, objectId: string) =>
  call<{ items: readonly RelatedPlacementLite[] }>(`/related-objects/by-object?kind=${id(kind)}&objectId=${id(objectId)}`).then((result) => result.items);
export const listContractPlacements = (contractId: string) => listPlacements(CONTRACT_KIND, contractId);
export const searchProjects = (search: string) =>
  call<{ items: readonly ProjectOptionLite[] }>(`/projects?pageSize=20${search ? `&search=${id(search)}` : ''}`).then((result) => result.items);
export const listProjectWorkItems = (projectId: string) =>
  call<{ items: readonly WorkItemOptionLite[] }>(`/projects/${id(projectId)}/work-items`).then((result) => result.items);
/** Gắn vào công việc khi có `workItemId`, không thì gắn vào dự án. */
export const linkObject = (kind: CrmLinkKind, objectId: string, target: { readonly projectId: string; readonly workItemId?: string }) =>
  call<unknown>(target.workItemId ? `/work-items/${id(target.workItemId)}/related-objects` : `/projects/${id(target.projectId)}/related-objects`, {
    method: 'POST',
    body: JSON.stringify({ kind, objectId }),
  });
export const linkContract = (contractId: string, target: { readonly projectId: string; readonly workItemId?: string }) =>
  linkObject(CONTRACT_KIND, contractId, target);
export const unlinkContract = (placementId: string) => call<void>(`/related-objects/${id(placementId)}`, { method: 'DELETE' });

/** Cùng dạng đường dẫn với link trong thông báo của Không gian làm việc. */
export const placementHref = (item: Pick<RelatedPlacementLite, 'entityType' | 'entityId' | 'projectId'>) =>
  `/modules/workspace?project=${id(item.projectId)}#projects/${item.entityType === 'work_item' ? `work-item/${id(item.entityId)}` : `project/${id(item.projectId)}`}`;

export type ContractPlacements =
  /** Đang tải lần đầu, hoặc người xem không dùng được Không gian làm việc: ẩn tab. */
  | { readonly state: 'hidden' }
  | { readonly state: 'error'; readonly message: string }
  | { readonly state: 'ready'; readonly items: readonly RelatedPlacementLite[] };

export function usePlacements(kind: CrmLinkKind, objectId: string): { readonly placements: ContractPlacements; readonly reload: () => Promise<void> } {
  const [loaded, setLoaded] = useState<{ readonly key: string; readonly placements: ContractPlacements }>();
  const key = `${kind}:${objectId}`;
  const reload = useCallback(
    () =>
      listPlacements(kind, objectId)
        .then((items): ContractPlacements => ({ state: 'ready', items }))
        .catch((cause: WorkspaceApiError): ContractPlacements =>
          // Không dùng được Không gian làm việc (403/401) hoặc máy chủ chưa có route (404): ẩn khung.
          cause.statusCode === 403 || cause.statusCode === 401 || cause.statusCode === 404 ? { state: 'hidden' } : { state: 'error', message: cause.message },
        )
        .then((placements) => setLoaded({ key, placements })),
    [kind, objectId, key],
  );
  useEffect(() => {
    void reload();
  }, [reload]);
  return { placements: loaded?.key === key ? loaded.placements : { state: 'hidden' }, reload };
}

export function useContractPlacements(contractId: string): { readonly placements: ContractPlacements; readonly reload: () => Promise<void> } {
  return usePlacements(CONTRACT_KIND, contractId);
}

/* ------------------------------------------------------------------ Tạo dự án từ hợp đồng */

let proposalCapability: Promise<boolean> | undefined;

/**
 * Người xem tạo được dự án từ hợp đồng ở Không gian làm việc: công ty bật Trợ lý (đọc hợp đồng) và có quyền tạo dự án, đọc ở status
 * của phân hệ đó; lỗi là không. Nhớ trong phiên trang.
 */
export function loadProjectFromContractCapability(): Promise<boolean> {
  proposalCapability ??= loadAssistantEnabled()
    .then((enabled) => (enabled ? call<{ capabilities?: { canCreateProjects?: boolean } }>('/status') : undefined))
    .then((status) => status?.capabilities?.canCreateProjects === true)
    .catch(() => {
      proposalCapability = undefined;
      return false;
    });
  return proposalCapability;
}

export function useProjectFromContractCapability(enabled: boolean): boolean {
  const [capable, setCapable] = useState(false);
  useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    void loadProjectFromContractCapability().then((value) => alive && setCapable(value));
    return () => {
      alive = false;
    };
  }, [enabled]);
  return enabled && capable;
}

/** Trang danh sách dự án mở thẳng hộp thoại "Tạo dự án từ hợp đồng" với hợp đồng này. */
export const projectFromContractHref = (contractId: string) => `/modules/workspace?fromCrmContract=${id(contractId)}#projects`;
