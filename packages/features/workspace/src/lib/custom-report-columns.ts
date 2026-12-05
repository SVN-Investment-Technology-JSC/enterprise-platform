import type { CustomReportBlock, CustomReportDocument } from '@enterprise-platform/contracts-workspace';

/** Một cột người dùng có thể bật/tắt. */
export interface ColumnChoice {
  readonly key: string;
  readonly label: string;
}

/**
 * Các cột của mọi bảng trong tài liệu (gộp theo `key`, giữ thứ tự xuất hiện). Báo cáo có nhiều bảng dùng chung một danh sách: bật/tắt
 * một khoá là áp cho mọi bảng có cột đó.
 */
export function columnChoices(doc: CustomReportDocument | undefined): ColumnChoice[] {
  const seen = new Map<string, ColumnChoice>();
  for (const block of doc?.blocks ?? []) {
    if (block.type !== 'table') continue;
    for (const column of block.columns) if (!seen.has(column.key)) seen.set(column.key, { key: column.key, label: column.label });
  }
  return [...seen.values()];
}

/**
 * Tài liệu chỉ còn các cột đang hiện, cho cả màn hình và tệp Excel (cùng một nguồn nên hai nơi luôn khớp). Bảng nào bị tắt hết cột thì
 * giữ nguyên bảng đó (không để bảng trống trơn). Dòng dữ liệu giữ nguyên, cột không hiện thì bị bỏ qua khi vẽ và khi xuất.
 */
export function withVisibleColumns(doc: CustomReportDocument, hidden: ReadonlySet<string>): CustomReportDocument {
  if (hidden.size === 0) return doc;
  const blocks = doc.blocks.map((block): CustomReportBlock => {
    if (block.type !== 'table') return block;
    const columns = block.columns.filter((column) => !hidden.has(column.key));
    return columns.length === 0 ? block : { ...block, columns };
  });
  return { ...doc, blocks };
}

const storageKey = (reportKey: string) => `ep.workspace.customReport.hiddenColumns.${reportKey}`;

/** Cột đã tắt của một báo cáo, nhớ theo trình duyệt (tiện từng người). Không đọc được thì coi như hiện hết. */
export function readHiddenColumns(reportKey: string): Set<string> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(storageKey(reportKey)) ?? '[]');
    return new Set(Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : []);
  } catch {
    return new Set();
  }
}

export function writeHiddenColumns(reportKey: string, hidden: ReadonlySet<string>): void {
  try {
    if (hidden.size === 0) window.localStorage.removeItem(storageKey(reportKey));
    else window.localStorage.setItem(storageKey(reportKey), JSON.stringify([...hidden]));
  } catch {
    // Chế độ riêng tư hoặc bị chặn lưu trữ: chỉ mất việc ghi nhớ, báo cáo vẫn dùng bình thường.
  }
}
