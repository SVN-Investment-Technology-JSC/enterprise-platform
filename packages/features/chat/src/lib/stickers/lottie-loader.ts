import { chatStickerPath } from '@enterprise-platform/contracts-chat';

/**
 * Nạp lottie-web (bản nhẹ, chỉ vẽ SVG) và tệp hoạt ảnh của nhãn dán, đều theo yêu cầu: trang không có nhãn dán thì không tải gì.
 * Tệp JSON giữ ở bộ nhớ theo id để mọi nơi hiện cùng một nhãn dán chỉ tải một lần.
 */

export interface LottieAnimation {
  readonly totalFrames: number;
  play(): void;
  stop(): void;
  destroy(): void;
  goToAndStop(value: number, isFrame?: boolean): void;
  addEventListener(name: 'complete' | 'loopComplete' | 'DOMLoaded', callback: () => void): void;
}

export interface LottiePlayer {
  loadAnimation(options: {
    container: Element;
    renderer: 'svg';
    loop: boolean | number;
    autoplay: boolean;
    animationData: unknown;
    rendererSettings?: Record<string, unknown>;
  }): LottieAnimation;
}

let playerPromise: Promise<LottiePlayer> | null = null;

export function loadLottiePlayer(): Promise<LottiePlayer> {
  if (!playerPromise) {
    // Kiểu của `lottie_light` do tệp khai báo của feature-social cung cấp khi có; build riêng feature-chat không có nên bỏ qua kiểm kiểu ở dòng này.
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore
    playerPromise = (import('lottie-web/build/player/lottie_light') as Promise<{ default: LottiePlayer }>).then((module) => module.default).catch((error: unknown) => {
      playerPromise = null;
      throw error;
    });
  }
  return playerPromise;
}

const FAILURE_RETRY_MS = 30_000;
const jsonCache = new Map<string, Promise<string | null>>();

/** Nội dung JSON của nhãn dán (chuỗi, để mỗi nơi tự parse bản riêng vì lottie-web có thể sửa dữ liệu); null nếu tải lỗi. */
export function loadStickerJson(id: string): Promise<string | null> {
  let entry = jsonCache.get(id);
  if (!entry) {
    entry = fetch(chatStickerPath(id))
      .then((response) => (response.ok ? response.text() : null))
      .catch(() => null)
      .then((text) => {
        if (text === null) setTimeout(() => jsonCache.delete(id), FAILURE_RETRY_MS);
        return text;
      });
    jsonCache.set(id, entry);
  }
  return entry;
}

/** Chỉ dùng trong kiểm thử. */
export function resetStickerCaches(): void {
  jsonCache.clear();
  playerPromise = null;
}
