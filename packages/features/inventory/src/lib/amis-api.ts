import type {
  AmisBalanceList,
  AmisMatchState,
  AmisReconcileKind,
  AmisReconcileResult,
  AmisStatus,
  AmisSyncRun,
  AmisSyncStartResult,
  AmisTestResult,
  SaveAmisConnectionRequest,
} from '@enterprise-platform/contracts-inventory';
import { authFetch } from '@enterprise-platform/shared-ui';
import { useEffect, useState } from 'react';

/** Kết nối MISA AMIS Kế toán (docs/amis-ke-toan.md). Tách khỏi inventory-api.ts: công ty không bật thì không gọi gì ngoài `status`. */
const API = '/api/inventory/v1/amis';

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await authFetch(`${API}${path}`, { ...init, cache: 'no-store', headers: { 'content-type': 'application/json', ...init?.headers } });
  } catch {
    throw new Error('Mất kết nối tới máy chủ.');
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { message?: string };
    throw new Error(body.message ?? 'Không hoàn tất được yêu cầu AMIS.');
  }
  return (await response.json()) as T;
}

const query = (params: Record<string, string | number | undefined>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') search.set(key, String(value));
  const text = search.toString();
  return text ? `?${text}` : '';
};

export const amisApi = {
  status: () => call<AmisStatus>('/status'),
  save: (body: SaveAmisConnectionRequest) => call<AmisStatus>('/connection', { method: 'PUT', body: JSON.stringify(body) }),
  disconnect: () => call<AmisStatus>('/connection', { method: 'DELETE' }),
  test: () => call<AmisTestResult>('/test', { method: 'POST' }),
  sync: (full: boolean) => call<AmisSyncStartResult>(`/sync${full ? '?full=1' : ''}`, { method: 'POST' }),
  runs: () => call<AmisSyncRun[]>('/runs'),
  reconciliation: (params: { kind: AmisReconcileKind; state?: AmisMatchState; q?: string; limit: number; offset: number }) =>
    call<AmisReconcileResult>(`/reconciliation${query(params)}`),
  balances: (params: { q?: string; stockCode?: string; limit: number; offset: number }) => call<AmisBalanceList>(`/balances${query(params)}`),
};

/** Mục AMIS trong menu Kho chỉ hiện khi máy chủ báo khả dụng; lỗi mạng hay máy chủ cũ thì coi như không. */
export function useAmisAvailable(): boolean {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let alive = true;
    amisApi
      .status()
      .then((status) => alive && setAvailable(status.available))
      .catch(() => alive && setAvailable(false));
    return () => {
      alive = false;
    };
  }, []);
  return available;
}
