import { useCallback, useEffect, useMemo, useRef, type MutableRefObject, type RefObject } from 'react';

/** Sau khi nhảy tới một tin (tin ghim, tìm, "Xem tin nhắn gốc"): chừng này không tự kéo về cuối, để cuộn mượt tới tin đó không bị giật lại. */
const HOLD_AFTER_JUMP_MS = 1500;
/** Bàn phím ảo trượt lên mất ~250–600 ms: kéo lại về cuối vài lần trong khoảng đó. */
const KEYBOARD_PIN_DELAYS_MS = [0, 120, 260, 450, 700];

export interface StickToBottom {
  /** Kéo xuống cuối ngay nếu đang ở cuối (sau khi dựng lại khung, đổi cỡ...). */
  readonly pin: () => void;
  /** Tạm ngừng tự kéo về cuối (đang nhảy tới một tin cũ). */
  readonly hold: () => void;
}

/**
 * Giữ dải tin bám đáy (dùng chung: chat nội bộ, chat công việc, chat với khách hai phía; gói khác nhập qua `@enterprise-platform/feature-chat/stick-to-bottom`): đang ở cuối (`atBottom`) thì mọi lần nội dung cao thêm (ảnh/video tải xong, ảnh đổi tỉ lệ khi biết cỡ thật, thẻ link/vị trí
 * dựng xong) hoặc khung tin thấp đi (khung soạn cao lên khi trả lời/nhiều dòng, dòng "đang nhập", lỗi, khung chat nhúng của trợ lý đổi cỡ) đều kéo lại xuống cuối,
 * để tin mới nhất không bị khuất dưới khung soạn. Đang đọc tin cũ (đã cuộn lên) thì không đụng tới.
 *
 * Nghe: `ResizeObserver` trên khung cuộn và từng khối nội dung của nó (dòng tin; thêm/bớt dòng thì quan sát lại), cùng sự kiện `load`/`loadedmetadata` của
 * ảnh/video (bắt ở pha capture vì hai sự kiện này không nổi bọt; kéo lại ở khung hình kế vì tỉ lệ khung ảnh đổi sau lượt dựng). Không có `ResizeObserver` (máy cũ) thì vẫn còn sự kiện tải ảnh và đổi cỡ cửa sổ.
 */
export function useStickToBottom(scroller: RefObject<HTMLElement | null>, atBottom: MutableRefObject<boolean>): StickToBottom {
  const heldUntil = useRef(0);
  const pin = useCallback(() => {
    const element = scroller.current;
    if (!element || !atBottom.current || Date.now() < heldUntil.current) return;
    const target = element.scrollHeight - element.clientHeight;
    if (target > 0 && Math.abs(element.scrollTop - target) > 1) element.scrollTop = element.scrollHeight;
  }, [atBottom, scroller]);
  const hold = useCallback(() => {
    heldUntil.current = Date.now() + HOLD_AFTER_JUMP_MS;
  }, []);
  useEffect(() => {
    const element = scroller.current;
    if (!element) return undefined;
    let frame = 0;
    // Ảnh tải xong thì bộ dựng (React) mới đổi tỉ lệ khung ảnh ở lượt sau: kéo ngay và kéo lại ở khung hình kế tiếp.
    const pinSoon = () => {
      pin();
      if (typeof requestAnimationFrame === 'undefined') return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => pin());
    };
    const onMediaLoad = (event: Event) => {
      const target = event.target;
      if (target instanceof HTMLImageElement || target instanceof HTMLVideoElement || target instanceof HTMLIFrameElement) pinSoon();
    };
    element.addEventListener('load', onMediaLoad, true);
    element.addEventListener('loadedmetadata', onMediaLoad, true);
    window.addEventListener('resize', pin);
    // Bàn phím ảo (điện thoại/máy tính bảng): khung nhìn thấy được đổi cỡ từ từ trong lúc bàn phím trượt lên. Bấm vào ô soạn khi đang ở cuối thì
    // bám cuối suốt lúc đó (cờ "đang ở cuối" chốt NGAY lúc bấm, trước khi khung thấp lại), để tin mới nhất không bị bàn phím che.
    const viewport = typeof window !== 'undefined' ? window.visualViewport : null;
    viewport?.addEventListener('resize', pinSoon);
    let keyboardTimers: ReturnType<typeof setTimeout>[] = [];
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || !atBottom.current) return;
      if (!(target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement || target.isContentEditable)) return;
      keyboardTimers.forEach(clearTimeout);
      keyboardTimers = KEYBOARD_PIN_DELAYS_MS.map((delay) =>
        setTimeout(() => {
          atBottom.current = true;
          pin();
        }, delay),
      );
    };
    document.addEventListener('focusin', onFocusIn);
    let resize: ResizeObserver | undefined;
    let children: MutationObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => pin());
      resize = observer;
      const watch = () => {
        observer.disconnect();
        observer.observe(element);
        for (const block of contentBlocks(element)) observer.observe(block);
      };
      watch();
      if (typeof MutationObserver !== 'undefined') {
        // Dòng tin thêm/bớt: quan sát lại (gom các thay đổi trong một khung hình).
        let queued = false;
        children = new MutationObserver(() => {
          if (queued) return;
          queued = true;
          queueMicrotask(() => {
            queued = false;
            watch();
          });
        });
        children.observe(element, { childList: true, subtree: true });
      }
    }
    return () => {
      element.removeEventListener('load', onMediaLoad, true);
      element.removeEventListener('loadedmetadata', onMediaLoad, true);
      window.removeEventListener('resize', pin);
      viewport?.removeEventListener('resize', pinSoon);
      document.removeEventListener('focusin', onFocusIn);
      keyboardTimers.forEach(clearTimeout);
      if (typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(frame);
      resize?.disconnect();
      children?.disconnect();
    };
  }, [atBottom, pin, scroller]);
  return useMemo(() => ({ pin, hold }), [pin, hold]);
}

/**
 * Các khối có cỡ thật trong khung cuộn: con trực tiếp, riêng khối `display: contents` (vùng bấm giữ của dải tin không có hộp riêng) thì lấy con của nó
 * (từng dòng tin). Đổi cỡ của một dòng (ảnh, thẻ link) mới báo được cho `ResizeObserver`.
 */
function contentBlocks(root: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = [];
  const walk = (parent: Element, depth: number) => {
    for (const child of Array.from(parent.children)) {
      if (!(child instanceof HTMLElement)) continue;
      const contents = depth < 3 && typeof getComputedStyle === 'function' && getComputedStyle(child).display === 'contents';
      if (contents) walk(child, depth + 1);
      else out.push(child);
    }
  };
  walk(root, 0);
  return out;
}
