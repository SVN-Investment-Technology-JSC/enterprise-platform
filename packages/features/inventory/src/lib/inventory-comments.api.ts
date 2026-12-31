import type { CreateInventoryCommentRequest, InventoryComment, InventoryCommentTarget } from '@enterprise-platform/contracts-inventory';
import { authFetch } from '@enterprise-platform/shared-ui';

const API = '/api/inventory/v1';

async function commentsRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await authFetch(`${API}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...init?.headers },
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { message?: string };
    throw new Error(body.message ?? 'Không thể hoàn tất yêu cầu trao đổi.');
  }
  return (await response.json()) as T;
}

/** Danh sách trao đổi và ý kiến của một chứng từ, cũ trước, mới sau. */
export function loadInventoryComments(targetType: InventoryCommentTarget, targetId: string): Promise<InventoryComment[]> {
  const query = new URLSearchParams({ targetType, targetId });
  return commentsRequest<InventoryComment[]>(`/comments?${query.toString()}`);
}

/** Gửi một ý kiến vào chứng từ; trả về ý kiến vừa lưu. */
export function postInventoryComment(targetType: InventoryCommentTarget, targetId: string, body: string): Promise<InventoryComment> {
  const payload: CreateInventoryCommentRequest = { targetType, targetId, body };
  return commentsRequest<InventoryComment>('/comments', { method: 'POST', body: JSON.stringify(payload) });
}
