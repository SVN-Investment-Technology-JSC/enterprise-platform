import {
  isValidDateOnly,
  PROJECT_PROPOSAL_LIMITS,
  type ProjectProposal,
  type ProposalItem,
  type ProposalItemInput,
  type ProposalFrameGroup,
  type ProposalFrameRole,
  type ProposalItemType,
} from '@enterprise-platform/contracts-workspace';
import { WorkspaceValidationError } from './workspace.error.js';

/**
 * Luật thuần của "Tạo dự án từ hợp đồng": chuẩn hoá văn bản gửi mô hình, đọc câu trả lời của mô hình (không tin hình
 * dạng), đối chiếu câu gốc, kiểm cây việc người dùng gửi lên trước khi tạo. Không I/O.
 */

const LIMITS = PROJECT_PROPOSAL_LIMITS;
const PROJECT_NAME_MAX = 200;
const PROJECT_DESCRIPTION_MAX = 2000;
const CONTRACT_CODE_MAX = 64;
const WARNING_MAX = 300;
/** Câu gốc ngắn hơn mức này (sau chuẩn hoá) không đủ để kết luận là có trong hợp đồng. */
const QUOTE_MIN_CHARS = 8;

/** Nén khoảng trắng và đường kẻ bảng markdown: giữ nội dung, bớt token (đo ở E0: giảm 5–15%). */
export function normalizeContractText(text: string): string {
  return text
    .replace(/\r/g, '')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\| */g, '|')
    .replace(/^\|(-+\|)+$/gm, '|---|')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Dữ liệu hợp đồng Kinh doanh dùng cho đề xuất. Không có đơn giá hay giá trị: không gửi tiền cho mô hình. */
export interface CrmContractFacts {
  readonly code: string;
  readonly title: string;
  readonly typeLabel?: string;
  readonly customerName: string;
  readonly validFrom?: string;
  readonly validTo?: string;
  readonly signedDate?: string;
  readonly warrantyMonths?: number;
  readonly note?: string;
  readonly lines: readonly {
    readonly name: string;
    readonly quantity?: number;
    readonly unit?: string;
    readonly note?: string;
  }[];
  readonly paymentTerms: readonly {
    readonly seq: number;
    readonly name: string;
    readonly percent?: number;
    readonly conditionLabel: string;
    readonly dueDate?: string;
    readonly dueDays?: number;
  }[];
}

const cell = (value: unknown) => String(value ?? '').replace(/[|\s]+/g, ' ').trim();

const HIDDEN_VALUE_LINE = '- Giá trị: đã ẩn';

/**
 * Cảnh báo về giá trị bị ẩn hoặc không xác định. Giá trị của hợp đồng Kinh doanh được ẩn có chủ ý, nên mô hình vẫn nêu
 * (dù prompt đã dặn) thì bỏ (N1). Cảnh báo khác về giá trị (ví dụ "giá trị tạm tính") vẫn giữ.
 */
export function isHiddenValueWarning(warning: string): boolean {
  return /giá trị/i.test(warning) && /(được ẩn|đã ẩn|bị ẩn|không xác định|không ghi|chưa ghi|không có)/i.test(warning);
}

/** Dữ liệu hợp đồng Kinh doanh thành markdown ngắn, cùng dạng mẫu đã chỉnh prompt ở E0. */
export function crmContractToText(facts: CrmContractFacts): string {
  const lines: string[] = ['## Dữ liệu hợp đồng trên hệ thống (Kinh doanh)'];
  lines.push(`- Số hợp đồng: ${cell(facts.code)}`);
  lines.push(`- Tiêu đề: ${cell(facts.title)}`);
  if (facts.typeLabel) lines.push(`- Loại: ${cell(facts.typeLabel)}`);
  lines.push(`- Khách hàng: ${cell(facts.customerName)}`);
  // Giá trị không gửi cho mô hình (dữ liệu tài chính); ghi rõ để mô hình không cảnh báo nhầm "chưa ghi giá trị" (N1).
  lines.push(HIDDEN_VALUE_LINE);
  if (facts.validFrom) lines.push(`- Hiệu lực: ${facts.validFrom}${facts.validTo ? ` đến ${facts.validTo}` : ''}`);
  if (facts.signedDate) lines.push(`- Ngày ký: ${facts.signedDate}`);
  if (facts.warrantyMonths) lines.push(`- Bảo hành: ${facts.warrantyMonths} tháng`);
  if (facts.note) lines.push(`- Ghi chú: ${cell(facts.note)}`);
  if (facts.lines.length) {
    lines.push('### Dòng hàng', '|STT|Mặt hàng|Số lượng|Đơn vị|Ghi chú|', '|---|');
    facts.lines.forEach((line, index) =>
      lines.push(`|${index + 1}|${cell(line.name)}|${line.quantity ?? ''}|${cell(line.unit)}|${cell(line.note)}|`),
    );
  }
  if (facts.paymentTerms.length) {
    lines.push('### Đợt thanh toán', '|Đợt|Tên|Điều kiện|Tỷ lệ|Hạn|', '|---|');
    for (const term of facts.paymentTerms) {
      const due = term.dueDate ?? (term.dueDays ? `${term.dueDays} ngày sau điều kiện` : '');
      lines.push(`|${term.seq}|${cell(term.name)}|${cell(term.conditionLabel)}|${term.percent != null ? `${term.percent}%` : ''}|${due}|`);
    }
  }
  return lines.join('\n');
}

/** Chuẩn hoá để đối chiếu câu gốc: bỏ dấu câu, ký hiệu markdown, viết thường, nén khoảng trắng. Giữ dấu tiếng Việt. */
export function groundingKey(text: string): string {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Câu trả lời của mô hình không dùng được (không phải JSON, thiếu cây, rỗng). */
export class ProposalOutputError extends Error {
  constructor(message = 'invalid proposal output') {
    super(message);
    this.name = 'ProposalOutputError';
  }
}

/** Câu trả lời của mô hình đã đọc, chia theo phần; chưa đặt vào khung (`arrangeProposal`). */
export interface ProposalSections {
  /** Ký kết, tạm ứng: việc và mốc. */
  readonly signing: readonly ProposalItem[];
  /** Giai đoạn thực hiện (có việc con) hoặc việc, mốc lẻ. */
  readonly execution: readonly ProposalItem[];
  /** Nghiệm thu, thanh toán, bảo hành, thanh lý: việc và mốc. */
  readonly payment: readonly ProposalItem[];
}

export type ParsedProposal = Omit<ProjectProposal, 'source' | 'items' | 'project'> & {
  readonly project: ProjectProposal['project'] & {
    /** Nhóm dự án mô hình chọn, chưa đối chiếu danh mục. */
    readonly projectGroup?: string;
  };
  readonly sections: ProposalSections;
};

export interface ParseProposalOptions {
  /** Tắt thì mốc thành công việc. */
  readonly useMilestones?: boolean;
  /** Giới hạn an toàn: số mục tối đa giữ lại (đã trừ chỗ cho nhóm khung); vượt thì cắt. */
  readonly maxItems?: number;
  /** Số mục gợi ý trong Cài đặt: vượt thì chỉ cảnh báo, không cắt. */
  readonly suggestedItems?: number;
}

const ADVANCE_TITLE = /tạm\s*ứng/iu;
const PAYMENT_TITLE = /thanh\s*toán/iu;

/**
 * Mô hình đôi khi để việc về tiền trong phần thực hiện dù prompt dặn không (Run v5: CENTRAL "Nhận tạm ứng 70%"). Mục lá có
 * tên chứa "tạm ứng" chuyển xuống cuối phần ký kết, chứa "thanh toán" chuyển lên đầu phần thanh toán; giai đoạn rỗng sau khi
 * chuyển thì bỏ. "Nghiệm thu" giữ nguyên: nghiệm thu từng hạng mục là việc thực hiện.
 */
export function moveMoneyItems(sections: ProposalSections): ProposalSections {
  const toSigning: ProposalItem[] = [];
  const toPayment: ProposalItem[] = [];
  const pick = (item: ProposalItem): boolean => {
    if (item.children.length) return false;
    if (ADVANCE_TITLE.test(item.title)) toSigning.push(item);
    else if (PAYMENT_TITLE.test(item.title)) toPayment.push(item);
    else return false;
    return true;
  };
  const execution: ProposalItem[] = [];
  for (const item of sections.execution) {
    if (item.itemType !== 'phase') {
      if (!pick(item)) execution.push(item);
      continue;
    }
    const children = item.children.filter((child) => !pick(child));
    if (children.length || !item.children.length) execution.push({ ...item, children });
  }
  if (!toSigning.length && !toPayment.length) return sections;
  return {
    signing: [...sections.signing, ...toSigning],
    execution,
    payment: [...toPayment, ...sections.payment],
  };
}

/** Bỏ tiền tố đánh số "Giai đoạn 1:" mà mô hình hay thêm dù prompt dặn không (MT-01, P4); bỏ xong rỗng thì giữ nguyên. */
export function stripPhaseNumber(title: string | undefined): string | undefined {
  if (!title) return title;
  const stripped = title.replace(/^giai\s+đoạn\s+(?:\d+|[ivxlc]+)\s*[:.\-–—]\s*/iu, '').trim();
  return stripped || title;
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

const text = (value: unknown, max: number): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const cleaned = value.replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, max) : undefined;
};

const date = (value: unknown): string | undefined => (isValidDateOnly(value) ? value : undefined);

/** Lấy JSON trong câu trả lời: chấp nhận khối ```json``` hoặc chữ thừa quanh đối tượng. */
export function extractJson(content: string): unknown {
  const trimmed = content.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const body = fenced ? fenced[1] : trimmed;
  try {
    return JSON.parse(body);
  } catch {
    const start = body.indexOf('{');
    const end = body.lastIndexOf('}');
    if (start < 0 || end <= start) throw new ProposalOutputError('not json');
    try {
      return JSON.parse(body.slice(start, end + 1));
    } catch {
      throw new ProposalOutputError('not json');
    }
  }
}

/**
 * Đọc đề xuất của mô hình theo phần (`signing`, `execution`, `payment`): tối đa 2 cấp mỗi phần (giai đoạn → việc), mục
 * không tên bị bỏ, ngày phải có thật và kết thúc không trước bắt đầu, tổng không quá `maxItems`. Câu gốc được đối chiếu
 * với `sourceText` (`grounded`). Câu trả lời kiểu cũ (`items`) được coi là phần thực hiện.
 */
export function parseProposal(raw: unknown, sourceText: string, options: ParseProposalOptions = {}): ParsedProposal {
  const root = record(raw);
  const has = (key: string) => Array.isArray(root?.[key]);
  if (!root || !(has('signing') || has('execution') || has('payment') || has('items'))) {
    throw new ProposalOutputError('missing items');
  }
  const maxItems = Math.min(options.maxItems ?? LIMITS.maxItems, LIMITS.maxItems);
  const useMilestones = options.useMilestones ?? true;
  const source = groundingKey(sourceText);
  const warnings: string[] = [];
  let count = 0;
  let truncated = false;
  let sequence = 0;

  /** `allowPhase`: chỉ phần thực hiện có giai đoạn (cấp 1 của phần), giai đoạn mới có việc con. */
  const walk = (entries: readonly unknown[], prefix: string, allowPhase: boolean): ProposalItem[] => {
    const out: ProposalItem[] = [];
    for (const entry of entries) {
      const node = record(entry);
      const title = stripPhaseNumber(text(node?.['title'], LIMITS.titleMax));
      if (!node || !title) continue;
      if (count >= maxItems) {
        truncated = true;
        break;
      }
      count += 1;
      sequence += 1;
      const key = `${prefix}${sequence}`;
      const rawType = node['type'] ?? node['itemType'];
      const rawChildren = Array.isArray(node['children']) ? (node['children'] as unknown[]) : [];
      let itemType: ProposalItemType = rawType === 'milestone' ? 'milestone' : 'task';
      if (allowPhase && (rawType === 'phase' || rawChildren.length > 0)) itemType = 'phase';
      if (itemType === 'milestone' && !useMilestones) itemType = 'task';
      let plannedStart = date(node['plannedStart']);
      let plannedEnd = date(node['plannedEnd']);
      if (plannedStart && plannedEnd && plannedEnd < plannedStart) {
        plannedStart = undefined;
        plannedEnd = undefined;
      }
      const quote = text(node['quote'], LIMITS.quoteMax);
      const quoteKey = quote ? groundingKey(quote) : '';
      const children = itemType === 'phase' ? walk(rawChildren, `${key}.`, false) : [];
      out.push({
        key,
        title,
        itemType,
        ...(text(node['description'], LIMITS.descriptionMax) ? { description: text(node['description'], LIMITS.descriptionMax) } : {}),
        ...(plannedStart ? { plannedStart } : {}),
        ...(plannedEnd ? { plannedEnd } : {}),
        ...(quote ? { quote, grounded: quoteKey.length >= QUOTE_MIN_CHARS && source.includes(quoteKey) } : {}),
        children,
      });
    }
    return out;
  };

  const list = (key: string) => (Array.isArray(root[key]) ? (root[key] as unknown[]) : []);
  // Ký kết và thanh toán đọc trước: vượt số mục thì chỉ cắt bớt phần thực hiện (dài nhất), không mất mốc tiền.
  const signing = walk(list('signing'), 's', false);
  const payment = walk(list('payment'), 'p', false);
  const execution = walk([...list('execution'), ...list('items')], 'e', true);
  const sections = moveMoneyItems({ signing, execution, payment });
  if (!sections.signing.length && !sections.execution.length && !sections.payment.length) {
    throw new ProposalOutputError('empty items');
  }

  const project = record(root['project']) ?? {};
  const contract = record(root['contract']) ?? {};
  let startDate = date(project['startDate']);
  let endDate = date(project['endDate']);
  if (startDate && endDate && endDate < startDate) {
    startDate = undefined;
    endDate = undefined;
  }
  // Mô hình hay bỏ trống ngày bắt đầu dù đọc được ngày ký (so sánh 28/12: TBA, BPSL): lấy ngày ký; ngày kết thúc trước đó thì bỏ.
  const signedDate = date(contract['signedDate']);
  if (!startDate && signedDate) {
    startDate = signedDate;
    if (endDate && endDate < startDate) endDate = undefined;
  }
  const value = typeof contract['value'] === 'number' && Number.isFinite(contract['value']) && contract['value'] > 0
    ? Math.round(contract['value'])
    : undefined;

  const valueHidden = sourceText.includes(HIDDEN_VALUE_LINE);
  if (Array.isArray(root['warnings'])) {
    for (const warning of root['warnings']) {
      const cleaned = text(warning, WARNING_MAX);
      if (!cleaned || (valueHidden && isHiddenValueWarning(cleaned))) continue;
      if (warnings.length < LIMITS.warningsMax) warnings.push(cleaned);
    }
  }
  if (truncated && warnings.length < LIMITS.warningsMax) {
    warnings.push(`Đề xuất có hơn ${maxItems} mục; chỉ giữ ${maxItems} mục đầu.`);
  } else if (options.suggestedItems && count > options.suggestedItems && warnings.length < LIMITS.warningsMax) {
    warnings.push(`AI đề xuất ${count} mục, nhiều hơn mức gợi ý ${options.suggestedItems} trong Cài đặt; xem lại và xoá bớt nếu cần.`);
  }

  return {
    project: {
      name: text(project['name'], PROJECT_NAME_MAX) ?? text(contract['name'], PROJECT_NAME_MAX) ?? 'Dự án theo hợp đồng',
      ...(text(project['description'], PROJECT_DESCRIPTION_MAX) ? { description: text(project['description'], PROJECT_DESCRIPTION_MAX) } : {}),
      ...(startDate ? { startDate } : {}),
      ...(endDate ? { endDate } : {}),
      ...(text(project['customerName'], 200) ? { customerName: text(project['customerName'], 200) } : {}),
      ...(text(project['projectGroup'], 80) ? { projectGroup: text(project['projectGroup'], 80) } : {}),
    },
    contract: {
      ...(text(contract['code'], CONTRACT_CODE_MAX) ? { code: text(contract['code'], CONTRACT_CODE_MAX) } : {}),
      ...(text(contract['name'], 200) ? { name: text(contract['name'], 200) } : {}),
      ...(value !== undefined ? { value } : {}),
      ...(date(contract['signedDate']) ? { signedDate: date(contract['signedDate']) } : {}),
    },
    sections,
    warnings,
  };
}

/** Phần khung của cài đặt cần để dựng cây (cùng tên trường với `ProjectProposalSettings`). */
export interface ProposalFrameOptions {
  readonly groups: readonly ProposalFrameGroup[];
  readonly numberGroups: boolean;
}

/**
 * Đặt các phần của đề xuất vào khung dự án theo cài đặt. Mỗi nhóm khung là một giai đoạn cấp 1 (`frame`), kể cả nhóm
 * trống. Phần ký kết và thanh toán thành việc, mốc ở cấp 2 của nhóm có vai trò tương ứng; giai đoạn thực hiện thành việc
 * cha ở cấp 2 của nhóm thực hiện, việc của nó ở cấp 3. Vai trò không có nhóm (hoặc không dùng khung) thì mục nằm ở cấp 1:
 * ký kết đứng đầu, thực hiện và thanh toán đứng cuối. Không mục nào bị mất.
 */
export function arrangeProposal(sections: ProposalSections, frame: ProposalFrameOptions): ProposalItem[] {
  const groupOf = (role: ProposalFrameRole) => frame.groups.findIndex((group) => group.role === role);
  const signingAt = groupOf('signing');
  const executionAt = groupOf('execution');
  const paymentAt = groupOf('payment');
  // Giai đoạn chỉ ở cấp 1: nằm trong nhóm khung thì thành việc cha.
  const asChild = (items: readonly ProposalItem[]) =>
    items.map((item) => (item.itemType === 'phase' ? { ...item, itemType: 'task' as const } : item));
  const groups: ProposalItem[] = frame.groups.map((group, index) => {
    const children =
      index === signingAt ? sections.signing : index === executionAt ? asChild(sections.execution) : index === paymentAt ? sections.payment : [];
    return {
      key: `g${index + 1}`,
      title: (frame.numberGroups ? `${index + 1}. ${group.name}` : group.name).slice(0, LIMITS.titleMax),
      itemType: 'phase',
      frame: true,
      children,
    };
  });
  return [
    ...(signingAt < 0 ? sections.signing : []),
    ...groups,
    ...(executionAt < 0 ? sections.execution : []),
    ...(paymentAt < 0 ? sections.payment : []),
  ];
}

/** Một mục của cây đã duỗi phẳng theo thứ tự tạo (cha trước con). */
export interface FlatProposalItem {
  readonly item: ProposalItemInput;
  readonly depth: number;
  /** Vị trí của cha trong danh sách phẳng; vắng là mục cấp 1. */
  readonly parentIndex?: number;
}

export function flattenProposalTree(items: readonly ProposalItemInput[]): FlatProposalItem[] {
  const out: FlatProposalItem[] = [];
  const walk = (list: readonly ProposalItemInput[], depth: number, parentIndex?: number) => {
    for (const item of list) {
      const index = out.length;
      out.push(parentIndex === undefined ? { item, depth } : { item, depth, parentIndex });
      if (item.children?.length) walk(item.children, depth + 1, index);
    }
  };
  walk(items, 1);
  return out;
}

/**
 * Kiểm cây việc người dùng gửi lên khi xác nhận tạo (sau khi họ sửa bản nháp). Lỗi thì không tạo gì. Trả cây đã làm sạch
 * (cắt khoảng trắng, bỏ trường rỗng).
 */
export function validateProposalItems(input: unknown): ProposalItemInput[] {
  if (!Array.isArray(input)) throw new WorkspaceValidationError('Danh sách công việc không hợp lệ.');
  let count = 0;
  const walk = (entries: readonly unknown[], depth: number): ProposalItemInput[] =>
    entries.map((entry) => {
      const node = record(entry);
      if (!node) throw new WorkspaceValidationError('Danh sách công việc không hợp lệ.');
      count += 1;
      if (count > LIMITS.maxItems) {
        throw new WorkspaceValidationError(`Tạo được tối đa ${LIMITS.maxItems} công việc mỗi lần.`);
      }
      const title = typeof node['title'] === 'string' ? node['title'].replace(/\s+/g, ' ').trim() : '';
      if (!title) throw new WorkspaceValidationError('Tên công việc không được để trống.');
      if (title.length > LIMITS.titleMax) {
        throw new WorkspaceValidationError(`Tên công việc dài tối đa ${LIMITS.titleMax} ký tự.`);
      }
      const itemType = node['itemType'];
      if (itemType !== 'phase' && itemType !== 'task' && itemType !== 'milestone') {
        throw new WorkspaceValidationError(`Loại của "${title}" không hợp lệ.`);
      }
      if (itemType === 'phase' && depth > 1) {
        throw new WorkspaceValidationError(`Giai đoạn "${title}" chỉ đặt ở cấp đầu.`);
      }
      const description = typeof node['description'] === 'string' ? node['description'].trim() : '';
      if (description.length > LIMITS.descriptionMax) {
        throw new WorkspaceValidationError(`Mô tả của "${title}" dài tối đa ${LIMITS.descriptionMax} ký tự.`);
      }
      const plannedStart = optionalDate(node['plannedStart'], title, 'bắt đầu');
      const plannedEnd = optionalDate(node['plannedEnd'], title, 'kết thúc');
      if (plannedStart && plannedEnd && plannedEnd < plannedStart) {
        throw new WorkspaceValidationError(`Ngày kết thúc của "${title}" trước ngày bắt đầu.`);
      }
      const rawChildren = node['children'];
      if (rawChildren !== undefined && !Array.isArray(rawChildren)) {
        throw new WorkspaceValidationError('Danh sách công việc không hợp lệ.');
      }
      if (rawChildren?.length && depth >= LIMITS.maxDepth) {
        throw new WorkspaceValidationError(`Cây công việc tối đa ${LIMITS.maxDepth} cấp.`);
      }
      const children = rawChildren?.length ? walk(rawChildren, depth + 1) : [];
      return {
        title,
        itemType,
        ...(description ? { description } : {}),
        ...(plannedStart ? { plannedStart } : {}),
        ...(plannedEnd ? { plannedEnd } : {}),
        ...(children.length ? { children } : {}),
      };
    });
  const items = walk(input, 1);
  if (items.length === 0) throw new WorkspaceValidationError('Chưa có công việc nào để tạo.');
  return items;
}

function optionalDate(value: unknown, title: string, label: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (!isValidDateOnly(value)) throw new WorkspaceValidationError(`Ngày ${label} của "${title}" không hợp lệ.`);
  return value;
}
