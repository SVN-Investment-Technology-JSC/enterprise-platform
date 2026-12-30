'use client';

import { isChatVideoType, type ChatAttachmentView, type ChatReplyAttachment } from '@enterprise-platform/contracts-chat';
import { Popconfirm, downloadFromUrl, extensionOf, isOfficeConvertible, logToHost, previewKindOf, useFilePreview, type PreviewAction, type PreviewFile } from '@enterprise-platform/shared-ui';
import { useContextMenuSection } from '@enterprise-platform/shared-ui/context-menu';
import { Download, FileArchive, FileSpreadsheet, FileText, File as FileIcon, Forward, ImageUp, LoaderCircle, MessageSquareText, Minus, Play, Plus, Reply, X } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { chatApi } from './chat-api';
import { formatBytes, type NameOf } from './chat-model';
import { GALLERY_PREFETCH, useConversationGallery, type GalleryImage, type ImageGallery } from './image-gallery';
import { GalleryInfo, GalleryNav, GalleryThumbs, useSwipeNav } from './image-gallery-ui';
import styles from './chat.module.scss';
import { useInView } from './use-in-view';

interface CachedUrl {
  readonly url: string;
  readonly expiresAt: number;
}

/** URL ký sẵn của tệp có hạn ngắn: nhớ trong trang tới gần lúc hết hạn để cuộn qua lại không xin lại mỗi lần. */
const urls = new Map<string, CachedUrl>();
const inFlight = new Map<string, Promise<string>>();
/** Bản PDF xem trước của tệp Office đời cũ: cùng cách nhớ, kèm tên `.pdf`. Lỗi không được nhớ (thử lại ở lần bấm sau). */
const pdfUrls = new Map<string, CachedUrl & { readonly fileName: string }>();
const pdfInFlight = new Map<string, Promise<{ url: string; fileName: string }>>();

/**
 * Bản PDF xem trước của tệp Office đời cũ. Máy chủ chuyển ở lần đầu (có thể mất vài giây) rồi lưu lại; hàm này ném lỗi tiếng Việt của
 * máy chủ khi chưa bật chuyển đổi hoặc chuyển không được.
 */
export function attachmentPdfPreview(id: string): Promise<{ url: string; fileName: string }> {
  const cached = pdfUrls.get(id);
  if (cached && cached.expiresAt - 30_000 > Date.now()) return Promise.resolve({ url: cached.url, fileName: cached.fileName });
  const pending = pdfInFlight.get(id);
  if (pending) return pending;
  const request = chatApi
    .attachmentPreview(id)
    .then((result) => {
      pdfUrls.set(id, { url: result.url, fileName: result.fileName, expiresAt: Date.parse(result.expiresAt) });
      return { url: result.url, fileName: result.fileName };
    })
    .finally(() => pdfInFlight.delete(id));
  pdfInFlight.set(id, request);
  return request;
}

/** Bỏ URL đã nhớ của một tệp (ví dụ ảnh không tải được dù chưa tới hạn): lần xin sau lấy URL mới. */
export function forgetAttachmentUrl(id: string): void {
  urls.delete(id);
}

export function attachmentUrl(id: string, download = false): Promise<string> {
  const key = download ? `${id}:download` : id;
  const cached = urls.get(key);
  if (cached && cached.expiresAt - 30_000 > Date.now()) return Promise.resolve(cached.url);
  const pending = inFlight.get(key);
  if (pending) return pending;
  const request = chatApi
    .attachmentUrl(id, download)
    .then((result) => {
      urls.set(key, { url: result.url, expiresAt: Date.parse(result.expiresAt) });
      return result.url;
    })
    .finally(() => inFlight.delete(key));
  inFlight.set(key, request);
  return request;
}

/** URL ký sẵn của một tệp; `enabled = false` thì chưa xin (ví dụ ô ảnh chưa cuộn tới). */
export function useAttachmentUrl(id: string, enabled = true): string | undefined {
  const [url, setUrl] = useState<string | undefined>(() => urls.get(id)?.url);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void attachmentUrl(id)
      .then((value) => active && setUrl(value))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [enabled, id]);
  return url;
}

export { useInView };

/** Khung ảnh ĐƠN lớn nhất trong tin (px): ảnh hiện trọn, theo đúng tỉ lệ thật, không cắt (như Zalo). */
export const SINGLE_IMAGE_MAX_WIDTH = 320;
export const SINGLE_IMAGE_MAX_HEIGHT = 420;
/** Tỉ lệ rộng/cao của ảnh đã tải (theo id tệp), để vẽ lại luồng tin không bị nhảy khung. */
const imageRatios = new Map<string, number>();

/** Kích thước khung cho ảnh đơn theo tỉ lệ thật: vừa trong {@link SINGLE_IMAGE_MAX_WIDTH} x {@link SINGLE_IMAGE_MAX_HEIGHT}. */
export function singleImageBox(ratio: number): { readonly width: number; readonly aspectRatio: string } {
  const safe = Number.isFinite(ratio) && ratio > 0 ? Math.min(Math.max(ratio, 0.2), 5) : 4 / 3;
  const width = Math.round(Math.min(SINGLE_IMAGE_MAX_WIDTH, SINGLE_IMAGE_MAX_HEIGHT * safe));
  return { width, aspectRatio: `${safe}` };
}

/**
 * Ảnh đơn hiện TRỌN (không cắt) theo tỉ lệ thật; nhiều ảnh thì xếp lưới ô vuông vức như cũ. Tỉ lệ đo khi ảnh tải xong và nhớ theo id tệp.
 * Dùng chung cho chat và trao đổi công việc.
 */
export function useFittedImage(id: string, single: boolean) {
  const [ratio, setRatio] = useState<number | undefined>(() => imageRatios.get(id));
  const onLoad = (event: SyntheticEvent<HTMLImageElement>) => {
    const { naturalWidth, naturalHeight } = event.currentTarget;
    if (!naturalWidth || !naturalHeight) return;
    const next = naturalWidth / naturalHeight;
    imageRatios.set(id, next);
    setRatio(next);
  };
  if (!single) return { className: styles.imageThumb, style: undefined, onLoad: undefined };
  return { className: `${styles.imageThumb} ${styles.imageThumbFull}`, style: singleImageBox(ratio ?? 4 / 3), onLoad };
}

/**
 * Nút "Trả lời ảnh này" nổi ở góc một ảnh trong album, hiện khi rê chuột lên ảnh (như Zalo). Đặt cạnh (không lồng trong) nút ảnh; bấm
 * không mở màn xem ảnh, bấm đúp không thả tim.
 */
export function ImageReplyButton({ onReply }: { onReply: () => void }) {
  return (
    <button
      type="button"
      className={styles.imageReply}
      aria-label="Trả lời ảnh này"
      title="Trả lời ảnh này"
      onClick={(event) => {
        event.stopPropagation();
        onReply();
      }}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <Reply aria-hidden="true" />
    </button>
  );
}

function ImageThumb({
  attachment,
  onOpen,
  single,
  onReply,
}: {
  attachment: ChatAttachmentView;
  onOpen: (url: string) => void;
  single: boolean;
  /** Ảnh trong album: có nút "Trả lời ảnh này" khi rê chuột. */
  onReply?: () => void;
}) {
  const [ref, inView] = useInView<HTMLButtonElement>();
  const url = useAttachmentUrl(attachment.id, inView);
  const fit = useFittedImage(attachment.id, single);
  const thumb = (
    <button
      ref={ref}
      type="button"
      className={fit.className}
      style={fit.style}
      data-attachment-id={attachment.id}
      onClick={() => url && onOpen(url)}
      aria-label={`Xem ảnh ${attachment.fileName}`}
    >
      {url ? <img src={url} alt={attachment.fileName} data-file-name={attachment.fileName} loading="lazy" onLoad={fit.onLoad} /> : null}
    </button>
  );
  if (!onReply) return thumb;
  return (
    <div className={styles.imageCell}>
      {thumb}
      <ImageReplyButton onReply={onReply} />
    </div>
  );
}

/** URL ảnh thu nhỏ trong trích dẫn của chat nội bộ: đúng đường xem ảnh trong hội thoại (máy chủ kiểm người xem ở trong cuộc). */
export const chatReplyThumbUrl = (attachment: Pick<ChatReplyAttachment, 'id'>): Promise<string> => attachmentUrl(attachment.id);

/**
 * Ảnh/tệp được trả lời thu nhỏ (vuông, bo góc) trong trích dẫn của tin và khung "Đang trả lời": ảnh xin URL qua `resolveUrl` khi cuộn tới
 * (mặc định tệp chat nội bộ), tệp không phải ảnh là biểu tượng theo loại. Chỉ để nhìn: chữ bên cạnh ("Ảnh 2/5", tên tệp) mang nghĩa.
 */
export function ReplyThumb({
  attachment,
  resolveUrl = chatReplyThumbUrl,
}: {
  attachment: ChatReplyAttachment;
  resolveUrl?: (attachment: ChatReplyAttachment) => Promise<string>;
}) {
  const [ref, inView] = useInView<HTMLSpanElement>();
  const [loaded, setLoaded] = useState<{ readonly id: string; readonly url: string } | null>(null);
  // Hàm lấy URL do nơi dùng truyền có thể đổi mỗi lần vẽ: giữ bản mới nhất, chỉ xin lại khi đổi ảnh.
  const latest = useRef({ attachment, resolveUrl });
  latest.current = { attachment, resolveUrl };
  const { id, isImage } = attachment;
  useEffect(() => {
    if (!isImage || !inView) return undefined;
    let live = true;
    latest.current.resolveUrl(latest.current.attachment).then(
      (url) => {
        if (live) setLoaded({ id, url });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [id, isImage, inView]);
  const url = loaded?.id === id ? loaded.url : undefined;
  if (!isImage) {
    const Icon = fileIcon(attachment.contentType);
    return (
      <span ref={ref} className={`${styles.replyThumb} ${styles.replyThumbFile}`} data-reply-attachment-id={id} aria-hidden="true">
        <Icon />
      </span>
    );
  }
  return (
    <span ref={ref} className={styles.replyThumb} data-reply-attachment-id={id} aria-hidden="true">
      {url ? <img src={url} alt="" draggable={false} /> : null}
    </span>
  );
}

/**
 * Ô video trong tin (như Zalo): khung đen có nút phát, khung hình đầu nạp khi cuộn tới (`preload="metadata"`, không tự phát, không tiếng).
 * Bấm thì mở khung xem trước (trình phát của trình duyệt).
 */
function VideoThumb({ attachment, onOpen }: { attachment: ChatAttachmentView; onOpen: () => void }) {
  const [ref, inView] = useInView<HTMLButtonElement>();
  const url = useAttachmentUrl(attachment.id, inView);
  return (
    <button
      ref={ref}
      type="button"
      className={styles.videoThumb}
      data-attachment-id={attachment.id}
      onClick={onOpen}
      title={attachment.fileName}
      aria-label={`Phát video ${attachment.fileName}`}
    >
      {url ? <video src={`${url}#t=0.1`} preload="metadata" muted playsInline tabIndex={-1} aria-hidden="true" /> : null}
      <span className={styles.videoPlay} aria-hidden="true">
        <Play />
      </span>
      <span className={styles.videoSize}>{formatBytes(attachment.sizeBytes)}</span>
    </button>
  );
}

export function fileIcon(contentType: string) {
  if (contentType.includes('sheet') || contentType.includes('excel') || contentType === 'text/csv') return FileSpreadsheet;
  if (contentType.includes('zip') || contentType.includes('rar') || contentType.includes('7z')) return FileArchive;
  if (contentType.includes('pdf') || contentType.includes('word') || contentType.startsWith('text/')) return FileText;
  return FileIcon;
}

const toPreviewFile = (attachment: ChatAttachmentView): PreviewFile => ({
  id: attachment.id,
  fileName: attachment.fileName,
  contentType: attachment.contentType,
  sizeBytes: attachment.sizeBytes,
});

/**
 * "Xem tin nhắn gốc" (như Zalo) từ màn xem ảnh, khung xem tệp và Kho lưu trữ: nơi dùng đóng khung đang xem rồi cuộn tới (tải lùi nếu cần) và làm nháy
 * đúng tin chứa ảnh/tệp. Tin đã thu hồi/tự xoá không có mục này (máy chủ không trả tệp của tin đó; thư viện ảnh của dải tin bỏ tin đó).
 */
export type ShowOriginalMessage = (messageId: string, attachmentId?: string) => void;
export const SHOW_ORIGINAL_LABEL = 'Xem tin nhắn gốc';

/** Mục "Xem tin nhắn gốc" cho menu chuột phải (Kho lưu trữ, màn xem ảnh). */
export function showOriginalMenuItem(onShow: () => void) {
  return { id: 'chat-show-original', label: SHOW_ORIGINAL_LABEL, icon: <MessageSquareText size={14} aria-hidden />, onSelect: onShow };
}

/** Nút "Xem tin nhắn gốc" của khung xem tệp (có cả trong menu chuột phải): chỉ hiện với tệp biết tin chứa nó (`messageId`, xem {@link useChatFilePreview}). */
export function showOriginalPreviewAction(onShow: ShowOriginalMessage): PreviewAction {
  return {
    key: 'show-original',
    label: SHOW_ORIGINAL_LABEL,
    icon: <MessageSquareText size={14} aria-hidden />,
    closes: true,
    contextMenu: true,
    visible: (file) => typeof file['messageId'] === 'string' && file['messageId'] !== '',
    onSelect: (file) => onShow(file['messageId'] as string, file.id),
  };
}

/**
 * Bản xem trước tươi của tệp chat: ảnh, PDF, video, âm thanh mở inline; Word, Excel, văn bản được tải về trình duyệt để dựng; Word/Excel/
 * PowerPoint đời cũ (.doc, .xls, .ppt...) xem qua bản PDF do máy chủ chuyển.
 */
const resolveChatPreview = async (file: PreviewFile) => {
  if (isOfficeConvertible(file.fileName)) {
    const pdf = await attachmentPdfPreview(file.id);
    return { downloadUrl: pdf.url, fileName: pdf.fileName, contentType: 'application/pdf' };
  }
  return { downloadUrl: await attachmentUrl(file.id), fileName: file.fileName, contentType: file.contentType };
};

/** Nút "Tải về" trong khung xem trước: xin URL buộc tải xuống rồi lưu thẳng về máy. */
const downloadChatFile = async (file: PreviewFile) => {
  downloadFromUrl(await attachmentUrl(file.id, true), file.fileName);
};

/** "Tải xuống" ở menu chuột phải của tin: cùng đường với nút "Tải về" trong khung xem (URL ký buộc tải, tên gốc; ở trợ lý là hộp Lưu của Windows). */
export const downloadChatAttachment = (attachment: ChatAttachmentView): Promise<void> => downloadChatFile(toPreviewFile(attachment));

/** Tệp nén: không có gì để xem, bấm là tải thẳng về máy. */
const ARCHIVE_EXTENSIONS = new Set(['zip', 'rar', '7z']);

/** Bấm vào tệp có mở khung xem trước không: mọi tệp trừ tệp nén (khung tự báo loại chưa xem được, kèm nút Tải về). */
export function opensPreview(attachment: Pick<ChatAttachmentView, 'fileName' | 'contentType'>): boolean {
  if (previewKindOf(attachment.fileName, attachment.contentType, { convertOffice: true })) return true;
  return !ARCHIVE_EXTENSIONS.has(extensionOf(attachment.fileName)) && !/zip|rar|7z/i.test(attachment.contentType);
}

/**
 * Bấm vào tệp trong chat: mở khung xem trước ngay trong trang, có nút Tải về. Loại xem được (PDF, Word, Excel, CSV, văn bản, ảnh, video,
 * âm thanh, và Word/Excel/PowerPoint đời cũ qua bản PDF máy chủ chuyển) hiện nội dung; loại chưa xem được hoặc máy chủ chưa bật/chuyển
 * lỗi hiện lời giải thích + nút Tải về chứ KHÔNG tự tải xuống (trong trợ lý máy tính, tự tải xuống là bật hộp Lưu ngay khi bấm). Riêng tệp nén (zip, rar, 7z) tải thẳng về máy. `siblings` là các tệp
 * cùng tin để bấm mũi tên chuyển tệp.
 */
export function useChatFilePreview(
  actions?: readonly PreviewAction[],
  source?: ChatFileSource,
): {
  readonly preview: ReactNode;
  /** `messageOf`: tin chứa từng tệp (bật "Xem tin nhắn gốc" khi `actions` có {@link showOriginalPreviewAction}). */
  readonly open: (attachment: ChatAttachmentView, siblings?: readonly ChatAttachmentView[], messageOf?: (attachmentId: string) => string | undefined) => void;
} {
  const resolve = source?.resolveUrl;
  const download = source?.download;
  const resolveTicket = useMemo(
    () =>
      resolve
        ? async (file: PreviewFile) => ({ downloadUrl: await resolve(file), fileName: file.fileName, contentType: file.contentType })
        : resolveChatPreview,
    [resolve],
  );
  const downloadFile = download ?? downloadChatFile;
  const { preview, openPreview } = useFilePreview(resolveTicket, downloadFile, { convertOffice: !resolve, ...(actions ? { actions } : {}) });
  const open = useCallback(
    (attachment: ChatAttachmentView, siblings: readonly ChatAttachmentView[] = [attachment], messageOf?: (attachmentId: string) => string | undefined) => {
      if (!opensPreview(attachment)) {
        logToHost('info', `Bấm tệp nén .${extensionOf(attachment.fileName) || '?'} trong chat: tải thẳng về máy`);
        void Promise.resolve(downloadFile(toPreviewFile(attachment))).catch(() => undefined);
        return;
      }
      const list = siblings.filter((item) => item.id === attachment.id || opensPreview(item));
      openPreview(
        list.map((item) => {
          const messageId = messageOf?.(item.id);
          return messageId ? { ...toPreviewFile(item), messageId } : toPreviewFile(item);
        }),
        attachment.id,
      );
    },
    [downloadFile, openPreview],
  );
  return { preview, open };
}

/**
 * Nguồn tệp ngoài chat nội bộ cho {@link useChatFilePreview} (ERP Connect: tệp của hội thoại khách). `resolveUrl` cấp URL ký tươi theo quyền của nơi dùng;
 * không có bản PDF do máy chủ chuyển cho Word/Excel đời cũ (khung xem báo loại chưa xem được, kèm Tải về).
 */
export interface ChatFileSource {
  readonly resolveUrl: (file: PreviewFile) => Promise<string>;
  readonly download: (file: PreviewFile) => Promise<void>;
}

/** Bấm vào tệp: PDF, video, âm thanh mở xem ngay trong tab mới (xem trước), mọi tệp khác tải thẳng về máy. */
export async function openFile(attachment: ChatAttachmentView): Promise<void> {
  const preview = attachment.contentType === 'application/pdf' || /^(video|audio)\//.test(attachment.contentType);
  const url = await attachmentUrl(attachment.id, !preview);
  if (preview) window.open(url, '_blank', 'noopener,noreferrer');
  else downloadFromUrl(url, attachment.fileName);
}

/**
 * Tin nhắn thoại / tệp âm thanh: nút "Nghe" (chưa tải gì); bấm mới xin link ký rồi phát ngay bằng trình phát của trình duyệt.
 * Không xin link sẵn cho mọi tin thoại trong dải tin (đỡ gọi máy chủ khi cuộn).
 */
export function AudioClip({ attachment }: { attachment: ChatAttachmentView }) {
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (url) return <audio className={styles.audioPlayer} controls autoPlay src={url} preload="none" aria-label={attachment.fileName} data-attachment-id={attachment.id} />;
  return (
    <button
      type="button"
      className={styles.audioChip}
      data-attachment-id={attachment.id}
      disabled={busy}
      aria-label={`Nghe ${attachment.fileName}`}
      onClick={() => {
        setBusy(true);
        setFailed(false);
        void attachmentUrl(attachment.id)
          .then(setUrl)
          .catch(() => setFailed(true))
          .finally(() => setBusy(false));
      }}
    >
      {busy ? <LoaderCircle className={styles.spin} aria-hidden="true" /> : <Play aria-hidden="true" />}
      <span>{failed ? 'Không tải được, bấm để thử lại' : 'Tin nhắn thoại'}</span>
    </button>
  );
}

/** Đặt một ảnh đã gửi làm ảnh nhóm; lỗi thì ném ra (nơi gọi đã báo lỗi) để hộp xem ảnh không tự đóng. */
export type SetGroupAvatar = (attachment: ChatAttachmentView) => Promise<void>;

const MIN_ZOOM = 1;
const MAX_ZOOM = 8;
const ZOOM_STEP = 1.25;

interface ImageView {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
}

const FIT_VIEW: ImageView = { scale: 1, x: 0, y: 0 };

/** Phóng to quanh một điểm (toạ độ so với tâm khung): điểm đó đứng yên trên màn hình. Về 1x thì ảnh về giữa. */
export function zoomAround(view: ImageView, nextScale: number, anchorX: number, anchorY: number): ImageView {
  const scale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, nextScale));
  if (scale <= MIN_ZOOM) return FIT_VIEW;
  const ratio = scale / view.scale;
  return { scale, x: anchorX - (anchorX - view.x) * ratio, y: anchorY - (anchorY - view.y) * ratio };
}

/**
 * Zoom ảnh trong hộp xem ảnh: cuộn chuột/bấm +/− /phím +,−,0, bấm đúp (vừa khung ⇄ 2x…), kéo để di chuyển khi đã phóng to,
 * hai ngón tay để chụm/giãn. Bấm ra ngoài ảnh vẫn đóng như cũ.
 */
function useImageZoom(frame: RefObject<HTMLDivElement | null>) {
  const [view, setView] = useState<ImageView>(FIT_VIEW);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ distance: number; view: ImageView; moved: boolean } | null>(null);

  const centerOf = useCallback(() => {
    const box = frame.current?.getBoundingClientRect();
    return box ? { x: box.left + box.width / 2, y: box.top + box.height / 2 } : { x: 0, y: 0 };
  }, [frame]);

  const zoomTo = useCallback(
    (factor: number, clientX?: number, clientY?: number) => {
      const center = centerOf();
      const ax = (clientX ?? center.x) - center.x;
      const ay = (clientY ?? center.y) - center.y;
      setView((current) => zoomAround(current, current.scale * factor, ax, ay));
    },
    [centerOf],
  );

  useEffect(() => {
    const node = frame.current;
    if (!node) return undefined;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      zoomTo(Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.002)), event.clientX, event.clientY);
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [frame, zoomTo]);

  const reset = useCallback(() => setView(FIT_VIEW), []);

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    event.currentTarget.setPointerCapture?.(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const points = [...pointers.current.values()];
    gesture.current = {
      distance: points.length === 2 ? Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y) : 0,
      view,
      moved: false,
    };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const last = pointers.current.get(event.pointerId);
    if (!last) return;
    const start = gesture.current;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 2 && start && start.distance > 0) {
      const [a, b] = [...pointers.current.values()];
      const center = centerOf();
      const mx = (a.x + b.x) / 2 - center.x;
      const my = (a.y + b.y) / 2 - center.y;
      setView(zoomAround(start.view, start.view.scale * (Math.hypot(a.x - b.x, a.y - b.y) / start.distance), mx, my));
      start.moved = true;
    } else if (pointers.current.size === 1) {
      const dx = event.clientX - last.x;
      const dy = event.clientY - last.y;
      if (dx === 0 && dy === 0) return;
      if (start) start.moved = true;
      setView((current) => (current.scale > MIN_ZOOM ? { ...current, x: current.x + dx, y: current.y + dy } : current));
    }
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    pointers.current.delete(event.pointerId);
    if (pointers.current.size === 0) gesture.current = null;
  };
  const onDoubleClick = (event: ReactMouseEvent<HTMLElement>) => {
    const center = centerOf();
    setView((current) =>
      current.scale > MIN_ZOOM ? FIT_VIEW : zoomAround(current, 2.5, event.clientX - center.x, event.clientY - center.y),
    );
  };

  return {
    view,
    zoomIn: () => zoomTo(ZOOM_STEP),
    zoomOut: () => zoomTo(1 / ZOOM_STEP),
    reset,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp, onDoubleClick },
  };
}

/**
 * Xem ảnh lớn (phủ cả màn hình). Ảnh trong nhóm có thêm "Đặt làm ảnh nhóm" (hỏi lại trước khi đặt); đặt xong thì đóng.
 *
 * Có `gallery` (các ảnh của cuộc trò chuyện, cũ đến mới) thì có thêm: nút Ảnh trước/Ảnh sau, phím ←/→, vuốt ngang trên màn cảm ứng,
 * "3 / 12", người gửi + giờ gửi, dải ảnh thu nhỏ. Đổi ảnh thì về vừa khung; ảnh kề được nạp trước. Mọi nút (tải về, đặt ảnh nhóm...)
 * áp cho ảnh đang xem; "Trả lời"/"Chuyển tiếp" chỉ hiện với ảnh của chính tin đã mở màn xem. "Trả lời" trả lời ĐÚNG ảnh đang xem.
 */
export function ImageLightbox({
  url,
  attachment,
  onClose,
  onSetGroupAvatar,
  onReply,
  onForward,
  gallery,
  download,
  messageId,
  onShowMessage,
}: {
  url: string;
  attachment: ChatAttachmentView;
  onClose: () => void;
  /** Tin chứa ảnh khi không có `gallery` (có `gallery` thì lấy theo ảnh đang xem). */
  messageId?: string;
  /** "Xem tin nhắn gốc" của ảnh đang xem (nút trên thanh và menu chuột phải); bấm xong đóng màn xem. */
  onShowMessage?: ShowOriginalMessage;
  /** Tải ảnh về khi ảnh không thuộc chat nội bộ (vd khách hàng ERP Connect); mặc định tải qua API tệp chat nội bộ. */
  download?: (attachment: ChatAttachmentView) => Promise<void>;
  onSetGroupAvatar?: SetGroupAvatar;
  /** Trả lời ĐÚNG ảnh đang xem (ảnh của tin đã mở màn xem) ngay trong màn xem ảnh (như Zalo); bấm xong đóng màn xem. */
  onReply?: (attachment: ChatAttachmentView) => void;
  /** Chuyển tiếp TIN chứa ảnh; bấm xong đóng màn xem. */
  onForward?: () => void;
  gallery?: ImageGallery;
}) {
  const frame = useRef<HTMLDivElement | null>(null);
  const zoom = useImageZoom(frame);
  const { zoomIn, zoomOut, reset } = zoom;
  const [currentId, setCurrentId] = useState(attachment.id);
  const [urlById, setUrlById] = useState<Readonly<Record<string, string>>>({ [attachment.id]: url });
  const requested = useRef(new Set<string>([attachment.id]));
  /** Ảnh đã lỗi tải một lần: xin lại URL MỚI (đúng một lần). */
  const retried = useRef(new Set<string>());
  const items = gallery?.items;
  const found = items ? items.findIndex((item) => item.attachment.id === currentId) : -1;
  const index = found;
  const entry = items && found >= 0 ? items[found] : undefined;
  const current = entry?.attachment ?? attachment;
  const total = items?.length ?? 0;

  const go = useCallback(
    (delta: -1 | 1) => {
      const next = items?.[index + delta];
      if (next) setCurrentId(next.attachment.id);
    },
    [index, items],
  );
  const swipe = useSwipeNav(zoom.view.scale <= MIN_ZOOM, () => go(-1), () => go(1));

  // Đổi ảnh: về vừa khung (không giữ phóng to/vị trí của ảnh trước).
  useEffect(() => {
    reset();
  }, [currentId, reset]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      } else if (!event.ctrlKey && !event.metaKey && !event.altKey) {
        if (event.key === '+' || event.key === '=') zoomIn();
        else if (event.key === '-' || event.key === '_') zoomOut();
        else if (event.key === '0') reset();
        else if (gallery && event.key === 'ArrowLeft') {
          event.preventDefault();
          go(-1);
        } else if (gallery && event.key === 'ArrowRight') {
          event.preventDefault();
          go(1);
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose, zoomIn, zoomOut, reset, go, gallery]);

  const resolveUrl = gallery?.resolveUrl;
  const loadOlder = gallery?.loadOlder;
  const loadNewer = gallery?.loadNewer;
  const hasOlder = Boolean(gallery?.hasOlder);
  const hasNewer = Boolean(gallery?.hasNewer);
  const loadingOlder = Boolean(gallery?.loadingOlder);
  const loadingNewer = Boolean(gallery?.loadingNewer);

  // URL của ảnh đang xem và 2 ảnh mỗi phía: xin trước, nạp sẵn vào bộ nhớ đệm của trình duyệt cho chuyển mượt.
  useEffect(() => {
    if (!items || !resolveUrl || index < 0) return;
    for (let at = Math.max(0, index - 2); at <= Math.min(items.length - 1, index + 2); at += 1) {
      const target = items[at].attachment;
      if (requested.current.has(target.id)) continue;
      requested.current.add(target.id);
      resolveUrl(target, retried.current.has(target.id))
        .then((value) => {
          setUrlById((map) => (map[target.id] ? map : { ...map, [target.id]: value }));
          if (typeof Image !== 'undefined') new Image().src = value;
        })
        .catch(() => requested.current.delete(target.id));
    }
  }, [index, items, resolveUrl, urlById]);

  // Gần đầu/cuối danh sách đã có thì nạp thêm (lặp lại khi một lượt nạp xong mà vẫn còn gần biên, ví dụ trang toàn video).
  useEffect(() => {
    if (index < 0 || total === 0) return;
    if (index <= GALLERY_PREFETCH && hasOlder && !loadingOlder) loadOlder?.();
    if (total - 1 - index <= GALLERY_PREFETCH && hasNewer && !loadingNewer) loadNewer?.();
  }, [index, total, hasOlder, hasNewer, loadingOlder, loadingNewer, loadOlder, loadNewer]);

  const currentUrl = urlById[current.id];
  // URL ký sẵn có hạn: ảnh lỗi tải thì xin lại đúng một lần.
  const onImageError = () => {
    if (!gallery || retried.current.has(current.id)) return;
    retried.current.add(current.id);
    requested.current.delete(current.id);
    setUrlById((map) => {
      const { [current.id]: _dropped, ...rest } = map;
      return rest;
    });
  };

  const setAvatar = async () => {
    if (!onSetGroupAvatar) return;
    try {
      await onSetGroupAvatar(current);
      onClose();
    } catch {
      // Nơi gọi đã báo lỗi; giữ hộp xem ảnh để người dùng thử lại.
    }
  };
  const ownsMessage = !gallery?.originMessageId || entry?.messageId === gallery.originMessageId;
  // Có thư viện: tin của ảnh đang xem (ảnh của tin đã thu hồi/tự xoá rời thư viện nên không còn mục này).
  const originalId = gallery ? entry?.messageId : messageId;
  const showOriginal = onShowMessage && originalId
    ? () => {
        onClose();
        onShowMessage(originalId, current.id);
      }
    : undefined;
  const contextMenu = useContextMenuSection('Thao tác với ảnh');
  // Gắn thẳng vào body: lớp phủ có backdrop-filter hay transform sẽ giam phần tử `position: fixed` trong nó.
  const view = (
    <div
      ref={frame}
      className={gallery && total > 1 ? `${styles.lightbox} ${styles.lightboxGallery}` : styles.lightbox}
      role="dialog"
      aria-label="Xem ảnh"
      onClick={onClose}
      onContextMenu={showOriginal ? (event) => contextMenu.onContextMenu(event, () => ({ id: 'chat-image', items: [showOriginalMenuItem(showOriginal)] })) : undefined}
      {...swipe}
    >
      <div className={styles.lightboxBar} onClick={(event) => event.stopPropagation()}>
        <div className={styles.lightboxZoom} role="group" aria-label="Thu phóng ảnh">
          <button type="button" className={styles.lightboxZoomButton} aria-label="Thu nhỏ" onClick={zoomOut} disabled={zoom.view.scale <= MIN_ZOOM}>
            <Minus aria-hidden="true" />
          </button>
          <button type="button" className={styles.lightboxZoomValue} aria-label="Về vừa khung" onClick={reset} title="Về vừa khung (phím 0)">
            {Math.round(zoom.view.scale * 100)}%
          </button>
          <button type="button" className={styles.lightboxZoomButton} aria-label="Phóng to" onClick={zoomIn} disabled={zoom.view.scale >= MAX_ZOOM}>
            <Plus aria-hidden="true" />
          </button>
        </div>
        {onSetGroupAvatar && current.isImage ? (
          <Popconfirm
            title="Đặt ảnh này làm ảnh nhóm?"
            description="Mọi thành viên trong nhóm sẽ thấy ảnh nhóm mới."
            okText="Đặt ảnh nhóm"
            okType="primary"
            placement="bottom-end"
            onConfirm={setAvatar}
          >
            <button type="button" className={styles.lightboxAction} aria-label="Đặt làm ảnh nhóm">
              <ImageUp aria-hidden="true" /> <span className={styles.lightboxActionLabel}>Đặt làm ảnh nhóm</span>
            </button>
          </Popconfirm>
        ) : null}
        {onReply && ownsMessage ? (
          <button
            type="button"
            className={styles.lightboxAction}
            aria-label="Trả lời"
            title="Trả lời ảnh này"
            onClick={() => {
              onClose();
              onReply(current);
            }}
          >
            <Reply aria-hidden="true" /> <span className={styles.lightboxActionLabel}>Trả lời</span>
          </button>
        ) : null}
        {showOriginal ? (
          <button type="button" className={styles.lightboxAction} aria-label={SHOW_ORIGINAL_LABEL} title={SHOW_ORIGINAL_LABEL} onClick={showOriginal}>
            <MessageSquareText aria-hidden="true" /> <span className={styles.lightboxActionLabel}>{SHOW_ORIGINAL_LABEL}</span>
          </button>
        ) : null}
        {onForward && ownsMessage ? (
          <button
            type="button"
            className={styles.lightboxAction}
            aria-label="Chuyển tiếp"
            onClick={() => {
              onClose();
              onForward();
            }}
          >
            <Forward aria-hidden="true" /> <span className={styles.lightboxActionLabel}>Chuyển tiếp</span>
          </button>
        ) : null}
        <button type="button" className={styles.lightboxAction} aria-label="Tải về" onClick={() => void (gallery?.download ?? download ?? downloadChatAttachment)(current).catch(() => undefined)}>
          <Download aria-hidden="true" /> <span className={styles.lightboxActionLabel}>Tải về</span>
        </button>
        <button type="button" className={`${styles.iconButton} ${styles.lightboxClose}`} aria-label="Đóng" onClick={onClose}>
          <X aria-hidden="true" />
        </button>
      </div>
      {gallery && index >= 0 ? <GalleryInfo gallery={gallery} index={index} /> : null}
      {gallery && index >= 0 ? <GalleryNav gallery={gallery} index={index} onGo={go} /> : null}
      {currentUrl ? (
        <img
          key={current.id}
          src={currentUrl}
          alt={current.fileName}
          data-file-name={current.fileName}
          draggable={false}
          className={zoom.view.scale > MIN_ZOOM ? styles.lightboxImageZoomed : undefined}
          style={{ transform: `translate(${zoom.view.x}px, ${zoom.view.y}px) scale(${zoom.view.scale})` }}
          onClick={(event) => event.stopPropagation()}
          onError={onImageError}
          {...zoom.handlers}
        />
      ) : (
        <LoaderCircle aria-hidden="true" className={`${styles.spin} ${styles.lightboxSpinner}`} />
      )}
      {gallery && index >= 0 ? (
        <GalleryThumbs gallery={gallery} index={index} urls={urlById} onPick={(image) => setCurrentId(image.attachment.id)} />
      ) : null}
      {contextMenu.element}
    </div>
  );
  return typeof document === 'undefined' ? view : createPortal(view, document.body);
}

/** Nguồn của màn xem ảnh trong một cuộc trò chuyện chat: ảnh vừa bấm (cùng ảnh khác của tin đó nếu biết) và cuộc chứa chúng. */
export interface ChatGalleryTarget {
  readonly conversationId: string;
  /** Ảnh đang mở và (nếu biết) ảnh cùng tin: mỗi ảnh có `key` = `<mã tin>:<chỉ số tệp trong tin>`. */
  readonly seed: readonly GalleryImage[];
  readonly nameOf?: NameOf;
}

const chatGalleryUrl = (attachment: ChatAttachmentView, fresh?: boolean): Promise<string> => {
  if (fresh) forgetAttachmentUrl(attachment.id);
  return attachmentUrl(attachment.id);
};

/** Màn xem ảnh của chat có điều hướng ảnh trước/sau trong cả cuộc trò chuyện (nạp thêm từ mục Ảnh/Video của hội thoại). */
export function ChatImageViewer({
  target,
  url,
  attachment,
  ...rest
}: {
  target: ChatGalleryTarget;
  url: string;
  attachment: ChatAttachmentView;
  onClose: () => void;
  onSetGroupAvatar?: SetGroupAvatar;
  onReply?: (attachment: ChatAttachmentView) => void;
  onForward?: () => void;
  onShowMessage?: ShowOriginalMessage;
}) {
  const gallery = useConversationGallery(target.conversationId, target.seed, chatGalleryUrl, target.nameOf);
  return <ImageLightbox url={url} attachment={attachment} gallery={{ ...gallery, download: downloadChatAttachment }} {...rest} />;
}

/** Ảnh hiện thành lưới xem nhanh (bấm để phóng to), tệp khác là thẻ có tên và dung lượng (bấm để mở/tải). */
export function MessageAttachments({
  attachments,
  onSetGroupAvatar,
  onReply,
  onForward,
  onShowMessage,
  source,
}: {
  attachments: readonly ChatAttachmentView[];
  /** "Xem tin nhắn gốc" ở màn xem ảnh (cả ảnh của tin khác khi duyệt trước/sau) và khung xem tệp; chỉ có khi có `source`. */
  onShowMessage?: ShowOriginalMessage;
  /** Chỉ truyền với ảnh trong nhóm: hiện "Đặt làm ảnh nhóm" khi xem ảnh lớn. */
  onSetGroupAvatar?: SetGroupAvatar;
  /**
   * Trả lời tin chứa ảnh/tệp: có `attachment` là trả lời ĐÚNG ảnh đó (nút "Trả lời ảnh này" trên từng ảnh của album, nút "Trả lời" của màn
   * xem ảnh); vắng là trả lời cả tin (khung xem tệp).
   */
  onReply?: (attachment?: ChatAttachmentView) => void;
  onForward?: () => void;
  /** Tin chứa ảnh: có thì màn xem ảnh cho duyệt các ảnh trước/sau của cả cuộc trò chuyện (tin đang gửi thì bỏ trống). */
  source?: {
    readonly conversationId: string;
    readonly messageId: string;
    readonly senderId: string;
    readonly createdAt: string;
    readonly nameOf?: NameOf;
  };
}) {
  const [preview, setPreview] = useState<{ url: string; attachment: ChatAttachmentView } | null>(null);
  const actions = useMemo<readonly PreviewAction[]>(
    () => [
      ...(onReply ? [{ key: 'reply', label: 'Trả lời', icon: <Reply size={14} aria-hidden />, onSelect: () => onReply(), closes: true }] : []),
      ...(onForward ? [{ key: 'forward', label: 'Chuyển tiếp', icon: <Forward size={14} aria-hidden />, onSelect: () => onForward(), closes: true }] : []),
      ...(onShowMessage ? [showOriginalPreviewAction(onShowMessage)] : []),
    ],
    [onReply, onForward, onShowMessage],
  );
  const { preview: filePreview, open: openFilePreview } = useChatFilePreview(actions);
  const sourceMessageId = source?.messageId;
  const images = attachments.filter((attachment) => attachment.isImage);
  const videos = attachments.filter((attachment) => !attachment.isImage && isChatVideoType(attachment.contentType));
  const audios = attachments.filter((attachment) => !attachment.isImage && attachment.contentType.toLowerCase().startsWith('audio/'));
  const files = attachments.filter((attachment) => !attachment.isImage && !isChatVideoType(attachment.contentType) && !audios.includes(attachment));
  if (attachments.length === 0) return null;
  return (
    <>
      {images.length > 0 ? (
        <div className={images.length === 1 ? `${styles.images} ${styles.imagesSingle}` : styles.images}>
          {images.map((attachment) => (
            <ImageThumb
              key={attachment.id}
              attachment={attachment}
              single={images.length === 1}
              onOpen={(url) => setPreview({ url, attachment })}
              {...(onReply && images.length > 1 ? { onReply: () => onReply(attachment) } : {})}
            />
          ))}
        </div>
      ) : null}
      {videos.length > 0 ? (
        <div className={styles.videos}>
          {videos.map((attachment) => (
            <VideoThumb key={attachment.id} attachment={attachment} onOpen={() => openFilePreview(attachment, videos)} />
          ))}
        </div>
      ) : null}
      {audios.length > 0 ? (
        <div className={styles.audios}>
          {audios.map((attachment) => (
            <AudioClip key={attachment.id} attachment={attachment} />
          ))}
        </div>
      ) : null}
      {files.length > 0 ? (
        <div className={styles.files}>
          {files.map((attachment) => {
            const Icon = fileIcon(attachment.contentType);
            return (
              <button
                key={attachment.id}
                type="button"
                className={styles.fileChip}
                data-attachment-id={attachment.id}
                onClick={() => openFilePreview(attachment, files, sourceMessageId ? () => sourceMessageId : undefined)}
                title={attachment.fileName}
                aria-label={`Mở ${attachment.fileName}`}
              >
                <span className={styles.fileIcon} aria-hidden="true">
                  <Icon />
                </span>
                <span className={styles.fileText}>
                  <span className={styles.fileName}>{attachment.fileName}</span>
                  <span className={styles.fileSize}>{formatBytes(attachment.sizeBytes)}</span>
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
      {preview ? (
        source ? (
          <ChatImageViewer
            target={{
              conversationId: source.conversationId,
              nameOf: source.nameOf,
              seed: attachments.flatMap((item, at) =>
                item.isImage
                  ? [{ key: `${source.messageId}:${at}`, attachment: item, messageId: source.messageId, senderId: source.senderId, createdAt: source.createdAt }]
                  : [],
              ),
            }}
            url={preview.url}
            attachment={preview.attachment}
            onClose={() => setPreview(null)}
            onSetGroupAvatar={onSetGroupAvatar}
            {...(onReply ? { onReply } : {})}
            {...(onForward ? { onForward } : {})}
            {...(onShowMessage ? { onShowMessage } : {})}
          />
        ) : (
          <ImageLightbox
            url={preview.url}
            attachment={preview.attachment}
            onClose={() => setPreview(null)}
            onSetGroupAvatar={onSetGroupAvatar}
            {...(onReply ? { onReply } : {})}
            {...(onForward ? { onForward } : {})}
          />
        )
      ) : null}
      {filePreview}
    </>
  );
}
