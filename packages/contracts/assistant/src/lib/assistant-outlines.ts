import { itemProblems, publicApiPath, withModule, type AssistantItem } from './assistant-common.js';

/**
 * Chuẩn khai báo đọc một tài liệu dài thành dàn ý cho Trợ lý Savina, ví dụ hợp đồng thành khung dự án.
 *
 * Phân hệ khai tài liệu là gì, các ô chung, các phần của dàn ý và ô của mỗi mục; quy tắc nghiệp vụ nằm trong `describe`, không
 * viết prompt. Trợ lý đọc tệp, hỏi mô hình và đối chiếu câu trích (`found`). Kết quả là chữ như mô hình viết: đổi ra ngày,
 * số, xếp vào khung và quyết định dùng mục nào do mã của phân hệ làm, người dùng xem bản nháp rồi mới lưu.
 */

/** `choice`: chọn trong danh sách màn hình gửi ở tham số `choices`. */
export type AssistantOutlineFieldType = 'text' | 'code' | 'date' | 'money' | 'choice';

export interface AssistantOutlineField {
  /** Ô này là gì và quy tắc điền. */
  readonly describe: string;
  /** `date` trả YYYY-MM-DD, chỉ khi tài liệu ghi ngày cụ thể; `money` trả chữ số. Phân hệ vẫn phải kiểm lại. */
  readonly type: AssistantOutlineFieldType;
  /** Tên tham số chứa các lựa chọn; chỉ và bắt buộc với `choice`. Tham số trống thì ô không được hỏi. */
  readonly choices?: string;
  /** Mục thiếu ô này thì bị bỏ. */
  readonly required?: boolean;
}

export interface AssistantOutlineSection {
  /** Phần này gồm những gì, không gồm những gì, thứ tự. */
  readonly describe: string;
  /** Mã loại mục được có trong phần này. */
  readonly kinds: readonly string[];
  /** Loại mục chứa các mục khác của phần trong `children` (một cấp). */
  readonly group?: string;
}

/** `key` dạng `<tiền tố>.<đối tượng>.outline`, ví dụ `workspace.project.outline`. Không đổi sau khi phát hành. */
export interface AssistantOutlineDefinition extends AssistantItem {
  /** Tài liệu là gì, dàn ý dùng để làm gì. */
  readonly document: string;
  /**
   * Mẫu GET vé tải các tệp đã lưu được đọc, đúng một `{fileId}`; phản hồi có `url` hoặc `downloadUrl`. Tệp có thể nằm ở phân hệ
   * khác: Trợ lý gọi bằng phiên người xem nên phân hệ giữ tệp tự kiểm quyền. Bỏ trống: chỉ đọc tệp gửi thẳng.
   */
  readonly downloads?: readonly string[];
  /** Điều màn hình gửi kèm (tên công ty mình, danh mục…): tên → ý nghĩa. */
  readonly params: Readonly<Record<string, string>>;
  /** Ô chung của tài liệu, 1–20 ô. */
  readonly fields: Readonly<Record<string, AssistantOutlineField>>;
  /** Loại mục: mã → mô tả, 1–8 loại. */
  readonly kinds: Readonly<Record<string, string>>;
  /** Ô của mỗi mục, 1–20 ô, ít nhất một ô `required`. `kind`, `quote`, `children` có sẵn. */
  readonly item: Readonly<Record<string, AssistantOutlineField>>;
  /** Các phần của dàn ý, 1–8 phần. */
  readonly sections: Readonly<Record<string, AssistantOutlineSection>>;
  /** Điều cần cảnh báo; bỏ trống thì không hỏi. */
  readonly warnings?: string;
  /** Trần cứng số mục, 1–200 (mỗi phần, khi có `partChars`). Số mục nên có gửi ở `AssistantOutlineInput.maxItems`. */
  readonly maxItems: number;
  /** Ô `text` của mục chép nguyên văn trong tài liệu, dùng làm căn cứ (`found`) thay cho `quote`: danh sách dài đỡ chép hai lần. */
  readonly verbatim?: string;
  /**
   * Tài liệu là danh sách dài: đọc từng phần khoảng ngần này ký tự (1.000–20.000), không giới hạn cả dàn ý. Mỗi lần gửi đọc phần
   * `AssistantOutlineInput.part`; kết quả có `parts`, màn hình gửi lần lượt tới hết.
   */
  readonly partChars?: number;
}

/** Khai báo đã gắn phân hệ, do `defineAssistantOutlines` trả về. */
export type AssistantOutline = AssistantOutlineDefinition & { readonly module: string };
export type AssistantOutlineCatalog = Readonly<Record<string, AssistantOutline>>;
/** Một khai báo như Trợ lý nhận qua `GET /api/<phân hệ>/v1/assistant/actions` (không kèm khoá quyền). */
export type AssistantOutlineItem = Omit<AssistantOutline, 'permission'>;

export const defineAssistantOutlines = <TItems extends Record<string, AssistantOutlineDefinition>>(module: string, items: TItems) =>
  withModule(module, items);

const OUTLINE_KEY = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*\.outline$/;
const NAME = /^[a-z][A-Za-z0-9]*$/;
const DOWNLOAD = /^\/api\/[a-z][a-z-]*\/v1\/[A-Za-z0-9/_{}-]+$/;
const FIELD_TYPES: ReadonlySet<string> = new Set<AssistantOutlineFieldType>(['text', 'code', 'date', 'money', 'choice']);
const RESERVED: ReadonlySet<string> = new Set(['kind', 'quote', 'children']);
const MAX_FIELDS = 20;
const MAX_KINDS = 8;
const MAX_ITEMS = 200;
const MIN_PART_CHARS = 1_000;
const MAX_PART_CHARS = 20_000;

function fieldProblems(where: string, fields: Readonly<Record<string, AssistantOutlineField>>, params: ReadonlySet<string>): string[] {
  const entries = Object.entries(fields);
  const problems = entries.length < 1 || entries.length > MAX_FIELDS ? [`${where} phải có từ 1 đến ${MAX_FIELDS} ô.`] : [];
  for (const [name, field] of entries) {
    if (!NAME.test(name)) problems.push(`tên ô "${name}" phải là camelCase, bắt đầu bằng chữ thường.`);
    if (!field.describe.trim()) problems.push(`ô "${name}" thiếu describe.`);
    if (!FIELD_TYPES.has(field.type)) problems.push(`ô "${name}" có type "${field.type}" không hợp lệ.`);
    if ((field.type === 'choice') !== (field.choices !== undefined)) problems.push(`ô "${name}": choices đi cùng type "choice".`);
    else if (field.choices !== undefined && !params.has(field.choices))
      problems.push(`ô "${name}" lấy lựa chọn ở tham số "${field.choices}" không có trong params.`);
  }
  return problems;
}

/** Lỗi trong danh mục dàn ý; mảng rỗng là hợp lệ. Mỗi phân hệ gọi trong spec của mình. */
export function assistantOutlineProblems(catalog: AssistantOutlineCatalog): string[] {
  return itemProblems(catalog, OUTLINE_KEY, '<tiền tố>.<đối tượng>.outline', (item) => {
    const params = new Set(Object.keys(item.params));
    const problems = [...fieldProblems('fields', item.fields, params), ...fieldProblems('item', item.item, params)];
    if (!item.document.trim()) problems.push('thiếu document.');
    if (item.warnings !== undefined && !item.warnings.trim()) problems.push('warnings rỗng thì bỏ hẳn.');
    for (const [name, describe] of Object.entries(item.params))
      if (!NAME.test(name) || !describe.trim()) problems.push(`tham số "${name}" phải là camelCase và có mô tả.`);
    for (const name of Object.keys(item.item)) if (RESERVED.has(name)) problems.push(`ô của mục không đặt tên "${name}".`);
    if (!Object.values(item.item).some((field) => field.required)) problems.push('item phải có ít nhất một ô required.');

    if (item.verbatim !== undefined && (!Object.hasOwn(item.item, item.verbatim) || item.item[item.verbatim].type !== 'text'))
      problems.push(`verbatim "${item.verbatim}" phải là một ô text của mục.`);
    if (item.partChars !== undefined && (!Number.isInteger(item.partChars) || item.partChars < MIN_PART_CHARS || item.partChars > MAX_PART_CHARS))
      problems.push(`partChars phải từ ${MIN_PART_CHARS} đến ${MAX_PART_CHARS}.`);

    const kinds = Object.entries(item.kinds);
    if (kinds.length < 1 || kinds.length > MAX_KINDS) problems.push(`kinds phải có từ 1 đến ${MAX_KINDS} loại.`);
    for (const [code, describe] of kinds) if (!NAME.test(code) || !describe.trim()) problems.push(`loại "${code}" phải là camelCase và có mô tả.`);

    const sections = Object.entries(item.sections);
    if (sections.length < 1 || sections.length > MAX_KINDS) problems.push(`sections phải có từ 1 đến ${MAX_KINDS} phần.`);
    for (const [name, section] of sections) {
      if (!NAME.test(name) || !section.describe.trim()) problems.push(`phần "${name}" phải là camelCase và có describe.`);
      if (!section.kinds.length || section.kinds.some((kind) => !Object.hasOwn(item.kinds, kind)))
        problems.push(`phần "${name}" có loại mục không khai trong kinds.`);
      if (section.group !== undefined && (!section.kinds.includes(section.group) || section.kinds.length < 2))
        problems.push(`phần "${name}": group phải là một trong kinds và còn loại khác để chứa.`);
    }

    if (!Number.isInteger(item.maxItems) || item.maxItems < 1 || item.maxItems > MAX_ITEMS) problems.push(`maxItems phải từ 1 đến ${MAX_ITEMS}.`);
    for (const path of item.downloads ?? [])
      if (!publicApiPath(path) || !DOWNLOAD.test(path) || path.split('{fileId}').length !== 2 || /[{}]/.test(path.replace('{fileId}', '')))
        problems.push(`downloads "${path}" phải là /api/<phân hệ>/v1/... có đúng một {fileId}.`);
    return problems;
  });
}

/** Điều màn hình gửi kèm tài liệu. */
export interface AssistantOutlineInput {
  /** Giá trị của các tham số đã khai; tham số trống thì bỏ. */
  readonly params?: Readonly<Record<string, string | readonly string[]>>;
  /** Số mục nên có; không quá `maxItems` của khai báo. */
  readonly maxItems?: number;
  /** Dữ liệu trên hệ thống đọc kèm tệp, hoặc đọc một mình khi không có tệp. */
  readonly text?: string;
  /** Phần cần đọc, từ 1; chỉ dùng khi khai báo có `partChars`. */
  readonly part?: number;
}

/** Thân JSON của `POST /api/assistant/v1/outlines/{key}`. */
export type AssistantOutlineRequest =
  /** `file`: đường vé tải đúng một mẫu trong `downloads`; vắng thì chỉ đọc `input.text`. */
  | { readonly input: AssistantOutlineInput; readonly file?: string }
  /** Mã do lần gửi đầu trả về, để hỏi lại khi đang `pending`. */
  | { readonly ref: string };
// `POST /api/assistant/v1/outlines/{key}/upload`: multipart/form-data, trường `file` và `input` (JSON).

export interface AssistantOutlineEntry {
  /** Một mã trong `kinds`. */
  readonly kind: string;
  /** Ô có chữ; ô rỗng thì vắng. */
  readonly fields: Readonly<Record<string, string>>;
  /** Câu trích làm căn cứ; vắng khi không có căn cứ hoặc khai báo có `verbatim`. */
  readonly quote?: string;
  /** Mã kiểm: `quote` (hay ô `verbatim`) có nguyên văn trong tài liệu. Vắng khi không có `quote`, hoặc tài liệu đọc bằng ảnh nên không có chữ để đối chiếu. */
  readonly found?: boolean;
  /** Chỉ có ở mục loại `group`. */
  readonly children?: readonly AssistantOutlineEntry[];
}

export interface AssistantOutlineResult {
  readonly status: 'ready';
  readonly key: string;
  readonly ref: string;
  /** ISO 8601. */
  readonly generatedAt: string;
  /** `text`: đọc từ chữ của tệp; `image`: bản scan, đọc từ ảnh trang; `mixed`: có cả hai. */
  readonly source: 'text' | 'image' | 'mixed';
  /** Số ký tự đã đọc (không tính trang ảnh). */
  readonly chars: number;
  /** Số trang PDF và số trang đã đọc; Word hay chỉ dữ liệu hệ thống thì bằng 0. */
  readonly pages: number;
  readonly readPages: number;
  /** Phần vừa đọc và số phần của tài liệu; chỉ có khi khai báo có `partChars`. Một phần có thể không có mục nào. */
  readonly part?: number;
  readonly parts?: number;
  readonly fields: Readonly<Record<string, string>>;
  readonly sections: Readonly<Record<string, readonly AssistantOutlineEntry[]>>;
  readonly warnings: readonly string[];
}

/** Phản hồi 200 của `POST /api/assistant/v1/outlines/{key}` và `.../upload`. */
export type AssistantOutlineResponse =
  | AssistantOutlineResult
  /** Đang đọc: hỏi lại sau `retryAfterMs` bằng `{ ref }`. */
  | { readonly status: 'pending'; readonly retryAfterMs: number; readonly ref: string }
  /** type: không phải PDF, Word, Excel, ảnh hoặc tệp hỏng, có mật khẩu; size: quá 20 MB; long: quá dài; private: hợp đồng lao động, lương. */
  | { readonly status: 'skipped'; readonly reason: 'type' | 'size' | 'long' | 'private' | 'empty' }
  /** Máy AI lỗi, bận quá lâu, hết hạn mức, không tải được tệp. */
  | { readonly status: 'unavailable' };
