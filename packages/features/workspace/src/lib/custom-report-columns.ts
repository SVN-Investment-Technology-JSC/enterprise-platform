import { customReportBlocks, reportSections, type CustomReportDocument } from '@enterprise-platform/contracts-workspace';

const storageKey = (reportKey: string) => `ep.workspace.customReport.hiddenColumns.${reportKey}`;

/**
 * Cột đã tắt bằng nút "Cột hiển thị" (bản cũ, lưu theo khoá cột) đổi sang mã trường của Chọn nội dung, rồi xoá bản lưu cũ. Bảng từng bị tắt
 * hết cột thì bỏ qua, vì bản cũ vẫn hiện đủ bảng đó.
 */
export function takeLegacyHiddenColumns(reportKey: string, doc: CustomReportDocument): Set<string> {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(storageKey(reportKey)) ?? '[]');
    window.localStorage.removeItem(storageKey(reportKey));
    const keys = new Set(Array.isArray(saved) ? saved : []);
    const sections = reportSections(customReportBlocks(doc.blocks));
    return new Set(
      doc.blocks.flatMap((block, index) => {
        if (block.type !== 'table' || block.columns.every((column) => keys.has(column.key))) return [];
        return block.columns.flatMap((column, position) => (keys.has(column.key) ? [sections[index]?.fields[position]?.id ?? ''] : [])).filter(Boolean);
      }),
    );
  } catch {
    return new Set();
  }
}
