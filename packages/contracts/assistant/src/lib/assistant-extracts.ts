import { tenantModulePermissions } from '@enterprise-platform/contracts-identity';
import { itemProblems, publicApiPath, withModule, type AssistantItem } from './assistant-common.js';

/**
 * Chuẩn khai báo đọc chứng từ cho Trợ lý Savina: hoá đơn, biên lai đính kèm phiếu.
 *
 * Trợ lý chỉ chép chữ và số đúng như in trên chứng từ, kèm trang, câu nguyên văn và cờ `found` do mã kiểm. Đổi chữ ra số,
 * ngày; tính độ tin cậy; so với hồ sơ và quyết định điền ô nào đều do mã của phân hệ làm.
 */

/** Loại ô, chỉ để mô tả cho mô hình. Trợ lý KHÔNG đổi kiểu; phân hệ tự đổi chữ ra số, ngày. */
export type AssistantExtractFieldType = 'text' | 'code' | 'date' | 'money' | 'percent' | 'taxcode';

export interface AssistantExtractField {
  /** Một câu: ô này là gì trên chứng từ. */
  readonly describe: string;
  readonly type: AssistantExtractFieldType;
  /** Chứng từ thuộc loại trong `requiredFor` phải có ô này; thiếu thì Trợ lý đọc lại một lần bằng ảnh trang. */
  readonly required?: boolean;
}

/** `key` dạng `<tiền tố>.<đối tượng>.extract`, ví dụ `finance.invoice.extract`. Không đổi sau khi phát hành. */
export interface AssistantExtractDefinition extends AssistantItem {
  /** Loại chứng từ: mã (chữ thường, gạch nối) → mô tả. Mô hình chọn một mã cho mỗi chứng từ. 1–8 loại. */
  readonly kinds: Readonly<Record<string, string>>;
  /** Mã loại mà `required` áp vào. */
  readonly requiredFor: readonly string[];
  /** Tên ô (camelCase) → khai báo. 1–20 ô. Không chặn tên ô nhạy cảm: ô đọc TỪ chứng từ, phân hệ không gửi dữ liệu nào cho mô hình. */
  readonly fields: Readonly<Record<string, AssistantExtractField>>;
  /** Số chứng từ tối đa trong một tệp, 1–5. */
  readonly maxDocuments: number;
  /**
   * Mẫu GET vé tải tệp đã lưu, của chính phân hệ: `{id}` là mã hồ sơ, `{fileId}` là mã tệp (uuid).
   * Phản hồi có `url` (hoặc `downloadUrl`). Bỏ trống: chỉ đọc tệp gửi thẳng qua `/upload`.
   */
  readonly download?: string;
}

/** Khai báo đã gắn phân hệ, do `defineAssistantExtracts` trả về. */
export type AssistantExtract = AssistantExtractDefinition & { readonly module: string };
export type AssistantExtractCatalog = Readonly<Record<string, AssistantExtract>>;
/** Một khai báo như Trợ lý nhận qua `GET /api/<phân hệ>/v1/assistant/actions` (không kèm khoá quyền). */
export type AssistantExtractItem = Omit<AssistantExtract, 'permission'>;

export const defineAssistantExtracts = <TItems extends Record<string, AssistantExtractDefinition>>(module: string, items: TItems) =>
  withModule(module, items);

const EXTRACT_KEY = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*\.extract$/;
const FIELD_NAME = /^[a-z][A-Za-z0-9]*$/;
const KIND_CODE = /^[a-z][a-z-]*$/;
const FIELD_TYPES: ReadonlySet<string> = new Set<AssistantExtractFieldType>(['text', 'code', 'date', 'money', 'percent', 'taxcode']);
const MAX_FIELDS = 20;
const MAX_KINDS = 8;
const MAX_DOCUMENTS = 5;
const DOWNLOAD_CHARS = /^[A-Za-z0-9/_{}-]+$/;

const count = (text: string, part: string) => text.split(part).length - 1;

/** Lỗi ở `download`: route công khai của chính phân hệ, đúng một `{id}` và một `{fileId}`, không chỗ trống nào khác. */
function downloadProblems(module: string, download: string): string[] {
  if (!publicApiPath(download)) return ['download phải là /api/... và không dùng route nội bộ.'];
  // Cùng ràng buộc với Trợ lý (dựng regex từ mẫu): không tham số truy vấn, không dấu chấm, không đi ngược thư mục.
  if (!DOWNLOAD_CHARS.test(download) || download.includes('..'))
    return ['download chỉ được gồm chữ, số, /, _, -, {, } và không có "..".'];
  const problems: string[] = [];
  // Đoạn đường của API là tiền tố quyền của phân hệ (procedure-engine ở /api/procedure), giống cách itemProblems kiểm `key`.
  const prefixes = [...new Set(tenantModulePermissions(module).filter((p) => p !== 'module.access').map((p) => p.split('.')[0]))];
  if (!prefixes.some((prefix) => download.startsWith(`/api/${prefix}/v1/`)))
    problems.push(`download phải là route của chính phân hệ: ${prefixes.map((prefix) => `/api/${prefix}/v1/...`).join(' hoặc ') || '/api/<phân hệ>/v1/...'}.`);
  const rest = download.replace('{id}', '').replace('{fileId}', '');
  if (count(download, '{id}') !== 1 || count(download, '{fileId}') !== 1 || /[{}]/.test(rest))
    problems.push('download phải chứa đúng một {id} và một {fileId}.');
  return problems;
}

/** Lỗi trong danh mục đọc chứng từ; mảng rỗng là hợp lệ. Mỗi phân hệ gọi trong spec của mình. */
export function assistantExtractProblems(catalog: AssistantExtractCatalog): string[] {
  return itemProblems(catalog, EXTRACT_KEY, '<tiền tố>.<đối tượng>.extract', (item) => {
    const problems: string[] = [];

    const fields = Object.entries(item.fields);
    if (fields.length < 1 || fields.length > MAX_FIELDS) problems.push(`fields phải có từ 1 đến ${MAX_FIELDS} ô.`);
    for (const [name, field] of fields) {
      if (!FIELD_NAME.test(name)) problems.push(`tên ô "${name}" phải là camelCase, bắt đầu bằng chữ thường.`);
      if (!field.describe.trim()) problems.push(`ô "${name}" thiếu describe.`);
      if (!FIELD_TYPES.has(field.type)) problems.push(`ô "${name}" có type "${field.type}" không hợp lệ.`);
    }

    const kinds = Object.entries(item.kinds);
    if (kinds.length < 1 || kinds.length > MAX_KINDS) problems.push(`kinds phải có từ 1 đến ${MAX_KINDS} loại.`);
    for (const [code, describe] of kinds) {
      if (!KIND_CODE.test(code)) problems.push(`mã loại "${code}" chỉ gồm chữ thường và dấu gạch nối.`);
      else if (!describe.trim()) problems.push(`loại "${code}" thiếu mô tả.`);
    }
    for (const code of item.requiredFor)
      if (!Object.hasOwn(item.kinds, code)) problems.push(`requiredFor có mã "${code}" không có trong kinds.`);

    if (!Number.isInteger(item.maxDocuments) || item.maxDocuments < 1 || item.maxDocuments > MAX_DOCUMENTS)
      problems.push(`maxDocuments phải từ 1 đến ${MAX_DOCUMENTS}.`);

    if (item.download !== undefined) problems.push(...downloadProblems(item.module, item.download));
    return problems;
  });
}

/** Thân JSON của `POST /api/assistant/v1/extracts/{key}`: đúng một trong hai. */
export type AssistantExtractRequest =
  /** Đường vé tải đúng mẫu `download`, ví dụ `/api/finance/v1/vouchers/<uuid>/attachments/<uuid>/download`. */
  | { readonly file: string }
  /** sha256 (64 hex) do `/upload` trả về, để hỏi lại khi đang `pending`. */
  | { readonly ref: string };
// `POST /api/assistant/v1/extracts/{key}/upload`: multipart/form-data, trường `file`.

export interface AssistantExtractValue {
  /** Chữ và số đúng như in (giữ dấu chấm, phẩy, số 0 đầu); không bao giờ rỗng (ô không thấy thì vắng hẳn). */
  readonly text: string;
  /** Trang 1..n của tệp; ảnh rời là 1. */
  readonly page: number;
  /** Câu nguyên văn chứa giá trị, tối đa 160 ký tự, để hiện trong tooltip. */
  readonly quote: string;
  /** `text`: đọc từ lớp chữ của PDF; `image`: đọc từ ảnh; `xml`: mã đọc hoá đơn điện tử (đợt 2). */
  readonly source: 'text' | 'image' | 'xml';
  /** Mã kiểm: `text` có nguyên văn trong lớp chữ của trang (source text), hoặc nằm trong `quote` (source image); xml luôn true. */
  readonly found: boolean;
}

export interface AssistantExtractDocument {
  /** Một mã trong `kinds`. */
  readonly kind: string;
  readonly fields: Readonly<Record<string, AssistantExtractValue>>;
}

/** Phản hồi 200 của `POST /api/assistant/v1/extracts/{key}` và `.../upload`. */
export type AssistantExtractResponse =
  | {
      readonly status: 'ready';
      readonly key: string;
      /** sha256 nội dung tệp. */
      readonly ref: string;
      /** ISO 8601. */
      readonly generatedAt: string;
      /** Số trang của tệp. */
      readonly pages: number;
      readonly readPages: readonly number[];
      readonly documents: readonly AssistantExtractDocument[];
    }
  /** Đang đọc: hỏi lại sau `retryAfterMs` bằng `{ ref }`. */
  | { readonly status: 'pending'; readonly retryAfterMs: number; readonly ref?: string }
  /** type: không phải PDF/ảnh; size: quá 10 MB; private: có nội dung lương; empty: không thấy chứng từ nào. */
  | { readonly status: 'skipped'; readonly reason: 'type' | 'size' | 'private' | 'empty' }
  /** Máy AI lỗi, bận quá lâu, hết hạn mức, không tải được tệp. */
  | { readonly status: 'unavailable' };
