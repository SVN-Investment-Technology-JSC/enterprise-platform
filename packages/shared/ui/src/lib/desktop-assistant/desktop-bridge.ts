'use client';

import { useEffect, useRef } from 'react';
import { SESSION_EXPIRED_EVENT } from '../auth-fetch';
import { parseDocumentDrag } from '../document-drag-payload';

/**
 * Cầu nối giữa các trang của trợ lý máy tính (`/desktop/chat`, `/modules/procedure/desktop/xu-ly/<id>`) và app (WebView2), hợp đồng
 * `docs/desktop-assistant.md` mục 5a, 5f: nhận diện app, đọc/ghi tham số trang, kiểm tin từ app, phân loại liên kết người dùng bấm,
 * và hai hook dùng chung (chặn liên kết ra ngoài, báo phiên hết hạn).
 */

/** Các tab của cửa sổ chat theo hợp đồng (khác tên nội bộ `messages`/`work` của khung chat web); `assistant` = Trợ lý AI. */
export type DesktopChatTab = 'internal' | 'work' | 'assistant';

export interface DesktopChatTarget {
  readonly tab: DesktopChatTab;
  /** Id cuộc trò chuyện (chat nội bộ). */
  readonly conversation?: string;
  /** Id công việc hoặc dự án (chat công việc). */
  readonly work?: string;
}

/** Trang → app. */
export type DesktopBridgeOutbound =
  | { readonly type: 'ready' }
  | { readonly type: 'unread'; readonly internal: number; readonly work: number }
  | {
      readonly type: 'active';
      readonly tab: DesktopChatTab;
      readonly conversation?: string;
      readonly work?: string;
      readonly visible: boolean;
    }
  | { readonly type: 'open-external'; readonly url: string }
  /**
   * Trang chi tiết công việc (5k): chuyển TIẾP chính cửa sổ này sang trang ERP `url` (đường dẫn tương đối cùng gốc, vd. trang dự án
   * `/modules/workspace?project=<id>#projects/project/<id>`); app nạp trang vào cùng cửa sổ và có nút Quay lại ở thanh tiêu đề. Khác `open-external`
   * (mở cửa sổ riêng / trình duyệt). App cũ chưa biết tin này thì bỏ qua.
   */
  | { readonly type: 'open-in-window'; readonly url: string }
  | { readonly type: 'session-expired' }
  /** Trang xử lý hồ sơ (5f): người dùng vừa duyệt/từ chối/trả về… xong; app quay về danh sách và đánh dấu thông báo đã xử lý. */
  | { readonly type: 'case-done'; readonly instanceId: string; readonly action: string }
  /** Trang xử lý hồ sơ (5f): người dùng bấm nút quay lại. Trang chi tiết công việc (5k): người dùng bấm X ở dải đầu → app thu khung chi tiết. */
  | { readonly type: 'back' }
  /**
   * Trang chat (5k): người dùng bấm "Xem chi tiết công việc" ở dòng cuộc chat của công việc `workItemId` (id công việc, không phải id kênh/dự
   * án) → app mở CỬA SỔ RIÊNG của công việc đó, hoặc đưa lên trước nếu đã mở. Khung chat không đổi cỡ. Trang không gửi `null` nữa (bản cũ
   * dùng `null` để đóng khung chi tiết; app bỏ qua).
   */
  | { readonly type: 'work-detail'; readonly workItemId: string }
  /**
   * Đang kéo (hoặc thôi kéo: `payload: null`) một tài liệu `ep-doc:<dự án>:<tài liệu>` từ trang này; app chuyển cho trang bên kia để ô soạn
   * của nó nhận được cả khi WebView2 không đưa dữ liệu kéo qua ranh giới hai WebView.
   */
  | { readonly type: 'doc-drag'; readonly payload: string | null }
  /**
   * Trang chat: tenant có phân hệ Trợ lý hay không (gửi sau `ready`, khi biết); app hiện/ẩn tab Trợ lý AI. `name`: tên trợ lý do công ty
   * đặt (mặc định "ERP AI", tối đa 30 ký tự), app hiện ở thanh điều hướng; app cũ bỏ qua.
   */
  | { readonly type: 'assistant'; readonly available: boolean; readonly name?: string }
  /**
   * Cuộc gọi (5m): `incoming` có cuộc gọi đến đang đổ chuông (app hiện cửa sổ chat lên trước và báo), `active` đang trong cuộc gọi (app
   * không tự thu cửa sổ khi bấm ra ngoài), `idle` không còn cuộc gọi nào. Kèm tên người gọi để app hiện trong thông báo.
   */
  | { readonly type: 'call'; readonly state: 'incoming' | 'active' | 'idle'; readonly from?: string }
  /**
   * Một dòng chẩn đoán cho nhật ký của app (`%LOCALAPPDATA%\SVN ERP Assistant\assistant.log`): xem trước tệp lỗi, kéo thả… Không gửi URL ký,
   * tên người, nội dung tệp; app vẫn che truy vấn của URL và cắt 300 ký tự.
   */
  | { readonly type: 'log'; readonly level: 'info' | 'warn'; readonly message: string };

/** App → trang. */
export type DesktopBridgeInbound =
  | ({ readonly type: 'open' } & DesktopChatTarget)
  | { readonly type: 'visibility'; readonly visible: boolean }
  /**
   * Những công việc đang có cửa sổ riêng (5k): app gửi ĐẦY ĐỦ tập hiện tại mỗi khi nó đổi (mở/đóng cửa sổ) và khi trang báo `ready`, để biểu
   * tượng "Xem chi tiết công việc" ở dòng sáng/tắt đúng. Id sai dạng bị bỏ khỏi tập.
   */
  | { readonly type: 'work-windows'; readonly workItemIds: readonly string[] }
  /**
   * Máy vừa thức dậy (`resume`) hoặc mạng vừa đổi (`network`): trang nối lại realtime ngay nếu socket đang đứt (không đụng socket đang nối tốt)
   * rồi nhặt cuộc gọi đang đổ chuông. App chỉ gửi khi không đổ chuông / không đang gọi.
   */
  | { readonly type: 'wake'; readonly reason: 'resume' | 'network' | 'unknown' }
  /** Trang bên kia đang kéo một tài liệu (`payload`) hoặc đã thôi (`null`); xem `document-drag.ts`. */
  | { readonly type: 'doc-drag'; readonly payload: string | null };

/** Phần của WebView2 mà trang dùng (`window.chrome.webview`). */
export interface DesktopHost {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
}

/** Đường dẫn trang chat riêng. */
export const DESKTOP_CHAT_PATH = '/desktop/chat';

const ID = /^[0-9a-f-]{36}$/i;

const cleanId = (value: unknown): string | undefined =>
  typeof value === 'string' && ID.test(value) ? value.toLowerCase() : undefined;

/** App trợ lý: có `window.chrome.webview` (WebView2). Mở bằng trình duyệt thường thì `undefined`. */
export function getDesktopHost(win: Window | undefined = typeof window === 'undefined' ? undefined : window): DesktopHost | undefined {
  const webview = (win as (Window & { chrome?: { webview?: Partial<DesktopHost> } }) | undefined)?.chrome?.webview;
  return webview && typeof webview.postMessage === 'function' && typeof webview.addEventListener === 'function'
    ? (webview as DesktopHost)
    : undefined;
}

/**
 * App trợ lý có hỗ trợ khả năng `cap` không: app mới đặt `window.__ASSISTANT_CAPS` (mảng chuỗi, vd `['open-in-window']`) trong script khởi tạo
 * của mọi trang từ xa. Thiếu / sai kiểu / không có `window` (SSR) → `false`, nên app cũ luôn nhận đường dự phòng.
 */
export function hostSupports(cap: string, win: Window | undefined = typeof window === 'undefined' ? undefined : window): boolean {
  const caps = (win as (Window & { __ASSISTANT_CAPS?: unknown }) | undefined)?.__ASSISTANT_CAPS;
  return Array.isArray(caps) && caps.includes(cap);
}

/**
 * Cú bấm thật của người dùng, không phải code tự tạo thẻ `<a>` rồi gọi `click()` để tải tệp (đường tải tệp của chat làm vậy, và
 * phải để WebView tự tải). Tách thành hàm riêng để kiểm thử thay được (môi trường thử không tạo được sự kiện "thật").
 */
let userGesture: (event: Event) => boolean = (event) => event.isTrusted;

export function isUserGesture(event: Event): boolean {
  return userGesture(event);
}

/** Chỉ dùng trong kiểm thử: thay phép kiểm cú bấm thật (vắng = trả về mặc định). */
export function setUserGestureCheckForTest(check?: (event: Event) => boolean): void {
  userGesture = check ?? ((event) => event.isTrusted);
}

/** Gửi cho app; không có app (trình duyệt) hay app lỗi thì bỏ qua, không bao giờ làm hỏng trang. */
export function postToHost(host: DesktopHost | undefined, message: DesktopBridgeOutbound): void {
  if (!host) return;
  try {
    host.postMessage(message);
  } catch {
    // App đóng cầu nối giữa chừng: bỏ qua.
  }
}

/** Ghi một dòng vào nhật ký của trợ lý máy tính (chỉ khi trang chạy trong app; trình duyệt thường thì không làm gì). */
export function logToHost(level: 'info' | 'warn', message: string, host: DesktopHost | undefined = getDesktopHost()): void {
  postToHost(host, { type: 'log', level, message: message.slice(0, 300) });
}

/** Kiểm tin app gửi; sai dạng thì `null` (bỏ qua). */
export function parseHostMessage(data: unknown): DesktopBridgeInbound | null {
  let value = data;
  // App có thể gửi chuỗi JSON (PostWebMessageAsString) thay vì đối tượng (PostWebMessageAsJson).
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (record['type'] === 'wake') {
    const reason = record['reason'] === 'resume' || record['reason'] === 'network' ? record['reason'] : 'unknown';
    return { type: 'wake', reason };
  }
  if (record['type'] === 'visibility') {
    return typeof record['visible'] === 'boolean' ? { type: 'visibility', visible: record['visible'] } : null;
  }
  if (record['type'] === 'doc-drag') {
    const raw = record['payload'];
    if (raw === null || raw === undefined || raw === '') return { type: 'doc-drag', payload: null };
    return typeof raw === 'string' && parseDocumentDrag(raw) ? { type: 'doc-drag', payload: raw } : null;
  }
  if (record['type'] === 'work-windows') {
    const raw = record['workItemIds'];
    if (!Array.isArray(raw)) return null;
    const ids = raw.map(cleanId).filter((id): id is string => id !== undefined);
    return { type: 'work-windows', workItemIds: [...new Set(ids)] };
  }
  if (record['type'] === 'open') {
    const tab: DesktopChatTab | null =
      record['tab'] === 'work' ? 'work' : record['tab'] === 'internal' ? 'internal' : record['tab'] === 'assistant' ? 'assistant' : null;
    const conversation = cleanId(record['conversation']);
    const work = cleanId(record['work']);
    // Thiếu tab thì suy từ id kèm theo.
    const resolved: DesktopChatTab | null = tab ?? (work ? 'work' : conversation ? 'internal' : null);
    if (!resolved) return null;
    return {
      type: 'open',
      tab: resolved,
      ...(resolved === 'internal' && conversation ? { conversation } : {}),
      ...(resolved === 'work' && work ? { work } : {}),
    };
  }
  return null;
}

export interface DesktopChatLocation {
  readonly target: DesktopChatTarget;
  /** App luôn mở với `embed=1`: ẩn thanh tab của trang (app vẽ tab của nó). */
  readonly embed: boolean;
  /** Máy chủ chuyển về `?expired=1` khi mã đăng nhập của app sai/hết hạn (hợp đồng 5b). */
  readonly expired: boolean;
  /**
   * `?segment=customers[&conversation=<id>]`: mở tab con Khách hàng (ERP Connect) của tab Tin nhắn, đúng hội thoại khách nếu có (cả khi không phải khách của mình).
   * Có thì `target` không mang `conversation` (mã là hội thoại khách, không phải cuộc nội bộ).
   */
  readonly customers?: { readonly conversation?: string };
  /**
   * `khu=1`: trang đang nằm trong khu "Khách hàng" của bản trợ lý CŨ (khu nhúng `/customers?desktop=1`, nay chuyển hướng về đây). Không phải cửa sổ chat của app:
   * kết nối realtime như một tab web (không nhận chuông cuộc gọi trùng với cửa sổ chat).
   */
  readonly pane?: boolean;
}

/** Đọc `?tab=internal|work|assistant&conversation=<id>&work=<id>&embed=1&expired=1&segment=customers`. Tham số lạ hay id sai dạng thì bỏ. */
export function parseChatLocation(search: string): DesktopChatLocation {
  const params = new URLSearchParams(search);
  if (params.get('segment') === 'customers') {
    const customer = cleanId(params.get('conversation'));
    return {
      target: { tab: 'internal' },
      embed: params.get('embed') === '1',
      expired: params.get('expired') === '1',
      customers: customer ? { conversation: customer } : {},
      ...(params.get('khu') === '1' ? { pane: true } : {}),
    };
  }
  const conversation = cleanId(params.get('conversation'));
  const work = cleanId(params.get('work'));
  const rawTab = params.get('tab');
  const tab: DesktopChatTab =
    rawTab === 'work' ? 'work' : rawTab === 'internal' ? 'internal' : rawTab === 'assistant' ? 'assistant' : work && !conversation ? 'work' : 'internal';
  return {
    target: { tab, ...(tab === 'internal' && conversation ? { conversation } : {}), ...(tab === 'work' && work ? { work } : {}) },
    embed: params.get('embed') === '1',
    expired: params.get('expired') === '1',
  };
}

/** Chuỗi truy vấn cho trạng thái hiện tại (giữ `embed=1`; bỏ `expired` vì đã xử lý). `customers`: đoạn đang mở là hội thoại khách (thêm `segment=customers`). */
export function chatSearch(target: DesktopChatTarget, embed: boolean, customers = false): string {
  const params = new URLSearchParams();
  params.set('tab', target.tab);
  if (target.tab === 'internal' && target.conversation) params.set('conversation', target.conversation);
  if (customers && target.tab === 'internal') params.set('segment', 'customers');
  if (target.tab === 'work' && target.work) params.set('work', target.work);
  if (embed) params.set('embed', '1');
  return `?${params.toString()}`;
}

const CHAT_HASH = /^#chat\/([0-9a-f-]{36})$/i;
const WORK_HASH = /^#chat\/work\/([0-9a-f-]{36})$/i;

export type LinkAction =
  /** Mở ngay trong cửa sổ chat (liên kết tới một đoạn chat). */
  | { readonly kind: 'chat'; readonly target: DesktopChatTarget }
  /** Đưa app mở bằng trình duyệt mặc định: đường dẫn tương đối của ERP hoặc URL http(s) tuyệt đối. */
  | { readonly kind: 'external'; readonly url: string }
  /** Để WebView tự xử lý (tải tệp qua `/api/...`, blob/data, mailto, liên kết trong trang). */
  | { readonly kind: 'ignore' };

/** Liên kết tới đoạn chat (`#chat/<id>`, `#chat/work/<id>`, `/desktop/chat?...`) thì trả đích; không thì `null`. */
function chatTargetOf(url: URL, origin: string): DesktopChatTarget | null {
  if (url.origin !== origin) return null;
  const work = WORK_HASH.exec(url.hash);
  if (work) return { tab: 'work', work: work[1].toLowerCase() };
  const chat = CHAT_HASH.exec(url.hash);
  if (chat) return { tab: 'internal', conversation: chat[1].toLowerCase() };
  if (url.pathname === DESKTOP_CHAT_PATH) return parseChatLocation(url.search).target;
  return null;
}

/**
 * Người dùng bấm một liên kết trong cửa sổ chat của trợ lý: liên kết tới đoạn chat mở ngay tại chỗ, đường tải tệp (`/api/...`) để
 * WebView tải về, mọi trang khác của ERP hay trang ngoài thì nhờ app mở bằng trình duyệt (không điều hướng cửa sổ chat đi chỗ khác).
 */
export function classifyLink(href: string, origin: string): LinkAction {
  const raw = href.trim();
  if (!raw || raw.startsWith('#') && !CHAT_HASH.test(raw) && !WORK_HASH.test(raw)) return { kind: 'ignore' };
  let url: URL;
  try {
    url = new URL(raw, `${origin}${DESKTOP_CHAT_PATH}`);
  } catch {
    return { kind: 'ignore' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { kind: 'ignore' };
  const target = chatTargetOf(url, origin);
  if (target) return { kind: 'chat', target };
  if (url.origin === origin) {
    if (url.pathname.startsWith('/api/')) return { kind: 'ignore' };
    return { kind: 'external', url: `${url.pathname}${url.search}${url.hash}` };
  }
  return { kind: 'external', url: url.toString() };
}

/**
 * URL ký sẵn của kho tệp (S3/MinIO, khác gốc ERP) do server cấp để xem hoặc tải một tệp: `http(s)` có chữ ký AWS v4 trong truy vấn
 * (`X-Amz-Signature` và `X-Amz-Credential`). Tên miền kho đổi theo môi trường nên nhận diện theo chữ ký, không theo tên miền.
 */
export function isSignedFileUrl(href: string): boolean {
  let url: URL;
  try {
    url = new URL(href.trim());
  } catch {
    return false;
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return false;
  return !!url.searchParams.get('X-Amz-Signature') && !!url.searchParams.get('X-Amz-Credential');
}

/**
 * `window.open` trong trang của trợ lý. Khác `classifyLink`: tệp cần xem/tải (đường `/api/...` cùng gốc, URL ký của kho tệp) trả `ignore`
 * để trang gọi `window.open` thật; app (`new_window` trong `chat.rs`) mở cửa sổ xem trong app hoặc hộp Lưu, không đẩy ra trình duyệt.
 * Trang ERP khác và địa chỉ ngoài vẫn nhờ app mở bằng trình duyệt.
 */
export function classifyWindowOpen(href: string, origin: string): LinkAction {
  if (isSignedFileUrl(href)) return { kind: 'ignore' };
  return classifyLink(href, origin);
}

/** Địa chỉ mà `window.open` được chuyển nguyên cho WebView (app quyết định cửa sổ xem/tải): tệp `/api`, URL ký, `blob:` của chính trang. */
function isFileWindowOpen(href: string, origin: string): boolean {
  const raw = href.trim();
  if (/^blob:/i.test(raw)) return raw.toLowerCase().startsWith(`blob:${origin.toLowerCase()}/`);
  if (isSignedFileUrl(raw)) return true;
  try {
    const url = new URL(raw, `${origin}${DESKTOP_CHAT_PATH}`);
    return url.origin === origin && url.pathname.startsWith('/api/');
  } catch {
    return false;
  }
}

/**
 * Trong trợ lý: cú bấm liên kết thật của người dùng (và `window.open`) không được kéo cửa sổ của app sang trang khác. Liên kết tới đoạn
 * chat gọi `onChatTarget` nếu trang có chat (cửa sổ chat), không thì đưa nguyên liên kết cho app (app mở đúng cửa sổ chat). Tải tệp do
 * code tạo thẻ `<a>` rồi bấm thì để WebView tự tải. Thả tệp ra ngoài vùng nhận thả bị chặn để WebView không mở tệp thay trang.
 * `host` vắng (trình duyệt thường) thì không làm gì.
 */
export function useDesktopLinkGuard(
  host: DesktopHost | null | undefined,
  onChatTarget?: (target: DesktopChatTarget) => void,
  /** Cách phân loại liên kết (mặc định `classifyLink`); trang phân hệ nhúng (`desktop-embed.ts`) cho điều hướng trong khung. */
  classify: (href: string, origin: string) => LinkAction = classifyLink,
): void {
  const chatTarget = useRef(onChatTarget);
  chatTarget.current = onChatTarget;
  const classifyRef = useRef(classify);
  classifyRef.current = classify;
  useEffect(() => {
    if (!host) return undefined;
    const origin = window.location.origin;
    const handle = (action: LinkAction): boolean => {
      if (action.kind === 'ignore') return false;
      if (action.kind === 'chat' && chatTarget.current) chatTarget.current(action.target);
      else postToHost(host, { type: 'open-external', url: action.kind === 'external' ? action.url : chatLink(action.target) });
      return true;
    };
    const onClick = (event: MouseEvent) => {
      if (!isUserGesture(event) || event.defaultPrevented) return;
      const anchor = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchor || anchor.hasAttribute('download')) return;
      const href = anchor.getAttribute('href') ?? '';
      if (handle(classifyRef.current(href, origin))) event.preventDefault();
    };
    const originalOpen = window.open;
    window.open = ((url?: string | URL, target?: string, features?: string) => {
      if (!url) return null;
      const href = String(url);
      // Tệp xem/tải: để WebView mở thật, app quyết định (cửa sổ xem trong app hoặc hộp Lưu) thay vì đẩy ra trình duyệt.
      if (isFileWindowOpen(href, origin)) return originalOpen.call(window, href, target, features);
      const action = isSignedFileUrl(href) ? ({ kind: 'ignore' } as const) : classifyRef.current(href, origin);
      // Trang trong khung (phân hệ nhúng): `window.open` tới trang ERP khác vẫn nhờ app mở (app định tuyến), không mở cửa sổ mới.
      if (action.kind === 'ignore') {
        const fallback = classifyWindowOpen(href, origin);
        if (fallback.kind !== 'ignore') handle(fallback);
        return null;
      }
      handle(action);
      return null;
    }) as typeof window.open;
    const onDragOver = (event: DragEvent) => {
      if (event.defaultPrevented) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
    };
    const onDrop = (event: DragEvent) => {
      if (!event.defaultPrevented) event.preventDefault();
    };
    document.addEventListener('click', onClick, true);
    document.addEventListener('auxclick', onClick, true);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    return () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('auxclick', onClick, true);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
      window.open = originalOpen;
    };
  }, [host]);
}

/** Liên kết chuẩn tới một đoạn chat (dạng của thông báo chat): app nhận ra và mở đúng đoạn trong cửa sổ chat (mục 5d). */
export function chatLink(target: DesktopChatTarget): string {
  if (target.tab === 'work' && target.work) return `/dashboard#chat/work/${target.work}`;
  if (target.tab === 'internal' && target.conversation) return `/dashboard#chat/${target.conversation}`;
  return `${DESKTOP_CHAT_PATH}${chatSearch(target, false)}`;
}

/**
 * Gọi `onExpired` khi phiên chắc chắn đã hết: `authFetch` gặp 401 mà máy chủ từ chối làm mới (sự kiện `SESSION_EXPIRED_EVENT`).
 * Chỉ khi có app; trang tự lo phần hiển thị.
 */
export function useDesktopSessionExpired(host: DesktopHost | null | undefined, onExpired: () => void): void {
  const callback = useRef(onExpired);
  callback.current = onExpired;
  useEffect(() => {
    if (!host) return undefined;
    const listener = () => callback.current();
    window.addEventListener(SESSION_EXPIRED_EVENT, listener);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, listener);
  }, [host]);
}
