import { getDesktopHost, hostSupports, type DesktopHost } from '@enterprise-platform/shared-ui';
import { screenshotFileName } from './screenshot-model';

/**
 * Cắt màn hình bằng TRỢ LÝ MÁY TÍNH (WebView2, mục 5o của docs/desktop-assistant.md): app tự chụp cả màn hình rồi mở lớp phủ kéo chọn + chú thích kiểu
 * Lightshot/Zalo, KHÔNG có hộp chọn màn hình của `getDisplayMedia`. Trang chỉ xin (`{type:'screenshot', id}`) và nhận kết quả
 * (`{type:'screenshot-result', id, status, ...}`); ảnh "Gửi vào chat" về dạng PNG base64 để trang đưa vào ô soạn như ảnh dán.
 * App cũ chưa có khả năng `screenshot` (`window.__ASSISTANT_CAPS`) thì trang dùng đường web như trình duyệt.
 */
export const NATIVE_SCREENSHOT_CAP = 'screenshot';

/** Trang đang chạy trong trợ lý có lớp cắt màn hình riêng. */
export function nativeScreenshotSupported(win: Window | undefined = typeof window === 'undefined' ? undefined : window): boolean {
  return Boolean(getDesktopHost(win)) && hostSupports(NATIVE_SCREENSHOT_CAP, win);
}

export type NativeScreenshotResult =
  /** Người dùng bấm "Gửi vào chat": tệp PNG để đưa vào ô soạn. */
  | { readonly status: 'sent'; readonly file: File }
  /** Đã chép vào bộ nhớ đệm / đã lưu tệp (app tự báo) / huỷ: trang không làm gì thêm. */
  | { readonly status: 'copied' | 'saved' | 'cancelled' }
  | { readonly status: 'error'; readonly message: string };

/** Ảnh tối đa nhận từ app (base64 của PNG). */
const MAX_BASE64 = 64 * 1024 * 1024;
const SAFE_NAME = /^[\w.-]{1,80}\.png$/i;

function decodeBase64(data: string): Uint8Array | null {
  try {
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Kiểm tin app trả cho lượt `id`; sai lượt / sai dạng → `null` (bỏ qua). */
export function parseNativeResult(data: unknown, id: string, now: Date = new Date()): NativeScreenshotResult | null {
  let value = data;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (record['type'] !== 'screenshot-result' || record['id'] !== id) return null;
  switch (record['status']) {
    case 'sent': {
      const raw = record['data'];
      if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_BASE64) return { status: 'error', message: 'Ảnh cắt không hợp lệ.' };
      const bytes = decodeBase64(raw);
      if (!bytes || !PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) return { status: 'error', message: 'Ảnh cắt không hợp lệ.' };
      const name = typeof record['name'] === 'string' && SAFE_NAME.test(record['name']) ? record['name'] : screenshotFileName(now);
      return { status: 'sent', file: new File([bytes as BlobPart], name, { type: 'image/png' }) };
    }
    case 'copied':
    case 'saved':
    case 'cancelled':
      return { status: record['status'] };
    case 'error':
      return { status: 'error', message: typeof record['message'] === 'string' && record['message'] ? record['message'].slice(0, 200) : 'Không cắt được màn hình.' };
    default:
      return null;
  }
}

let counter = 0;

/** Lượt quá lâu không có trả lời (app bị tắt giữa chừng…): coi như huỷ để nút mở khoá. */
const GIVE_UP_MS = 15 * 60 * 1000;

/** Xin app cắt màn hình; trả kết quả khi người dùng xong (sao chép, gửi, lưu, huỷ). */
export function requestNativeScreenshot(host: DesktopHost | undefined = getDesktopHost()): Promise<NativeScreenshotResult> {
  if (!host) return Promise.resolve({ status: 'error', message: 'Không kết nối được trợ lý máy tính.' });
  counter += 1;
  const id = `shot-${Date.now().toString(36)}-${counter}`;
  return new Promise((resolve) => {
    const finish = (result: NativeScreenshotResult) => {
      host.removeEventListener('message', listener);
      clearTimeout(timer);
      resolve(result);
    };
    const listener = (event: { data: unknown }) => {
      const result = parseNativeResult(event.data, id);
      if (result) finish(result);
    };
    host.addEventListener('message', listener);
    const timer = setTimeout(() => finish({ status: 'cancelled' }), GIVE_UP_MS);
    try {
      host.postMessage({ type: 'screenshot', id });
    } catch {
      finish({ status: 'error', message: 'Không kết nối được trợ lý máy tính.' });
    }
  });
}
