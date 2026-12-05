'use client';

import { PREVIEWABLE_DOCUMENT_CONTENT_TYPES } from '@enterprise-platform/contracts-workspace';
import {
  isOfficeConvertible,
  OFFICE_PREVIEW_MAX_BYTES,
  parseCsvGrid,
  readWorkbookPreview,
  SheetPreview,
  type SheetSource,
} from '@enterprise-platform/shared-ui';
import { Download, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as api from '../workspace-api';
import styles from '../workspace.module.scss';
import { Tooltip } from './tooltip';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
/** Excel đời cũ; Windows cũng gắn nhãn này cho tệp .csv. */
const XLS = 'application/vnd.ms-excel';
const TEXT_TYPES = ['text/plain', 'text/markdown', 'application/json', 'application/xml', 'text/xml'];

export type PreviewKind = 'pdf' | 'image' | 'docx' | 'spreadsheet' | 'csv' | 'text' | 'video' | 'audio';

const MB = 1024 * 1024;

/**
 * Trần dung lượng tệp mở xem trước theo loại: các loại này phải tải trọn tệp
 * về rồi dựng ngay trong trình duyệt, tệp quá lớn sẽ làm treo trang. PDF, ảnh,
 * video, âm thanh do trình duyệt tự mở dần nên không đặt trần.
 */
export const PREVIEW_MAX_BYTES: Partial<Record<PreviewKind, number>> = {
  spreadsheet: 15 * MB,
  csv: 5 * MB,
  text: 5 * MB,
};

/** Văn bản thuần chỉ hiện chừng này byte đầu. */
export const TEXT_PREVIEW_BYTES = 1 * MB;

function extensionOf(fileName: string | undefined): string {
  const dot = fileName?.lastIndexOf('.') ?? -1;
  return fileName && dot > 0 ? fileName.slice(dot + 1).toLowerCase() : '';
}

/**
 * Cách xem trước một tệp, theo loại nội dung và đuôi tệp; rỗng là phải tải
 * xuống.
 *
 * Chỉ các loại trong `PREVIEWABLE_DOCUMENT_CONTENT_TYPES` — server cũng chỉ ký
 * URL xem trước cho các loại đó. Tệp `application/octet-stream` hay loại rỗng
 * không có ở đây: danh sách loại được tải lên không nhận chúng, và server sẽ
 * từ chối xem trước. Đuôi tệp chỉ dùng để phân biệt các loại nhập nhằng:
 * `application/vnd.ms-excel` là .csv (Windows gắn nhãn vậy), .xlsx, hay .xls
 * đời cũ (định dạng nhị phân, không có thư viện đọc an toàn nên phải tải
 * xuống).
 */
export function previewKindOf(contentType: string | undefined, fileName?: string): PreviewKind | undefined {
  // Word/Excel/PowerPoint đời cũ (.doc, .xls, .ppt, .pptx, .odt, .ods, .odp, .rtf): máy chủ chuyển sang PDF nên là `pdf` (xem `isOfficePdf`).
  if (isOfficeConvertible(fileName)) return 'pdf';
  return servedKindOf(contentType, fileName);
}

/** Cách dựng tệp MÀ MÁY CHỦ TRẢ VỀ (phiếu URL): chưa tính bước chuyển Office sang PDF, vì phiếu của bản chuyển đã là PDF thật. */
function servedKindOf(contentType: string | undefined, fileName?: string): PreviewKind | undefined {
  if (!contentType || !PREVIEWABLE_DOCUMENT_CONTENT_TYPES.includes(contentType)) return undefined;
  const extension = extensionOf(fileName);
  if (contentType === 'application/pdf') return 'pdf';
  if (contentType.startsWith('image/')) return 'image';
  if (contentType === DOCX) return 'docx';
  if (contentType === XLSX) return 'spreadsheet';
  if (contentType === XLS) return extension === 'csv' ? 'csv' : extension === 'xlsx' ? 'spreadsheet' : undefined;
  if (contentType === 'text/csv' || (TEXT_TYPES.includes(contentType) && extension === 'csv')) return 'csv';
  if (TEXT_TYPES.includes(contentType)) return 'text';
  if (contentType.startsWith('video/')) return 'video';
  if (contentType.startsWith('audio/')) return 'audio';
  return undefined;
}

/** Tệp xem qua bản PDF do máy chủ chuyển (Office đời cũ), không phải PDF gốc. */
export const isOfficePdf = (fileName: string | undefined): boolean => isOfficeConvertible(fileName);

/** Tệp mở được trong khung xem trước. Nên truyền tên tệp để phân biệt .csv/.xls. */
export function isPreviewable(contentType: string | undefined, fileName?: string): boolean {
  return previewKindOf(contentType, fileName) !== undefined;
}

/** Tài liệu và phiên bản đang xem trước. */
export interface PreviewTarget {
  readonly documentId: string;
  /** Rỗng nghĩa là phiên bản hiện hành. */
  readonly versionId?: string;
  readonly title: string;
  /** Ví dụ "Bản 3". */
  readonly subtitle?: string;
  /**
   * Thông tin phiên bản nơi gọi đã có: biết trước tệp quá lớn thì báo ngay,
   * không xin URL (và không ghi nhật ký "xem") cho một lần xem không thành.
   */
  readonly fileName?: string;
  readonly contentType?: string;
  readonly sizeBytes?: number;
}

export interface DocumentPreviewProps {
  readonly target?: PreviewTarget;
  readonly onClose: () => void;
  readonly onDownload: (documentId: string, versionId?: string) => void;
}

type Loaded =
  | { readonly kind: 'pdf' | 'image' | 'video' | 'audio'; readonly url: string }
  | { readonly kind: 'docx'; readonly blob: Blob }
  | { readonly kind: 'sheet'; readonly sheets: readonly SheetSource[] }
  | { readonly kind: 'text'; readonly text: string; readonly truncated: boolean }
  | { readonly kind: 'error'; readonly message: string };

class PreviewTooLargeError extends Error {}

function tooLargeMessage(limit: number): string {
  return `Tệp lớn hơn ${Math.round(limit / MB)} MB, quá nặng để xem trước trong trình duyệt. Hãy tải xuống để mở.`;
}

/**
 * Tải tệp về trình duyệt, không quá `max` byte. `cutAt`: chỉ lấy chừng đó byte
 * đầu rồi dừng (văn bản dài); không có thì vượt `max` là lỗi.
 */
async function fetchBytes(
  url: string,
  max: number,
  cutAt?: number,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const response = await fetch(url);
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
  const decoder = new TextDecoder('utf-8');
  const text = decoder.decode(bytes, { stream: truncated });
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** JSON trọn vẹn thì dàn lại cho dễ đọc; hỏng hay bị cắt thì để nguyên. */
function prettyText(text: string, fileName: string, contentType: string, truncated: boolean): string {
  if (truncated || !(contentType === 'application/json' || extensionOf(fileName) === 'json')) return text;
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

function isZip(bytes: Uint8Array): boolean {
  return bytes[0] === 0x50 && bytes[1] === 0x4b;
}

/**
 * Khung xem trước tài liệu, phủ gần kín màn hình.
 *
 * - PDF: trình xem PDF có sẵn của trình duyệt, qua URL ký sẵn mở tại chỗ.
 * - Ảnh: hiện thẳng. Video, âm thanh: trình phát của trình duyệt.
 * - Word (.docx): tải tệp về trình duyệt rồi dựng thành trang bằng
 *   `docx-preview`.
 * - Excel (.xlsx): đọc bằng `exceljs` rồi dựng bảng, chuyển sheet bằng tab ở
 *   dưới. CSV cũng thành bảng.
 * - Văn bản thuần: chữ mono, 1 MB đầu.
 *
 * Tệp không đi qua dịch vụ xem trước bên ngoài nào. PowerPoint, Word/Excel đời
 * cũ (.doc, .xls, .ppt, .pptx, .odt, .ods, .odp, .rtf) được máy chủ chuyển sang
 * PDF (Gotenberg nội bộ, `mode=pdf`) rồi hiện như PDF thường; chưa bật chuyển
 * đổi hoặc chuyển lỗi thì báo kèm gợi ý tải xuống.
 *
 * URL lấy theo chế độ `preview`, nên nhật ký truy cập ghi là "xem" chứ không
 * phải "tải xuống".
 */
export function DocumentPreview({ target, onClose, onDownload }: DocumentPreviewProps) {
  const [loaded, setLoaded] = useState<Loaded>();
  const docxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!target) return;
    setLoaded(undefined);
    let alive = true;

    void (async () => {
      try {
        // Biết trước loại và cỡ tệp thì chặn tệp quá lớn trước khi xin URL.
        const expected = previewKindOf(target.contentType, target.fileName);
        const office = isOfficePdf(target.fileName);
        const expectedLimit = office ? OFFICE_PREVIEW_MAX_BYTES : expected ? PREVIEW_MAX_BYTES[expected] : undefined;
        if (expectedLimit && target.sizeBytes != null && target.sizeBytes > expectedLimit) {
          setLoaded({
            kind: 'error',
            message: office
              ? `Tệp lớn hơn ${Math.round(expectedLimit / MB)} MB, quá nặng để chuyển thành bản xem trước. Hãy tải xuống để mở.`
              : tooLargeMessage(expectedLimit),
          });
          return;
        }

        const ticket = await api.getDownloadTicket(target.documentId, target.versionId, office ? 'pdf' : 'preview');
        if (!alive) return;
        const kind = servedKindOf(ticket.contentType, ticket.fileName);
        const limit = kind ? PREVIEW_MAX_BYTES[kind] ?? Infinity : Infinity;
        if (kind === 'pdf' || kind === 'image' || kind === 'video' || kind === 'audio') {
          setLoaded({ kind, url: ticket.downloadUrl });
        } else if (kind === 'docx') {
          const response = await fetch(ticket.downloadUrl);
          if (!response.ok) throw new Error(`Không tải được tệp (HTTP ${response.status}).`);
          const blob = await response.blob();
          if (alive) setLoaded({ kind: 'docx', blob });
        } else if (kind === 'spreadsheet') {
          const { bytes } = await fetchBytes(ticket.downloadUrl, limit);
          if (!alive) return;
          // .xlsx là tệp zip; tệp mang nhãn Excel mà không phải zip là .xls đời cũ.
          if (!isZip(bytes)) {
            setLoaded({ kind: 'error', message: 'Tệp Excel đời cũ (.xls) chưa xem trước được, hãy tải xuống để mở.' });
            return;
          }
          try {
            const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
            const sheets = await readWorkbookPreview(buffer);
            if (alive) setLoaded({ kind: 'sheet', sheets });
          } catch {
            if (alive) {
              setLoaded({ kind: 'error', message: 'Không đọc được tệp Excel này. Hãy tải xuống để mở bằng Excel.' });
            }
          }
        } else if (kind === 'csv') {
          const { bytes } = await fetchBytes(ticket.downloadUrl, limit);
          if (!alive) return;
          const grid = parseCsvGrid(decodeText(bytes, false));
          setLoaded({ kind: 'sheet', sheets: [{ name: ticket.fileName, build: () => grid }] });
        } else if (kind === 'text') {
          const { bytes, truncated } = await fetchBytes(ticket.downloadUrl, limit, TEXT_PREVIEW_BYTES);
          if (!alive) return;
          const text = prettyText(decodeText(bytes, truncated), ticket.fileName, ticket.contentType, truncated);
          setLoaded({ kind: 'text', text, truncated });
        } else {
          setLoaded({
            kind: 'error',
            message: 'Định dạng này chưa xem trước được, hãy tải xuống để mở.',
          });
        }
      } catch (cause) {
        if (alive) {
          setLoaded({
            kind: 'error',
            message: (cause as { message?: string })?.message ?? 'Không mở được bản xem trước.',
          });
        }
      }
    })();

    return () => {
      alive = false;
    };
  }, [target]);

  // Dựng tệp Word sau khi khung của nó đã gắn vào trang.
  useEffect(() => {
    if (loaded?.kind !== 'docx') return;
    const container = docxRef.current;
    if (!container) return;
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
          setLoaded({
            kind: 'error',
            message: 'Không dựng được tệp Word này. Hãy tải xuống để mở bằng Word.',
          });
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [loaded]);

  useEffect(() => {
    if (!target) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target, onClose]);

  if (!target || typeof document === 'undefined') return null;

  return createPortal(
    <div className={styles.overlay} role="presentation" onMouseDown={onClose}>
      <div
        className={styles.previewPanel}
        role="dialog"
        aria-modal="true"
        aria-label={`Xem trước ${target.title}`}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className={styles.previewHead}>
          <div className={styles.previewTitle}>
            <b>{target.title}</b>
            {target.subtitle ? <span className={styles.muted}>{target.subtitle}</span> : null}
          </div>
          <button
            type="button"
            className={styles.buttonGhost}
            onClick={() => onDownload(target.documentId, target.versionId)}
          >
            <Download size={14} /> Tải xuống
          </button>
          <Tooltip content="Đóng (Esc)">
            <button type="button" className={styles.iconButton} aria-label="Đóng xem trước" onClick={onClose}>
              <X size={16} />
            </button>
          </Tooltip>
        </div>

        <div className={styles.previewBody}>
          {!loaded ? (
            <p className={styles.previewNote} role="status">
              {isOfficePdf(target.fileName) ? 'Đang chuẩn bị bản xem trước…' : 'Đang mở…'}
            </p>
          ) : null}
          {loaded?.kind === 'error' ? (
            <p role="alert" className={styles.previewNote}>
              {loaded.message}
            </p>
          ) : null}
          {loaded?.kind === 'pdf' ? (
            <iframe className={styles.previewFrame} src={loaded.url} title={target.title} />
          ) : null}
          {loaded?.kind === 'image' ? (
            <img className={styles.previewImage} src={loaded.url} alt={target.title} />
          ) : null}
          {loaded?.kind === 'docx' ? <div ref={docxRef} className={styles.previewDocx} /> : null}
          {loaded?.kind === 'sheet' ? <SheetPreview key={target.documentId + (target.versionId ?? '')} sheets={loaded.sheets} /> : null}
          {loaded?.kind === 'text' ? (
            <div className={styles.previewTextWrap}>
              {loaded.truncated ? (
                <p className={styles.sheetPreviewNote} role="note">
                  Chỉ hiển thị 1 MB đầu của tệp, tải xuống để xem đầy đủ.
                </p>
              ) : null}
              <pre className={styles.previewText}>{loaded.text}</pre>
            </div>
          ) : null}
          {loaded?.kind === 'video' ? (
            <video className={styles.previewMedia} src={loaded.url} controls preload="metadata" aria-label={target.title}>
              Trình duyệt không phát được video này, hãy tải xuống để xem.
            </video>
          ) : null}
          {loaded?.kind === 'audio' ? (
            <audio className={styles.previewAudio} src={loaded.url} controls preload="metadata" aria-label={target.title}>
              Trình duyệt không phát được tệp âm thanh này, hãy tải xuống để nghe.
            </audio>
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  );
}
