import { authFetch } from '@enterprise-platform/shared-ui';

/**
 * Danh sách đối tượng cho ô "Mua cho" của đơn mua (đơn hàng bán, hợp đồng bán, dự án).
 *
 * Chỉ ĐỌC, qua API công khai của phân hệ nguồn bằng phiên của chính người dùng (Kho không đọc schema phân hệ khác).
 * Chưa có liên kết hai chiều: đơn mua chỉ lưu mã và nhãn (`purpose_refs`). Người dùng thiếu quyền đọc phân hệ nguồn thì
 * API trả 403/404: bên gọi rơi về ô nhập tay.
 */

export type PurposeSourceType = 'SALES_ORDER' | 'CONTRACT' | 'PROJECT';

export interface PurposeCandidate {
  /** Mã đối tượng, lưu vào `purpose_refs[].code`. */
  readonly code: string;
  /** Diễn giải (khách hàng, tên hợp đồng hoặc dự án), lưu vào `purpose_refs[].label`; có thể rỗng. */
  readonly label: string;
}

export interface PurposeCandidateList {
  readonly items: readonly PurposeCandidate[];
  /** Có nhiều đối tượng hơn số tải về (trần mỗi lần). */
  readonly truncated: boolean;
}

const LIMIT = 100;

interface OrderRow {
  readonly code: string;
  readonly customerName?: string | null;
  readonly contractCode?: string | null;
}
interface ContractRow {
  readonly code: string;
  readonly title?: string | null;
  readonly customerName?: string | null;
}
interface ProjectRow {
  readonly code: string;
  readonly name?: string | null;
}

async function getJson<T>(url: string): Promise<T> {
  const response = await authFetch(url, { cache: 'no-store' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()) as T;
}

function join(...parts: readonly (string | null | undefined)[]): string {
  return parts.map((part) => part?.trim()).filter(Boolean).join(' · ');
}

export async function loadPurposeCandidates(type: PurposeSourceType): Promise<PurposeCandidateList> {
  if (type === 'SALES_ORDER') {
    const page = await getJson<{ items: readonly OrderRow[]; nextCursor?: string | null }>(`/api/crm/v1/orders?limit=${LIMIT}`);
    return {
      items: page.items.map((row) => ({ code: row.code, label: join(row.customerName) })),
      truncated: Boolean(page.nextCursor),
    };
  }
  if (type === 'CONTRACT') {
    const page = await getJson<{ items: readonly ContractRow[]; nextCursor?: string | null }>(`/api/crm/v1/contracts?limit=${LIMIT}`);
    return {
      items: page.items.map((row) => ({ code: row.code, label: join(row.title, row.customerName) })),
      truncated: Boolean(page.nextCursor),
    };
  }
  const result = await getJson<{ items: readonly ProjectRow[] }>('/api/workspace/v1/project-options');
  return {
    items: result.items.map((row) => ({ code: row.code, label: join(row.name) })),
    truncated: false,
  };
}
