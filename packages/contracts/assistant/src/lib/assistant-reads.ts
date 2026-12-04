import { forbiddenField, itemProblems, publicApiPath, withModule, type AssistantItem } from './assistant-common.js';

/**
 * Chuẩn khai báo nguồn số liệu cho Trợ lý Savina, để người dùng hỏi bằng lời: "doanh số tháng này", "hợp đồng Sông Giang".
 *
 * Mỗi phân hệ khai trong `packages/contracts/<phân hệ>/src/lib/assistant-reads.ts`. Trợ lý gọi `path` bằng phiên của chính
 * người hỏi nên chỉ thấy đúng những gì người đó xem được trên màn hình, và chỉ giữ các cột khai ở đây. Đếm, cộng và gộp do
 * mã làm.
 */

/** Cột dạng chuỗi là nhãn cột chữ. */
export type AssistantReadColumn =
  | string
  | {
      readonly label: string;
      /** `number` được cộng tổng khi có nghĩa; ngày giờ đổi về giờ Việt Nam. */
      readonly type?: 'date' | 'datetime' | 'number';
      /** Đổi mã thành chữ hiện cho người dùng, ví dụ trạng thái. */
      readonly values?: Readonly<Record<string, string>>;
    };

/** Tham số truy vấn có sẵn của API mà mô hình được điền. */
export interface AssistantReadParam {
  readonly describe: string;
  /** `date` là YYYY-MM-DD, `month` là YYYY-MM. */
  readonly type: 'text' | 'date' | 'month' | 'choice';
  /** Giá trị hợp lệ của `choice`: mã gửi API → chữ người dùng hay nói. */
  readonly values?: Readonly<Record<string, string>>;
  /** API không trả lời được khi thiếu tham số này. */
  readonly required?: boolean;
}

export interface AssistantReadDefinition extends AssistantItem {
  /** Khi nào dùng nguồn này và mỗi dòng là gì, một câu. */
  readonly describe: string;
  /** GET danh sách có sẵn, kèm tham số cố định nếu cần. */
  readonly path: string;
  /** Đường tới mảng dòng trong phản hồi, ví dụ `items`. Bỏ trống: `data`, hoặc phản hồi là mảng. */
  readonly rows?: string;
  /** Đường tới tổng số dòng khi API phân trang, để biết số liệu chưa đủ. */
  readonly total?: string;
  /** Trang xem đầy đủ trong ERP. */
  readonly page: string;
  /** Đường tới ô trong một dòng (`customer.name`) → cột. */
  readonly columns: Readonly<Record<string, AssistantReadColumn>>;
  readonly params?: Readonly<Record<string, AssistantReadParam>>;
  /** Dòng của thẻ báo việc đang chờ: đọc với `report.params` thì mọi dòng đều đang chờ chính người hỏi. */
  readonly report?: AssistantReadReport;
}

export interface AssistantReadReport {
  readonly label: string;
  readonly unit: string;
  /** `today` ở tham số ngày là hôm nay. */
  readonly params?: Readonly<Record<string, string>>;
  /** Đường tới ô mã, tên và hạn của một dòng. */
  readonly id: string;
  readonly name: string;
  readonly due?: string;
  /** Trang mở thẳng một dòng, `{id}` là mã của dòng. */
  readonly link?: string;
}

/** Nguồn đã gắn phân hệ; cũng là dạng Trợ lý nhận trong danh mục (không kèm `permission`). */
export type AssistantRead = AssistantReadDefinition & { readonly module: string };
export type AssistantReadCatalog = Readonly<Record<string, AssistantRead>>;
export type AssistantReadItem = Omit<AssistantRead, 'permission'>;

export const defineAssistantReads = <TReads extends Record<string, AssistantReadDefinition>>(module: string, reads: TReads) =>
  withModule(module, reads);

const READ_KEY = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/;
const READ_PAGE = /^\/modules\/[a-z]/;

/** Lỗi trong danh mục nguồn số liệu; mảng rỗng là hợp lệ. Mỗi phân hệ gọi trong spec của mình. */
export function assistantReadProblems(catalog: AssistantReadCatalog): string[] {
  return itemProblems(catalog, READ_KEY, '<tiền tố>.<đối tượng>', (read) => {
    const problems: string[] = [];
    if (!read.describe.trim()) problems.push('thiếu describe.');
    if (!publicApiPath(read.path)) problems.push('path phải là /api/... và không dùng route nội bộ.');
    if (!READ_PAGE.test(read.page)) problems.push('page phải là trang /modules/....');

    const columns = Object.entries(read.columns);
    if (columns.length === 0) problems.push('columns phải có ít nhất một cột.');
    const labels = columns.map(([, column]) => (typeof column === 'string' ? column : column.label));
    if (new Set(labels).size !== labels.length) problems.push('nhãn cột bị trùng.');
    for (const [path] of columns)
      if (forbiddenField(path)) problems.push(`ô "${path}" không được đưa cho mô hình.`);

    for (const [name, param] of Object.entries(read.params ?? {})) {
      if (!param.describe.trim()) problems.push(`tham số "${name}" thiếu mô tả.`);
      if ((param.type === 'choice') !== Object.keys(param.values ?? {}).length > 0)
        problems.push(`tham số "${name}": chỉ loại choice có values, và phải có.`);
    }

    if (read.report) {
      const { params = {}, id, name, due, link } = read.report;
      for (const [key, value] of Object.entries(params)) {
        const param = read.params?.[key];
        if (!param || (param.values && !(value in param.values))) problems.push(`report: "${key}=${value}" không có trong params.`);
      }
      for (const path of [id, name, due])
        if (path && forbiddenField(path)) problems.push(`report: ô "${path}" không được đưa cho mô hình.`);
      if (link && !READ_PAGE.test(link)) problems.push('report: link phải là trang /modules/....');
    }
    return problems;
  });
}
