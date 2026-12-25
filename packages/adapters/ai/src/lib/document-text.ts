import { AiAdapterError } from './ai-errors.js';
import { DEFAULT_SCAN_THRESHOLDS, looksScanned, textQuality, type ScanThresholds } from './text-quality.js';

export type DocumentFormat = 'docx' | 'doc' | 'pdf';

export interface ExtractedDocument {
  readonly format: DocumentFormat;
  /** Văn bản dạng markdown (DOCX, PDF) hoặc chữ thuần (DOC). */
  readonly markdown: string;
  /** Số trang (chỉ PDF). */
  readonly pages?: number;
}

/** Bộ đọc chữ theo loại tệp; mặc định dùng thư viện thật, test thay được. */
export type DocumentReader = (buffer: Buffer) => Promise<string>;

export interface DocumentTextExtractorOptions {
  readonly maxBytes?: number;
  readonly scanThresholds?: ScanThresholds;
  readonly readers?: Partial<Record<DocumentFormat, DocumentReader>>;
}

const markitdownReader =
  (format: 'docx' | 'pdf'): DocumentReader =>
  async (buffer) => {
    // Nạp khi đọc tệp đầu tiên: markitdown kéo theo jsdom, pdfjs; service chỉ import phân hệ mà không đọc hợp đồng
    // (worker) thì không cần cài, không phải nạp lúc khởi động.
    const { MarkItDown } = await import('markitdown-ts');
    return (await new MarkItDown().convertBuffer(buffer, { file_extension: `.${format}` }))?.text_content ?? '';
  };

const docReader: DocumentReader = async (buffer) => {
  const { default: WordExtractor } = await import('word-extractor');
  return (await new WordExtractor().extract(buffer)).getBody();
};

const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;
const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

function startsWith(buffer: Uint8Array, bytes: readonly number[]): boolean {
  return bytes.every((byte, index) => buffer[index] === byte);
}

function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot < 0 ? '' : fileName.slice(dot).toLowerCase();
}

/**
 * Loại tệp theo byte đầu, đối chiếu với đuôi tên tệp. DOCX là ZIP có `word/document.xml`; DOC là tệp OLE; PDF bắt đầu
 * bằng `%PDF`. Đuôi và nội dung không khớp thì không nhận (tránh tệp đổi đuôi).
 */
export function detectDocumentFormat(buffer: Uint8Array, fileName: string): DocumentFormat {
  const extension = extensionOf(fileName);
  const head = Buffer.from(buffer.subarray(0, 8));
  let format: DocumentFormat | undefined;
  if (head.subarray(0, 4).toString('latin1') === '%PDF') format = 'pdf';
  else if (startsWith(buffer, OLE_SIGNATURE)) format = 'doc';
  else if (startsWith(buffer, [0x50, 0x4b, 0x03, 0x04]) && Buffer.from(buffer).includes('word/document.xml', 0, 'latin1')) format = 'docx';
  if (!format || `.${format}` !== extension) {
    throw new AiAdapterError('CONTRACT_FORMAT_UNSUPPORTED');
  }
  return format;
}

/** Số trang từ dấu phân trang `-- n of N --` mà bộ đọc PDF chèn vào. */
function pdfPages(markdown: string): number | undefined {
  let pages: number | undefined;
  for (const match of markdown.matchAll(/--\s*\d+\s+of\s+(\d+)\s*--/g)) pages = Number(match[1]);
  return pages;
}

/**
 * Đọc chữ trong hợp đồng: DOCX và PDF qua `markitdown-ts`, DOC (Word đời cũ) qua `word-extractor`. Bản scan (không có lớp
 * chữ, hoặc lớp OCR hỏng) báo `CONTRACT_SCANNED_UNSUPPORTED`. Không ghi tệp ra đĩa, không log nội dung.
 */
export class DocumentTextExtractor {
  private readonly maxBytes: number;
  private readonly thresholds: ScanThresholds;
  private readonly readers: Record<DocumentFormat, DocumentReader>;

  constructor(options: DocumentTextExtractorOptions = {}) {
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    this.thresholds = options.scanThresholds ?? DEFAULT_SCAN_THRESHOLDS;
    this.readers = {
      docx: options.readers?.docx ?? markitdownReader('docx'),
      pdf: options.readers?.pdf ?? markitdownReader('pdf'),
      doc: options.readers?.doc ?? docReader,
    };
  }

  async extract(buffer: Uint8Array, fileName: string): Promise<ExtractedDocument> {
    if (buffer.byteLength === 0) throw new AiAdapterError('CONTRACT_EMPTY');
    if (buffer.byteLength > this.maxBytes) throw new AiAdapterError('CONTRACT_TOO_LARGE');
    const format = detectDocumentFormat(buffer, fileName);
    let markdown: string;
    try {
      markdown = await this.readers[format](Buffer.from(buffer));
    } catch (error) {
      if (error instanceof AiAdapterError) throw error;
      // Tệp hỏng hoặc có mật khẩu: không đọc được thì coi như định dạng không hỗ trợ.
      throw new AiAdapterError('CONTRACT_FORMAT_UNSUPPORTED');
    }
    const pages = format === 'pdf' ? pdfPages(markdown) : undefined;
    if (looksScanned(textQuality(markdown), pages, this.thresholds)) {
      throw new AiAdapterError('CONTRACT_SCANNED_UNSUPPORTED');
    }
    return pages === undefined ? { format, markdown } : { format, markdown, pages };
  }
}
