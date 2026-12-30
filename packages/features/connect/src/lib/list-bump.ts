/**
 * Đẩy ngay một hội thoại khách lên đầu tab Khách hàng (như danh sách chat nội bộ) khi mình vừa gửi tin hoặc vừa có tin tới, không chờ lần tải lại danh sách
 * (tín hiệu realtime được gom và lệch nhịp 0,4–1,3 giây). Lần tải lại sau đó lấy lại thời gian và dòng phụ thật từ máy chủ.
 *
 * `id` là mã dòng của danh sách: mã hội thoại (khách của công ty mình) hoặc `p~<mã-dn>~<id>` (mình là khách ở doanh nghiệp khác).
 */
export interface CustomerListBump {
  readonly id: string;
  /** Thời điểm tin mới nhất (ISO). */
  readonly at: string;
  /** Dòng phụ tạm (ví dụ "Bạn: chào anh"); vắng thì giữ dòng phụ cũ. */
  readonly preview?: string;
}

type Listener = (bump: CustomerListBump) => void;
const listeners = new Set<Listener>();

export function bumpCustomerListItem(id: string, preview?: string, at: string = new Date().toISOString()): void {
  const bump: CustomerListBump = { id, at, ...(preview !== undefined ? { preview } : {}) };
  for (const listener of [...listeners]) listener(bump);
}

export function onCustomerListBump(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Dòng phụ tạm cho tin mình vừa gửi ("Bạn: …"), cùng kiểu với dòng phụ máy chủ dựng. */
export function sentPreview(value: { readonly body?: string; readonly sticker?: string | null; readonly attachments?: readonly unknown[]; readonly location?: unknown }): string {
  const body = (value.body ?? '').replace(/\s+/g, ' ').trim();
  const text = body || (value.sticker ? 'Nhãn dán' : value.location ? 'Vị trí' : value.attachments && value.attachments.length > 0 ? 'Tệp đính kèm' : '');
  return `Bạn: ${text}`;
}

/**
 * Áp các lần đẩy lên danh sách: dòng được đẩy lên trên mọi dòng khác (thời gian = sau tin mới nhất của danh sách, không tin đồng hồ máy khách vì có thể lệch với
 * máy chủ), các lần đẩy giữ đúng thứ tự xảy ra. Dòng không có trong danh sách thì bỏ qua.
 */
export function applyCustomerListBumps<T extends { readonly id: string; readonly lastMessageAt: string | null; readonly preview: string }>(
  items: readonly T[],
  bumps: ReadonlyMap<string, CustomerListBump>,
): T[] {
  if (bumps.size === 0) return [...items];
  let latest = 0;
  for (const item of items) {
    const at = item.lastMessageAt ? Date.parse(item.lastMessageAt) : 0;
    if (Number.isFinite(at) && at > latest) latest = at;
  }
  const order = [...bumps.values()].filter((bump) => items.some((item) => item.id === bump.id)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const effective = new Map<string, CustomerListBump>();
  order.forEach((bump, index) => {
    const at = Math.max(Date.parse(bump.at) || 0, latest + index + 1);
    effective.set(bump.id, { ...bump, at: new Date(at).toISOString() });
  });
  return items.map((item) => {
    const bump = effective.get(item.id);
    if (!bump) return item;
    return { ...item, lastMessageAt: bump.at, ...(bump.preview !== undefined ? { preview: bump.preview } : {}) };
  });
}
