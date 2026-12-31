'use client';

import { ChevronLeft, ChevronRight, Download, Maximize2, Minimize2, ScanLine, X, ZoomIn, ZoomOut } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useContextMenuSection } from '../context-menu/context-menu-fallback';
import { getDesktopHost, logToHost } from '../desktop-assistant/desktop-bridge';
import { SheetPreview } from '../sheet/sheet-preview';
import { parseCsvGrid, readWorkbookPreview, type SheetSource } from '../sheet/spreadsheet-preview';
import styles from './file-preview.module.css';
import {
  MEDIA_BLOB_MAX_BYTES,
  PREVIEW_MAX_BYTES,
  TEXT_PREVIEW_BYTES,
  extensionOf,
  isOfficeConvertible,
  mediaTypeOf,
  previewBlocker,
  previewKindOf,
  stepIndex,
  tooLargeMessage,
  UNSUPPORTED_MESSAGE,
  type PreviewOptions,
} from './preview-kind';

/** Phần của tệp đính kèm mà khung xem trước cần. `downloadUrl` (nếu có) là URL buộc tải xuống cho nút "Tải về". */
export interface PreviewFile {
  readonly id: string;
  readonly fileName: string;
  readonly contentType: string;
  readonly sizeBytes?: number;
  readonly downloadUrl?: string;
  /** Các trường riêng của nơi dùng (mã hồ sơ…) được giữ nguyên để hàm xin URL đọc lại. */
  readonly [extra: string]: unknown;
}

/** Phiếu URL xem trước của một tệp. */
export interface PreviewTicket {
  readonly downloadUrl: string;
  readonly fileName: string;
  readonly contentType: string;
}

export type ResolvePreviewTicket = (file: PreviewFile) => Promise<PreviewTicket>;

/**
 * Lấy URL để xem. Nơi dùng phải tự xin URL xem trước (inline, đúng Content-Type): URL tải xuống của danh sách buộc tải về
 * nên không dùng làm bản xem trước.
 */
async function obtainTicket(file: PreviewFile, resolve: ResolvePreviewTicket): Promise<PreviewTicket> {
  return resolve(file);
}

type Loaded =
  /** `objectUrl`: `url` là URL `blob:` do trang tự tạo từ bytes đã tải (phải thu hồi khi bỏ). */
  | { readonly kind: 'pdf' | 'image' | 'video' | 'audio'; readonly url: string; readonly objectUrl?: boolean }
  | { readonly kind: 'docx'; readonly blob: Blob }
  | { readonly kind: 'sheet'; readonly sheets: readonly SheetSource[] }
  | { readonly kind: 'text'; readonly text: string; readonly truncated: boolean }
  | { readonly kind: 'error'; readonly message: string };

class PreviewTooLargeError extends Error {}

/**
 * Tải tệp về trình duyệt, không quá `max` byte. `cutAt`: chỉ lấy chừng đó byte đầu rồi dừng (văn bản dài); không có thì
 * vượt `max` là lỗi. Cần kho tệp cho phép CORS từ origin của trang (xem README).
 */
async function fetchBytes(
  url: string,
  max: number,
  signal: AbortSignal,
  cutAt?: number,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`Không tải được tệp (HTTP ${response.status}).`);
  const declared = Number(response.headers?.get('content-length'));
  if (declared > max) throw new PreviewTooLargeError(tooLargeMessage(max));
  const limit = cutAt ?? max;

  const reader = response.body?.getReader();
  if (!reader) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > limit && !cutAt) throw new PreviewTooLargeError(tooLargeMessage(max));
    return { bytes: bytes.byteLength > limit ? bytes.slice(0, limit) : bytes, truncated: bytes.byteLength > limit };
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      if (!cutAt) throw new PreviewTooLargeError(tooLargeMessage(max));
      truncated = true;
      break;
    }
  }
  const bytes = new Uint8Array(Math.min(total, limit));
  let offset = 0;
  for (const chunk of chunks) {
    const part = chunk.subarray(0, Math.min(chunk.byteLength, bytes.byteLength - offset));
    bytes.set(part, offset);
    offset += part.byteLength;
    if (offset >= bytes.byteLength) break;
  }
  return { bytes, truncated };
}

/** UTF-8; tệp bị cắt giữa một ký tự nhiều byte thì bỏ phần dở đó. */
function decodeText(bytes: Uint8Array, truncated: boolean): string {
  const text = new TextDecoder('utf-8').decode(bytes, { stream: truncated });
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** JSON trọn vẹn thì dàn lại cho dễ đọc; hỏng hay bị cắt thì để nguyên. */
function prettyText(text: string, fileName: string, truncated: boolean): string {
  if (truncated || extensionOf(fileName) !== 'json') return text;
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

function isZip(bytes: Uint8Array): boolean {
  return bytes[0] === 0x50 && bytes[1] === 0x4b;
}

function formatSize(bytes: number | undefined): string {
  if (bytes == null) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} KB`;
  return `${(bytes / 1024 / 1024).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} MB`;
}

function messageOf(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

/** Tải và chuẩn bị nội dung một tệp. Ném lỗi có lời báo tiếng Việt khi không xem trước được. */
async function loadPreview(
  file: PreviewFile,
  resolve: ResolvePreviewTicket,
  signal: AbortSignal,
  options?: PreviewOptions,
): Promise<Loaded> {
  // Biết trước loại lạ hay tệp quá lớn thì báo ngay, không xin URL cho một lần xem không thành.
  const blocked = previewBlocker(file, options);
  if (blocked) return { kind: 'error', message: blocked };

  const ticket = await obtainTicket(file, resolve);
  if (signal.aborted) return { kind: 'error', message: '' };
  // Tệp Office đời cũ: phiếu là của bản PDF do máy chủ chuyển (tên có thể vẫn là tên gốc), nên tin vào loại nội dung của phiếu.
  const convertedToPdf =
    Boolean(options?.convertOffice) &&
    isOfficeConvertible(file.fileName) &&
    ticket.contentType.split(';')[0].trim().toLowerCase() === 'application/pdf';
  const kind = convertedToPdf ? 'pdf' : previewKindOf(ticket.fileName || file.fileName, ticket.contentType);
  if (!kind) return { kind: 'error', message: UNSUPPORTED_MESSAGE };
  const limit = PREVIEW_MAX_BYTES[kind] ?? Infinity;

  if (kind === 'pdf' || kind === 'image' || kind === 'video' || kind === 'audio') {
    return loadMedia(kind, file, ticket, signal);
  }
  if (kind === 'docx') {
    const { bytes } = await fetchBytes(ticket.downloadUrl, limit, signal);
    return { kind: 'docx', blob: new Blob([bytes as BlobPart]) };
  }
  if (kind === 'spreadsheet') {
    const { bytes } = await fetchBytes(ticket.downloadUrl, limit, signal);
    // .xlsx là tệp zip; tệp mang đuôi/nhãn xlsx mà không phải zip là tệp hỏng hay Excel đời cũ đổi đuôi.
    if (!isZip(bytes)) {
      return { kind: 'error', message: 'Tệp Excel này không đúng định dạng .xlsx, hãy tải về để mở bằng Excel.' };
    }
    try {
      const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      return { kind: 'sheet', sheets: await readWorkbookPreview(buffer) };
    } catch {
      return { kind: 'error', message: 'Không đọc được tệp Excel này. Hãy tải về để mở bằng Excel.' };
    }
  }
  if (kind === 'csv') {
    const { bytes } = await fetchBytes(ticket.downloadUrl, limit, signal);
    const grid = parseCsvGrid(decodeText(bytes, false));
    return { kind: 'sheet', sheets: [{ name: ticket.fileName || file.fileName, build: () => grid }] };
  }
  const { bytes, truncated } = await fetchBytes(ticket.downloadUrl, limit, signal, TEXT_PREVIEW_BYTES);
  return { kind: 'text', text: prettyText(decodeText(bytes, truncated), file.fileName, truncated), truncated };
}

/** Đuôi tệp để ghi nhật ký chẩn đoán (không ghi tên tệp). */
function extensionLabel(file: PreviewFile, ticket?: PreviewTicket): string {
  const extension = extensionOf(ticket?.fileName || file.fileName);
  return extension ? `.${extension}` : '(không đuôi)';
}

/**
 * PDF, ảnh, video, âm thanh: tải bytes về (CORS, như Word/Excel) rồi hiện bằng URL `blob:` mang ĐÚNG loại nội dung, thay vì cho
 * `<iframe>`/`<img>`/`<video>` nạp thẳng URL ký của kho. Lý do: kho có thể trả tệp với `Content-Type: application/octet-stream` hoặc
 * `Content-Disposition: attachment` (tệp tải lên thiếu loại, tài liệu cũ, URL tải về); `<iframe>` nạp thẳng URL đó thì trình duyệt TẢI
 * tệp xuống thay vì xem — trong trợ lý máy tính (WebView2) là bật hộp "Lưu thành" ngay khi bấm tệp. URL `blob:` cùng gốc trang, đúng loại,
 * không có `Content-Disposition`, nên luôn xem được.
 *
 * Tệp lớn hơn `MEDIA_BLOB_MAX_BYTES` (video dài…) hoặc môi trường không có `URL.createObjectURL`: dùng thẳng URL như trước (trình duyệt tự
 * mở dần). Không tải được bytes (mạng, CORS): ngoài trợ lý thì dùng thẳng URL như trước; trong trợ lý, PDF báo lỗi + nút Tải về (nạp thẳng
 * sẽ thành tải xuống ngoài ý muốn), ảnh/video/âm thanh vẫn thử URL thẳng (thẻ này không bao giờ gây tải xuống).
 */
async function loadMedia(
  kind: 'pdf' | 'image' | 'video' | 'audio',
  file: PreviewFile,
  ticket: PreviewTicket,
  signal: AbortSignal,
): Promise<Loaded> {
  // Trình xem PDF của trình duyệt bị tắt (chính sách máy, cài đặt "luôn tải PDF về", WebView2 của trợ lý): khung PDF nào cũng thành tải
  // xuống ngay khi bấm tệp. Báo ngắn kèm nút Tải về thay vì để hộp Lưu tự bật.
  if (kind === 'pdf' && pdfViewerDisabled()) {
    logToHost('warn', `Xem trước tệp ${extensionLabel(file, ticket)}: trình xem PDF đang tắt (navigator.pdfViewerEnabled=false), báo kèm nút Tải về`);
    return { kind: 'error', message: PDF_VIEWER_OFF_MESSAGE };
  }
  const direct: Loaded = { kind, url: ticket.downloadUrl };
  const limit = MEDIA_BLOB_MAX_BYTES[kind];
  const canBlob = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof fetch === 'function';
  if (!canBlob || (file.sizeBytes != null && file.sizeBytes > limit)) return direct;
  try {
    const { bytes } = await fetchBytes(ticket.downloadUrl, limit, signal);
    if (signal.aborted) return { kind: 'error', message: '' };
    const type = mediaTypeOf(kind, ticket.fileName || file.fileName, ticket.contentType || file.contentType);
    return { kind, url: URL.createObjectURL(new Blob([bytes as BlobPart], { type })), objectUrl: true };
  } catch (cause) {
    if (signal.aborted) return { kind: 'error', message: '' };
    if (cause instanceof PreviewTooLargeError) return direct;
    const host = getDesktopHost();
    logToHost('warn', `Xem trước tệp ${extensionLabel(file, ticket)} (${kind}): không tải được nội dung (${messageOf(cause, 'lỗi không rõ')})${host && kind === 'pdf' ? ', báo lỗi kèm nút Tải về' : ', dùng thẳng URL kho'}`, host);
    if (host && kind === 'pdf') {
      return { kind: 'error', message: 'Không mở được bản xem trước của tệp PDF này. Hãy tải về để xem.' };
    }
    return direct;
  }
}

const PDF_VIEWER_OFF_MESSAGE = 'Máy này đang tắt trình xem PDF. Hãy tải về để xem.';

/** Trình duyệt báo rõ trình xem PDF đang tắt (`navigator.pdfViewerEnabled === false`; trình duyệt cũ không có thuộc tính thì coi là bật). */
function pdfViewerDisabled(): boolean {
  return typeof navigator !== 'undefined' && (navigator as Navigator & { readonly pdfViewerEnabled?: boolean }).pdfViewerEnabled === false;
}

function revokeBlob(url: string): void {
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
}

/** Các mức thu phóng của khung xem trước (1 = 100%). */
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3] as const;
/** Loại nội dung thu phóng được; PDF dùng thanh công cụ của trình xem PDF, video và âm thanh không cần. */
const ZOOMABLE = new Set<string>(['sheet', 'docx', 'text', 'image']);

function stepZoom(current: number, delta: -1 | 1): number {
  if (delta > 0) return ZOOM_STEPS.find((step) => step > current + 0.001) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
  return [...ZOOM_STEPS].reverse().find((step) => step < current - 0.001) ?? ZOOM_STEPS[0];
}

const FOCUSABLE = 'a[href], button:not(:disabled), [tabindex]:not([tabindex="-1"]), input, textarea';

/** Phím mũi tên đang dành cho chính thành phần này (gõ chữ, tua video), không dùng để chuyển tệp. */
function ownsArrowKeys(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    ['INPUT', 'TEXTAREA', 'SELECT', 'VIDEO', 'AUDIO'].includes(target.tagName)
  );
}

/** Nút thao tác thêm ở đầu khung xem tệp (ví dụ chat: Trả lời, Chuyển tiếp tin chứa tệp). `closes`: bấm xong đóng khung. */
export interface PreviewAction {
  readonly key: string;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly onSelect: (file: PreviewFile) => void;
  readonly closes?: boolean;
  /** Chỉ hiện với tệp thoả điều kiện (ví dụ chat: "Xem tin nhắn gốc" khi biết tin chứa tệp); vắng là luôn hiện. */
  readonly visible?: (file: PreviewFile) => boolean;
  /** Có thêm trong menu chuột phải của khung xem (đầu khung và nội dung, trừ khung PDF của trình duyệt). */
  readonly contextMenu?: boolean;
}

/** Tuỳ chọn của {@link useFilePreview}: như {@link PreviewOptions} và thêm các nút thao tác ở đầu khung. */
export interface UseFilePreviewOptions extends PreviewOptions {
  readonly actions?: readonly PreviewAction[];
}

export interface FilePreviewDialogProps {
  readonly files: readonly PreviewFile[];
  readonly index: number;
  readonly onIndexChange: (index: number) => void;
  readonly onClose: () => void;
  /** Xin URL xem trước tươi của một tệp (bắt buộc: mỗi nơi dùng có đường cấp URL riêng). */
  readonly resolveTicket: ResolvePreviewTicket;
  /**
   * Có thì nút "Tải về" gọi hàm này (nơi dùng tự xin URL tải xuống và lưu về máy) thay vì dùng `downloadUrl` của tệp.
   * Dùng khi danh sách chưa có sẵn URL tải xuống.
   */
  readonly onDownload?: (file: PreviewFile) => void | Promise<void>;
  /**
   * Nơi dùng cấp được bản PDF (do máy chủ chuyển) cho tệp Office đời cũ (.doc, .xls, .ppt...): `resolveTicket` của tệp loại đó PHẢI
   * trả phiếu của bản PDF (`contentType` `application/pdf`). Khung hiện "Đang chuẩn bị bản xem trước…" rồi dựng như PDF thường; máy chủ
   * báo chưa bật hay chuyển lỗi thì hiện lời báo kèm nút Tải về (không tự tải xuống). Không bật thì các loại đó vẫn báo tải về.
   */
  readonly convertOffice?: boolean;
  /** Nút thao tác thêm (hiện cạnh nút Tải về, có chữ để thấy ngay). */
  readonly actions?: readonly PreviewAction[];
}

/**
 * Khung xem trước tệp đính kèm ngay trong trang, thay cho việc mở tab mới.
 *
 * - PDF: trình xem PDF của trình duyệt (iframe), ảnh, video, âm thanh: hiện thẳng.
 * - Word (.docx): tải tệp về trình duyệt rồi dựng bằng `docx-preview`; Excel (.xlsx) đọc bằng `exceljs` và dựng bảng nhiều
 *   sheet; CSV thành bảng; văn bản thuần chữ mono (1 MB đầu).
 * - Loại khác (.xls, .zip...) hay tệp quá lớn so với trần dựng trong trình duyệt: báo rõ và gợi ý tải về, không tự đổi trang.
 *
 * Tệp không đi qua dịch vụ xem trước bên ngoài nào. Esc đóng; mũi tên trái/phải chuyển tệp trong cùng danh sách; trên
 * di động khung phủ toàn màn hình.
 */
export function FilePreviewDialog({ files, index, onIndexChange, onClose, resolveTicket, onDownload, convertOffice, actions }: FilePreviewDialogProps) {
  const file = files[index];
  const panelRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const latest = useRef({ files, index, onIndexChange, onClose });
  latest.current = { files, index, onIndexChange, onClose };
  const [zoom, setZoom] = useState(1);
  const [maximized, setMaximized] = useState(false);
  const [kind, setKind] = useState<string>();
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const zoomable = kind !== undefined && ZOOMABLE.has(kind);
  const zoomableRef = useRef(zoomable);
  zoomableRef.current = zoomable;
  const fileId = file?.id;
  const contextMenu = useContextMenuSection('Thao tác với tệp');

  // Mỗi tệp mở ở 100% (loại nội dung do PreviewBody của tệp đó báo lại khi tải xong).
  useEffect(() => {
    setZoom(1);
  }, [fileId]);

  /** Chọn mức thu phóng vừa chiều ngang khung: đo bề rộng thật của bảng/trang rồi chia cho bề rộng khung chứa. */
  const fitWidth = useCallback(() => {
    const body = bodyRef.current;
    if (!body) return;
    const content = body.querySelector<HTMLElement>('[data-zoom-content], .docx-wrapper > section');
    if (!content) {
      setZoom(1);
      return;
    }
    const scroller = content.closest<HTMLElement>('[data-zoom-scroll]') ?? body;
    const natural = content.getBoundingClientRect().width / zoomRef.current;
    const available = scroller.clientWidth - 24;
    if (natural > 0 && available > 0) setZoom(Math.min(3, Math.max(0.25, Math.floor((available / natural) * 100) / 100)));
  }, []);

  const hasFile = Boolean(file);
  useEffect(() => {
    if (!hasFile) return undefined;
    const restoreTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panelRef.current?.focus({ preventScroll: true });

    // Pha bắt (capture) và chặn lan: khung này có thể mở ngay trong một drawer/popup cũng nghe Esc.
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        latest.current.onClose();
        return;
      }
      if (zoomableRef.current && !event.ctrlKey && !event.metaKey && !event.altKey && !ownsArrowKeys(event.target)) {
        if (event.key === '+' || event.key === '=') {
          event.preventDefault();
          setZoom((current) => stepZoom(current, 1));
          return;
        }
        if (event.key === '-') {
          event.preventDefault();
          setZoom((current) => stepZoom(current, -1));
          return;
        }
        if (event.key === '0') {
          event.preventDefault();
          setZoom(1);
          return;
        }
      }
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || ownsArrowKeys(event.target)) return;
      const { files: all, index: current, onIndexChange: change } = latest.current;
      const next = stepIndex(current, all.length, event.key === 'ArrowLeft' ? -1 : 1);
      event.preventDefault();
      event.stopImmediatePropagation();
      if (next !== current) change(next);
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.body.style.overflow = previousOverflow;
      if (restoreTo && document.contains(restoreTo)) restoreTo.focus({ preventScroll: true });
    };
  }, [hasFile]);

  // Giữ Tab / Shift+Tab trong khung.
  const trapFocus = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return;
    const panel = panelRef.current;
    if (!panel) return;
    const items = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)];
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === panel)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }, []);

  if (!file || typeof document === 'undefined') return null;

  const count = files.length;
  const size = formatSize(file.sizeBytes);
  const shownActions = (actions ?? []).filter((action) => !action.visible || action.visible(file));
  const menuActions = shownActions.filter((action) => action.contextMenu);
  const runAction = (action: PreviewAction) => {
    action.onSelect(file);
    if (action.closes) onClose();
  };

  return createPortal(
    <div
      className={maximized ? `${styles.overlay} ${styles.overlayMax}` : styles.overlay}
      role="presentation"
      onMouseDown={(event) => {
        // Khung nằm trong cây React của drawer/popup: không để cú bấm lan lên làm chúng đóng theo.
        event.stopPropagation();
        if (event.target === event.currentTarget) onClose();
      }}
      onClick={(event) => event.stopPropagation()}
    >
      <div
        ref={panelRef}
        className={maximized ? `${styles.panel} ${styles.panelMax}` : styles.panel}
        role="dialog"
        aria-modal="true"
        aria-label={`Xem trước ${file.fileName}`}
        tabIndex={-1}
        onKeyDown={trapFocus}
        onContextMenu={
          menuActions.length > 0
            ? (event) =>
                contextMenu.onContextMenu(event, () => ({
                  id: 'file-preview',
                  items: menuActions.map((action) => ({ id: `preview-${action.key}`, label: action.label, icon: action.icon, onSelect: () => runAction(action) })),
                }))
            : undefined
        }
      >
        <div className={styles.head}>
          <div className={styles.title}>
            <b title={file.fileName}>{file.fileName}</b>
            {size ? <span>{size}</span> : null}
          </div>
          {count > 1 ? (
            <>
              <button
                type="button"
                className={styles.iconBtn}
                aria-label="Tệp trước"
                title="Tệp trước (←)"
                disabled={index <= 0}
                onClick={() => onIndexChange(stepIndex(index, count, -1))}
              >
                <ChevronLeft size={16} aria-hidden />
              </button>
              <span className={styles.counter} aria-live="polite">
                {index + 1} / {count}
              </span>
              <button
                type="button"
                className={styles.iconBtn}
                aria-label="Tệp sau"
                title="Tệp sau (→)"
                disabled={index >= count - 1}
                onClick={() => onIndexChange(stepIndex(index, count, 1))}
              >
                <ChevronRight size={16} aria-hidden />
              </button>
            </>
          ) : null}
          {zoomable ? (
            <div className={styles.zoomGroup} role="group" aria-label="Thu phóng">
              <button type="button" className={styles.iconBtn} aria-label="Thu nhỏ" title="Thu nhỏ (-)" disabled={zoom <= ZOOM_STEPS[0]} onClick={() => setZoom((current) => stepZoom(current, -1))}>
                <ZoomOut size={16} aria-hidden />
              </button>
              <button type="button" className={styles.zoomValue} aria-label="Về 100%" title="Về 100% (0)" onClick={() => setZoom(1)}>
                {Math.round(zoom * 100)}%
              </button>
              <button type="button" className={styles.iconBtn} aria-label="Phóng to" title="Phóng to (+)" disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]} onClick={() => setZoom((current) => stepZoom(current, 1))}>
                <ZoomIn size={16} aria-hidden />
              </button>
              <button type="button" className={styles.iconBtn} aria-label="Vừa khung" title="Vừa chiều ngang khung, xem cả tài liệu không phải cuộn ngang" onClick={fitWidth}>
                <ScanLine size={16} aria-hidden />
              </button>
            </div>
          ) : null}
          <button
            type="button"
            className={styles.iconBtn}
            aria-label={maximized ? 'Thu nhỏ khung' : 'Toàn màn hình'}
            title={maximized ? 'Thu nhỏ khung' : 'Mở rộng ra toàn màn hình'}
            onClick={() => setMaximized((current) => !current)}
          >
            {maximized ? <Minimize2 size={16} aria-hidden /> : <Maximize2 size={16} aria-hidden />}
          </button>
          {shownActions.map((action) => (
            <button
              key={action.key}
              type="button"
              className={styles.btn}
              title={action.label}
              aria-label={action.label}
              onClick={() => runAction(action)}
            >
              {action.icon}
              <span className={styles.btnLabel}>{action.label}</span>
            </button>
          ))}
          {onDownload ? (
            <button type="button" className={styles.btn} title="Tải tệp về máy" aria-label="Tải về" onClick={() => void onDownload(file)}>
              <Download size={14} aria-hidden />
              <span className={styles.btnLabel}>Tải về</span>
            </button>
          ) : file.downloadUrl ? (
            <a
              className={styles.btn}
              href={file.downloadUrl}
              download={file.fileName}
              title="Tải tệp về máy"
              aria-label="Tải về"
            >
              <Download size={14} aria-hidden />
              <span className={styles.btnLabel}>Tải về</span>
            </a>
          ) : null}
          <button type="button" className={styles.iconBtn} aria-label="Đóng xem trước" title="Đóng (Esc)" onClick={onClose}>
            <X size={16} aria-hidden />
          </button>
        </div>

        <div ref={bodyRef} className={styles.body} data-zoom-scroll="">
          <PreviewBody key={file.id} file={file} resolveTicket={resolveTicket} onDownload={onDownload} convertOffice={convertOffice} zoom={zoom} onKind={setKind} />
        </div>
        {contextMenu.element}
      </div>
    </div>,
    document.body,
  );
}

function PreviewBody({
  file,
  resolveTicket,
  onDownload,
  convertOffice,
  zoom,
  onKind,
}: {
  file: PreviewFile;
  resolveTicket: ResolvePreviewTicket;
  onDownload?: (file: PreviewFile) => void | Promise<void>;
  convertOffice?: boolean;
  zoom: number;
  onKind: (kind: string | undefined) => void;
}) {
  // Tệp đã biết trước là không xem trước được thì báo ngay ở lần vẽ đầu, không qua trạng thái "Đang mở".
  const options: PreviewOptions = { convertOffice };
  const preparing = Boolean(convertOffice) && isOfficeConvertible(file.fileName);
  const [loaded, setLoaded] = useState<Loaded | undefined>(() => {
    const blocked = previewBlocker(file, options);
    return blocked ? { kind: 'error', message: blocked } : undefined;
  });
  const [frameReady, setFrameReady] = useState(false);
  const docxRef = useRef<HTMLDivElement>(null);
  // Giữ bản mới nhất của hàm xin URL mà không chạy lại việc tải mỗi lần cha dựng lại.
  const resolveRef = useRef(resolveTicket);
  resolveRef.current = resolveTicket;
  // Danh sách tệp làm mới ngầm (đối tượng mới, cùng tệp) thì không tải lại bản xem trước đang mở.
  const fileRef = useRef(file);
  fileRef.current = file;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    const blocked = previewBlocker(fileRef.current, optionsRef.current);
    if (blocked) {
      setLoaded({ kind: 'error', message: blocked });
      return undefined;
    }
    const controller = new AbortController();
    let blobUrl: string | undefined;
    setLoaded(undefined);
    setFrameReady(false);
    void (async () => {
      try {
        const result = await loadPreview(fileRef.current, (target) => resolveRef.current(target), controller.signal, optionsRef.current);
        if ('objectUrl' in result && result.objectUrl) {
          // Đã đổi tệp / đóng khung trong lúc tải: thu hồi ngay, không giữ bytes trong bộ nhớ.
          if (controller.signal.aborted) {
            revokeBlob(result.url);
            return;
          }
          blobUrl = result.url;
        }
        if (!controller.signal.aborted) setLoaded(result);
      } catch (cause) {
        if (controller.signal.aborted) return;
        const message = messageOf(cause, 'Không mở được bản xem trước.');
        logToHost('warn', `Xem trước tệp ${extensionLabel(fileRef.current)}: ${message}`);
        setLoaded({ kind: 'error', message });
      }
    })();
    return () => {
      controller.abort();
      if (blobUrl) revokeBlob(blobUrl);
    };
  }, [file.id]);

  // Dựng tệp Word sau khi khung của nó đã gắn vào trang.
  useEffect(() => {
    if (loaded?.kind !== 'docx') return undefined;
    const container = docxRef.current;
    if (!container) return undefined;
    let alive = true;
    void (async () => {
      try {
        // Nạp thư viện khi cần: chỉ người mở tệp Word mới phải tải nó về.
        const { renderAsync } = await import('docx-preview');
        if (!alive) return;
        container.replaceChildren();
        await renderAsync(loaded.blob, container, undefined, {
          inWrapper: true,
          ignoreLastRenderedPageBreak: true,
          breakPages: true,
        });
      } catch {
        if (alive) {
          setLoaded({ kind: 'error', message: 'Không dựng được tệp Word này. Hãy tải về để mở bằng Word.' });
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [loaded]);

  const fail = (message: string) => {
    logToHost('warn', `Xem trước tệp ${extensionLabel(file)} (${loaded?.kind ?? '?'}): trình duyệt không hiện được`);
    setLoaded({ kind: 'error', message });
  };
  const loadedKind = loaded?.kind;
  useEffect(() => {
    onKind(loadedKind);
  }, [loadedKind, onKind]);
  // Phóng to thì nội dung rộng hơn khung: chia ngược bề rộng khung chứa để phần tử vẫn vừa đúng chiều ngang khi 100% và chỉ cuộn khi lớn hơn.
  const scaled = zoom === 1 ? undefined : { zoom, width: `${100 / zoom}%`, minHeight: `${100 / zoom}%` };

  if (!loaded) {
    return (
      <p role="status" className={styles.note}>
        {preparing ? 'Đang chuẩn bị bản xem trước…' : 'Đang mở…'}
      </p>
    );
  }
  switch (loaded.kind) {
    case 'error':
      return loaded.message ? (
        <div className={styles.note}>
          <p role="alert" className={styles.noteError}>
            {loaded.message}
          </p>
          {onDownload ? (
            <button type="button" className={styles.btn} onClick={() => void onDownload(file)}>
              <Download size={14} aria-hidden />
              <span>Tải tệp về</span>
            </button>
          ) : file.downloadUrl ? (
            <a className={styles.btn} href={file.downloadUrl} download={file.fileName}>
              <Download size={14} aria-hidden />
              <span>Tải tệp về</span>
            </a>
          ) : null}
        </div>
      ) : null;
    case 'pdf':
      return (
        <div className={styles.frameWrap}>
          <iframe className={styles.frame} src={loaded.url} title={file.fileName} onLoad={() => setFrameReady(true)} />
          {frameReady ? null : (
            <p role="status" className={styles.frameLoading}>
              Đang mở…
            </p>
          )}
        </div>
      );
    case 'image':
      return (
        <img
          className={styles.image}
          style={zoom === 1 ? undefined : { width: `${zoom * 100}%`, maxWidth: 'none', maxHeight: 'none' }}
          src={loaded.url}
          alt={file.fileName}
          onError={() => fail('Không hiển thị được ảnh này. Hãy tải về để mở.')}
        />
      );
    case 'docx':
      return <div ref={docxRef} className={styles.docx} style={scaled} />;
    case 'sheet':
      return <SheetPreview key={file.id} sheets={loaded.sheets} zoom={zoom} />;
    case 'text':
      return (
        <div className={styles.textWrap} style={scaled}>
          {loaded.truncated ? (
            <p className={styles.sheetPreviewNote} role="note">
              Chỉ hiển thị 1 MB đầu của tệp, tải về để xem đầy đủ.
            </p>
          ) : null}
          <pre className={styles.text}>{loaded.text}</pre>
        </div>
      );
    case 'video':
      return (
        <video
          className={styles.media}
          src={loaded.url}
          controls
          preload="metadata"
          aria-label={file.fileName}
          onError={() => fail('Trình duyệt không phát được video này. Hãy tải về để xem.')}
        />
      );
    case 'audio':
      return (
        <audio
          className={styles.audio}
          src={loaded.url}
          controls
          preload="metadata"
          aria-label={file.fileName}
          onError={() => fail('Trình duyệt không phát được tệp âm thanh này. Hãy tải về để nghe.')}
        />
      );
  }
}

/**
 * Trạng thái mở khung xem trước cho một danh sách tệp. Gọi `openPreview(danhSách, idTệp)` rồi dựng `preview` ở bất kỳ
 * đâu trong cây (khung tự vẽ ra ngoài bằng portal).
 */
export function useFilePreview(
  resolveTicket: ResolvePreviewTicket,
  onDownload?: (file: PreviewFile) => void | Promise<void>,
  options?: UseFilePreviewOptions,
): {
  readonly preview: ReactNode;
  readonly openPreview: (files: readonly PreviewFile[], fileId: string) => void;
} {
  const [state, setState] = useState<{ files: readonly PreviewFile[]; index: number }>();
  const openPreview = useCallback((files: readonly PreviewFile[], fileId: string) => {
    const index = files.findIndex((candidate) => candidate.id === fileId);
    if (index >= 0) setState({ files, index });
  }, []);
  const close = useCallback(() => setState(undefined), []);
  const change = useCallback((index: number) => setState((current) => current && { ...current, index }), []);
  return {
    openPreview,
    preview: state ? (
      <FilePreviewDialog
        files={state.files}
        index={state.index}
        onIndexChange={change}
        onClose={close}
        resolveTicket={resolveTicket}
        onDownload={onDownload}
        convertOffice={options?.convertOffice}
        actions={options?.actions}
      />
    ) : null,
  };
}
