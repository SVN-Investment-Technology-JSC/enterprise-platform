'use client';
import type {
  ChangeHrmSecondmentProjectsPayload,
  CreateHrmSecondmentPayload,
  HrmSecondmentContext,
  HrmSecondmentDisplayStatus,
  HrmSecondmentOrder,
  HrmSecondmentProcedureOption,
  HrmSecondmentProject,
  HrmSecondmentSettings,
} from '@enterprise-platform/contracts-hrm';
import { hrmFetch } from './hrm-api';

/** API lệnh điều động (`/api/hrm/v1/secondments`). */
export const secondmentsApi = {
  context: async () => (await hrmFetch<{ data: HrmSecondmentContext }>('/secondments/context')).data,
  procedureOptions: async () =>
    (await hrmFetch<{ data: HrmSecondmentProcedureOption[] }>('/secondments/procedure-options')).data,
  saveSettings: async (settings: { definitionIds: string[]; defaultDefinitionId?: string | null }) =>
    (
      await hrmFetch<{ data: HrmSecondmentSettings }>('/secondments/settings', {
        method: 'PUT',
        body: JSON.stringify(settings),
      })
    ).data,
  list: async (filter: { status?: HrmSecondmentDisplayStatus | ''; q?: string } = {}) => {
    const qs = new URLSearchParams();
    if (filter.status) qs.set('status', filter.status);
    if (filter.q?.trim()) qs.set('q', filter.q.trim());
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return (await hrmFetch<{ data: HrmSecondmentOrder[] }>(`/secondments${suffix}`)).data;
  },
  get: async (id: string) => (await hrmFetch<{ data: HrmSecondmentOrder }>(`/secondments/${encodeURIComponent(id)}`)).data,
  create: async (payload: CreateHrmSecondmentPayload) =>
    (await hrmFetch<{ data: HrmSecondmentOrder }>('/secondments', { method: 'POST', body: JSON.stringify(payload) })).data,
  submit: async (id: string, definitionId?: string | null) =>
    (
      await hrmFetch<{ data: HrmSecondmentOrder }>(`/secondments/${encodeURIComponent(id)}/submit`, {
        method: 'POST',
        body: JSON.stringify({ definitionId: definitionId ?? null }),
      })
    ).data,
  changeDates: async (id: string, body: { fromDate: string; toDate: string; reason?: string }) =>
    (
      await hrmFetch<{ data: HrmSecondmentOrder }>(`/secondments/${encodeURIComponent(id)}/dates`, {
        method: 'POST',
        body: JSON.stringify(body),
      })
    ).data,
  changeProjects: async (id: string, body: ChangeHrmSecondmentProjectsPayload) =>
    (
      await hrmFetch<{ data: HrmSecondmentOrder }>(`/secondments/${encodeURIComponent(id)}/projects`, {
        method: 'POST',
        body: JSON.stringify(body),
      })
    ).data,
  endEarly: async (id: string, body: { endDate: string; reason?: string }) =>
    (
      await hrmFetch<{ data: HrmSecondmentOrder }>(`/secondments/${encodeURIComponent(id)}/end-early`, {
        method: 'POST',
        body: JSON.stringify(body),
      })
    ).data,
  cancel: async (id: string, reason: string) =>
    (
      await hrmFetch<{ data: HrmSecondmentOrder }>(`/secondments/${encodeURIComponent(id)}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      })
    ).data,
  sync: async (id: string) =>
    (await hrmFetch<{ data: HrmSecondmentOrder }>(`/secondments/${encodeURIComponent(id)}/sync`, { method: 'POST' })).data,
};

/** Các dự án liên quan của lệnh (bản api cũ chỉ có projectId / projectLabel thì lấy từ đó). */
export function projectsOf(order: Pick<HrmSecondmentOrder, 'projects' | 'projectId' | 'projectLabel'>): readonly HrmSecondmentProject[] {
  if (order.projects && order.projects.length > 0) return order.projects;
  return order.projectId ? [{ id: order.projectId, label: order.projectLabel ?? '' }] : [];
}

/**
 * Dự án Workspace người dùng xem được và đang THỰC HIỆN, cho ô "Dự án liên quan" chỉ để lưu trữ (hoàn thành, huỷ, tạm dừng, lập
 * kế hoạch không hiện; lỗi / chưa bật Workspace: rỗng). Xếp theo mã dự án.
 */
export async function loadAllProjects(): Promise<{ id: string; code: string; name: string; status: string }[]> {
  const rows: { id: string; code: string; name: string; status: string }[] = [];
  let total = 0;
  try {
    for (let page = 1; page <= 20; page += 1) {
      const response = await fetch(`/api/workspace/v1/projects?page=${page}&pageSize=60`, {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!response.ok) return [];
      const body = (await response.json()) as { items?: typeof rows; total?: number };
      const items = body.items ?? [];
      total += items.length;
      rows.push(...items.filter((item) => item.status === 'active'));
      if (items.length === 0 || total >= (body.total ?? 0)) break;
    }
  } catch {
    return [];
  }
  return rows.map(({ id, code, name, status }) => ({ id, code, name, status })).sort((a, b) => a.code.localeCompare(b.code));
}

export const SECONDMENT_STATUS_TONES: Readonly<Record<HrmSecondmentDisplayStatus, string>> = {
  DRAFT: 'border-slate-200 bg-slate-50 text-slate-600',
  PENDING: 'border-amber-200 bg-amber-50 text-amber-700',
  EFFECTIVE: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  EXPIRED: 'border-slate-200 bg-slate-100 text-slate-500',
  REJECTED: 'border-rose-200 bg-rose-50 text-rose-700',
  CANCELLED: 'border-rose-200 bg-rose-50 text-rose-500',
};

/** dd/mm/yyyy từ YYYY-MM-DD. */
export function vnDate(value?: string): string {
  if (!value) return '';
  const [y, m, d] = value.slice(0, 10).split('-');
  return y && m && d ? `${d}/${m}/${y}` : value;
}

/** Thao tác được phép theo trạng thái lưu (quyền đã kiểm khi vào màn). */
export function secondmentActions(order: Pick<HrmSecondmentOrder, 'status' | 'procedureInstanceId' | 'coreSyncError'>) {
  const live = order.status === 'EFFECTIVE';
  return {
    submit: order.status === 'DRAFT',
    changeDates: ['DRAFT', 'PENDING', 'EFFECTIVE'].includes(order.status),
    endEarly: live,
    cancel: ['DRAFT', 'PENDING', 'EFFECTIVE'].includes(order.status),
    sync: Boolean(order.procedureInstanceId) && (order.status === 'PENDING' || (live && Boolean(order.coreSyncError))),
  };
}
