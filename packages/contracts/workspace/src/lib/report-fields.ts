import type { ReportBlock, ReportDocument, ReportRow } from './report-center.js';

/**
 * Chọn nội dung của báo cáo: mỗi khối là một PHẦN, mỗi thẻ chỉ số, dòng thông tin hay cột bảng là một TRƯỜNG. Web (xem trước)
 * và server (xuất tệp) dùng chung các hàm này nên màn hình và tệp luôn bỏ đúng cùng các trường.
 *
 * Người dùng chọn phần BỎ (`ReportCenterParams.hide`), không chọn phần giữ: báo cáo có thêm phần mới thì phần đó vẫn hiện.
 */

export interface ReportField {
  readonly id: string;
  readonly label: string;
}

/** Một phần của báo cáo; `fields` rỗng thì chỉ bật, tắt cả phần (biểu đồ, Gantt, đoạn chữ). */
export interface ReportSection extends ReportField {
  readonly fields: readonly ReportField[];
}

const UNTITLED: Readonly<Record<ReportBlock['type'], string>> = {
  kpis: 'Chỉ số chính',
  facts: 'Thông tin chung',
  table: 'Bảng số liệu',
  chart: 'Biểu đồ',
  gantt: 'Sơ đồ Gantt',
  text: 'Ghi chú',
};

/** Chữ không dấu, nối bằng `-`; bỏ phần trong ngoặc (thường là ngày, đổi theo tham số). */
function slug(text: string, max: number): string {
  return (
    text
      .replace(/\([^)]*\)/g, ' ')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/đ/g, 'd')
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, max)
      .replace(/^-+|-+$/g, '') || 'x'
  );
}

function unique(id: string, taken: Set<string>): string {
  let next = id;
  for (let index = 2; taken.has(next); index++) next = `${id}-${index}`;
  taken.add(next);
  return next;
}

/** Trường của một khối, đúng thứ tự `items` hoặc `columns`. */
function fieldsOf(block: ReportBlock, sectionId: string): ReportField[] {
  const taken = new Set<string>();
  const field = (key: string, label: string): ReportField => ({ id: `${sectionId}.${unique(slug(key, 24), taken)}`, label });
  if (block.type === 'table') return block.columns.map((column) => field(column.key, column.label));
  if (block.type === 'kpis' || block.type === 'facts') return block.items.map((item) => field(item.label, item.label));
  return [];
}

/** Các phần của báo cáo, đúng thứ tự `blocks`. */
export function reportSections(blocks: readonly ReportBlock[]): ReportSection[] {
  const taken = new Set<string>();
  return blocks.map((block) => {
    const label = block.title ?? UNTITLED[block.type];
    // Biểu đồ và bảng hay trùng tên: thêm loại khối để mã không đổi khi một trong hai vắng mặt.
    const id = unique(`${block.type}-${slug(label, 32)}`, taken);
    return { id, label, fields: fieldsOf(block, id) };
  });
}

/** Cột chữ "Tổng" bị bỏ thì chuyển chữ đó sang cột đầu còn lại, nếu ô đó trống. */
function totalsOf(totals: ReportRow, firstBefore: string, firstAfter: string): ReportRow {
  const current = totals[firstAfter];
  if (firstBefore === firstAfter || (current !== undefined && current !== null && current !== '')) return totals;
  return { ...totals, [firstAfter]: totals[firstBefore] ?? '' };
}

/** Khối còn lại sau khi bỏ các phần và trường trong `hidden`, kèm vị trí gốc. Khối mất hết trường thì bỏ cả khối. */
export function visibleReportBlocks(blocks: readonly ReportBlock[], hidden: ReadonlySet<string>): { readonly index: number; readonly block: ReportBlock }[] {
  const sections = reportSections(blocks);
  return blocks.flatMap((block, index) => {
    const section = sections[index];
    if (!section || hidden.has(section.id)) return [];
    const keep = (position: number) => !hidden.has(section.fields[position]?.id ?? '');
    if (section.fields.every((_, position) => keep(position))) return [{ index, block }];
    if (block.type === 'kpis') {
      const items = block.items.filter((_, position) => keep(position));
      return items.length > 0 ? [{ index, block: { ...block, items } }] : [];
    }
    if (block.type === 'facts') {
      const items = block.items.filter((_, position) => keep(position));
      return items.length > 0 ? [{ index, block: { ...block, items } }] : [];
    }
    if (block.type !== 'table') return [{ index, block }];
    const columns = block.columns.filter((_, position) => keep(position));
    const before = block.columns[0];
    const after = columns[0];
    if (!before || !after) return [];
    return [{ index, block: { ...block, columns, ...(block.totals ? { totals: totalsOf(block.totals, before.key, after.key) } : {}) } }];
  });
}

/** Tài liệu chỉ còn nội dung đã chọn. */
export function omitReportFields(doc: ReportDocument, hidden: ReadonlySet<string>): ReportDocument {
  return hidden.size === 0 ? doc : { ...doc, blocks: visibleReportBlocks(doc.blocks, hidden).map((entry) => entry.block) };
}

/** Đọc tham số `hide` (các mã cách nhau dấu phẩy); mã lạ vô hại vì không khớp trường nào. */
export function parseHiddenFields(value: string | undefined): Set<string> {
  return new Set((value ?? '').split(',').map((id) => id.trim()).filter(Boolean));
}
