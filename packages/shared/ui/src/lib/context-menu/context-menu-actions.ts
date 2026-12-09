import { downloadFromUrl } from '../download-file';
import { toast } from '../sonner';
import type { ContextMenuCapabilities, ContextMenuItem } from './context-menu-model';

/**
 * Thao tác nhỏ dùng lại ở nhiều menu (sao chép, mở tab mới, lưu ảnh) và các mục dựng sẵn cho màn hình: dùng các hàm này
 * thay vì tự viết lại để nhãn, phím tắt và thông báo thống nhất toàn hệ thống.
 */

/* ------------------------------ Khả năng ------------------------------- */

const capabilities = new Map<keyof ContextMenuCapabilities, ContextMenuCapabilities[keyof ContextMenuCapabilities]>();

/** Khung ứng dụng (chat, tìm nhanh) đăng ký hàm của mình; trả hàm huỷ đăng ký. */
export function registerContextMenuCapability<K extends keyof ContextMenuCapabilities>(
  key: K,
  fn: ContextMenuCapabilities[K],
): () => void {
  capabilities.set(key, fn);
  return () => {
    if (capabilities.get(key) === fn) capabilities.delete(key);
  };
}

export function contextMenuCapability<K extends keyof ContextMenuCapabilities>(key: K): ContextMenuCapabilities[K] | undefined {
  return capabilities.get(key) as ContextMenuCapabilities[K] | undefined;
}

/* ------------------------------ Sao chép ------------------------------- */

function legacyCopy(text: string): boolean {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}

/** Chép chữ vào bộ nhớ tạm và báo "Đã sao chép"; không chép được thì báo lỗi rõ ràng. */
export async function copyText(text: string, successMessage = 'Đã sao chép'): Promise<boolean> {
  let ok = false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      ok = true;
    }
  } catch {
    ok = false;
  }
  if (!ok) ok = legacyCopy(text);
  if (ok) toast.success(successMessage);
  else toast.error('Không sao chép được. Hãy bôi đen rồi bấm Ctrl+C.');
  return ok;
}

/** Địa chỉ đầy đủ (kèm gốc) của một đường dẫn trong ERP, để chép hay gửi đi. */
export function absoluteUrl(href: string): string {
  try {
    return new URL(href, window.location.href).toString();
  } catch {
    return href;
  }
}

export function openInNewTab(href: string): void {
  window.open(absoluteUrl(href), '_blank', 'noopener');
}

/** Lưu tệp từ một địa chỉ: tải về dạng blob (đặt được tên), không được (khác nguồn chặn) thì để trình duyệt tự tải. */
export async function saveFromUrl(url: string, fileName?: string): Promise<void> {
  try {
    const response = await fetch(url, { credentials: 'include' });
    if (!response.ok) throw new Error(String(response.status));
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    downloadFromUrl(objectUrl, fileName || fileNameOf(url));
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
  } catch {
    downloadFromUrl(url, fileName || fileNameOf(url));
  }
}

export function fileNameOf(url: string): string {
  try {
    const path = new URL(url, window.location.href).pathname;
    const last = decodeURIComponent(path.split('/').filter(Boolean).pop() ?? '');
    return last || 'tep-tai-ve';
  } catch {
    return 'tep-tai-ve';
  }
}

/** Trình duyệt có ghi được ảnh vào bộ nhớ tạm không (Chrome, Edge, WebView2 có; trang không bảo mật thì không). */
export function canCopyImage(): boolean {
  return typeof window !== 'undefined' && typeof window.ClipboardItem === 'function' && Boolean(navigator.clipboard?.write);
}

/** Vẽ ảnh (đã tải xong, cùng nguồn hoặc có CORS) lại thành PNG: bộ nhớ tạm chỉ nhận PNG. */
async function pngFromDrawable(source: CanvasImageSource, width: number, height: number): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('canvas');
  context.drawImage(source, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('blob');
  return blob;
}

/**
 * Lấy ảnh dưới dạng PNG. Ảnh trong chat nằm ở kho tệp (tên miền khác trang) và thẻ img không khai báo CORS nên vẽ thẳng thẻ img
 * vào canvas sẽ làm canvas "nhiễm bẩn" và không đọc ra được. Vì vậy tải lại chính địa chỉ ảnh bằng fetch (kho tệp cho phép CORS
 * từ trang, như khi tải tệp lên) rồi mới chuyển PNG; chỉ khi fetch hỏng mới thử vẽ thẳng thẻ img (ảnh cùng nguồn, data:, blob:).
 */
async function imageAsPng(image: HTMLImageElement): Promise<Blob> {
  const src = image.currentSrc || image.src;
  try {
    const response = await fetch(src, { mode: 'cors', credentials: 'omit' });
    if (!response.ok) throw new Error('fetch');
    const blob = await response.blob();
    if (blob.type === 'image/png') return blob;
    const bitmap = await createImageBitmap(blob);
    try {
      return await pngFromDrawable(bitmap, bitmap.width, bitmap.height);
    } finally {
      bitmap.close();
    }
  } catch {
    return pngFromDrawable(image, image.naturalWidth || image.width, image.naturalHeight || image.height);
  }
}

/** Chép ảnh vào bộ nhớ tạm (PNG). */
export async function copyImage(image: HTMLImageElement): Promise<void> {
  try {
    // Truyền Promise cho ClipboardItem để giữ "cử chỉ người dùng" trong lúc còn tải ảnh (Safari/WebView đòi vậy).
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': imageAsPng(image) })]);
    toast.success('Đã sao chép ảnh');
  } catch {
    toast.error('Không sao chép được ảnh này. Hãy dùng "Lưu ảnh" hoặc "Sao chép địa chỉ ảnh".');
  }
}

/* ---------------------------- Mục dựng sẵn ----------------------------- */

/** "Sao chép <tên>": chép một giá trị (mã, tên, số tiền...). Giá trị rỗng thì không có mục. */
export function copyItem(id: string, label: string, value: string | null | undefined): ContextMenuItem | null {
  const text = value?.trim();
  if (!text) return null;
  return { id, label, onSelect: () => copyText(text) };
}

/** "Mở trong tab mới" cho một đường dẫn trong ERP. */
export function openInNewTabItem(href: string | null | undefined, label = 'Mở trong tab mới'): ContextMenuItem | null {
  if (!href) return null;
  return { id: 'open-new-tab', label, onSelect: () => openInNewTab(href) };
}

/** "Sao chép đường dẫn" cho một đường dẫn trong ERP (chép địa chỉ đầy đủ để dán vào chat, email). */
export function copyLinkItem(href: string | null | undefined, label = 'Sao chép đường dẫn'): ContextMenuItem | null {
  if (!href) return null;
  return { id: 'copy-link', label, onSelect: () => copyText(absoluteUrl(href), 'Đã sao chép đường dẫn') };
}

/** "Gửi vào chat": chỉ có khi ứng dụng gắn khung chat. */
export function shareToChatItem(payload: { readonly title: string; readonly url?: string; readonly text?: string }): ContextMenuItem | null {
  const share = contextMenuCapability('shareToChat');
  if (!share) return null;
  const url = payload.url ? absoluteUrl(payload.url) : undefined;
  return { id: 'share-to-chat', label: 'Gửi vào chat', onSelect: () => share({ ...payload, url }) };
}

/** "Nhắn tin": chỉ có khi ứng dụng gắn khung chat. */
export function messageUserItem(userId: string | null | undefined): ContextMenuItem | null {
  const message = contextMenuCapability('messageUser');
  if (!message || !userId) return null;
  return { id: 'message-user', label: 'Nhắn tin', onSelect: () => message(userId) };
}

/** Ba mục thường đi cùng một đối tượng có đường dẫn riêng: mở tab mới, sao chép đường dẫn, gửi vào chat. */
export function linkItems(href: string | null | undefined, title: string): ContextMenuItem[] {
  if (!href) return [];
  return [openInNewTabItem(href), copyLinkItem(href), shareToChatItem({ title, url: href })].filter(
    (item): item is ContextMenuItem => Boolean(item),
  );
}
