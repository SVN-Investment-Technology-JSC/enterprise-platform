import type { CustomReportBlock, CustomReportDocument } from './custom-reports.js';
import type { ReportBlock } from './report-center.js';
import { visibleReportBlocks } from './report-fields.js';

function toReportBlock(block: CustomReportBlock): ReportBlock {
  switch (block.type) {
    case 'kpis':
      return { type: 'kpis', title: block.title, items: block.items };
    case 'bars':
      return { type: 'chart', title: block.title, kind: 'hbar', labels: block.labels, series: block.series };
    default:
      return block;
  }
}

/**
 * Khối của báo cáo riêng ở dạng khối của Trung tâm báo cáo, cùng số lượng và thứ tự. Web lấy danh sách nội dung để chọn, server dựng
 * PDF, Word từ cùng hàm này nên mã phần, trường (`reportSections`) khớp nhau.
 */
export const customReportBlocks = (blocks: readonly CustomReportBlock[]): ReportBlock[] => blocks.map(toReportBlock);

/** Báo cáo riêng chỉ còn nội dung đã chọn, vẫn ở dạng gốc để vẽ màn hình và xuất Excel theo form mẫu. */
export function visibleCustomReport(doc: CustomReportDocument, hidden: ReadonlySet<string>): CustomReportDocument {
  if (hidden.size === 0) return doc;
  const converted = customReportBlocks(doc.blocks);
  const blocks = visibleReportBlocks(converted, hidden).flatMap(({ index, block: kept }): CustomReportBlock[] => {
    const source = doc.blocks[index];
    if (!source) return [];
    if (source.type === 'kpis' && kept.type === 'kpis') return [{ ...source, items: source.items.filter((item) => kept.items.includes(item)) }];
    if (source.type === 'table' && kept.type === 'table') return [{ ...source, columns: source.columns.filter((column) => kept.columns.includes(column)) }];
    return [source];
  });
  return { ...doc, blocks };
}
