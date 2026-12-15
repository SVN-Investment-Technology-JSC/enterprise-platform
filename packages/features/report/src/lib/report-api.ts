'use client';

import {
  REPORT_SOURCE_MODULES,
  type ReportCapabilities,
  type ReportDetail,
  type ReportQuery,
  type ReportResult,
  type ReportShare,
  type ReportSourceDescriptor,
  type ReportSourceModule,
  type ReportSummary,
  type SaveReportRequest,
} from '@enterprise-platform/contracts-report';
import { authFetch } from '@enterprise-platform/shared-ui';

export interface ReportOptions {
  units: { id: string; name: string; parentId: string | null; path: string }[];
  people: { userId: string; employeeId: string | null; name: string; unitId: string | null }[];
  roles: { id: string; name: string }[];
}

function csrf(): string {
  if (typeof document === 'undefined') return '';
  return decodeURIComponent(
    document.cookie
      .split('; ')
      .find((x) => x.startsWith('ep_csrf='))
      ?.split('=')
      .slice(1)
      .join('=') ?? '',
  );
}

async function request<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await authFetch(url, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'content-type': 'application/json', 'x-csrf-token': csrf() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const error = (await response.json().catch(() => ({}))) as { message?: unknown };
    const message = Array.isArray(error.message) ? error.message.join(' ') : error.message;
    throw new Error(typeof message === 'string' && message ? message : `Không thực hiện được (${response.status}).`);
  }
  return (await response.json()) as T;
}

const BASE = '/api/platform/v1/reports';

export const reportApi = {
  capabilities: () => request<ReportCapabilities>(`${BASE}/capabilities`),
  options: () => request<ReportOptions>(`${BASE}/options`),
  list: async () => (await request<{ reports: ReportSummary[] }>(BASE)).reports,
  detail: (id: string) => request<ReportDetail>(`${BASE}/${encodeURIComponent(id)}`),
  create: (input: SaveReportRequest) => request<ReportDetail>(BASE, 'POST', input),
  update: (id: string, input: SaveReportRequest) => request<ReportDetail>(`${BASE}/${encodeURIComponent(id)}`, 'PUT', input),
  remove: (id: string) => request<{ id: string }>(`${BASE}/${encodeURIComponent(id)}`, 'DELETE'),
  pin: (id: string, pinned: boolean) => request<{ pinned: boolean }>(`${BASE}/${encodeURIComponent(id)}/pin`, 'PUT', { pinned }),
  setShares: async (id: string, shares: readonly ReportShare[]) =>
    (await request<{ shares: ReportShare[] }>(`${BASE}/${encodeURIComponent(id)}/shares`, 'PUT', { shares })).shares,

  /** Danh mục nguồn của các phân hệ người xem được dùng. Phân hệ lỗi (chưa bật, chưa có quyền) thì bỏ qua. */
  async sources(modules: readonly ReportSourceModule[]): Promise<ReportSourceDescriptor[]> {
    const lists = await Promise.all(
      REPORT_SOURCE_MODULES.filter((m) => modules.includes(m.module)).map((m) =>
        request<{ sources: ReportSourceDescriptor[] }>(`${m.base}/report-sources`)
          .then((r) => r.sources)
          .catch(() => [] as ReportSourceDescriptor[]),
      ),
    );
    return lists.flat();
  },

  /** Hỏi số liệu một khối: gọi thẳng phân hệ nguồn bằng phiên của người xem. */
  run(source: Pick<ReportSourceDescriptor, 'key' | 'module'>, query: ReportQuery): Promise<ReportResult> {
    const module = REPORT_SOURCE_MODULES.find((m) => m.module === source.module);
    if (!module) return Promise.reject(new Error('Nguồn dữ liệu chưa được hỗ trợ.'));
    return request<ReportResult>(`${module.base}/report-sources/${encodeURIComponent(source.key)}/query`, 'POST', query);
  },
};
