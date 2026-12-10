import type { SourceImage } from './screenshot-model';

/** Trình duyệt / trợ lý này chụp được màn hình không (cần `getDisplayMedia`; điện thoại thường không có). */
export function screenCaptureSupported(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getDisplayMedia === 'function';
}

export interface Capture {
  readonly source: SourceImage;
}

/** Người dùng bấm Huỷ ở hộp chọn màn hình (hoặc không cấp quyền): không phải lỗi, chỉ không có ảnh. */
const isDismissed = (error: unknown): boolean => {
  const name = (error as { name?: string } | null)?.name;
  return name === 'NotAllowedError' || name === 'AbortError';
};

/** Tuỳ chọn của `getDisplayMedia`: chỉ hình, gợi ý chọn cả màn hình (các khoá lạ trình duyệt cũ bỏ qua). */
export const DISPLAY_OPTIONS = {
  video: { displaySurface: 'monitor' },
  audio: false,
  selfBrowserSurface: 'exclude',
  monitorTypeSurfaces: 'include',
  surfaceSwitching: 'exclude',
} as DisplayMediaStreamOptions;

/** Chờ khung hình thật đầu tiên (một số trình duyệt trả khung đen nếu vẽ ngay khi mới phát). */
function firstFrame(video: HTMLVideoElement): Promise<void> {
  return new Promise((resolve) => {
    const withCallback = video as HTMLVideoElement & { requestVideoFrameCallback?: (callback: () => void) => number };
    if (typeof withCallback.requestVideoFrameCallback === 'function') {
      withCallback.requestVideoFrameCallback(() => resolve());
      setTimeout(resolve, 600);
      return;
    }
    setTimeout(resolve, 250);
  });
}

/**
 * Chụp MỘT khung hình của màn hình / cửa sổ / thẻ trình duyệt do người dùng chọn trong hộp chọn của trình duyệt (WebView2 của trợ lý máy tính
 * cũng dùng hộp chọn đó, xem docs/internal-calls.md). Dừng luồng ngay sau khi lấy khung hình (không để biểu tượng "đang chia sẻ" nằm lại).
 * Trả `null` khi người dùng huỷ; lỗi thật (không hỗ trợ, thiết bị lỗi) thì ném.
 */
export async function captureScreen(): Promise<Capture | null> {
  if (!screenCaptureSupported()) throw new Error('Trình duyệt này chưa hỗ trợ chụp màn hình.');
  let stream: MediaStream;
  try {
    // Gợi ý hộp chọn mở sẵn ở "Toàn màn hình" (Chrome/Edge) và không gợi ý chính thẻ này: bớt một bước chọn. Trình duyệt không hiểu thì bỏ qua.
    stream = await navigator.mediaDevices.getDisplayMedia(DISPLAY_OPTIONS);
  } catch (error) {
    if (isDismissed(error)) return null;
    throw error;
  }
  try {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play();
    await firstFrame(video);
    const width = video.videoWidth;
    const height = video.videoHeight;
    if (!width || !height) throw new Error('Không lấy được hình từ màn hình đã chọn.');
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Không xử lý được ảnh chụp trên trình duyệt này.');
    ctx.drawImage(video, 0, 0, width, height);
    video.srcObject = null;
    return { source: canvas };
  } finally {
    for (const track of stream.getTracks()) track.stop();
  }
}
