import type {
  ConnectWorkCapabilities,
  ConnectWorkCreated,
  ConnectWorkDraft,
  ConnectWorkKind,
  ConnectWorkLinkPage,
  ConnectWorkLinkView,
  ConnectWorkPaymentTerm,
  ConnectWorkSettings,
  CreateConnectWorkBody,
} from '@enterprise-platform/contracts-connect';
import { authFetch } from '@enterprise-platform/shared-ui';

const ROOT = '/api/platform/v1/connect';

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export class WorkApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'WorkApiError';
  }
}

async function read<T>(response: Response): Promise<T> {
  if (response.status === 204) return undefined as T;
  const payload = (await response.json().catch(() => ({}))) as { message?: string | string[] };
  if (!response.ok) {
    const message = Array.isArray(payload.message) ? payload.message[0] : payload.message;
    throw new WorkApiError(message ?? 'Có lỗi xảy ra. Vui lòng thử lại.', response.status);
  }
  return payload as T;
}

/**
 * API "⚡ Biến thành…" và Hub "Liên kết từ chat" của nhân viên (cùng hợp đồng với mobile, `connect-work.ts`). `authFetch` của ERP gắn CSRF và làm mới
 * phiên như mọi gọi khác của nhân viên.
 */
export function createWorkApi(fetcher?: Fetcher) {
  const call: Fetcher = fetcher ?? ((url, init) => authFetch(url, { cache: 'no-store', ...init, headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.headers as Record<string, string> | undefined) } }));
  const json = <T,>(path: string, method = 'GET', body?: unknown) => call(`${ROOT}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }).then((r) => read<T>(r));
  return {
    capabilities: () => json<ConnectWorkCapabilities>('/work/capabilities'),
    settings: () => json<ConnectWorkSettings>('/work/settings'),
    saveSettings: (body: Partial<ConnectWorkSettings>) => json<ConnectWorkSettings>('/work/settings', 'PUT', body),
    projects: (q = '') => json<{ items: Array<{ id: string; code: string; name: string }> }>(`/work/projects${q ? `?q=${encodeURIComponent(q)}` : ''}`),
    people: (q = '') => json<{ items: Array<{ userId: string; name: string }> }>(`/work/people${q ? `?q=${encodeURIComponent(q)}` : ''}`),
    draft: (conversationId: string, kind: ConnectWorkKind, messageId?: string | null) =>
      json<ConnectWorkDraft>(`/chat/conversations/${conversationId}/work/draft?${new URLSearchParams({ kind, ...(messageId ? { messageId } : {}) })}`),
    paymentTerms: (contractId: string) => json<{ items: ConnectWorkPaymentTerm[] }>(`/work/contracts/${contractId}/payment-terms`),
    create: (body: CreateConnectWorkBody) => json<ConnectWorkCreated>('/work', 'POST', body),
    links: (query: { kind?: ConnectWorkKind; q?: string; before?: string; limit?: number } = {}) => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== '') params.set(key, String(value));
      const qs = params.toString();
      return json<ConnectWorkLinkPage>(`/work-links${qs ? `?${qs}` : ''}`);
    },
    link: (id: string) => json<ConnectWorkLinkView>(`/work-links/${id}`),
    conversationLinks: (conversationId: string) => json<{ items: ConnectWorkLinkView[] }>(`/chat/conversations/${conversationId}/work-links`),
  };
}

export type WorkApi = ReturnType<typeof createWorkApi>;

export const workApi: WorkApi = createWorkApi();
