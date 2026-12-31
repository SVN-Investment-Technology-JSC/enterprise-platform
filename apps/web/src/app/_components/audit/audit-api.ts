import {
  AUDIT_API_ROOT,
  type AuditArchiveView,
  type AuditEventPage,
  type AuditLoginTrace,
  type AuditSettingsView,
  type AuditVerifyResult,
} from '@enterprise-platform/contracts-identity';
import { authFetch } from '@enterprise-platform/shared-ui';

/** Bộ lọc gửi lên `GET /api/platform/v1/audit/{events|me}` (rỗng = bỏ qua). */
export interface AuditFilters {
  readonly from: string;
  readonly to: string;
  readonly actorId: string;
  readonly module: string;
  readonly category: string;
  readonly outcome: string;
  readonly q: string;
}

export const EMPTY_FILTERS: AuditFilters = { from: '', to: '', actorId: '', module: '', category: '', outcome: '', q: '' };

/** Ngày (yyyy-mm-dd) → mốc đầu/cuối ngày theo giờ máy người xem. */
function dayBoundary(day: string, end: boolean): string {
  const [y, m, d] = day.split('-').map(Number);
  const date = new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1, end ? 23 : 0, end ? 59 : 0, end ? 59 : 0, end ? 999 : 0);
  return date.toISOString();
}

export function auditQueryString(filters: AuditFilters, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams();
  if (filters.from) params.set('from', dayBoundary(filters.from, false));
  if (filters.to) params.set('to', dayBoundary(filters.to, true));
  for (const key of ['actorId', 'module', 'category', 'outcome', 'q'] as const) {
    const value = filters[key].trim();
    if (value) params.set(key, value);
  }
  for (const [key, value] of Object.entries(extra)) params.set(key, value);
  return params.toString();
}

function messageOf(payload: unknown, fallback: string): string {
  const message = (payload as { message?: unknown } | undefined)?.message;
  if (typeof message === 'string' && message.trim()) return message;
  if (Array.isArray(message) && typeof message[0] === 'string') return message[0];
  return fallback;
}

async function call<T>(url: string, init: RequestInit | undefined, fallback: string): Promise<T> {
  let response: Response;
  try {
    response = await authFetch(url, { ...init, cache: 'no-store', headers: init?.body ? { 'content-type': 'application/json' } : undefined });
  } catch {
    throw new Error('Mất kết nối tới máy chủ. Kiểm tra mạng rồi thử lại.');
  }
  const payload: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(messageOf(payload, fallback));
  return payload as T;
}

export type AuditMode = 'admin' | 'mine';

export function fetchAuditPage(mode: AuditMode, filters: AuditFilters, cursor?: string): Promise<AuditEventPage> {
  const path = mode === 'admin' ? 'events' : 'me';
  const qs = auditQueryString(mode === 'admin' ? filters : { ...filters, actorId: '' }, { limit: '50', ...(cursor ? { cursor } : {}) });
  return call<AuditEventPage>(`${AUDIT_API_ROOT}/${path}?${qs}`, undefined, 'Không tải được nhật ký hoạt động.');
}

/** Tải CSV từ máy chủ (đã ghi lại việc xuất) rồi lưu về máy. */
export async function downloadAuditCsv(mode: AuditMode, filters: AuditFilters): Promise<void> {
  const path = mode === 'admin' ? 'export' : 'me/export';
  const qs = auditQueryString(mode === 'admin' ? filters : { ...filters, actorId: '' });
  let response: Response;
  try {
    response = await authFetch(`${AUDIT_API_ROOT}/${path}?${qs}`, { cache: 'no-store' });
  } catch {
    throw new Error('Mất kết nối tới máy chủ. Kiểm tra mạng rồi thử lại.');
  }
  if (!response.ok) throw new Error(messageOf(await response.json().catch(() => undefined), 'Không xuất được.'));
  const blob = await response.blob();
  const name = mode === 'admin' ? 'nhat-ky-hoat-dong' : 'lich-su-hoat-dong';
  saveBlob(blob, `${name}-${new Date().toISOString().slice(0, 10)}.csv`);
}

export async function downloadAuditArchive(month: string): Promise<void> {
  let response: Response;
  try {
    response = await authFetch(`${AUDIT_API_ROOT}/archives/${encodeURIComponent(month)}/download`, { cache: 'no-store' });
  } catch {
    throw new Error('Mất kết nối tới máy chủ. Kiểm tra mạng rồi thử lại.');
  }
  if (!response.ok) throw new Error(messageOf(await response.json().catch(() => undefined), 'Không tải được bản lưu trữ.'));
  saveBlob(await response.blob(), `nhat-ky-hoat-dong-${month}.jsonl.gz`);
}

function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

/** Các lần đăng nhập sai của một dòng nhật ký (quản trị doanh nghiệp). */
export function fetchLoginTrace(seq: number): Promise<AuditLoginTrace> {
  return call<AuditLoginTrace>(`${AUDIT_API_ROOT}/events/${seq}/login-trace`, undefined, 'Không tải được chi tiết lần đăng nhập sai.');
}

export function verifyAudit(): Promise<AuditVerifyResult> {
  return call<AuditVerifyResult>(`${AUDIT_API_ROOT}/verify`, { method: 'POST' }, 'Không kiểm tra được.');
}

export async function fetchAuditArchives(): Promise<readonly AuditArchiveView[]> {
  return (await call<{ items: AuditArchiveView[] }>(`${AUDIT_API_ROOT}/archives`, undefined, 'Không tải được bản lưu trữ.')).items;
}

export function fetchAuditSettings(): Promise<AuditSettingsView> {
  return call<AuditSettingsView>(`${AUDIT_API_ROOT}/settings`, undefined, 'Không tải được cấu hình.');
}

export interface AuditUserOption {
  readonly id: string;
  readonly fullName: string;
  readonly email: string;
}

export async function fetchAuditUsers(): Promise<readonly AuditUserOption[]> {
  const result = await call<{ users: AuditUserOption[] }>('/api/platform/v1/tenant-users', undefined, 'Không tải được danh sách người dùng.');
  return result.users;
}

export { call as auditCall };
