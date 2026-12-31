'use client';

import type { ChatAttachmentView } from '@enterprise-platform/contracts-chat';
import { downloadFromUrl, isOfficeConvertible, previewKindOf, useContextMenuSection, useFilePreview, type PreviewFile } from '@enterprise-platform/shared-ui';
import { Download, Eye } from 'lucide-react';
import { createContext, useContext, useEffect, useMemo, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { fileIcon, ImageLightbox, showOriginalMenuItem, showOriginalPreviewAction, useFittedImage, type ShowOriginalMessage } from './attachments';
import { formatBytes, type NameOf } from './chat-model';
import styles from './chat.module.scss';
import type { GalleryImage, ImageGallery } from './image-gallery';
import {
  UNKNOWN_WORK_ATTACHMENT,
  canPreviewInBrowser,
  forgetWorkAttachmentUrl,
  workAttachmentInfo,
  workAttachmentUrl,
  type WorkAttachmentInfo,
} from './work-chat-attachments';

/** Các tin đã tải của một luồng trao đổi công việc, để màn xem ảnh duyệt ảnh trước/sau trong luồng. */
export interface WorkGallerySource {
  /** Cũ đến mới; chỉ tin còn hiệu lực. */
  readonly messages: readonly { readonly id: string; readonly senderId: string; readonly createdAt: string; readonly documentIds: readonly string[] }[];
  /** Còn tin cũ hơn chưa tải. */
  readonly hasOlder: boolean;
  readonly loadingOlder: boolean;
  /** Tải thêm tin cũ; trả `false` khi lỗi (màn xem ảnh dừng ở phần đã có). */
  readonly loadOlder: () => Promise<boolean>;
  readonly nameOf: NameOf;
}

/** Luồng trao đổi công việc cung cấp; ngoài luồng (không có) thì màn xem ảnh chỉ xem một ảnh như cũ. */
export const WorkGalleryContext = createContext<WorkGallerySource | null>(null);

/** Thông tin các tài liệu đính kèm của một tin (cùng thứ tự); phần tử `undefined` là đang hỏi máy chủ. */
function useWorkAttachments(ids: readonly string[]): readonly (WorkAttachmentInfo | undefined)[] {
  const [infos, setInfos] = useState<ReadonlyMap<string, WorkAttachmentInfo>>(new Map());
  const key = ids.join('|');
  useEffect(() => {
    let active = true;
    for (const id of ids) {
      workAttachmentInfo(id)
        .then((value) => active && setInfos((current) => new Map(current).set(id, value)))
        .catch(
          () =>
            active &&
            setInfos((current) =>
              new Map(current).set(id, { id, fileName: UNKNOWN_WORK_ATTACHMENT, contentType: '', isImage: false, unavailable: true }),
            ),
        );
    }
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- chỉ chạy lại khi danh sách id đổi (so theo chuỗi `key`)
  }, [key]);
  return ids.map((id) => infos.get(id));
}

/** Loại tệp Office (Word, Excel, PowerPoint): trình duyệt không xem trực tiếp được, mở bản xem trước của trang Tài liệu. */
export function isOfficeDocument(contentType: string): boolean {
  return /msword|ms-excel|ms-powerpoint|officedocument/i.test(contentType);
}

/** Liên kết mở tài liệu trong trang Tài liệu của Workspace (có xem trước Word/Excel/PowerPoint), ở tab mới. */
export function workDocumentHref(id: string): string {
  return `/modules/workspace#documents/${encodeURIComponent(id)}`;
}

function useImageUrl(info: WorkAttachmentInfo | undefined): string | undefined {
  const [url, setUrl] = useState<string | undefined>();
  const id = info && info.isImage && !info.unavailable ? info.id : undefined;
  useEffect(() => {
    if (!id) return;
    let active = true;
    workAttachmentUrl(id, 'preview')
      .then((value) => active && setUrl(value))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [id]);
  return url;
}

const viewOf = (info: WorkAttachmentInfo): ChatAttachmentView => ({
  id: info.id,
  fileName: info.fileName,
  contentType: info.contentType,
  sizeBytes: info.sizeBytes ?? 0,
  isImage: info.isImage,
});

const previewFileOf = (info: WorkAttachmentInfo): PreviewFile => ({
  id: info.id,
  fileName: info.fileName,
  contentType: info.contentType,
  sizeBytes: info.sizeBytes ?? undefined,
});

/**
 * PDF, văn bản, ảnh có URL xem trước (inline); Word, Excel, CSV, video, âm thanh lấy URL tải về để trình duyệt dựng; Word/Excel/
 * PowerPoint đời cũ (.doc, .xls, .ppt...) xem qua bản PDF do máy chủ chuyển.
 */
const resolveWorkPreview = async (file: PreviewFile) => {
  if (isOfficeConvertible(file.fileName)) {
    return { downloadUrl: await workAttachmentUrl(file.id, 'pdf'), fileName: file.fileName, contentType: 'application/pdf' };
  }
  return {
    downloadUrl: await workAttachmentUrl(file.id, canPreviewInBrowser(file.contentType) ? 'preview' : 'download'),
    fileName: file.fileName,
    contentType: file.contentType,
  };
};

const downloadWorkFile = async (file: PreviewFile) => {
  downloadFromUrl(await workAttachmentUrl(file.id, 'download'), file.fileName);
};

async function downloadIn(info: WorkAttachmentInfo): Promise<void> {
  downloadFromUrl(await workAttachmentUrl(info.id, 'download'), info.fileName);
}

/**
 * "Tải xuống" ở menu chuột phải của tin công việc: cùng đường với nút "Tải về" của thẻ tệp (URL ký buộc tải, tên gốc của tài liệu).
 * Tên lấy từ thông tin tài liệu (tin chỉ giữ mã tài liệu); tài liệu đã xoá/mất quyền thì ném lỗi 404 để báo "không còn quyền xem".
 */
export async function downloadWorkAttachment(attachment: ChatAttachmentView): Promise<void> {
  const info = await workAttachmentInfo(attachment.id);
  if (info.unavailable) throw Object.assign(new Error('unavailable'), { status: 404 });
  await downloadIn(info);
}

/** Tệp xem trước được trong khung (kể cả Office đời cũ qua bản PDF); loại khác (tệp nén...) bấm là tải thẳng về máy. */
const canView = (info: WorkAttachmentInfo): boolean => Boolean(previewKindOf(info.fileName, info.contentType, { convertOffice: true }));

const resolveWorkImage = (attachment: ChatAttachmentView, fresh?: boolean): Promise<string> => {
  if (fresh) forgetWorkAttachmentUrl(attachment.id);
  return workAttachmentUrl(attachment.id, 'preview');
};
const downloadWorkImage = (attachment: ChatAttachmentView): Promise<void> => downloadWorkFile({ id: attachment.id, fileName: attachment.fileName, contentType: attachment.contentType });

/**
 * Thư viện ảnh của luồng công việc: ảnh của các tin đã tải (tài liệu nào là ảnh thì hỏi thông tin, đã nhớ sẵn vì tin đã hiện trên
 * màn); đi tới ảnh cũ nhất thì nạp thêm tin cũ của luồng. Tài liệu đã xoá/mất quyền bị bỏ qua.
 */
function useWorkGallery(source: WorkGallerySource): ImageGallery {
  const [infos, setInfos] = useState<ReadonlyMap<string, WorkAttachmentInfo>>(new Map());
  const [stopped, setStopped] = useState(false);
  const idsKey = source.messages.map((message) => message.documentIds.join(',')).join('|');
  useEffect(() => {
    let active = true;
    const track = (id: string) =>
      workAttachmentInfo(id)
        .then((value) => active && setInfos((current) => (current.has(id) ? current : new Map(current).set(id, value))))
        .catch(() => undefined);
    for (const message of source.messages) message.documentIds.forEach(track);
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- chỉ chạy lại khi tập tài liệu đổi (so theo chuỗi `idsKey`)
  }, [idsKey]);
  const items = useMemo<readonly GalleryImage[]>(
    () =>
      source.messages.flatMap((message) =>
        message.documentIds.flatMap((id, at) => {
          const info = infos.get(id);
          return info && info.isImage && !info.unavailable
            ? [{ key: `${message.id}:${at}`, attachment: viewOf(info), messageId: message.id, senderId: message.senderId, createdAt: message.createdAt }]
            : [];
        }),
      ),
    [infos, source.messages],
  );
  const { loadOlder: loadMessages } = source;
  const loadOlder = () => {
    void loadMessages().then((ok) => !ok && setStopped(true));
  };
  return {
    items,
    hasOlder: source.hasOlder && !stopped,
    hasNewer: false,
    loadingOlder: source.loadingOlder,
    loadingNewer: false,
    loadOlder,
    loadNewer: () => undefined,
    resolveUrl: resolveWorkImage,
    nameOf: source.nameOf,
    download: downloadWorkImage,
  };
}

function WorkImageViewer({ source, url, attachment, onClose, onShowMessage }: { source: WorkGallerySource; url: string; attachment: ChatAttachmentView; onClose: () => void; onShowMessage?: ShowOriginalMessage }) {
  const gallery = useWorkGallery(source);
  // "Xem tin nhắn gốc" theo ảnh ĐANG xem (duyệt sang ảnh của tin khác thì tới tin đó), như chat nội bộ.
  return <ImageLightbox url={url} attachment={attachment} onClose={onClose} gallery={gallery} {...(onShowMessage ? { onShowMessage } : {})} />;
}

/** Chuột phải / nhấn giữ trên ảnh hoặc tệp của tin: mở menu (vắng khi không tới được tin). */
type ItemMenu = ((event: ReactMouseEvent<Element>, attachmentId: string) => void) | undefined;

function ImageThumb({ info, onOpen, single, onItemMenu }: { info: WorkAttachmentInfo; onOpen: (url: string) => void; single: boolean; onItemMenu?: ItemMenu }) {
  const url = useImageUrl(info);
  const fit = useFittedImage(info.id, single);
  return (
    <button
      type="button"
      className={fit.className}
      style={fit.style}
      data-attachment-id={info.id}
      onClick={() => url && onOpen(url)}
      onContextMenu={onItemMenu ? (event) => onItemMenu(event, info.id) : undefined}
      aria-label={`Xem ảnh ${info.fileName}`}
    >
      {url ? <img src={url} alt={info.fileName} data-file-name={info.fileName} loading="lazy" onLoad={fit.onLoad} /> : null}
    </button>
  );
}

function FileCard({ info, onView, onItemMenu }: { info: WorkAttachmentInfo; onView: (info: WorkAttachmentInfo) => void; onItemMenu?: ItemMenu }) {
  const [failed, setFailed] = useState(false);
  const Icon = fileIcon(info.contentType);
  const download = () => {
    setFailed(false);
    downloadIn(info).catch(() => setFailed(true));
  };
  if (info.unavailable) {
    return (
      <div className={styles.fileChip} title="Tài liệu đã bị xoá hoặc bạn không còn quyền xem">
        <Icon aria-hidden="true" />
        <span className={styles.fileText}>
          <span className={styles.fileName}>{info.fileName}</span>
          <span className={styles.fileSize}>Không còn truy cập được</span>
        </span>
      </div>
    );
  }
  const previewable = canView(info);
  // Bấm vào cả thẻ (biểu tượng, tên, vùng trống): xem trước nếu xem được, không thì (tệp nén...) tải thẳng về máy.
  // Nút xem và nút tải nhỏ giữ nguyên và không kích hoạt lần bấm của thẻ.
  const primary = () => (previewable ? onView(info) : download());
  const keepOut = (action: () => void) => (event: ReactMouseEvent) => {
    event.stopPropagation();
    action();
  };
  return (
    <div className={styles.fileChip} data-testid="work-file-card" data-attachment-id={info.id} onClick={primary} onContextMenu={onItemMenu ? (event) => onItemMenu(event, info.id) : undefined}>
      <button
        type="button"
        className={styles.fileMain}
        aria-label={`Mở ${info.fileName}`}
        title={previewable ? `Xem trước ${info.fileName}` : `Tải ${info.fileName} về máy`}
        onClick={(event) => {
          event.stopPropagation();
          primary();
        }}
      >
        <span className={styles.fileIcon} aria-hidden="true">
          <Icon />
        </span>
        <span className={styles.fileText}>
          <span className={styles.fileName}>{info.fileName}</span>
          <span className={failed ? `${styles.fileSize} ${styles.pendingError}` : styles.fileSize} role={failed ? 'alert' : undefined}>
            {failed ? 'Không mở được tệp, thử lại.' : info.sizeBytes ? formatBytes(info.sizeBytes) : ''}
          </span>
        </span>
      </button>
      {previewable ? (
        <button type="button" className={styles.iconButton} aria-label={`Xem ${info.fileName}`} title="Xem trước" onClick={keepOut(() => onView(info))}>
          <Eye aria-hidden="true" />
        </button>
      ) : null}
      <button type="button" className={styles.iconButton} aria-label={`Tải ${info.fileName}`} title="Tải về" onClick={keepOut(download)}>
        <Download aria-hidden="true" />
      </button>
    </div>
  );
}

/**
 * Tệp đính kèm của một tin công việc, bố cục giống chat nội bộ: ảnh gom thành lưới xem nhanh (bấm để phóng to; một ảnh thì hiện
 * lớn), tệp khác là thẻ có tên, dung lượng, nút xem và nút tải về. Bấm vào cả thẻ (biểu tượng, tên) là xem trước ngay trong trang
 * (PDF, ảnh, Word, Excel, văn bản, và Word/Excel/PowerPoint đời cũ qua bản PDF do máy chủ chuyển) hoặc tải thẳng về máy nếu không xem
 * trước được (tệp nén). Tài liệu đã bị xoá hiện nhãn mờ thay vì lỗi.
 */
export function WorkMessageAttachments({ documentIds, messageId, onShowMessage }: {
  documentIds: readonly string[];
  /** Tin chứa các tệp này (tin đang gửi thì bỏ trống: chưa tới được). */
  messageId?: string;
  /** "Xem tin nhắn gốc" như chat nội bộ: chuột phải / nhấn giữ trên ảnh hoặc tệp, màn xem ảnh (theo ảnh đang xem), khung xem tệp. */
  onShowMessage?: ShowOriginalMessage;
}) {
  const gallerySource = useContext(WorkGalleryContext);
  const infos = useWorkAttachments(documentIds);
  const [preview, setPreview] = useState<{ url: string; info: WorkAttachmentInfo } | null>(null);
  const show = messageId ? onShowMessage : undefined;
  const actions = useMemo(() => (show ? [showOriginalPreviewAction(show)] : undefined), [show]);
  const { preview: filePreview, openPreview } = useFilePreview(resolveWorkPreview, downloadWorkFile, { convertOffice: true, ...(actions ? { actions } : {}) });
  const menu = useContextMenuSection('Thao tác với tệp');
  const openMenu = menu.onContextMenu;
  const onItemMenu = useMemo<ItemMenu>(
    () => (show && messageId ? (event, attachmentId) => openMenu(event, () => ({ id: 'work-attachment', items: [showOriginalMenuItem(() => show(messageId, attachmentId))] })) : undefined),
    [messageId, openMenu, show],
  );
  const fileOf = (info: WorkAttachmentInfo): PreviewFile => ({ ...previewFileOf(info), ...(messageId ? { messageId } : {}) });
  if (documentIds.length === 0) return null;
  const images = infos.filter((info): info is WorkAttachmentInfo => Boolean(info && info.isImage && !info.unavailable));
  const files = infos.filter((info): info is WorkAttachmentInfo => Boolean(info && !(info.isImage && !info.unavailable)));
  const loading = infos.filter((info) => !info).length;
  return (
    <div data-testid="work-attachments">
      {images.length > 0 ? (
        <div className={images.length === 1 ? `${styles.images} ${styles.imagesSingle}` : styles.images}>
          {images.map((info) => (
            <ImageThumb key={info.id} info={info} single={images.length === 1} onOpen={(url) => setPreview({ url, info })} onItemMenu={onItemMenu} />
          ))}
        </div>
      ) : null}
      {files.length > 0 || loading > 0 ? (
        <div className={styles.files}>
          {files.map((info) => (
            <FileCard key={info.id} info={info} onView={(target) => openPreview(files.filter(canView).map(fileOf), target.id)} onItemMenu={onItemMenu} />
          ))}
          {Array.from({ length: loading }, (_, index) => (
            <div key={`loading-${index}`} className={styles.fileChip} aria-busy="true">
              <span className={styles.fileSize}>Đang tải tệp…</span>
            </div>
          ))}
        </div>
      ) : null}
      {preview ? (
        gallerySource ? (
          <WorkImageViewer source={gallerySource} url={preview.url} attachment={viewOf(preview.info)} onClose={() => setPreview(null)} {...(onShowMessage ? { onShowMessage } : {})} />
        ) : (
          <ImageLightbox url={preview.url} attachment={viewOf(preview.info)} onClose={() => setPreview(null)} {...(show && messageId ? { onShowMessage: show, messageId } : {})} />
        )
      ) : null}
      {filePreview}
      {menu.element}
    </div>
  );
}
